// Minimal, verifiable edits for the Link action. Shared by server tests and the browser.
import { maskContent, fold } from './text.mjs';
import { lowerAligned, titleOf } from './mentions.mjs';

const UNSAFE_WIKILINK = /[\[\]#^|]/;
const stripExtension = (path) => path.replace(/\.md$/i, '');
const encodePath = (path) => `/${path.split('/').map(encodeURIComponent).join('/')}`;

/**
 * Link markup for a target. `ambiguous` uses the full path so the link resolves to exactly this note.
 * Titles that cannot live inside [[…]] fall back to a root-relative Markdown link.
 */
export function linkMarkup(targetPath, display, { ambiguous = false, inTable = false } = {}) {
  const title = titleOf(targetPath);
  const reference = ambiguous ? stripExtension(targetPath) : title;
  const shown = display ?? title;
  if (UNSAFE_WIKILINK.test(reference) || /\]\]|\|/.test(shown) && !inTable) return `[${shown.replace(/([\[\]])/g, '\\$1')}](${encodePath(targetPath)})`;
  if (!display || shown.normalize('NFC') === reference.normalize('NFC')) return `[[${reference}]]`;
  return `[[${reference}${inTable ? '\\|' : '|'}${shown.replace(/\]\]/g, '] ]')}]]`;
}

function lineAt(content, offset) { const start = content.lastIndexOf('\n', offset - 1) + 1; const end = content.indexOf('\n', offset); return content.slice(start, end < 0 ? content.length : end); }
const inTableLine = (line) => /^\s*\|/.test(line);

/** Every unmasked, word-bounded occurrence of `text` (case-insensitive), as offsets. */
function occurrences(content, text) {
  // Length-preserving lowercase, so offsets found here are valid in the original text.
  const masked = lowerAligned(maskContent(content)), needle = lowerAligned(text), result = [];
  for (let index = masked.indexOf(needle); index >= 0; index = masked.indexOf(needle, index + 1)) {
    const before = masked[index - 1], after = masked[index + needle.length];
    if (!/[\p{L}\p{N}_]/u.test(before ?? ' ') && !/[\p{L}\p{N}_]/u.test(after ?? ' ')) result.push(index);
  }
  return result;
}

/**
 * Convert a mention into a link. The mention carries the offset computed on some version of the text;
 * if the text moved, the nearest identical occurrence is used. Returns null when it no longer exists.
 */
export function mentionChange(content, mention, targetPath, { ambiguous = false } = {}) {
  const exact = content.slice(mention.offset, mention.offset + mention.length) === mention.text && occurrences(content, mention.text).includes(mention.offset);
  let offset = exact ? mention.offset : null;
  if (offset === null) {
    // Mentions are found on NFC text; notes saved in NFD (common on macOS) contain the decomposed form.
    let candidates = occurrences(content, mention.text);
    if (!candidates.length && mention.text.normalize('NFD') !== mention.text) candidates = occurrences(content, mention.text.normalize('NFD'));
    if (!candidates.length) return null;
    offset = candidates.reduce((best, value) => (Math.abs(value - mention.offset) < Math.abs(best - mention.offset) ? value : best));
  }
  const original = content.slice(offset, offset + (content.startsWith(mention.text, offset) ? mention.text.length : mention.text.normalize('NFD').length));
  const insert = linkMarkup(targetPath, original, { ambiguous, inTable: inTableLine(lineAt(content, offset)) });
  return { from: offset, to: offset + original.length, insert, removed: original };
}

/** True when the content already links to the target with any link form. */
export function linksTo(content, targetPath) {
  const title = fold(titleOf(targetPath)), full = fold(stripExtension(targetPath));
  for (const match of content.matchAll(/\[\[([^\]|#^\n]+)/g)) { const value = fold(match[1].trim().replace(/\.md$/i, '')); if (value === title || value === full || value.endsWith(`/${title}`)) return true; }
  for (const match of content.matchAll(/\]\(<?([^)>\n]+)>?\)/g)) { let value = match[1]; try { value = decodeURIComponent(value); } catch { /* Literal. */ } if (fold(value.replace(/^\.?\//, '').replace(/\.md$/i, '')).endsWith(full)) return true; }
  return false;
}

/**
 * Add a link under the Related heading (any level, matched by text). Reuses an existing heading,
 * otherwise creates it at the end. Returns null when the note already links to the target.
 */
export function relatedChange(content, targetPath, { heading = '## Related', ambiguous = false } = {}) {
  if (linksTo(content, targetPath)) return null;
  const level = heading.match(/^#+/)?.[0] || '##', label = heading.replace(/^#+\s*/, '').trim();
  const item = `- ${linkMarkup(targetPath, null, { ambiguous })}`;
  const lines = content.split('\n');
  let offset = 0, found = -1, foundLevel = 0;
  const starts = lines.map((line) => { const start = offset; offset += line.length + 1; return start; });
  lines.forEach((line, index) => { const match = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/); if (found < 0 && match && fold(match[2]) === fold(label)) { found = index; foundLevel = match[1].length; } });
  if (found >= 0) {
    let end = lines.length;
    for (let index = found + 1; index < lines.length; index++) { const match = lines[index].match(/^(#{1,6})\s/); if (match && match[1].length <= foundLevel) { end = index; break; } }
    let last = end - 1;
    while (last > found && !lines[last].trim()) last--;
    const at = last === found ? starts[found] + lines[found].length : starts[last] + lines[last].length;
    const insert = last === found ? `\n\n${item}` : `\n${item}`;
    return { from: at, to: at, insert, removed: '' };
  }
  const trimmed = content.replace(/\s+$/, '');
  const separator = trimmed.length ? '\n\n' : '';
  return { from: trimmed.length, to: content.length, insert: `${separator}${level} ${label}\n\n${item}\n`, removed: content.slice(trimmed.length) };
}

export function applyChange(content, change) { return content.slice(0, change.from) + change.insert + content.slice(change.to); }

/**
 * Reverse a previously applied change by locating its inserted text. It is only undone when the
 * inserted span is still intact (at its position, or as the single occurrence); otherwise null.
 */
export function undoChange(content, change) {
  if (content.slice(change.from, change.from + change.insert.length) === change.insert) return { from: change.from, to: change.from + change.insert.length, insert: change.removed };
  const first = content.indexOf(change.insert);
  if (first >= 0 && content.indexOf(change.insert, first + 1) < 0) return { from: first, to: first + change.insert.length, insert: change.removed };
  return null;
}
