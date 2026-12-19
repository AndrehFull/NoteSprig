import { t, getLocale } from '../i18n';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, FileText, Folder, FolderOpen, Image, Table2, LayoutDashboard } from 'lucide-react';
import type { NoteSummary } from '../types';
import { baseName } from '../knowledge';
import { scopedKey } from '../workspace';
/** Folder expansion is remembered per vault; the unscoped key is the pre-vault fallback. */
const foldersKey = () => { try { return scopedKey('ui:folders'); } catch { return 'notesprig.folders'; } };
type TreeEntry = {
    path: string;
    name: string;
    children: Map<string, TreeEntry>;
    note?: NoteSummary;
};
function FileTreeView({ notes, activePath, onOpen, onAction, onMove, onDropFiles }: {
    notes: NoteSummary[];
    activePath?: string;
    onOpen: (path: string) => void;
    onAction?: (action: string, path: string, folder: boolean) => void;
    onMove?: (from: string, to: string) => void;
    onDropFiles?: (files: File[], folder: string) => void;
}) {
    const [dropTarget, setDropTarget] = useState<string | null>(null);
    const expandTimer = useRef<{ path: string; timer: number } | null>(null);
    const [collapsed, setCollapsed] = useState<Set<string>>(() => {
        try {
            return new Set(JSON.parse(localStorage.getItem(foldersKey()) ?? localStorage.getItem('notesprig.folders') ?? '[]'));
        }
        catch {
            return new Set();
        }
    });
    const [menu, setMenu] = useState<{
        x: number;
        y: number;
        entry: TreeEntry;
    } | null>(null);
    const root = useMemo(() => {
        const tree: TreeEntry = { name: '', path: '', children: new Map() };
        for (const note of notes) {
            let parent = tree;
            const segments = note.path.split('/');
            segments.forEach((name, index) => {
                const path = segments.slice(0, index + 1).join('/');
                if (!parent.children.has(name))
                    parent.children.set(name, { name, path, children: new Map() });
                parent = parent.children.get(name)!;
                if (index === segments.length - 1 && note.kind !== 'folder')
                    parent.note = note;
            });
        }
        return tree;
    }, [notes]);
    useEffect(() => {
        if (activePath)
            setCollapsed((current) => new Set([...current].filter((folder) => !activePath.startsWith(`${folder}/`))));
    }, [activePath]);
    useEffect(() => { try { localStorage.setItem(foldersKey(), JSON.stringify([...collapsed])); } catch { /* Storage may be unavailable. */ } }, [collapsed]);
    useEffect(() => {
        const close = (event: Event) => {
            if (!(event.target as HTMLElement).closest('.file-context-menu'))
                setMenu(null);
        };
        const escape = (event: KeyboardEvent) => {
            if (event.key === 'Escape')
                setMenu(null);
        };
        window.addEventListener('pointerdown', close);
        window.addEventListener('keydown', escape);
        return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', escape); };
    }, []);
    function context(event: React.MouseEvent, entry: TreeEntry) { event.preventDefault(); event.stopPropagation(); setMenu({ x: Math.min(event.clientX, window.innerWidth - 210), y: Math.max(10, Math.min(event.clientY, window.innerHeight - 315)), entry }); }
    const parentOf = (path: string) => path.split('/').slice(0, -1).join('/');
    const internal = (event: React.DragEvent) => event.dataTransfer.types.includes('text/x-notesprig-file');
    /** Hovering an item targets its folder (a folder targets itself); collapsed folders open after a pause. */
    function over(event: React.DragEvent, folder: string, collapsedFolder = false) {
        if (!internal(event) && !event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = internal(event) ? 'move' : 'copy';
        if (dropTarget !== folder) setDropTarget(folder);
        if (collapsedFolder && expandTimer.current?.path !== folder) {
            if (expandTimer.current) clearTimeout(expandTimer.current.timer);
            expandTimer.current = { path: folder, timer: window.setTimeout(() => setCollapsed((current) => { const next = new Set(current); next.delete(folder); return next; }), 600) };
        }
    }
    function endDrag() { setDropTarget(null); if (expandTimer.current) { clearTimeout(expandTimer.current.timer); expandTimer.current = null; } }
    function drop(event: React.DragEvent, folder: string) {
        event.preventDefault();
        event.stopPropagation();
        endDrag();
        const from = event.dataTransfer.getData('text/x-notesprig-file');
        if (from) {
            // Never into itself or one of its own subfolders, and nothing to do inside its current folder.
            if (!onMove || folder === from || folder.startsWith(`${from}/`) || parentOf(from) === folder) return;
            onMove(from, `${folder ? `${folder}/` : ''}${from.split('/').at(-1)}`);
            return;
        }
        const files = [...event.dataTransfer.files];
        if (files.length && onDropFiles) onDropFiles(files, folder);
    }
    function entries(parent: TreeEntry, depth: number): React.ReactNode {
        return [...parent.children.values()].sort((a, b) => Number(Boolean(a.note)) - Number(Boolean(b.note)) || a.name.localeCompare(b.name, getLocale(), { numeric: true })).map((entry) => {
            const open = !collapsed.has(entry.path);
            const drag = { draggable: true, onDragStart: (event: React.DragEvent) => { event.dataTransfer.setData('text/x-notesprig-file', entry.path); event.dataTransfer.effectAllowed = 'copyMove'; } };
            if (entry.note)
                return <div role="treeitem" aria-selected={activePath === entry.path} key={entry.path} onDragOver={(event) => over(event, parentOf(entry.path))} onDrop={(event) => drop(event, parentOf(entry.path))}><button {...drag} onDragEnd={endDrag} className={`tree-file ${activePath === entry.path ? 'selected' : ''}`} style={{ paddingLeft: 12 + depth * 15 }} onClick={() => onOpen(entry.path)} onContextMenu={(event) => context(event, entry)} title={entry.path}>{entry.note.kind === 'base' ? <Table2 size={14}/> : (entry.note.kind === 'canvas' || entry.note.kind === 'board') ? <LayoutDashboard size={14}/> : entry.note.kind === 'attachment' ? <Image size={14}/> : <FileText size={14}/>}<span>{baseName(entry.name)}</span></button></div>;
            return <div key={entry.path} role="treeitem" aria-expanded={open} aria-label={entry.name} className={dropTarget === entry.path ? 'drop-target' : undefined} onDragOver={(event) => over(event, entry.path, !open)} onDrop={(event) => drop(event, entry.path)}><button {...drag} onDragEnd={endDrag} className="tree-folder" style={{ paddingLeft: 6 + depth * 15 }} onClick={() => setCollapsed((current) => {
                    const next = new Set(current);
                    if (open)
                        next.add(entry.path);
                    else
                        next.delete(entry.path);
                    return next;
                })} onContextMenu={(event) => context(event, entry)}>{open ? <ChevronDown size={13}/> : <ChevronRight size={13}/>}{open ? <FolderOpen size={14}/> : <Folder size={14}/>}<span>{entry.name}</span></button>{open && <div role="group">{entries(entry, depth + 1)}</div>}</div>;
        });
    }
    const actions = menu?.entry.note ? [['open', t("Open")], ['rename', t("Rename / move\u2026")], ['duplicate', t("Duplicate")], ['merge', t("Merge into another note\u2026")], ['bookmark', t("Bookmark")], ['history', t("Version history")], ['download', t("Download file")], ['delete', t("Move to trash")]] : [['new', t("New note")], ['canvas', t("New Canvas")], ['base', t("New base")], ['folder', t("New folder")], ['rename', t("Rename / move folder\u2026")], ['delete', t("Move folder to trash")]];
    return <><div role="tree" aria-label={t("Vault files")} className={`file-tree ${dropTarget === '' ? 'drop-target' : ''}`} onDragOver={(event) => over(event, '')} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) endDrag(); }} onDrop={(event) => drop(event, '')}>{entries(root, 0)}</div>{menu && <div className="file-context-menu" role="menu" style={{ position: 'fixed', left: menu.x, top: menu.y }}>{actions.filter(([action]) => (action !== 'history' || menu.entry.note?.kind !== 'attachment') && (action !== 'merge' || /\.md$/i.test(menu.entry.path))).map(([action, label]) => <button key={action} role="menuitem" onClick={() => {
                    if (action === 'open')
                        onOpen(menu.entry.path);
                    else
                        onAction?.(action, menu.entry.path, !menu.entry.note);
                    setMenu(null);
                }}>{label}</button>)}</div>}</>;
}

type FileTreeProps = Parameters<typeof FileTreeView>[0];
const MemoFileTree = memo(FileTreeView);
/**
 * The tree only re-renders when the file list or the active note changes (not on every keystroke).
 * Callbacks go through a ref, so clicks always run the parent's latest handlers.
 */
/** Images and other attachments can be hidden; folders that only held attachments disappear with them. */
function withoutAttachments(notes: NoteSummary[], activePath?: string) {
    const hidden = notes.filter((note) => note.kind === 'attachment' && note.path !== activePath);
    if (!hidden.length) return notes;
    const shown = notes.filter((note) => note.kind !== 'folder' && !hidden.includes(note));
    const hiddenSet = new Set(hidden);
    return notes.filter((note) => {
        if (hiddenSet.has(note)) return false;
        if (note.kind !== 'folder') return true;
        const prefix = `${note.path}/`;
        return shown.some((file) => file.path.startsWith(prefix)) || !hidden.some((file) => file.path.startsWith(prefix));
    });
}
export function FileTree({ showAttachments = true, ...props }: FileTreeProps & { showAttachments?: boolean }) {
    const visible = useMemo(() => (showAttachments ? props.notes : withoutAttachments(props.notes, props.activePath)), [props.notes, props.activePath, showAttachments]);
    const latest = useRef(props);
    latest.current = props;
    const onOpen = useCallback<FileTreeProps['onOpen']>((...args) => latest.current.onOpen(...args), []);
    const onAction = useCallback((action: string, path: string, folder: boolean) => latest.current.onAction?.(action, path, folder), []);
    const onMove = useCallback((from: string, to: string) => latest.current.onMove?.(from, to), []);
    const onDropFiles = useCallback((files: File[], folder: string) => latest.current.onDropFiles?.(files, folder), []);
    return <MemoFileTree notes={visible} activePath={props.activePath} onOpen={onOpen} onAction={props.onAction && onAction} onMove={props.onMove && onMove} onDropFiles={props.onDropFiles && onDropFiles}/>;
}
