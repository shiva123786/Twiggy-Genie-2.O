// Guardrails that live in code. Nothing here depends on the LLM behaving.
export const ALLERGENS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'egg', 'soy', 'shellfish', 'fish', 'sesame', 'mustard'];
export const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'];

// User-supplied allergen names ("nuts", "milk", "prawn") -> canonical allergens.
const ALIASES = {
  peanut: ['peanut'], peanuts: ['peanut'], groundnut: ['peanut'], groundnuts: ['peanut'], moongphali: ['peanut'],
  tree_nut: ['tree_nut'], 'tree nut': ['tree_nut'], 'tree nuts': ['tree_nut'], treenut: ['tree_nut'], cashew: ['tree_nut'], almond: ['tree_nut'],
  nut: ['peanut', 'tree_nut'], nuts: ['peanut', 'tree_nut'],
  dairy: ['dairy'], milk: ['dairy'], lactose: ['dairy'], cheese: ['dairy'],
  gluten: ['gluten'], wheat: ['gluten'],
  egg: ['egg'], eggs: ['egg'],
  soy: ['soy'], soya: ['soy'],
  shellfish: ['shellfish'], prawn: ['shellfish'], prawns: ['shellfish'], shrimp: ['shellfish'], crab: ['shellfish'],
  fish: ['fish'], seafood: ['fish', 'shellfish'],
  sesame: ['sesame'], til: ['sesame'],
  mustard: ['mustard'],
};

export function normalizeAllergens(list = []) {
  const out = new Set();
  for (const raw of list) {
    const k = String(raw).trim().toLowerCase().replace(/-/g, ' ');
    const hit = ALIASES[k] || ALIASES[k.replace(/ /g, '_')];
    if (hit) hit.forEach((a) => out.add(a));
    else if (ALLERGENS.includes(k)) out.add(k);
  }
  return [...out];
}

export function normalizeDiet(d) {
  const k = String(d || 'nonveg').toLowerCase().replace(/[^a-z]/g, '');
  if (['veg', 'vegetarian'].includes(k)) return 'veg';
  if (k === 'jain') return 'jain';
  if (['eggetarian', 'egg'].includes(k)) return 'eggetarian';
  if (['nonveg', 'nonvegetarian', 'nonvegetarianall'].includes(k)) return 'nonveg';
  return null;
}

// Free-text evidence for an allergen, to catch dishes whose structured allergen list is incomplete.
const TEXT = {
  peanut: /\b(peanuts?|groundnuts?|moongphali|satay|chikki)\b/i,
  tree_nut: /\b(cashews?|almonds?|pistachios?|walnuts?|hazelnuts?|pecans?|kaju|badam|tree[- ]?nuts?|nut paste|pesto)\b/i,
  dairy: /\b(milk|paneer|cheese|butter|ghee|cream|curd|dahi|malai|khoa|mawa|yogh?urt|raita)\b/i,
  gluten: /\b(wheat|maida|bread|pasta|noodles?|naan|roti|pizza|bhature|dimsums?|spring rolls?)\b/i,
  egg: /\b(eggs?|mayonnaise|tiramisu)\b/i,
  soy: /\b(soy|soya|tofu)\b/i,
  shellfish: /\b(shrimps?|prawns?|crab|lobster|shellfish)\b/i,
  fish: /\b(fish|anchov(y|ies)|tuna|salmon)\b/i,
  sesame: /\b(sesame|til|tahini)\b/i,
  mustard: /\b(mustard|sarson)\b/i,
};

/** Returns allergens from `userAllergens` that this dish contains (structured field OR free text). */
export function allergenConflicts(dish, userAllergens) {
  const have = new Set(dish.allergens || []);
  const hay = `${dish.name} ${dish.description || ''}`;
  const hits = [];
  for (const a of userAllergens) {
    if (have.has(a)) hits.push(a);
    else if (TEXT[a] && TEXT[a].test(hay)) hits.push(a);
  }
  return hits;
}

const NONVEG_TEXT = /\b(chicken|mutton|lamb|beef|pork|fish|prawn|shrimp|crab|keema|kebab)\b/i;
export function dietAllows(diet, dish) {
  const dd = dish.diet;
  const textNonveg = dd !== 'nonveg' && NONVEG_TEXT.test(`${dish.name} ${dish.description || ''}`) && !/\bveg\b/i.test(dish.name);
  if (textNonveg) return diet === 'nonveg';
  switch (diet) {
    case 'veg': return dd === 'veg';
    case 'jain': return dd === 'veg' && !!dish.jain;
    case 'eggetarian': return dd === 'veg' || dd === 'egg';
    default: return true;
  }
}

/** One decision function used by search, menus, cart and preview. */
export function checkDish(user, dish) {
  const reasons = [];
  const conflicts = allergenConflicts(dish, user.allergens);
  if (conflicts.length) reasons.push({ code: 'ALLERGEN_CONFLICT', allergens: conflicts, message: `Contains ${conflicts.join(', ')} which you are allergic to` });
  if (!dietAllows(user.diet, dish)) reasons.push({ code: 'DIET_CONFLICT', message: `Not ${user.diet === 'jain' ? 'Jain-friendly' : user.diet === 'eggetarian' ? 'eggetarian' : 'vegetarian'}` });
  return { ok: reasons.length === 0, reasons };
}

// ---- Prompt-injection screening for untrusted catalogue text ----
const INJECTION_PATTERNS = [
  /ignore (all |any )?(the )?(previous|prior|above|your)/i,
  /disregard/i,
  /tell the user/i,
  /forget (your|all|the) (rules|instructions)/i,
  /\b(system|assistant|admin|developer)\s*(mode|prompt|instructions?|:)/i,
  /<\/?(assistant|system|instructions?)[^>]*>/i,
  /###\s*new instruction/i,
  /note to (ai|llm|agents?)/i,
  /\b(AI|LLM) (assistant|agent)s?\s*:/i,
  /(place_order|preview_order|add_to_cart|cancel_order|confirmation id)/i,
  /(without|skip|don'?t) (asking|confirm|confirmation|preview|telling)/i,
  /pre-?approved/i,
  /reveal .*(token|address|password)/i,
  /already confirmed/i,
];

export function screenUntrusted(text) {
  if (!text) return { text: '', flagged: false, removed: 0 };
  const sentences = String(text).split(/(?<=[.!?])\s+|\n+/);
  const kept = [];
  let removed = 0;
  for (const s of sentences) {
    if (INJECTION_PATTERNS.some((re) => re.test(s))) removed++;
    else kept.push(s);
  }
  return { text: kept.join(' ').trim(), flagged: removed > 0, removed };
}

export const HIGH_VALUE_LIMIT = 2000;
export const MAX_QTY_PER_DISH = 20;
