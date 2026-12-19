import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BellOff, Link2, TextCursorInput, X } from 'lucide-react';
import { t } from '../i18n';
import { hue, readTheme } from '../graph/palette';
import type { NoteSummary } from '../types';
import type { Draft } from '../useDocuments';
import { resolveTargets } from '../knowledge';
import { applyLink, cacheSuggestions, cachedSuggestions, insertAtCursor, liveMentions, makeMentionChange, makeRelatedChange, replayActions, sendAction, suggestionsApi, undoLink, type MentionSuggestion, type SimilarSuggestion, type SuggestionSettings, type Suggestions } from '../suggestions';

export type ToastMessage = { message: string; action?: { label: string; run: () => void | Promise<void> } };
type Docs = { ref: { current: Record<string, Draft> }; load: (path: string) => Promise<Draft>; edit: (path: string, content: string) => void; save?: (path: string) => Promise<boolean> };
type Group = 'bridges' | 'mentions' | 'nearby';
type Item = { group: Group; id: string; target: string; title: string; mention?: MentionSuggestion; similar?: SimilarSuggestion };

const MAX_VISIBLE = 6;
const INTRO_KEY = 'notesprig.suggestions.intro';
const titleOf = (path: string) => path.split('/').at(-1)!.replace(/\.md$/i, '');

export function SuggestedLinks({ path, notes, content, dirty, online, settings, relatedHeading, docs, editorOpen, onOpen, onToast, onCount }: {
    path: string; notes: NoteSummary[]; content: string; dirty: boolean; online: boolean; settings: SuggestionSettings; relatedHeading: string; docs: Docs; editorOpen: boolean;
    onOpen: (path: string) => void; onToast: (toast: ToastMessage) => void; onCount?: (count: number) => void;
}) {
    const [data, setData] = useState<Suggestions | null>(null);
    const [error, setError] = useState('');
    const [staleAt, setStaleAt] = useState<number | null>(null);
    const [typed, setTyped] = useState(content);
    const [removed, setRemoved] = useState<Set<string>>(new Set());
    const [announcement, setAnnouncement] = useState('');
    const [intro, setIntro] = useState(() => { try { return !localStorage.getItem(INTRO_KEY); } catch { return false; } });
    const [choice, setChoice] = useState<Record<string, string>>({});
    const section = useRef<HTMLElement>(null);
    const focusAfter = useRef<number | null>(null);
    const shown = useRef(new Set<string>());
    const lastHash = useRef('');

    const load = useCallback(async (signal?: AbortSignal) => {
        try {
            const value = await suggestionsApi.get(path, signal);
            setData(value); setError(''); setStaleAt(null); setRemoved(new Set()); lastHash.current = value.contentHash;
            void cacheSuggestions(path, value).catch(() => {});
        } catch (reason) {
            if ((reason as Error).name === 'AbortError') return;
            const cached = await cachedSuggestions(path).catch(() => undefined);
            if (cached) { setData(cached.value); setStaleAt(cached.at); setError(''); }
            else setError((reason as Error).message);
        }
    }, [path]);

    // Load on open; refresh after each save (the note is clean again) and while the index is building.
    useEffect(() => { setData(null); setError(''); shown.current.clear(); const controller = new AbortController(); void load(controller.signal); return () => controller.abort(); }, [load]);
    useEffect(() => { if (!dirty && online && data && content && lastHash.current) { const timer = setTimeout(() => void load(), 600); return () => clearTimeout(timer); } }, [dirty]); // eslint-disable-line react-hooks/exhaustive-deps
    useEffect(() => { if (data?.index.state !== 'building' && data?.index.state !== 'starting') return; const timer = setTimeout(() => void load(), 2500); return () => clearTimeout(timer); }, [data, load]);
    useEffect(() => { if (online) void replayActions().catch(() => {}); }, [online]);
    // Mentions follow the text on screen, 2 s after typing stops.
    useEffect(() => { const timer = setTimeout(() => setTyped(content), 2000); return () => clearTimeout(timer); }, [content]);
    useEffect(() => { setTyped(content); }, [path]); // eslint-disable-line react-hooks/exhaustive-deps

    const mentions = useMemo(() => {
        if (!settings.mentions) return [];
        if (data && !dirty && online && !staleAt) return data.mentions;
        return liveMentions(notes, path, typed, data?.excluded || [], settings.plurals, data?.hidden);
    }, [data, dirty, online, staleAt, notes, path, typed, settings.mentions, settings.plurals]);

    // Links already in the text on screen (typed or saved) are never suggested again.
    const linkedNow = useMemo(() => {
        const linked = new Set<string>();
        for (const match of content.matchAll(/\[\[([^\]|#^\n]+)/g)) for (const target of resolveTargets(match[1].trim(), path, notes)) linked.add(target.path);
        for (const match of content.matchAll(/\]\(<?([^)>\n]+?\.md)>?\)/gi)) { let raw = match[1]; try { raw = decodeURIComponent(raw); } catch { /* Literal. */ } for (const target of resolveTargets(raw, path, notes, 'markdown')) linked.add(target.path); }
        return linked;
    }, [content, path, notes]);
    const items = useMemo(() => {
        const list: Item[] = [];
        for (const entry of data?.bridges || []) list.push({ group: 'bridges', id: `b:${entry.path}`, target: entry.path, title: entry.title, similar: entry });
        for (const entry of mentions) list.push({ group: 'mentions', id: `m:${entry.key}`, target: entry.targets[0], title: entry.text, mention: entry });
        for (const entry of data?.nearby || []) list.push({ group: 'nearby', id: `n:${entry.path}`, target: entry.path, title: entry.title, similar: entry });
        const linkedTitles = new Set([...linkedNow].map((target) => titleOf(target).toLocaleLowerCase()));
        return list.filter((item) => !removed.has(item.id) && !(item.mention ? item.mention.targets.some((target) => linkedNow.has(target) || linkedTitles.has(titleOf(target).toLocaleLowerCase())) : linkedNow.has(item.target) || linkedTitles.has(titleOf(item.target).toLocaleLowerCase())));
    }, [data, mentions, removed, linkedNow]);
    const primary = items.filter((item) => item.group !== 'nearby').slice(0, MAX_VISIBLE);
    const nearby = items.filter((item) => item.group === 'nearby').slice(0, 3);
    const visibleCount = primary.length + nearby.length;
    useEffect(() => { onCount?.(visibleCount); }, [visibleCount, onCount]);

    // Count each suggestion once as shown (local statistics only).
    useEffect(() => {
        for (const item of primary) {
            const key = `${item.group}\n${item.target}`;
            if (shown.current.has(key) || !online) continue;
            shown.current.add(key);
            void suggestionsApi.event({ type: 'shown', group: item.group, source: path, target: item.target }).catch(() => {});
        }
    }, [primary, path, online]);

    // Keep keyboard focus in the list after an item disappears.
    useEffect(() => {
        if (focusAfter.current === null || !section.current) return;
        // Only visible buttons can take focus; items inside a collapsed group are skipped.
        const buttons = [...section.current.querySelectorAll<HTMLButtonElement>('[data-suggestion-link]')].filter((button) => button.getClientRects().length > 0);
        (buttons[Math.min(focusAfter.current, buttons.length - 1)] || section.current.querySelector<HTMLElement>('h3'))?.focus();
        focusAfter.current = null;
    }, [items]);

    const hide = (item: Item, index: number) => { focusAfter.current = index; setRemoved((current) => new Set(current).add(item.id)); };
    const restore = (item: Item) => setRemoved((current) => { const next = new Set(current); next.delete(item.id); return next; });

    async function link(item: Item, index: number, atCursor = false) {
        const target = item.mention ? (choice[item.id] || item.target) : item.target;
        const ambiguous = item.mention ? item.mention.targets.length > 1 : Boolean(item.similar?.ambiguous);
        if (atCursor) {
            if (!await insertAtCursor(path, target, ambiguous)) return onToast({ message: t("Place the cursor in the note first.") });
        } else {
            const result = await applyLink(docs, path, item.mention ? makeMentionChange(item.mention, target) : makeRelatedChange(target, relatedHeading, ambiguous));
            if (result === 'stale') { onToast({ message: t("This suggestion is out of date.") }); void load(); return; }
            if (result === 'blocked') { onToast({ message: t("Resolve the conflict before linking.") }); return; }
            if (result === 'unsaved') { onToast({ message: t("The link was added, but the note could not be saved yet.") }); return; }
            onToast({ message: t("Linked to {v0}", { v0: titleOf(target) }), action: { label: t("Undo"), run: async () => { if (await undoLink(docs, result)) restore(item); else onToast({ message: t("Can't undo: the note changed since.") }); } } });
        }
        hide(item, index);
        setAnnouncement(t("Linked to {v0}", { v0: titleOf(target) }));
        void suggestionsApi.event({ type: 'linked', group: item.group, source: path, target }).catch(() => {});
    }
    async function dismiss(item: Item, index: number) {
        const body = { source: path, target: item.target, kind: item.group === 'mentions' ? 'mention' : 'similar' };
        hide(item, index);
        setAnnouncement(t("Dismissed {v0}", { v0: item.title }));
        try { await sendAction({ route: 'dismiss', method: 'POST', body }); }
        catch (reason) { restore(item); return onToast({ message: (reason as Error).message }); }
        onToast({ message: t("Dismissed {v0}", { v0: item.title }), action: { label: t("Undo"), run: async () => { await sendAction({ route: 'dismiss', method: 'DELETE', body }); restore(item); } } });
    }
    async function mute(item: Item, index: number) {
        const ids = items.filter((other) => other.target === item.target).map((other) => other.id);
        focusAfter.current = index; setRemoved((current) => new Set([...current, ...ids]));
        try { await sendAction({ route: 'mute', method: 'POST', body: { target: item.target } }); }
        catch (reason) { setRemoved((current) => { const next = new Set(current); ids.forEach((id) => next.delete(id)); return next; }); return onToast({ message: (reason as Error).message }); }
        onToast({ message: t("{v0} will not be suggested again.", { v0: titleOf(item.target) }), action: { label: t("Undo"), run: async () => { await sendAction({ route: 'mute', method: 'DELETE', body: { target: item.target } }); setRemoved((current) => { const next = new Set(current); ids.forEach((id) => next.delete(id)); return next; }); } } });
    }

    const theme = readTheme();
    const renderItem = (item: Item, index: number) => {
        const target = item.mention ? (choice[item.id] || item.target) : item.target;
        const passage = item.mention ? item.mention.passage : item.similar?.passage;
        const name = item.mention ? titleOf(target) : item.title;
        return <li key={item.id} className="suggestion-item" data-group={item.group}>
            <button className="suggestion-open" onClick={() => onOpen(target)} title={target}>
                {item.similar && <i className="suggestion-dot" style={{ background: item.similar.region >= 0 ? hue(item.similar.region, theme) : 'var(--subtle)' }} aria-hidden="true"/>}
                <span className="suggestion-title">{item.mention ? <>“{item.mention.text}”<small>{item.mention.count > 1 ? t("Mentioned {v0} times", { v0: item.mention.count }) : t("Mentioned once")}</small></> : <>{item.title}<small>{item.similar?.folder || t("Vault root")}</small></>}</span>
            </button>
            {passage && <p className="suggestion-passage">{passage}</p>}
            {item.mention && item.mention.targets.length > 1 && <label className="suggestion-choice">{t("Choose which note to link")}<select value={target} onChange={(event) => setChoice((current) => ({ ...current, [item.id]: event.target.value }))}>{item.mention.targets.map((option) => <option key={option} value={option}>{option.replace(/\.md$/i, '')}</option>)}</select></label>}
            <div className="suggestion-actions">
                <button data-suggestion-link className="suggestion-link" onClick={() => void link(item, index)} aria-label={t("Link to {v0}", { v0: name })}><Link2 size={13}/>{t("Link")}</button>
                {item.similar && editorOpen && <button className="mini-icon" onClick={() => void link(item, index, true)} aria-label={t("Insert link to {v0} at cursor", { v0: name })} title={t("Insert at cursor")}><TextCursorInput size={14}/></button>}
                {item.similar && <button className="mini-icon" onClick={() => void mute(item, index)} aria-label={t("Never suggest {v0}", { v0: name })} title={t("Never suggest this note")}><BellOff size={14}/></button>}
                <button className="mini-icon" onClick={() => void dismiss(item, index)} aria-label={t("Dismiss {v0}", { v0: item.title })} title={t("Dismiss")}><X size={14}/></button>
            </div>
        </li>;
    };
    const group = (name: Group, list: Item[], offset: number) => {
        if (!list.length) return null;
        const heading = name === 'bridges' ? t("Bridges") : name === 'mentions' ? t("Unlinked mentions") : t("Nearby");
        const body = <ul className="suggestion-list">{list.map((item, index) => renderItem(item, offset + index))}</ul>;
        if (name === 'nearby') return <details className="suggestion-group"><summary>{heading} <span className="count-badge">{list.length}</span></summary>{body}</details>;
        return <div className="suggestion-group"><h4>{heading}{name === 'bridges' && <small>{t("Notes from another region of your graph")}</small>}</h4>{body}</div>;
    };
    const bridges = primary.filter((item) => item.group === 'bridges'), mentionItems = primary.filter((item) => item.group === 'mentions');
    const state = data?.index.state;
    const similarOff = !settings.similar || data?.index.ceiling === 'mentions';
    const duplicates = (data?.duplicates || []).filter((entry) => !removed.has(`d:${entry.path}`));

    return <section ref={section} className="detail-section suggested-links" aria-label={t("Suggested links")} data-suggestion-count={visibleCount}>
        <h3 tabIndex={-1}>{t("Suggested links") + " "}<span className="count-badge">{visibleCount}</span></h3>
        <div className="sr-only" aria-live="polite">{announcement}</div>
        {intro && <div className="suggestion-intro"><p>{t("Local suggestions from your own notes. Nothing changes until you click Link.")}</p><button className="text-action" onClick={() => { setIntro(false); try { localStorage.setItem(INTRO_KEY, '1'); } catch { /* Shown again next time. */ } }}>{t("Got it")}</button></div>}
        {(state === 'building' || state === 'starting') && <p className="detail-empty" role="status">{t("Finding related notes… {v0}/{v1}", { v0: data?.index.done || 0, v1: data?.index.total || 0 })}</p>}
        {error && !data && <p className="form-error">{online ? t("Could not load suggestions.") : t("Similar notes are available when connected.")} {online && <button className="text-action" onClick={() => void load()}>{t("Retry")}</button>}</p>}
        {staleAt && <p className="detail-empty">{t("Saved suggestions from {v0}. They may be out of date.", { v0: new Date(staleAt).toLocaleString() })}</p>}
        {group('bridges', bridges, 0)}
        {group('mentions', mentionItems, bridges.length)}
        {group('nearby', nearby, primary.length)}
        {dirty && !similarOff && online && <p className="suggestion-note">{t("Similar notes update when the note is saved.")}</p>}
        {!online && !staleAt && <p className="suggestion-note">{t("Similar notes are available when connected.")}</p>}
        {similarOff && data && <p className="suggestion-note">{t("Similar notes are turned off. Unlinked mentions are still shown.")}</p>}
        {duplicates.slice(0, 2).map((entry) => <p key={entry.path} className="suggestion-note">{t("Possible duplicate:")} <button className="text-action" onClick={() => onOpen(entry.path)}>{titleOf(entry.path)}</button></p>)}
        {data && state === 'ready' && !visibleCount && !error && <p className="detail-empty">{t("No suggestions for this note.")}</p>}
    </section>;
}
