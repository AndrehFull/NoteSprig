# User guide

NoteSprig runs in your browser and stores a personal vault on your server. The interface supports English and Brazilian Portuguese. English is the default. Choose the language on the login screen or in Settings → Language; the preference is stored in this browser. Language changes do not translate notes, rename files, or alter saved vault settings.

## Navigate the workspace

| Action | Shortcut or location |
| --- | --- |
| Global graph | `Ctrl+G` or the network icon in the left ribbon |
| Local graph | Open a note, then use its graph action or the graph's Local button |
| Open a file | File explorer or `Ctrl+O` |
| Command palette | `Ctrl+P` |
| New note | `Ctrl+N` |
| Search | `Ctrl+Shift+F` |
| Toggle editing/reading | `Ctrl+E` |
| History | File context menu |
| Recover deleted files | Trash icon in the ribbon |

Some shortcuts are reserved by the browser or operating system. The command palette also exposes Canvas, Bases, templates, daily notes, slides, recording, and note composition tools.

Tabs can be pinned, reordered, and split into two pane groups. Layout, bookmarks, and appearance preferences belong to the browser you are using. Daily-note, template, and attachment settings are saved in `.notesprig/settings.json` in the vault.

## Vaults

A vault is a separate folder of notes with its own links, graph, search, history, trash, settings, and Canvas references. Click the vault name at the top of the file explorer to switch vaults or choose **Manage vaults…** (also in the command palette) to create, rename, or open one. Creating a vault opens it immediately.

Switching saves pending edits first and opens the vault in a clean workspace; tabs, bookmarks, and offline drafts are remembered separately for each vault. Links never cross vaults. This browser remembers the last vault you opened. To remove a vault, open another vault, choose **Manage vaults…**, use the trash icon, and type the vault name to confirm. The default vault and the open vault cannot be removed. Removal never erases files: the folder moves to `.removed/` in the vaults directory on the server.

## Link notes across folders

Use wikilinks or relative Markdown links:

```markdown
[[Projects/Atlas]]
[[Projects/Atlas|Project overview]]
[Project overview](Projects/Atlas.md)
```

Markdown paths are relative to the source file. In a note inside `Projects/`, `[Index](../Index.md)` points to a note in the parent directory. Wikilinks also support aliases and heading/block references. Ambiguous names may require a more specific path.

The graph draws relationships from actual links in your files. Notes without links appear as isolated nodes. The local graph starts from the selected note; graph controls adjust depth, filters, groups, and forces.

The graph colors **regions**: groups of notes that link to each other more than to the rest of the vault. They are detected automatically and listed at the top left, each named after its most influential note. Hover or click a region to highlight it. Node size reflects influence (PageRank) by default. Notes you have not edited recently fade, and hovering a note sends a signal through its connections, two steps out. Use **2D/3D** at the top right to switch views. The 3D view needs WebGL: drag to orbit, right-drag to pan, and scroll to zoom. **Display** settings change coloring (regions, folders, type, or a single color), sizing, fading, pulses, glow, and slow rotation in 3D. Groups you define take priority over automatic colors. Force settings apply immediately. Motion is reduced when the system requests it. Renaming or moving files through the app updates supported references, including references across folders.

## Suggested links

The **Suggested links** section in the right sidebar lists links you may have forgotten to write:

- **Bridges** are notes from another region of your graph that cover a similar topic.
- **Unlinked mentions** are titles or aliases of other notes that appear in your text without a link.
- **Nearby** is collapsed by default. It lists similar notes from the same region.

Each item shows the passage that matched. Nothing changes until you click **Link**:

- For a mention, Link turns that occurrence into a `[[link]]`.
- For a similar note, Link adds the link under a heading at the end of the note. The heading is `## Related`, or `## Relacionadas` for Portuguese vaults. You can change it in Settings.

Both edits can be undone with Ctrl+Z, or with **Undo** in the notice.

Other actions:

- **Dismiss** hides a single suggestion for good.
- **Never suggest this note** mutes a note everywhere.
- **Settings → Suggested links** restores dismissed and muted suggestions, sets the note language and plural matching, and shows how often suggestions were accepted. Those statistics stay on your server.

Suggestions update while you write: mentions follow the text on screen and similar notes update when the note is saved. Offline, mentions keep working and similar notes come back when you reconnect.

To show bridges in the global graph as dashed lines, turn on **Suggested links** in the graph's Display settings. Click a dashed line to link or dismiss it, or use the node list to do the same from the keyboard. **Find possible duplicate notes** in the command palette lists notes with nearly the same text.

**Meaning-based suggestions** (Settings → Suggested links) add a small local model. It finds related notes even when they use different words. It downloads about 150 MB once and needs about 650 MB of memory while indexing; see the [deployment requirements](deployment.md#suggested-links-requirements). Note text never leaves your server.

## Images and attachments

New images and files you paste or drop go to the attachments folder (Settings → Files and daily notes). The file list hides attachments by default; use the image button in the explorer toolbar to show them. To tidy an imported vault, run **Organize attachments into the attachments folder** from the command palette. It moves loose attachments and updates links in your notes, and skips files whose name another file shares.

## Edit and organize

Markdown supports source mode, live preview, and reading mode. Properties use YAML frontmatter. Templates and configurable daily notes are available from the command palette.

**New Canvas** creates an Excalidraw-based `.board`; see the [Canvas guide](visual-boards.md). Older `.canvas` files open in the legacy editor with a **Convert to new Canvas** option. A `.canvas` file stores cards, groups, and connections as JSON. Unknown JSON fields are preserved. Canvas URLs open externally; file cards open their referenced note for editing. PNG export is schematic and does not fully render all media.

A `.base` file stores structured views in YAML. Table, list, cards, and Kanban layouts support filtering, sorting, grouping, formulas, property editing, and CSV export. Unsupported functions show an error. Arbitrary JavaScript is not evaluated as a formula.

## Import and export

Folder import preserves supported Markdown, Canvas, Bases, and attachment paths. Hidden configuration folders are skipped, and existing files are not overwritten. The command palette also provides ZIP import and export.

| Item | Current limit |
| --- | --- |
| Text documents | 2 MB |
| Individual attachments | 50 MB |
| Expanded ZIP import | 128 MB |
| Historical versions | Up to 100 per path |
| Cached attachments | Up to 40 entries, each below 10 MB |

ZIP export contains visible vault files. It does not include hidden history, trash, or settings. Use an [encrypted backup](deployment.md#encrypted-backups) for a complete copy.

## Recover changes

History supports comparison and restoration. Deleting moves a file or folder into `.trash`; restoration does not overwrite an existing destination. Structured operations use a journal to recover interrupted changes.

The app checks content hashes before saving. When a server file and local draft conflict, keep a copy rather than overwriting another edit. Use one app instance per vault; real-time collaboration and coordinated editing between independent offline tabs are not implemented.

## Work offline

Open the compiled application on localhost or HTTPS while connected first. The PWA caches the interface, and the app stores documents and drafts locally. Attachments become available as they are viewed and cached within the limits above. Uncached content still needs a connection.

Pending drafts survive a reload. Reconnect to synchronize them and resolve conflicts. Logging out synchronizes pending changes and clears the private app cache when successful. Clearing all browser storage can permanently remove unsynchronized drafts.

Offline storage is specific to the browser and device. The server vault remains the shared source for access from other devices. Notes are not end-to-end encrypted; use HTTPS and protect the server and browser profile.
