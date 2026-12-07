// Text preparation shared by the server index and the browser. Pure functions, no dependencies.

export const DEFAULT_RELATED_HEADINGS = ['related', 'related notes', 'see also', 'relacionadas', 'relacionados', 'notas relacionadas', 'veja também', 'ver também'];

const STOPWORDS = {
  'pt-BR': 'a à ao aos aquela aquelas aquele aqueles aquilo as às até com como da das de dela delas dele deles depois do dos e é ela elas ele eles em entre era eram essa essas esse esses esta está estão estas este estes eu foi foram há isso isto já la lhe lhes mais mas me mesmo meu meus minha minhas muito muitos na não nas nem no nos nós nossa nossas nosso nossos num numa o os ou para pela pelas pelo pelos por qual quando que quem se sem ser será seu seus só sua suas também te tem têm ter teu tua um uma umas uns você vocês vai vão ser são sobre pode podem fazer feito cada onde porque pois então ainda assim aqui ali bem tudo todo toda todos todas outro outra outros outras',
  en: 'a about after all also an and any are as at be been but by can could did do does each for from had has have he her his how i if in into is it its just like more most my no not of on one only or other our out over she so some such than that the their them then there these they this those to too up us was we were what when where which while who why will with would you your',
};
const stopwordSets = Object.fromEntries(Object.entries(STOPWORDS).map(([key, value]) => [key, new Set(value.split(' ').map(fold))]));
export function stopwordsFor(language) {
  const primary = stopwordSets[language] || stopwordSets[language?.startsWith('pt') ? 'pt-BR' : 'en'];
  // Notes mix Portuguese and English technical terms, so both lists always apply.
  return new Set([...primary, ...stopwordSets.en, ...stopwordSets['pt-BR']]);
}

/** Lowercase and remove diacritics. Used for matching only; displayed text keeps its accents. */
export function fold(value) { return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase(); }

const FRONTMATTER = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;
export function frontmatterLength(content) { const match = content.match(FRONTMATTER); return match ? match[0].length : 0; }

/**
 * Ranges (half-open [from, to)) that must never be scanned for mentions or treated as prose:
 * frontmatter, fenced and inline code, existing links, embeds, URLs, HTML tags and comments.
 */
export function maskedRanges(content) {
  const ranges = [];
  const front = frontmatterLength(content);
  if (front) ranges.push([0, front]);
  const patterns = [
    /^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[^\n]*$/gm,
    /`+[^`\n]*`+/g,
    /!?\[\[[^\]\n]*\]\]/g,
    /!?\[[^\]\n]*\]\([^)\n]*\)/g,
    /^\s*\[[^\]\n]+\]:\s*\S+.*$/gm,
    /\bhttps?:\/\/[^\s)>\]]+/g,
    /<!--[\s\S]*?-->/g,
    /<[^>\n]+>/g,
  ];
  for (const pattern of patterns) for (const match of content.matchAll(pattern)) if (match.index >= front) ranges.push([match.index, match.index + match[0].length]);
  ranges.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const range of ranges) {
    const last = merged.at(-1);
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([...range]);
  }
  return merged;
}

/** Same length as the input, with masked ranges replaced by spaces so offsets still line up. */
export function maskContent(content, ranges = maskedRanges(content)) {
  let output = '', cursor = 0;
  for (const [from, to] of ranges) { output += content.slice(cursor, from) + ' '.repeat(to - from); cursor = to; }
  return output + content.slice(cursor);
}

function isRelatedHeading(text, headings) { const key = fold(text.trim().replace(/[:#]+$/, '').trim()); return headings.some((heading) => fold(heading.replace(/^#+\s*/, '')) === key); }

/** Remove sections under a Related-style heading, up to the next heading of the same or higher level. */
export function stripRelatedSections(content, headings = DEFAULT_RELATED_HEADINGS) {
  const lines = content.split('\n');
  const kept = [];
  let skipping = 0;
  for (const line of lines) {
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      if (skipping && heading[1].length <= skipping) skipping = 0;
      if (!skipping && isRelatedHeading(heading[2], headings)) { skipping = heading[1].length; continue; }
    }
    if (!skipping) kept.push(line);
  }
  return kept.join('\n');
}

/**
 * Leak-free text for similarity: no frontmatter, code, URLs, embeds or Related sections, and link
 * targets removed (aliases kept as words), so an existing or accepted link never feeds the ranking.
 */
export function prepareText(content, { relatedHeadings = DEFAULT_RELATED_HEADINGS } = {}) {
  let text = content.normalize('NFC').slice(frontmatterLength(content.normalize('NFC')));
  text = stripRelatedSections(text, relatedHeadings);
  return text
    .replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, ' ')
    .replace(/`+[^`\n]*`+/g, ' ')
    .replace(/!\[\[[^\]\n]*\]\]/g, ' ')
    .replace(/\[\[[^\]|\n]*\|([^\]\n]*)\]\]/g, '$1')
    .replace(/\[\[[^\]\n]*\]\]/g, ' ')
    .replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, ' ')
    .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/\bhttps?:\/\/[^\s)>\]]+/g, ' ')
    .replace(/<[^>\n]+>/g, ' ');
}

/** Characters a reader actually sees, used to skip near-empty notes. */
export function visibleLength(content) { return prepareText(content).replace(/[#>*_\-|=\s]+/g, '').length; }

/** Folded word tokens of at least two characters, without stopwords or pure numbers. */
export function tokenize(text, stopwords) {
  const tokens = [];
  for (const match of fold(text).matchAll(/[\p{L}\p{N}]+/gu)) {
    const token = match[0];
    if (token.length < 2 || /^\d+$/.test(token) || stopwords?.has(token)) continue;
    tokens.push(token);
  }
  return tokens;
}

/** FNV-1a hash of each 5-token shingle, sorted and unique, capped for memory. */
export function shingles(tokens, size = 5, cap = 2000) {
  const set = new Set();
  for (let index = 0; index + size <= tokens.length && set.size < cap; index++) {
    let hash = 2166136261;
    for (const char of tokens.slice(index, index + size).join(' ')) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    set.add(hash >>> 0);
  }
  return Uint32Array.from([...set].sort((a, b) => a - b));
}

export function jaccard(a, b) {
  if (!a.length || !b.length) return 0;
  let i = 0, j = 0, shared = 0;
  while (i < a.length && j < b.length) { if (a[i] === b[j]) { shared++; i++; j++; } else if (a[i] < b[j]) i++; else j++; }
  return shared / (a.length + b.length - shared);
}

/** Markdown line markers and emphasis removed, for short display passages. */
export function plainText(value) {
  return value.replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/gm, '').replace(/(\*\*|__|~~|`)/g, '').replace(/(^|\W)[*_](\S[^*_]*)[*_](?=\W|$)/g, '$1$2').replace(/\s+/g, ' ').trim();
}

/** The sentence around an offset, trimmed for display. */
export function sentenceAround(content, offset, length = 0, max = 180) {
  const boundaries = [['\n', 1], ['. ', 2], ['! ', 2], ['? ', 2]].map(([mark, size]) => { const at = content.lastIndexOf(mark, offset - 1); return at < 0 ? 0 : at + size; });
  const start = Math.max(0, ...boundaries);
  const endCandidates = ['\n', '. ', '! ', '? '].map((mark) => content.indexOf(mark, offset + length)).filter((value) => value >= 0);
  const end = endCandidates.length ? Math.min(...endCandidates) + 1 : content.length;
  let text = plainText(content.slice(Math.max(0, start), end));
  if (text.length > max) {
    const local = Math.max(0, offset - Math.max(0, start) - 60);
    text = `${local > 0 ? '…' : ''}${text.slice(local, local + max)}${local + max < text.length ? '…' : ''}`;
  }
  return text;
}
