# Changelog

All notable changes are listed here. Versions follow [Semantic Versioning](https://semver.org/); each release has a matching Docker image `ghcr.io/andrehfull/notesprig:<version>`. NoteSprig is self-hosted software; there is no hosted service.

## Unreleased

## 0.4.1 — 2026-12-25

### Fixed

- Moving a note with a long version history, or a folder with many notes, failed with "Too many affected transaction documents". The move stays atomic; earlier versions are now copied to the new path afterwards in batches, and one change can touch up to 2000 files (the size limits still apply).
- Instructions for enabling one-click updates (in Settings and the deployment guide) now pull the new image before restarting, keep an existing `compose.override.yaml` (such as a tunnel) by recording the files in `COMPOSE_FILE`, and explain what to do when ghcr.io answers `denied`.

## 0.4.0 — 2026-12-25

### Added

- Update notice: NoteSprig shows **Update available** when a new release exists, with what changed and how to update. Settings shows the version and **Check for updates**. With the optional updater (`compose.updater.yaml`), **Update now** saves a copy of the vaults and updates from the interface.
- The inline title (the file name above a note) is editable: Enter renames the note and updates links, Escape cancels. **Show inline title** in Settings hides it.
- Drag files from your computer onto the file list: Markdown files become notes, other files attachments in that folder.
- Images and other attachments are hidden from the file list by default; a button in the explorer shows them again. **Organize attachments into the attachments folder** (command palette) moves loose attachments into the attachments folder and updates links. Files whose name is shared by another file are skipped so links never become ambiguous.

### Changed

- New look inspired by macOS and iOS: neutral colours with the system blue accent, a unified title bar, a Finder-style sidebar with rounded selection, segmented controls for panels and editing modes, rounded tabs, frosted menus and dialogs, and the Inter typeface (the system font on Apple devices).
- Link suggestions while typing `[[` show the note title with its folder underneath and a file-type icon. Matches are ranked: titles starting with what you typed come first, then words, partial and fuzzy matches; notes come before attachments, aliases are offered, and the shortest unambiguous link is inserted.
- Rename asks only for the name (without the extension) and offers the folder as a separate choice, instead of a full path.

### Fixed

- Suggested links no longer offer a copy of a note that is already linked (same title in another folder).
- A note linked by hand no longer stays in Suggested links: suggestions follow the links in the text on screen, and the server reads the note's current links before answering.
- Drag and drop in the file list targets the folder under the pointer (dropping on a file uses its folder instead of the vault root), highlights it, opens collapsed folders after a pause, and refuses to move a folder into itself.

## 0.3.0 — 2026-12-07

After upgrading, a new **Suggested links** section appears in the right sidebar. It runs locally and changes nothing until you click Link.

### Added

- Suggested links. The sidebar lists unlinked mentions of note titles and similar notes, with bridges between graph regions first. Each suggestion shows the matching passage. Link adds an undoable `[[link]]` (Ctrl+Z or Undo). Dismiss hides a suggestion and Never suggest mutes a note. Suggestions follow the text as you write, mentions also work offline, and local statistics show how often suggestions are accepted.
- Optional meaning-based suggestions with a small local embedding model (MIT, downloaded once and verified with SHA-256). It runs in a separate low-priority process with a memory limit, and no note text leaves the server.
- Suggested links in the global graph as dashed lines, with a popover and a keyboard-accessible list. **Find possible duplicate notes** command.
- `npm run eval:suggestions` measures suggestion quality on a vault without changing it. `NOTESPRIG_SUGGESTIONS` and `NOTESPRIG_MODELS_DIR` configure the feature. `backup.mjs create --exclude-derived` skips regenerable index data.

- 3D graph view with depth fog, glowing hubs, and orbit controls. It loads on demand, so the main bundle is unchanged, and falls back to 2D when WebGL is unavailable.
- Automatic regions: notes are grouped by link communities (Louvain), colored per region, and listed in a legend named after each region's most influential note; hover or click an entry to highlight it.
- Influence sizing (PageRank), fading of notes not edited recently, and signal pulses that travel outward from a hovered note through its connections.
- Graph coloring by region, folder, or type; tags and attachments get distinct shapes.

### Fixed

- Graph force settings (repulsion, link force, link distance, center force) now move the layout immediately instead of being ignored until the graph was rebuilt.
- Graph labels no longer overlap: more influential notes keep their label and others appear as you zoom in.
- Typing no longer lags in large vaults: backlinks were recalculated on every keystroke, link resolution scanned the whole vault for each link, and the file tree re-rendered on every edit.

## 0.2.0 — 2026-11-21

No credentials need to be prepared before installing: create the password in the browser on first start.

### Added

- First-run password setup in the browser, gated by a one-time code from the server log; the session secret is generated automatically. `NOTESPRIG_PASSWORD_HASH` and `SESSION_SECRET` become optional.
- Change the password in Settings; other devices are signed out.

### Changed

- Updated lucide-react to 1.x, d3-force to 3.0.1, and the checkout, setup-node, and upload-artifact actions; removed the deprecated @types/dompurify stub (DOMPurify ships its own types).
- Updated the build to Vite 8 with @vitejs/plugin-react 6 (production builds are much faster), DOMPurify 3.4.18, Mermaid 12.3 (its elkjs layout dependency is now offered under EPL-2.0 OR GPL-3.0-or-later and is distributed under EPL-2.0), and concurrently 10.
- Updated marked to 18. Rendering of 430 real-world notes is unchanged apart from CommonMark/GFM corrections: whitespace-only lines now separate paragraphs, and `www.` autolinks require a preceding boundary. Updated Playwright to 1.65.

## 0.1.0 — 2026-11-21

First public release.

### Added

- English and Brazilian Portuguese interfaces, persistent language selection, localized editor search, and a Brazilian Portuguese README.

- Browser workspace with folders, bookmarks, pinned tabs, and split panes.
- Markdown source editing, live preview, reading mode, properties, templates, and daily notes.
- Wikilinks, relative links, aliases, references, backlinks, search, and global/local graphs.
- Visual canvases and YAML-based structured views.
- Attachments, folder/ZIP import and export, history, trash, and conflict recovery.
- Installable PWA, cached documents, offline drafts, and reconnection handling.
- Password authentication, Docker packaging, encrypted backup and restoration tools.
- Public documentation, contribution guidance, security policy, CI, and dependency notices.
- Excalidraw-based Canvas (`.board`) combining drawings, images, and live Markdown note cards, with guarded note references, versioned saves, offline drafts, private recovery bundles, and `.excalidraw`/PNG/SVG sharing.
- Web embeds for any `https` address in the Canvas, including bare domains and pasted links; embeds export as link cards.
- Conversion of legacy `.canvas` files into a separate Canvas copy; the original file is kept.
- Multiple vaults: switch, create, rename, and remove (recoverably) vaults from the file explorer, each with its own files, history, settings, and workspace; automated backups include every vault.

### Changed

- Docker images are published to GitHub Container Registry for amd64 and arm64 after CI passes: `edge` from main, versioned tags and `latest` from releases, with build provenance attestations. Compose pulls the image by default.

- Adopted the NoteSprig identity, with compatibility for earlier metadata, browser storage, sessions, and backup formats.

### License

- Adopted the MIT License for original project code and documentation. Third-party components retain their respective terms.
