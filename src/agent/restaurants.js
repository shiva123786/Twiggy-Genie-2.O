// "How many biryani restaurants are open?" and "names of those restaurants" are database facts,
// so code answers them in both modes instead of leaving them to a model.
export function restaurantQuestion(message, city, session, listOpen) {
  const t = message.toLowerCase();
  if (!/\brest\w*nts?\b/.test(t) || /\d|\bunder\b|\border\b|allerg/.test(t)) return null;
  const counting = /\bhow many\b/.test(t);
  const naming = /\b(names?|list|which|what are)\b/.test(t);
  if (!counting && !naming) return null;

  const all = listOpen(city);
  const TERMS = ['biryani', 'south indian', 'north indian', 'chinese', 'dessert', 'chaat', 'pizza', 'burger', 'dosa', 'momo', 'paneer', 'chicken'];
  let term = TERMS.find((w) => t.includes(w)) || null;
  if (!term && /\b(those|these|them|their)\b/.test(t)) term = session.lastTerm || null;
  session.lastTerm = term;

  // Match the restaurant's cuisine, or any dish on its menu: some biryani sellers are listed under another cuisine.
  const found = term ? all.filter((r) => `${r.cuisine} ${r.dishes}`.toLowerCase().includes(term)) : all;
  const label = `restaurant${found.length === 1 ? '' : 's'}${term ? ` serving or listed as ${term}` : ''}`;
  if (!found.length) return `No open ${label} found in ${city} right now.`;
  const names = found.map((r) => `• **${r.name}** (${r.cuisine}, rated ${r.rating})`).join('\n');
  return `${found.length} open ${label} in ${city} right now:\n${names}`;
}
