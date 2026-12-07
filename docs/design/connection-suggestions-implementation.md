# Suggested links: implementation plan

Status: phases 1–3 implemented. Coverage:

- `tests/suggestions-unit.spec.ts`: matcher, link edits, leak-free text, lexical index, service with a temporary vault including the filesystem invariance test, model location and checksum, and semantic ranking with a stub engine;
- `tests/suggestions-ui.spec.ts`: no write before Link, Link and Ctrl+Z, focus after Dismiss, and offline mentions.

Companion to the reviewed [design](connection-suggestions.md). This plan says which files change, in which order, and what proves each step works. Each phase ends with green type checks, i18n and docs checks, and Playwright tests.

## Architecture overview

```
shared/suggestions/            pure JavaScript modules, used by server and browser
  text.mjs                     NFC, leak-free text preparation, tokenizer, stopwords, accent folding
  mentions.mjs                 title/alias matcher, generic-title filter, plural folding
  link-edit.mjs                mention conversion and Related insertion edits; escaping and idempotency
  regions.mjs                  deterministic Louvain (moved from src/graph/analysis.ts)
server/suggestions/
  service.mjs                  one service per vault: index, queue, ranking, dismissals, statistics
  lexical.mjs                  pruned BM25 vectors, inverted index, CSLS, top-20 neighbours
  lexical-worker.mjs           worker_thread for full rebuilds
  store.mjs                    generation files, manifest, atomic writes with 0600 permissions
  semantic.mjs                 phase 3: engine manager (child process, RSS watchdog, idle kill)
  semantic-child.mjs           phase 3: transformers.js + onnxruntime-node inference
  models.mjs                   phase 3: pinned manifest, download, verification, offline fetch
src/suggestions.ts             client API, offline queue, apply Link and Undo
src/components/SuggestedLinks.tsx   sidebar section
src/components/MarkdownEditor.tsx   applyEditorChanges() for undoable edits
scripts/eval/suggestions-eval.mjs   leak-free evaluation (`npm run eval:suggestions`)
```

**Hook.** `BoardTransactions` gains `onCommit(listener)`. After a successful commit and cleanup, listeners receive `{ written: string[], deleted: string[] }`. Listener errors are logged and never fail the write. The vault registry attaches a `SuggestionService` to each opened vault and disposes of it when the vault is removed.

## Phase 1: mentions and similar notes

| # | Task | Files | Done when |
| --- | --- | --- | --- |
| 1.1 | Transaction commit listeners | `server/board-transactions.mjs` | Save, create, rename, merge, trash, restore and import all notify with correct paths (test) |
| 1.2 | Shared text preparation and tokenizer | `shared/suggestions/text.mjs` + `.d.mts` | Strips frontmatter, code, URLs, embeds, link targets and Related sections; keeps aliases; NFC |
| 1.3 | Mention matcher | `shared/suggestions/mentions.mjs` | Unicode boundaries; case-insensitive; no length rule; stoplist by content language; 15 % rule; ambiguous titles; optional plurals; offsets in the original text |
| 1.4 | Link edits | `shared/suggestions/link-edit.mjs` | `[[T]]` / `[[T\|text]]`; escaping, including inside tables; path-qualified targets for ambiguous titles; Related heading reused; idempotent; returns a minimal change and the inserted span |
| 1.5 | Shared regions | `shared/regions.mjs`; `src/graph/analysis.ts` imports it | Graph unchanged (existing tests); deterministic |
| 1.6 | Lexical index | `server/suggestions/lexical.mjs`, `lexical-worker.mjs` | Pruned to 64 terms per note; typed arrays; inverted index; frozen IDF per generation; CSLS with k = min(10, ⌈N/20⌉); top-20 lists; incremental update capped at 50 refreshes per save; duplicate check by shingle Jaccard |
| 1.7 | Store | `server/suggestions/store.mjs` | Generation files and manifest with SHA-256, 0600 permissions; a format mismatch forces a rebuild |
| 1.8 | Service | `server/suggestions/service.mjs` | Per-vault queue (latest wins, bounded); startup reconciliation after listen; bridges and nearby grouping by region with folder fallback; 60th-percentile threshold; filters; dismiss and mute; statistics; cancelled on vault removal |
| 1.9 | API | `server/index.mjs` | `GET /api/suggestions`, `POST/DELETE /api/suggestions/dismiss`, `POST/DELETE /api/suggestions/mute`, `POST /api/suggestions/event`, `GET /api/suggestions/status`, `POST /api/suggestions/rebuild`; paths validated; no document writes |
| 1.10 | Settings | `src/templates.ts` (VaultSettings) and server defaults | `contentLanguage`, `relatedHeading`, `suggestions: { mentions, similar, plurals, dailyTargets, semantic }`; `NOTESPRIG_SUGGESTIONS` ceiling |
| 1.11 | Undoable editor edits | `MarkdownEditor.tsx` | `applyEditorChanges(path, changes)` joins history; returns false when no editor is open |
| 1.12 | Client logic | `src/suggestions.ts` | Fetch with debounce; live client-side mentions on drafts; Link through the editor or via load, hash check and edit; Undo of the span only; offline dismiss queue under a scoped `suggestions:` key skipped by `pendingPrivateWork` |
| 1.13 | Sidebar UI | `SuggestedLinks.tsx`, `App.tsx`, `styles.css` | Groups (Bridges, Unlinked mentions, Nearby); passage shown; at most 6 items; states table; focus rules; live region; 44 px touch targets; mobile badge; command palette entry; first-use line |
| 1.14 | Toast with action | `App.tsx` | The notice accepts `{ message, action }`, with a minimum display time |
| 1.15 | Settings UI | `App.tsx` | Suggested links section with every option; reset dismissals; local statistics |
| 1.16 | i18n | `src/locales/*.json` | `check-i18n` passes; pt-BR copy reviewed |
| 1.17 | Evaluation command | `scripts/eval/suggestions-eval.mjs`, `package.json` | Reports recall (all, across folders, bridges) with intervals, hub concentration and baselines |
| 1.18 | Tests | `tests/suggestions-*.spec.ts`, fixture | Unit tests for 1.2–1.8; UI: no write before Link (request interception), Link and Ctrl+Z in Live, Source and Read modes, Undo span, dismiss and mute, offline mentions, focus; filesystem test that files outside `.notesprig` are unchanged by indexing |
| 1.19 | Docs | user guide, deployment, SECURITY, roadmap, architecture, CHANGELOG, backup `--exclude-derived` | `check:docs` passes |

## Phase 2: graph and polish

| # | Task | Files | Done when |
| --- | --- | --- | --- |
| 2.1 | Suggested links overlay | `src/graph/*`, `GraphView.tsx` | Toggle off by default (global graph only); neutral colour with a distinct dash; legend; not part of layout, regions or PageRank; `data-suggested-edge-count` |
| 2.2 | Edge interaction | `render2d.ts`, `render3d.ts` | Clicking a 2D edge opens a popover with Link and Dismiss; 3D uses dashed lines; node-list "Suggested" filter |
| 2.3 | Duplicate report | API + modal + command | Lists pairs with Jaccard ≥ 0.8; opens both |
| 2.4 | Offline result cache | `src/suggestions.ts` | Last results per note, scoped by vault; labelled with time; cleared at logout |

## Phase 3: optional semantic engine

| # | Task | Files | Done when |
| --- | --- | --- | --- |
| 3.1 | Dependency | `server/package.json`, root `package.json`, `Dockerfile` | `@huggingface/transformers` as an optional dependency; CUDA postinstall skipped; non-Linux and GPU binaries pruned; image growth measured |
| 3.2 | Model manifest and fetcher | `server/suggestions/models.mjs`, `models.json`, `server/models-fetch.mjs` | Bekko a25m int8 pinned to a full commit SHA with per-file SHA-256; `.partial` then rename; size and disk checks; generic user agent; allowlisted hosts; startup verification of copied folders; `NOTESPRIG_MODELS_DIR` cannot sit inside a vault |
| 3.3 | Child engine | `semantic-child.mjs`, `semantic.mjs` | Forked at nice 19; 1 thread; arena off; RSS watchdog; killed after 5 minutes idle; backoff, then paused after 3 crashes with a reason; message protocol `{ embed: [{ id, text }] } → { vectors }` |
| 3.4 | Vectors and hybrid | `service.mjs`, `store.mjs` | int8 384-dimension vectors per chunk with offsets; incremental re-embed on commit; z-normalised hybrid then CSLS; mean of the top-2 chunk pairs |
| 3.5 | Enablement UI and states | settings, sidebar | Enable, disable and remove model; progress; paused reasons; refuses below 1 GB free (cgroup aware) |
| 3.6 | Evaluation and tests | eval script, tests with a stub engine | `--semantic` flag; CI never loads the real model |
| 3.7 | Docs | SECURITY (first outbound request), deployment (`NOTESPRIG_MODELS_DIR`, disk use), notices (model attribution) | |

## Order of work

1.1 → 1.2–1.5 (shared, unit tested) → 1.6–1.8 (server) → 1.9–1.10 → 1.11–1.15 (UI) → 1.16–1.19 → **phase 1 review**. Then phase 2, then phase 3. Before each phase is reported done, the full Playwright suite is run.
