# Suggested links

Status: implemented (phases 1–3) after review rounds 1–3 (4 engineering, 3 product reviews). See the [implementation plan](connection-suggestions-implementation.md).

**Measured result of the shipped configuration** (`npm run eval:suggestions`, the owner's 200-note vault, leak-free, 95 % intervals):

| Configuration | All links | Across subfolders (n = 25) | Bridges between regions (n = 100) |
| --- | --- | --- | --- |
| Lexical, default (128 terms per note, BM25, CSLS) | 42.5 % [36–48] | 46.7 % [28–66] | 26 % [18–35] |
| Optional semantic engine (Bekko a25m int8, chunked, CSLS) | **49.5 % [43–55]** | **60.1 % [40–78]** | **42 % [32–51]** |

Implementation finding: blends of lexical and semantic scores did not beat semantic ranking on its own, whether blended over the union of the two candidate lists, with a z-score floor, or with lexical weights from 0.15 to 0.5. When the engine is ready, it therefore ranks alone, and the lexical index still reports near-duplicates. Two choices follow from measurements: the lexical vectors keep 128 terms per note (64 lowered recall), and upper-case titles such as acronyms only match the same case. · Related: [roadmap](../roadmap.md#planned-ai-integration), [graph](../user-guide.md#link-notes-across-folders)

## Problem

People forget to link notes while writing. A new note about prompt design never gets linked to the older chain-of-thought note, so backlinks and the graph show fewer relationships than really exist.

NoteSprig should **suggest** links. The user accepts or dismisses each one. **No user document changes except through an explicit Link action.**

## Goals

- While a note is being written or read, show likely missing links. Put first the ones that bridge separate regions of the vault.
- Default behaviour costs nothing, needs no account or model download, and sends no note text anywhere.
- Runs on the smallest supported server (1 vCPU, 1 GB RAM) without degrading editing.
- Quality is measured on the owner's own vault with leak-free metrics and confidence intervals.

## Non-goals

- Writing links automatically, or inline ghost-text autocomplete while typing.
- Chat, summaries, or generation. These are separate roadmap items, but the index is designed so they can reuse it.
- Paragraph-level linking.
- Calling layers 1–2 "AI" in the interface. They are local text analysis, so the README statement that AI is not included stays true until a provider exists.

## Evidence (prototype, real 200-note Portuguese vault)

The prototype was run read-only with `@huggingface/transformers` 4.3.2 and Node 22 on a 12-core desktop; the single-core figures were measured with `taskset -c 0`. The scripts are kept in `scripts/eval/` (phase 1 deliverable).

**Ground truth.** The 227 undirected links between existing notes; 176 notes have at least one link. Before scoring, each note's text has its link targets, embeds and `Related` sections removed, so the answer does not leak into the text being compared.

**Metric.** Macro recall@10 per note, with a 95 % bootstrap interval over notes. An area is a folder at depth 2. Only 27 notes have links that cross areas, so the across-area intervals are wide.

| Method | All links | Across areas | Same area | Top-1 % share of suggestions |
| --- | --- | --- | --- | --- |
| Random | 5.5 % | 7.8 % | 5.4 % | 2.3 % |
| Random note from the same folder | 44.9 % | 0.4 % | 51.9 % | 2.1 % |
| TF-IDF cosine | 38.4 % | 44.0 % | 39.6 % | 3.6 % |
| **TF-IDF + CSLS** | **43.2 % [37–49]** | **48.1 % [30–67]** | 43.7 % | **2.2 %** |
| e5-small, link text left in (first prototype, leaky) | 52.4 % | 69.1 % | 51.2 % | 3.4 % |
| e5-small `query:`, leak-free | 31.9 % | 37.0 % | 31.8 % | 3.5 % |
| e5-small + CSLS | 34.1 % | 41.7 % | 33.4 % | 2.6 % |
| Hybrid TF-IDF + e5-small, CSLS | 43.6 % | 52.2 % [34–69] | 43.5 % | 2.3 % |
| Hybrid TF-IDF + e5-base, CSLS | 41.3 % | 55.6 % [37–74] | 40.5 % | 2.1 % |

Conclusions:

1. The first prototype's 55 % came from leakage.
2. **Lexical similarity with CSLS is the best free method.** Embedding models add at most a few points across areas, and the difference is within the noise on this vault. They cost about 650 MB (e5-small) to 1 GB (e5-base) of RAM.
3. CSLS improves every method and reduces how often generic notes appear.
4. Links that already exist are a biased ground truth: they favour wording the owner already uses. A semantic model may find related notes that use different words, and this metric can't see those. Phase 3 therefore also needs human ratings.

Other findings:

- An accidentally duplicated subtree scored 0.998–1.000, so duplicate detection comes almost for free.
- Literal mentions are precise for specific titles ("Event Sourcing" in a CQRS note) and noisy for generic ones ("Feedback", "Perguntas").

## Landscape

| Product | Computed where | Phone | Cost | Note text leaves device | Graph integration |
| --- | --- | --- | --- | --- | --- |
| Obsidian core (unlinked mentions) | Each device | Yes | Free | No | No |
| Smart Connections (Obsidian) | Each device, local embeddings | Limited | Free / paid tier | No | No |
| Heptabase (related cards, 2025) | Vendor cloud | Yes | Subscription | Yes | Cards only |
| Mem, Notion AI, Reflect | Vendor cloud | Yes | Subscription | Yes | No |
| **NoteSprig** | **Owner's server, once** | **Yes, same results** | **Free** | **No** | **Yes: bridges between graph regions** (sidebar grouping and region colours in phase 1; graph edges in phase 2) |

Copy rule: describe layers 1–2 as "related notes" or "similar wording", never as understanding meaning. Phase 1 release notes do not promise graph edges.

**Positioning.** Suggested links finds the connections you forgot to write. It puts first the *bridges* between separate regions of your graph. It is computed once on your own server, identical on laptop and phone, free, with no account, and no note text leaves the server. Nothing changes until you click Link.

## Design

Everything runs in the API process for layers 1 and 2. Only the optional phase 3 engine runs in a separate process.

### Shared foundations

**Mutation hook.** The index is updated after a successful commit in `boardTransactions.run`. Every vault write goes through it, including the ordinary save (`update`), `snapshot`, create, rename with link updates, merge, restore, trash and import. `boardReferences.runChange` is **not** sufficient on its own: ordinary saves bypass it, and rename and merge report only some of the notes they rewrite.

The hook takes the paths from the committed `writes` and `deletes` and drops `.notesprig/`, `.trash/` and history paths. Renames are recognised by pairing a delete with a write of identical content in the same transaction. Each mutation kind gets a test.

Journal replay at startup does not run the hook. Instead, startup reconciliation compares modification time and size, hashes only the files that changed, and runs after the server is listening. That check also catches files edited outside the app. Trashed notes are removed through the delete path and are never targets.

**Work queue.** Each vault has one job per path, and the newest change wins. The queue has a size limit, and vaults are served round-robin so one cannot starve another. A vault's jobs are cancelled when the vault is removed. Index writes go through the vault's transaction gate and first check that the vault is still registered, so a removed vault folder is never recreated.

**Text preparation** (shared by every layer and kept in a shared module used by server and client):

- Text is NFC-normalized.
- Frontmatter, code blocks, inline code, URLs, embeds and link *targets* are removed. Link aliases are kept as text.
- The configured Related section is removed, so accepted suggestions do not feed back into the ranking.

**Storage.**

- Derived data lives in `.notesprig/index/` per vault, with permissions 0600.
- It is written as generation files (`<name>.<generation>.<ext>`) through the existing atomic write, with fsync of both file and directory.
- A small manifest names the current generation and its SHA-256.
- A format version mismatch, for example after a rollback, discards the index and rebuilds it.
- The data is excluded from ZIP export (already true, because dot-directories are skipped).
- `scripts/backup.mjs` gains `--exclude-derived`. The default stays a full backup, and both behaviours are documented. The backup documentation notes that the lexical index is roughly the size of the note text, so full backups grow by about that much.
- Dismissals and mutes live in `.notesprig/suggestions.json`. Its size is limited, and all paths are validated with `normalizeRelative` and must exist.

### Layer 1: unlinked mentions (default on)

**Matching**

- A multi-pattern automaton (Aho–Corasick) over titles and aliases. It is cached per vault and invalidated by the mutation hook. Results are cached per content hash, and each scan has a time limit.
- Boundaries use Unicode lookarounds, `(?<![\p{L}\p{N}])…(?![\p{L}\p{N}])` with the `u` flag, never `\b`.
- Matching is case-insensitive and accent-sensitive.
- Optional singular/plural folding for Portuguese and English (`-s`, `-es`, `-ões`/`-ão`, `-is`/`-l`). It ships in phase 1, off by default, and can be enabled per vault.

**Vault content language.** A new vault setting, `contentLanguage` (`pt-BR`, `en` and so on). It defaults to the interface language at vault creation (`en` for existing vaults) and can be edited in Settings. The stoplist, the default Related heading and plural folding follow it, never the interface language.

**Exclusions**

- Portuguese and English stoplists of generic titles, chosen by the vault's content language.
- Titles found in more than 15 % of notes.
- The note's own title.

There is **no length rule**, because terms like "CQRS", "Funil" and "Redis" are valuable. An ambiguous title offers a choice and links with a path-qualified target.

**Proposed edit.** Each mention suggestion carries `{ offset, length, text, contentHash }`, computed from the saved file.

### Layer 2: similar notes, lexical (default on)

**Scoring**

- BM25-weighted term vectors (TF-IDF with BM25 saturation), with accents folded for matching only.
- Cosine similarity, then CSLS: `2·cos(x,y) − r(x) − r(y)`. Here `r` is a note's mean similarity to its k nearest notes, with k = min(10, ⌈N/20⌉), excluding itself and possible duplicates.
- Tokenization: Unicode letters and digits, at least 2 characters, lowercased, with accents folded for matching only. There is a Portuguese and English stopword list. An optional light Portuguese stemmer (RSLP) is included in the evaluation before it is considered for shipping.
- The vectors (sparse, about the size of the text), an inverted index, the `r` table and the top-20 neighbours per note are persisted.

**Generations.** IDF and average document length are frozen per index generation. Incremental saves are scored with the frozen values. A background rebuild starts once 5 % of notes have been added or changed since the last generation, and in any case at least daily if there were changes.

**Incremental saves**

- A save re-scores the changed note using the inverted index, so only notes that share terms with it are touched.
- It updates `r` and the top-20 lists of notes whose top-k contained, or now contains, the saved note.
- If a neighbour drops out of a list, the replacement comes from the persisted top-20. If that list runs out, the note is re-scored.
- One save refreshes at most 50 notes synchronously; the rest go onto the queue.

**Rebuilds** run in a `worker_thread`. That is pure JavaScript, never loads ORT, and keeps the event loop free.

**Performance gates**

| Measure | Budget |
| --- | --- |
| Event-loop block from one save | ≤ 20 ms, on a 10 k-note fixture |
| Full rebuild, 1 k notes | ≤ 10 s on 1 vCPU |
| Full rebuild, 10 k notes | ≤ 3 min on 1 vCPU |
| Extra RSS | ≤ 50 MB on the 10 k-note fixture |

**Candidate filtering**

- Exclude the note itself, notes already linked in either direction, notes under 120 visible characters, dismissed pairs, and muted notes.
- Possible duplicates (lexical shingle Jaccard ≥ 0.8) go into a separate list. They are never suggested as links.
- Daily notes may be *sources*, but are not *targets* by default. This is configurable.

**Grouping**

| Group | Meaning |
| --- | --- |
| **Bridges** | The target belongs to a different graph region (the Louvain regions shown in the graph). Notes with no links, or alone in a region, fall back to the folder at depth 2, then depth 1. |
| **Nearby** | Same region. |

- Region detection (`src/graph/analysis.ts`) moves to `shared/`, so the server and client use the same code and results. It is deterministic: nodes are processed in sorted path order with no randomness.
- Regions change as links are added, including accepted suggestions. A suggestion can therefore move between Bridges and Nearby. That is expected and documented.
- The Bridges heading has a one-line subtitle: "Notes from another region of your graph" (pt-BR: **Pontes**, "Notas de outra região do seu grafo").
- A suggestion is shown if it is in the source's top 5 for its group and its CSLS score is at or above the vault's 60th percentile of top-5 scores. That is a relative threshold, recalibrated after each rebuild.

### Layer 3: optional semantic engine (phase 3, opt-in, gated by evaluation)

**Model candidates.** Evaluated on the same leak-free harness. Paired differences are against TF-IDF + CSLS.

| Model (licence) | Download | Peak RSS, 1 core | ms per note | Alone: all / across | Hybrid: all / across | Hybrid − lexical: all / across |
| --- | --- | --- | --- | --- | --- | --- |
| **`hotchpotch/bekko-embedding-v1-a25m`, int8 (MIT)** | **124 MB** | **~630 MB** | **~290** | 50.9 / 59.1 | **49.0 / 67.3** | **+5.8 [1.4, 10.2] / +19.2 [5.9, 34.4]** |
| bekko-a25m, fp32 (MIT) | 199 MB | ~825 MB | ~270 | 53.1 / 62.8 | 50.4 / 63.6 | +7.1 [3.0, 11.6] / +15.0 [3.7, 30.3] |
| `gte-multilingual-base`, int8 (Apache-2.0) | 340 MB | ~960 MB | ~450 | 43.3 / 66.9 | 46.9 / 60.0 | +3.6 [−0.7, 8.0] / +11.9 [1.5, 25.9] |
| EmbeddingGemma 300M, int8 (Gemma terms) | — | ~1.5 GB | ~760 | 42.1 / 52.1 | 48.0 / 52.1 | +4.8 [0.8, 8.7] / +4.0 [−7.9, 18.1] |
| `multilingual-e5-small`, int8 (MIT) | 130 MB | ~720 MB | ~110 | 35.3 / 41.7 | 43.9 / 52.1 | +0.7 [−3.2, 5.0] / +4.0 [−12.5, 19.5] |
| `paraphrase-multilingual-MiniLM-L12-v2` (Apache-2.0) | — | ~530 MB | ~160 | 18.6 / 14.8 | 36.6 / 31.4 | −6.6 / −16.3 (worse) |

Second round of candidates, same harness, 1 core:

| Model (licence) | Download | Peak RSS | ms per note | Alone: all / across | Hybrid − lexical: all / across | Result |
| --- | --- | --- | --- | --- | --- | --- |
| `bekko-embedding-v1-a8m`, int8 (MIT) | 106 MB | ~600 MB | ~220 | 42.5 / 54.1 | +5.7 [1.4, 10.3] / +15.1 [−0.9, 32.9] | Close second |
| `granite-embedding-97m-multilingual-r2`, int8 (Apache-2.0, CLS pooling) | 98 MB | ~615 MB | ~220 | 38.0 / 42.2 | +1.5 [−2.5, 5.3] / +7.6 [−0.5, 19.6] | Not significant |
| granite 97m R2, fp32 | 390 MB | ~1.0 GB | ~570 | 45.2 / 59.0 | +3.3 [−0.9, 7.7] / +4.4 [−7.9, 18.1] | Not significant, heavy |
| `potion-multilingual-128M`, static (MIT) | 512 MB | ~1.5 GB (table) | ~29 | 32.2 / 37.8 | −1.7 / −0.6 | Adds nothing |
| `static-similarity-mrl-multilingual-v1`, static (Apache-2.0) | 434 MB | ~1.0 GB (table) | ~3 | 30.8 / 43.0 | −0.8 / −0.1 | Adds nothing |

The Colibri pt-BR model was not evaluated: it carries the Gemma licence, and its output format did not load.

**Model.** `bekko-embedding-v1-a25m` int8 (MIT, July 2026), 384 dimensions, mean pooling, no prefixes. It is the only candidate whose hybrid beats the lexical baseline with a significant paired difference on both measures. Caveats:

- The model is new, and its public benchmarks are self-reported.
- Its author labels the int8 file "not recommended". It measured slightly worse on its own here, but better as a hybrid.
- Release still requires the human-rating check below, and a re-run on the owner's vault at release time. Its score is z-normalised per source note and added to the z-normalised lexical score, then CSLS is applied. A note's score is the mean of its top-2 chunk-pair similarities, not the plain maximum, so long notes do not dominate.

**Human ratings.** The owner rates 40 suggestions drawn at random from both systems, blind, as useful or not useful. Phase 3 ships only if the hybrid wins on one of the two measures (paired bridge recall, or blind owner ratings) and is not significantly worse on the other. With about 20 ratings per system, the ratings can only show large differences (about ±20 points), so they act as a sanity check, not a fine measure.

**Process.**

- Runs in a forked child process at `nice 19`.
- ORT memory arena and memory patterns are disabled.
- The server watches the child's RSS. If the budget is exceeded, it kills the child, restarts it with backoff, and after 3 crashes pauses with a stated reason.
- Idle unload means killing the child.
- The API process never loads ORT.

**Distribution.**

- One image: `onnxruntime-node` is pruned to Linux CPU binaries, and its CUDA postinstall is skipped. The size impact is measured before release; the target is under 100 MB compressed.
- The model is downloaded on enable, pinned by full commit SHA, with every file listed and hashed in a repository manifest. It goes to `.partial`, is verified, then renamed atomically. Size and free-disk checks run first.
- The download sends a generic user agent and allows only redirect hosts listed in the manifest. It then sets `allowRemoteModels=false` with `localModelPath`.
- Old `models/<model>@<revision>` folders are deleted after a successful rebuild with the new one. An optional `NOTESPRIG_MODEL_ENDPOINT` mirror can wait until someone asks for it.
- The model folder is `NOTESPRIG_MODELS_DIR` (default `/data/models`). The server refuses to use a folder inside any vault or inside the vaults folder.
- Offline: `docker compose run --rm notesprig node server/models-fetch.mjs`. Copied folders are verified at startup.
- Model attribution is added to the third-party notices.
- EmbeddingGemma and bge-m3 are not offered. Gemma is gated and has its own terms; bge-m3 exceeds the memory budget.

**Provider re-ranking and reasons** belong to the separate AI-provider roadmap item. They use the user's own key, stored outside the vault with 0600 permissions. The user sees a preview of exactly what will be sent, including excerpts of notes not opened, and can exclude folders or tags. SECURITY.md and the roadmap are updated then.

### Scaling

These figures were benchmarked on 1 core using synthetic notes built from the owner's real vocabulary: about 260 tokens per note, a window of a real note plus sampled words.

| Notes | Lexical index build | Lexical query per save | Dense query per save (384-d int8, brute force) | All-pairs refresh, lexical / dense | Dense vectors on disk | First embedding pass (Bekko int8, 1 core) |
| --- | --- | --- | --- | --- | --- | --- |
| 1 k | 0.08 s | 0.1 ms | 0.7 ms | 0.1 s / 0.7 s | 0.4 MB | ~5 min |
| 5 k | 0.3 s | 0.2 ms | 2.6 ms | 0.8 s / 13 s | 1.8 MB | ~25 min |
| 10 k | 0.7 s | 0.2 ms | 4.8 ms | 2.3 s / 48 s | 3.7 MB | ~50 min |
| 20 k | 1.4 s | 0.4 ms | 10 ms | 7 s / 3.3 min | 7.3 MB | ~1.6 h |
| 50 k | 4.0 s | 0.7 ms | 30 ms | 36 s / 25 min | 18 MB | ~4 h |

Consequences for the design:

- **Per-save work stays well within the 20 ms event-loop budget** up to about 20 k notes, for both layers.
- **The lexical index used too much memory.** A naïve version held about 78 MB of heap at 10 k notes and 343 MB at 50 k. The shipped index therefore:
  - keeps only the top 64 weighted terms per note (pruned vectors);
  - stores term IDs and weights in typed arrays, with a single string table;
  - skips postings for terms in more than 20 % of notes.

  Target: ≤ 50 MB at 10 k notes (release gate).
- **All-pairs dense refresh is O(N²).** At 10 k notes it is under a minute in the background worker, and it is only needed on generation rebuilds. Above 20 k notes, CSLS `r` values come from an approximate nearest-neighbour index (HNSW over int8 vectors) instead of brute force.
- **The first embedding pass is the only slow step on large vaults.** It runs once in the background at the lowest priority. Results appear progressively, and the lexical layer works meanwhile. After that, each save costs about 0.3 s for that note only.
- **Growth estimate:** a vault growing by 5 notes a day reaches about 10 k notes in 5 years. That size is the primary design target; 50 k is a stress test.

### Reuse for search and chat

The Layer 2 BM25 index can improve ranking in the existing search without waiting for phase 3. That is tracked as a separate follow-up under the roadmap's "Improve search" item.

Phase 3 stores vectors per chunk, split by heading up to 512 tokens and with no chunk cap in the index, together with character offsets. That makes semantic search and citation of sources possible later. An internal `nearest(vector, k)` is the only interface other features use.

## User experience

### Placement

The right sidebar gets a **Suggested links** section between Backlinks and Outgoing links. Its groups are:

1. **Bridges**
2. **Unlinked mentions**
3. **Nearby** (collapsed by default)

At most 6 items are visible in total.

Each item shows:

- the title and folder;
- the region colour dot;
- the passage that matches: the sentence that will be converted for a mention, or the strongest overlapping sentence for a similar note.

### Refresh

Suggestions load when a note opens, then refresh 2 s after typing stops (debounced) and after each successful save.

For a dirty draft, the client re-runs the shared matcher on its current text, so mentions reflect what is on screen. Lexical similarity uses the last saved version and is labelled "updated on save".

### Link

**Mention**

1. The client checks that `contentHash` equals its current text.
2. If it doesn't, it re-matches with the shared matcher.
3. If the occurrence is gone, it shows "This suggestion is out of date" and writes nothing.

The edit becomes `[[Target]]` when the text equals the title, otherwise `[[Target|text]]`. `|`, `]]` and `#` are escaped, `\|` is used inside table cells, and a path-qualified target is used when the title is ambiguous.

**Similar note**

`[[Target]]` is appended under the vault's Related heading, unless it is already present (idempotent). An existing heading with that text is reused wherever it is in the note. Otherwise the heading is created at the end with one blank line before it.

- The heading is a vault setting (default `## Relacionadas` for a pt-BR vault, `## Related` otherwise). It is never taken from the interface language.
- If the editor has focus, **Insert at cursor** is offered as a secondary action.

**How the edit is applied**

- When the note is open in Live or Source mode, the edit is a CodeMirror transaction that joins undo history (a new editor command).
- In Read mode, or when the note is not open, the client first calls `load(path)`, runs the hash check and re-match against the draft it gets back, then calls `docs.edit`. On its own, `edit` does nothing for a note that isn't loaded.
- Link is disabled while a draft is blocked by a conflict.

A toast with an **Undo** action and a minimum display time confirms each Link. The current notice is a plain string, so the toast is part of phase 1.

**Undo** reverses only the inserted span:

- Inside CodeMirror it is a normal undo step.
- Elsewhere, the client checks that the inserted span is still present and unchanged at its recorded position. If it is, it removes the span through the same edit path. If not, it shows "Can't undo: the note changed since" and leaves the note alone. It never restores a full previous text.

### Dismiss and mute

- **Dismiss** hides the pair permanently. It can be undone from the toast.
- **Never suggest this note** mutes a target everywhere.
- Settings can reset both.
- Offline, Dismiss and mute are queued in IndexedDB under a per-vault `scopedKey('suggestions:…')` prefix and replayed on reconnect.
  - `pendingPrivateWork()` skips that prefix, so these actions never trigger the private-recovery prompt at vault switch or logout.
  - Logging out while offline discards unsent dismissals. This is documented in the user guide: the worst case is that a dismissed suggestion appears again.

### States

| State | What shows |
| --- | --- |
| First use after upgrade | One dismissible line: "Local suggestions from your own notes. Nothing changes until you click Link." |
| Building index | "Finding related notes… 120/430" in the sidebar section only (not the status bar), with partial results. Announced when it starts and finishes. |
| Ready, nothing found | "No suggestions for this note." |
| Mentions only (host limit) | Similar notes hidden, with the reason in Settings. |
| Note changed, not yet saved | Mentions live; similar notes labelled "updated on save". |
| Offline (phase 1) | Unlinked mentions are still computed on the client by the shared matcher, using the titles and aliases of every note from the note list the client already caches (not only notes that were opened). Similar notes show "Available when connected." |
| Offline with cache (phase 2) | Last results, labelled with their time. Cache stored per vault in the private store, cleared at logout. |
| Error | Message with a Retry button. |

### Graph

The **Suggested links** toggle (off by default, global graph only) draws bridges as an overlay. Bridges are never added to the layout, regions or PageRank.

- **Style:** neutral colour with a dash pattern distinct from unresolved nodes, and a legend entry.
- **Hit-testing:** clicking a bridge opens a popover with Link and Dismiss, rather than opening two notes.
- **Accessibility:** the node list gains a "Suggested" filter for keyboard access.
- **Testing:** the region exposes `data-suggested-edge-count`.
- **3D:** uses `LineDashedMaterial`.

### Mobile

- Under 1000 px the links tab shows a count badge.
- The command palette has **Show suggested links**.
- Touch targets are at least 44 px.

### Accessibility and i18n

- After Link or Dismiss, focus moves to the next item, or to the group heading when the group is empty.
- A polite live region announces "Linked to X" and "Dismissed X".
- Buttons carry context ("Link to {v0}").
- Groups use `<details>`.
- Counts use neutral wording ("Mentioned {v0} times") until plural support exists.
- All keys go through `check-i18n`.

### Settings

The settings modal gains a **Suggested links** section with:

- layers on/off;
- content language;
- Related heading;
- plural folding;
- daily-note handling;
- reset dismissals;
- local statistics.

**Precedence.** `NOTESPRIG_SUGGESTIONS=off|mentions|on` is a ceiling set by the host. The interface chooses within it and explains anything that is hidden.

## API

| Endpoint | Behaviour |
| --- | --- |
| `GET /api/suggestions?path=` | Returns `{ mentions[], bridges[], nearby[], duplicates[], index: { state, done, total, generation } }`. |
| `POST /api/suggestions/dismiss` | Body `{ source, target, kind }`. `DELETE` undoes it. |
| `POST /api/suggestions/mute` | Mutes a target. |
| `POST /api/suggestions/rebuild` | Serialized and instance-wide. Protected by `checkOrigin` like other writes. |

Every endpoint is authenticated and validates paths. No endpoint modifies user documents.

## Measuring success

**Offline evaluation.** `npm run eval:suggestions -- <vault>` runs read-only on the **shipped configuration**, not a stand-in. It reports:

- leak-free macro recall@10, overall, across folders and same folder, with bootstrap 95 % intervals;
- **bridge recall@10**: for each held-out link, regions are recomputed with that link removed, using the deterministic region detection, and the link counts as a bridge when its endpoints then fall in different regions. This keeps the hidden link from leaking back through region membership, and it measures the group the product leads with. It covers few pairs, so its interval is always shown;
- comparison with the random and same-folder baselines;
- hub concentration (the share of top-5 slots taken by the top 1 % of notes);
- mention precision on a labelled fixture.

**CI.** A synthetic fixture vault with known links gives fixed expected metrics. It is a regression test, not a quality claim.

**Change gate**

- **Primary.** The paired-bootstrap 95 % interval of the *difference* in overall recall@10 between the new and current configuration must not lie entirely below zero.
- **Secondary.** Bridge recall@10 and across-folder recall@10 may not fall by more than 5 points.
- Hub concentration stays ≤ 3 %.

**Owner metrics.** Kept locally in `.notesprig`, shown in Settings, no telemetry:

- **acceptance rate** per group: Links divided by suggestions actually displayed, each pair counted once per source note;
- dismissal rate, and the share of displayed suggestions left untouched, reported separately;
- the share of new notes with at least one accepted link within 7 days;
- the median time from a note's creation to its first accepted link.

Review after 4 weeks. If bridges acceptance stays under 15 %, narrow the feature.

**Safety tests.** Playwright with request interception shows no note write until Link is clicked. A filesystem test shows hashes and modification times outside `.notesprig` unchanged after indexing and rebuild. Link is tested in Live, Source and Read modes, including Ctrl+Z. Offline is tested with `context.setOffline`, and focus is checked after Dismiss. The browser tests never load a model; phase 3 tests use a stub engine.

**Requirements and performance gates**

| Layers | RAM | Notes |
| --- | --- | --- |
| 1–2 | ≤ 50 MB extra RSS on the 10 k-note fixture | Gates: rebuild ≤ 10 s for 1 k notes on 1 vCPU; ≤ 20 ms event-loop block per save; API p95 during a rebuild within 10 % of idle on a 1 vCPU / 1 GB reference host with a fixed request mix |
| 3 | 2 GB recommended | ~650 MB peak measured; refuses to enable below 1 GB free (cgroup `memory.max` aware) |

Supported platforms are amd64 and arm64. The arm64 smoke test is planned. Raspberry Pi timings will be published before phase 3.

## Rollout

1. **Phase 1: mentions and similar notes (no new dependencies).**
   - Shared text and matcher modules, mutation hook and queue, Layer 1 and Layer 2.
   - Sidebar section, toast with Undo, CodeMirror Link command, dismiss and mute, settings section, states, mobile badge.
   - Evaluation command and scripts, tests, i18n.
   - Vault `contentLanguage` setting, optional plural folding (off by default), first-use line.
   - Documentation:
     - user guide;
     - deployment requirements and a config row for `NOTESPRIG_SUGGESTIONS`;
     - SECURITY (derived index);
     - backup docs (`--exclude-derived`, index size);
     - roadmap entry "Suggested links (local, no provider)" ahead of provider work;
     - CHANGELOG ("new sidebar section after upgrade").
2. **Phase 2: graph and polish.**
   - Graph bridges overlay (2D and 3D), node-list filter.
   - Duplicate-note report, offline result cache.
   - Raspberry Pi timings.
3. **Phase 3: optional semantic engine,** if the evaluation or human ratings justify it.
   - Child-process engine, model distribution and verification, hybrid scoring, chunk index for future search, human rating protocol.
   - Documentation:
     - SECURITY (first outbound request: Hugging Face, only on enable);
     - deployment config row for `NOTESPRIG_MODELS_DIR`;
     - disk use of the models folder.
   - Provider re-ranking follows the AI-provider roadmap item.

## Risks

| Risk | Mitigation |
| --- | --- |
| Noisy suggestions erode trust | CSLS, relative threshold, bridges first, item cap, dismiss and mute, matched passage shown, 4-week acceptance review |
| Edits conflict with drafts or break undo | Hash-checked edits, re-matching, CodeMirror transaction, disabled during conflicts, Undo toast |
| Index corruption or drift | Generation files with checksums, rebuild on mismatch, startup reconciliation |
| Large vaults slow the API | Cached automaton, per-hash results, scan time limits, bounded queue, 10 k-note gate |
| Phase 3 memory pressure | Separate process, RSS watchdog, kill on idle, refuses on small hosts, off by default |
| Removed vault recreated by a job | Jobs cancelled on removal, registration checked before writes |
| Model supply chain | Full-SHA pins, per-file hashes, no remote loading after verification, generic user agent |
| Embeddings or index reveal content | 0600 permissions, documented in SECURITY, trashed notes leave the index through the delete path of the commit hook |
