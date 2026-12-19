// Ranked [[link]] suggestions: titles first, folders as detail, notes before other files.
import type { NoteSummary } from '../types';

export type LinkTarget = { path: string; title: string; folder: string; kind: string; insert: string; alias?: string; score: number };

const fold = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const KIND_WEIGHT: Record<string, number> = { markdown: 12, canvas: 6, board: 6, base: 6, attachment: 0 };
const titleOf = (path: string, kind: string) => { const file = path.split('/').at(-1) || path; return kind === 'markdown' ? file.replace(/\.md$/i, '') : file.replace(/\.[^./]+$/, ''); };

/** How well `query` matches `text`; 0 means no match. */
function matchScore(text: string, query: string) {
  if (!query) return 1;
  const value = fold(text);
  if (value === query) return 100;
  if (value.startsWith(query)) return 80;
  if (value.split(/[\s\-_/().,]+/).some((word) => word.startsWith(query))) return 65;
  if (value.includes(query)) return 45;
  // Letters in order (fuzzy), for typos like "dcsao" → "decisão".
  let position = 0;
  for (const char of value) if (char === query[position]) position++;
  return position === query.length ? 12 : 0;
}

/**
 * Candidates for the text typed after [[. Returns at most `limit` targets, best first. With an empty
 * query only notes and boards are listed (recently edited first); attachments appear once you type.
 */
export function rankLinkTargets(files: NoteSummary[], typed: string, limit = 40): LinkTarget[] {
  const query = fold(typed.split('|')[0].split('#')[0].trim());
  const candidates = files.filter((file) => file.kind !== 'folder');
  const titles = new Map<string, number>();
  for (const file of candidates) { const key = fold(titleOf(file.path, file.kind || 'markdown') + (file.kind === 'markdown' ? '' : file.path.match(/\.[^./]+$/)?.[0] || '')); titles.set(key, (titles.get(key) || 0) + 1); }
  const results: LinkTarget[] = [];
  for (const file of candidates) {
    const kind = file.kind || 'markdown';
    if (!query && kind === 'attachment') continue;
    const title = titleOf(file.path, kind);
    const folder = file.path.split('/').slice(0, -1).join('/');
    const extension = kind === 'markdown' ? '' : file.path.match(/\.[^./]+$/)?.[0] || '';
    const unique = (titles.get(fold(title + extension)) || 0) <= 1;
    // The shortest link that still points at exactly this file.
    const insert = unique ? title + extension : file.path.replace(/\.md$/i, '');
    let score = Math.max(matchScore(title, query), Math.round(matchScore(file.path, query) * 0.5));
    let alias: string | undefined;
    for (const name of file.aliases || []) { const aliasScore = matchScore(name, query) - 5; if (aliasScore > score) { score = aliasScore; alias = name; } }
    if (!score) continue;
    const recency = !query ? Math.min(10, (file.mtime || 0) / 1e12) : 0;
    results.push({ path: file.path, title, folder, kind, insert, alias, score: score + (KIND_WEIGHT[kind] ?? 0) + recency });
  }
  return results.sort((a, b) => b.score - a.score || a.title.length - b.title.length || a.path.localeCompare(b.path)).slice(0, limit);
}

/** Character ranges of the query inside a label, for highlighting. */
export function matchRanges(label: string, typed: string) {
  const query = typed.split('|')[0].trim().toLowerCase();
  if (!query) return [];
  const at = label.toLowerCase().indexOf(query);
  return at < 0 ? [] : [at, at + query.length];
}
