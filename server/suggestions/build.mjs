import { prepareText, tokenize, shingles, stopwordsFor } from '../../shared/suggestions/text.mjs';
import { buildMatcher, frequentKeys } from '../../shared/suggestions/mentions.mjs';
import { LexicalIndex } from './lexical.mjs';

/** Tokens and shingles for one note, from its raw Markdown. */
export function features(content, { language, relatedHeadings, title }) {
  const tokens = tokenize(`${title}\n${prepareText(content, { relatedHeadings })}`, stopwordsFor(language));
  return { tokens, shingles: shingles(tokens) };
}

/** Input: { notes: [{ path, aliases, content }], language, relatedHeadings }. Output is structured-clone friendly. */
export function buildIndexData({ notes, language, relatedHeadings }) {
  const entries = notes.map((note) => ({ path: note.path, ...features(note.content, { language, relatedHeadings, title: note.path.split('/').at(-1).replace(/\.md$/i, '') }) }));
  const index = LexicalIndex.build(entries);
  const excluded = frequentKeys(buildMatcher(notes), notes.map((note) => note.content));
  return { index: index.serialize(), excluded };
}
