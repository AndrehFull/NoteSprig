import { request } from './api';
import { scopedKey } from './workspace';
import { getLocal, localEntries, removeLocal, setLocal } from './storage';
import { buildMatcher, type Matcher } from '../shared/suggestions/mentions.mjs';
import { applyChange, mentionChange, relatedChange, undoChange, linkMarkup, type Change } from '../shared/suggestions/link-edit.mjs';
import { resolveTargets } from './knowledge';
import type { NoteSummary } from './types';
import type { Draft } from './useDocuments';

export type MentionSuggestion = { key: string; targets: string[]; offset: number; length: number; text: string; count: number; passage: string; ambiguous: boolean };
export type SimilarSuggestion = { path: string; title: string; folder: string; region: number; score: number; passage?: string; ambiguous: boolean; semantic?: boolean };
export type IndexStatus = { state: 'starting' | 'building' | 'ready' | 'off' | 'error'; done: number; total: number; notes: number; generation: number; reason: string; ceiling: 'off' | 'mentions' | 'on'; semantic: SemanticStatus | null };
export type SemanticStatus = { enabled: boolean; state: string; reason: string; model: string; done?: number; total?: number; notes?: number; rssMB?: number; downloadMB?: number; budgetMB?: number; download?: { received: number; total: number } | null };
export type Suggestions = { mentions: MentionSuggestion[]; bridges: SimilarSuggestion[]; nearby: SimilarSuggestion[]; duplicates: { path: string; score: number }[]; excluded: string[]; index: IndexStatus; contentHash: string; hidden?: { mentions: string[]; muted: string[] } };
export type SuggestionStatistics = { groups: Record<'bridges' | 'mentions' | 'nearby', { shown: number; linked: number; dismissed: number; acceptance: number | null }>; newNotes: number; linkedWithinWeek: number | null; medianTimeToFirstLinkHours: number | null; dismissed: number; muted: number };
export type SuggestionSettings = { mentions: boolean; similar: boolean; plurals: boolean; dailyTargets: boolean; semantic: boolean };
export const defaultSuggestionSettings: SuggestionSettings = { mentions: true, similar: true, plurals: false, dailyTargets: false, semantic: false };

const enc = encodeURIComponent;
export const suggestionsApi = {
    get: (path: string, signal?: AbortSignal) => request<Suggestions>(`/api/suggestions?path=${enc(path)}`, { signal }),
    status: () => request<IndexStatus & { statistics: SuggestionStatistics }>('/api/suggestions/status'),
    graph: () => request<{ source: string; target: string; score: number }[]>('/api/suggestions/graph'),
    duplicates: () => request<{ a: string; b: string; score: number; overlap: number }[]>('/api/suggestions/duplicates'),
    rebuild: () => request<IndexStatus>('/api/suggestions/rebuild', { method: 'POST', body: '{}' }),
    reset: () => request<{ ok: true }>('/api/suggestions/reset', { method: 'POST', body: '{}' }),
    event: (body: { type: 'shown' | 'linked'; group: 'bridges' | 'nearby' | 'mentions'; source: string; target: string }) => request<{ ok: true }>('/api/suggestions/event', { method: 'POST', body: JSON.stringify(body) }),
    semantic: (action: 'enable' | 'disable' | 'remove') => request<SemanticStatus>(`/api/suggestions/semantic/${action}`, { method: 'POST', body: '{}' }),
};

type Action = { route: 'dismiss' | 'mute'; method: 'POST' | 'DELETE'; body: Record<string, string> };
const queueKey = (id: string) => scopedKey(`suggestions:${id}`);
/** Dismiss and mute are queued while offline under their own prefix, which pending-work checks ignore. */
export async function sendAction(action: Action) {
    try { await request(`/api/suggestions/${action.route}`, { method: action.method, body: JSON.stringify(action.body) }); }
    catch (error) {
        if ((error as { status?: number }).status || navigator.onLine) throw error;
        await setLocal(queueKey(`${Date.now()}-${Math.random().toString(36).slice(2)}`), { action, queuedAt: Date.now() });
    }
}
export async function replayActions() {
    for (const [key, value] of await localEntries(scopedKey('suggestions:')).catch(() => [] as [string, unknown][])) {
        const { action } = value as { action: Action };
        try { await request(`/api/suggestions/${action.route}`, { method: action.method, body: JSON.stringify(action.body) }); await removeLocal(key); }
        catch (error) { if (!(error as { status?: number }).status) return; await removeLocal(key); }
    }
}

let cachedMatcher: { signature: string; matcher: Matcher } | null = null;
/** Client-side matcher over the note list the app already has, so mentions follow unsaved drafts. */
export function liveMentions(notes: NoteSummary[], source: string, content: string, excluded: string[], plurals: boolean, hidden?: Suggestions['hidden']) {
    const signature = `${notes.length}:${notes.reduce((sum, note) => sum + note.mtime, 0)}:${excluded.join('|')}:${plurals}`;
    if (cachedMatcher?.signature !== signature) cachedMatcher = { signature, matcher: buildMatcher(notes.map((note) => ({ path: note.path, aliases: note.aliases })), { plurals, excluded }) };
    const linked = new Set<string>();
    const current = notes.find((note) => note.path === source);
    for (const link of current?.links || []) for (const target of resolveTargets(link.target, source, notes, link.kind)) linked.add(target.path);
    for (const match of content.matchAll(/\[\[([^\]|#^\n]+)/g)) for (const target of resolveTargets(match[1].trim(), source, notes)) linked.add(target.path);
    const muted = new Set(hidden?.muted || []), dismissed = new Set(hidden?.mentions || []);
    return cachedMatcher.matcher.find(content, { source, linked }).map((mention) => ({ ...mention, targets: mention.targets.filter((target) => !muted.has(target) && !dismissed.has(target)), ambiguous: mention.targets.length > 1 })).filter((mention) => mention.targets.length).slice(0, 10) as MentionSuggestion[];
}

export type AppliedLink = { path: string; change: Change; viaEditor: boolean };
type Docs = { ref: { current: Record<string, Draft> }; load: (path: string) => Promise<Draft>; edit: (path: string, content: string) => void; save?: (path: string) => Promise<boolean> };

/**
 * Apply a link edit. With an open editor the change is an undoable CodeMirror transaction; otherwise the
 * draft is loaded first and edited through the normal save path. Nothing is written when the change
 * can no longer be located (stale suggestion) or the draft is blocked by a conflict.
 */
export async function applyLink(docs: Docs, path: string, make: (content: string) => Change | null): Promise<AppliedLink | 'stale' | 'blocked' | 'unsaved'> {
    const editor = await import('./components/MarkdownEditor');
    const open = editor.getEditorContent(path);
    if (docs.ref.current[path]?.blocked) return 'blocked';
    if (open !== null) {
        const change = make(open);
        if (!change) return 'stale';
        return editor.applyEditorChanges(path, change) ? { path, change, viaEditor: true } : 'stale';
    }
    const draft = docs.ref.current[path] ?? await docs.load(path);
    if (draft.blocked) return 'blocked';
    const change = make(draft.content);
    if (!change) return 'stale';
    docs.edit(path, applyChange(draft.content, change));
    // Notes that are not open in an editor are not autosaved, so save this edit explicitly.
    if (docs.save && !await docs.save(path)) return 'unsaved';
    return { path, change, viaEditor: false };
}
/** Undo only the inserted span, and only while it is still intact. */
export async function undoLink(docs: Docs, applied: AppliedLink) {
    const editor = await import('./components/MarkdownEditor');
    const open = editor.getEditorContent(applied.path);
    const content = open ?? docs.ref.current[applied.path]?.content;
    if (content === undefined) return false;
    const reverse = undoChange(content, applied.change);
    if (!reverse) return false;
    if (open !== null) return editor.applyEditorChanges(applied.path, reverse);
    docs.edit(applied.path, applyChange(content, reverse));
    await docs.save?.(applied.path);
    return true;
}
export const makeMentionChange = (mention: MentionSuggestion, target: string) => (content: string) => mentionChange(content, mention, target, { ambiguous: mention.targets.length > 1 });
export const makeRelatedChange = (target: string, heading: string, ambiguous: boolean) => (content: string) => relatedChange(content, target, { heading, ambiguous });
export async function insertAtCursor(path: string, target: string, ambiguous: boolean) {
    const editor = await import('./components/MarkdownEditor');
    return editor.insertIntoEditor(path, linkMarkup(target, null, { ambiguous }));
}

export async function cachedSuggestions(path: string) { return getLocal<{ value: Suggestions; at: number }>(scopedKey(`suggestion-cache:${path}`)); }
export async function cacheSuggestions(path: string, value: Suggestions) { await setLocal(scopedKey(`suggestion-cache:${path}`), { value, at: Date.now() }); }
