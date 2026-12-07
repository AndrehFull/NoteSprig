// Unlinked mentions: find other notes' titles and aliases written as plain text. Shared by server and browser.
import { fold, maskContent, sentenceAround } from './text.mjs';

const GENERIC = new Set([
  // Portuguese
  'teste', 'testes', 'nota', 'notas', 'ideia', 'ideias', 'inicio', 'início', 'index', 'indice', 'índice', 'inbox', 'entrada', 'diario', 'diário', 'tarefa', 'tarefas', 'projeto', 'projetos', 'pergunta', 'perguntas', 'resumo', 'resumos', 'rascunho', 'rascunhos', 'referencia', 'referências', 'referencias', 'anotacoes', 'anotações', 'feedback', 'reuniao', 'reunião', 'reunioes', 'reuniões', 'pessoal', 'trabalho', 'estudos', 'geral', 'outros', 'leitura', 'leituras', 'livros', 'links', 'lista', 'listas', 'sem titulo', 'sem título', 'novo', 'nova', 'hoje', 'ontem', 'amanha', 'amanhã',
  // English
  'test', 'tests', 'note', 'notes', 'idea', 'ideas', 'home', 'readme', 'todo', 'todos', 'task', 'tasks', 'project', 'projects', 'question', 'questions', 'summary', 'draft', 'drafts', 'reference', 'references', 'meeting', 'meetings', 'personal', 'work', 'misc', 'other', 'reading', 'books', 'list', 'untitled', 'new', 'today', 'yesterday', 'tomorrow', 'introduction', 'overview', 'start',
].map((value) => fold(value)));

const isWord = (char) => char !== undefined && /[\p{L}\p{N}_]/u.test(char);

/** Lowercase while keeping every UTF-16 unit in place, so offsets in the result match the original. */
export function lowerAligned(text) {
  let output = '';
  for (const char of text) { const lower = char.toLowerCase(); output += lower.length === char.length ? lower : char; }
  return output;
}

export function titleOf(path) { return path.split('/').at(-1).replace(/\.(md|canvas|base|board)$/i, ''); }

function inflect(word, plural) {
  const rules = plural
    ? [[/ão$/, 'ões'], [/al$/, 'ais'], [/el$/, 'eis'], [/ol$/, 'óis'], [/ul$/, 'uis'], [/il$/, 'is'], [/m$/, 'ns'], [/(r|z|s)$/, '$1es'], [/([aeiouáéíóúâêôãõ])$/, '$1s'], [/y$/, 'ies'], [/(x|ch|sh)$/, '$1es']]
    : [[/ões$/, 'ão'], [/ães$/, 'ão'], [/ãos$/, 'ão'], [/ais$/, 'al'], [/eis$/, 'el'], [/óis$/, 'ol'], [/uis$/, 'ul'], [/ns$/, 'm'], [/ies$/, 'y'], [/(r|z)es$/, '$1'], [/([aeiouáéíóúâêôãõ])s$/, '$1']];
  for (const [pattern, replacement] of rules) if (pattern.test(word)) return word.replace(pattern, replacement);
  return word;
}
/** Singular and plural forms of every word in a phrase ("gatilho mental" ↔ "gatilhos mentais"). */
export function numberVariants(phrase) {
  const words = phrase.split(' ');
  const variants = new Set([words.map((word) => inflect(word, true)).join(' '), words.map((word) => inflect(word, false)).join(' ')]);
  variants.delete(phrase);
  return [...variants].filter((value) => value.length >= 2);
}

export function isGenericTitle(key) {
  const folded = fold(key);
  return GENERIC.has(folded) || /^[\d\s._-]+$/.test(folded) || /^\d{4}-\d{2}(-\d{2})?$/.test(folded) || folded.length < 2;
}

/**
 * Build a matcher over note titles and aliases.
 * notes: [{ path, aliases? }]; options.excluded: lowercase keys to skip (for example titles found in more than 15 % of notes).
 */
export function buildMatcher(notes, { plurals = false, excluded = [] } = {}) {
  const skip = new Set(excluded.map((key) => key.toLowerCase()));
  const targets = new Map(); // lowercase key -> Set<path>
  // Upper-case titles (acronyms such as CQRS, or a file named PROMPT) only match the same case,
  // so the common word "prompt" does not suggest a note called PROMPT.
  const caseSensitive = new Map(); // key -> Set of exact spellings, or null when any case is allowed
  const add = (key, path, name) => {
    if (!targets.has(key)) targets.set(key, new Set()); targets.get(key).add(path);
    const upper = /\p{Lu}/u.test(name) && !/\p{Ll}/u.test(name);
    if (!upper) caseSensitive.set(key, null);
    else if (caseSensitive.get(key) !== null) { if (!caseSensitive.has(key)) caseSensitive.set(key, new Set()); caseSensitive.get(key).add(name); }
  };
  for (const note of notes) {
    if (!/\.md$/i.test(note.path)) continue;
    for (const name of [titleOf(note.path), ...(note.aliases || [])]) {
      const key = lowerAligned(name.normalize('NFC').trim().replace(/\s+/g, ' '));
      if (!key || skip.has(key) || isGenericTitle(key)) continue;
      add(key, note.path, name.normalize('NFC').trim().replace(/\s+/g, ' '));
    }
  }
  const root = { next: new Map(), key: null, variantOf: null };
  const insert = (text, key) => {
    let node = root;
    for (let position = 0; position < text.length; position++) { const char = text[position]; if (!node.next.has(char)) node.next.set(char, { next: new Map(), key: null, variantOf: null }); node = node.next.get(char); }
    if (!node.key || text === key) { node.key = key; node.variantOf = text === key ? null : key; }
  };
  for (const key of targets.keys()) {
    insert(key, key);
    if (plurals) for (const variant of numberVariants(key)) if (!targets.has(variant)) insert(variant, key);
  }
  return {
    size: targets.size,
    targetsOf: (key) => [...(targets.get(key) || [])],
    /**
     * Find unlinked mentions in content. Returns one entry per target key with the first occurrence,
     * the number of occurrences and the surrounding sentence. options.source is skipped as a target;
     * options.linked is a Set of paths the note already links to.
     */
    find(content, { source, linked = new Set(), budgetMs = 50 } = {}) {
      const text = content.normalize('NFC');
      const masked = lowerAligned(maskContent(text));
      const started = Date.now();
      const found = new Map();
      for (let index = 0; index < masked.length; index++) {
        if ((index & 1023) === 0 && Date.now() - started > budgetMs) break;
        if (isWord(masked[index - 1]) || !root.next.has(masked[index])) continue;
        let node = root, best = null, cursor = index;
        while (cursor < masked.length && node.next.has(masked[cursor])) {
          node = node.next.get(masked[cursor]); cursor++;
          if (node.key && !isWord(masked[cursor])) best = { key: node.key, end: cursor };
        }
        if (!best) continue;
        const spellings = caseSensitive.get(best.key);
        if (spellings && !spellings.has(text.slice(index, best.end))) { index = best.end - 1; continue; }
        const paths = [...targets.get(best.key)].filter((path) => path !== source);
        if (paths.length && !paths.some((path) => linked.has(path))) {
          const entry = found.get(best.key);
          if (entry) entry.count++;
          else found.set(best.key, { key: best.key, targets: paths, offset: index, length: best.end - index, text: text.slice(index, best.end), count: 1, passage: sentenceAround(text, index, best.end - index) });
        }
        index = best.end - 1;
      }
      return [...found.values()];
    },
  };
}

/** Lowercase keys whose title appears in more than `share` of notes; computed over the whole vault. */
export function frequentKeys(matcher, contents, share = 0.15) {
  if (contents.length < 20) return [];
  const counts = new Map();
  for (const content of contents) for (const mention of matcher.find(content, { budgetMs: 20 })) counts.set(mention.key, (counts.get(mention.key) || 0) + 1);
  return [...counts].filter(([, count]) => count / contents.length > share).map(([key]) => key);
}
