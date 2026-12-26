// Turns common Hinglish ordering phrases into the English the rule-based planner reads.
const RULES = [
  [/^\s*(haan|haanji|ha ji|theek hai)\s*[.!]*$/i, 'yes'], [/^\s*(nahi|nahin|mat karo)\s*[.!]*$/i, 'no'],
  [/\b(moongphali|mungfali)\b/gi, 'peanuts'], [/\b(doodh|dudh)\b/gi, 'dairy'], [/\b(anda|ande)\b/gi, 'egg'],
  [/(\d+)\s*(rupaye |rupees )?(ke|se) (andar|under|kam)( mein| me)?/gi, 'under $1'],
  [/(\d+)\s*(minute|min)s? (mein|me|ke andar)/gi, 'within $1 minutes'],
  [/\bbina (\w+)/gi, 'no $1'], [/\b(\w+) (mat daalo|mat dalna|nahi chahiye)\b/gi, 'no $1'],
  [/\b(teekha|tikha|chatpata)\b/gi, 'spicy'], [/\b(halka|kam teekha)\b/gi, 'mild'],
  [/\bsasta\b/gi, 'cheap'], [/\bmeetha\b/gi, 'dessert'], [/\bdo plate\b/gi, '2 plates'],
  [/\b(mujhe|chahiye|kuch|khana|mangao|mangwa do|please yaar|yaar)\b/gi, ' '],
];
export const fromHinglish = (text) => RULES.reduce((t, [re, to]) => t.replace(re, to), text).replace(/\s+/g, ' ').trim() || text;
