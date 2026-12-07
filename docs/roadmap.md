# Roadmap

NoteSprig is in early development. This roadmap describes priorities rather than release dates or guaranteed commitments. Implemented workflows and their limits are documented in the [user guide](user-guide.md).

## Current foundation

The workspace includes linked Markdown notes, graphs, Canvas, structured views, attachments, history, trash, offline drafts, and Docker packaging. The interface supports English and Brazilian Portuguese.

## Near-term priorities

- Validate daily use, accessibility, and performance with larger vaults.
- Exercise deployment, monitoring, external backups, and recovery in a real hosting environment.
- Improve onboarding and expand language coverage based on community contributions.
- Expand regression coverage around document formats and interrupted operations.

## Unified Canvas

A [reviewed implementation plan](design/unified-canvas.md) defines a single visual board combining an Excalidraw drawing engine with live NoteSprig note references. It includes [prototype/release gates](design/unified-canvas-validation.md) and an [independent review record](design/unified-canvas-review.md). The Canvas now embeds Excalidraw for drawing and passive note cards, with guarded references, scoped local checkpoints, managed images, import/export, and private recovery. It replaces the legacy JSON Canvas editor for new documents; see the [Canvas guide](visual-boards.md). Automated feasibility tests are implemented; physical device, assistive technology, sustained performance, and destructive filesystem validation remain release gates. Existing `.canvas` files remain editable and can be converted to a separate copy. Project workflow templates and explicit relationship provenance follow the core release.

## Suggested links

Local link suggestions are implemented. They find unlinked mentions of note titles and similar notes, and put bridges between graph regions first. An optional local embedding model adds meaning-based suggestions. Nothing changes a note until the owner clicks Link, and no provider or account is needed. See the [design](design/connection-suggestions.md). Planned follow-ups:

- reuse the lexical index to rank search results;
- an optional browser-side engine for hosts without spare memory;
- reasons written by a provider once the AI integration exists.

## Planned AI integration

Support an external API provider with explicit provider configuration, selected note context, visible sources, and review before applying generated changes. This is not implemented, and no AI provider is configured in the current application.

Provider terms, transmitted context, cost controls, and credential storage must be considered as part of that implementation.

## Future exploration

Improve search, organization, automation, and structured views according to actual workflows. Separate user accounts, native clients, end-to-end encryption, and real-time collaborative editing are not available in the current product and have no scheduled release.
