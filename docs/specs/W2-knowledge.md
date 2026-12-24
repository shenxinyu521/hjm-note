# Wave 2 Track 3 Specification — Bidirectional Links, Block Transclusion & 60fps Knowledge Graph (`W2-knowledge`)

## 1. Mission

Deliver HJM·NOTE's **Obsidian + SiYuan** knowledge network core:
1. Automatic parsing & indexing of **`[[WikiLinks]]`**, **`[[Page|Alias]]`**, **`((BlockRefs))`**, and **Live Embeds (`![[Page]]` / `!((blockId))`)**.
2. **TipTap Knowledge Extension Pack** (`[[` document autocomplete + create-new, `((` vault-wide block search, clickable WikiLink & BlockRef chips, and **Live Block Transclusion Cards** with circular-reference protection).
3. **Backlinks & Unlinked Mentions Inspector** (grouped backlinks with highlighted context snippets + one-click link conversion for unlinked mentions).
4. **60fps High-DPI Interactive Knowledge Graph** (`d3-force` + HTML5 Canvas) in both **Global Graph View** and **Right-Inspector Local Graph Widget (1-hop / 2-hop)**.

Read `AGENTS.md` and `docs/DESIGN_SYSTEM.md` first. All required packages (`d3-force`, `@types/d3-force`, `@tiptap/react`, `@tiptap/pm`, `@tiptap/suggestion`, `@floating-ui/react`, `motion`, `lucide-react`, `zod`) are **already installed** on `main`.

---

## 2. STRICT Parallel Ownership Boundary (ZERO MERGE CONFLICTS)

You are running in parallel with 3 other Codex Worktree threads.
- **ONLY create/edit files inside these paths**:
  - `src/shared/contracts/knowledge.ts`
  - `src/main/features/knowledge/**`
  - `src/renderer/features/knowledge/**`
  - `tests/unit/knowledge*.test.ts`
- **NEVER touch**: `package.json`, `pnpm-lock.yaml`, `src/main/index.ts`, `src/main/ipc/registerHandlers.ts`, `src/main/vault/vaultManager.ts`, `src/main/db/*`, `src/preload/index.ts`, `src/shared/ipc.ts`, `src/shared/types.ts`, `src/renderer/App.tsx`, `src/renderer/components/*`, or `src/renderer/stores/*`.

---

## 3. Shared Contract (`src/shared/contracts/knowledge.ts`)

Export pure TypeScript types, parsers, and Zod schemas:
- `LinkKind = 'wikilink' | 'block_ref' | 'embed_doc' | 'embed_block'`
- `ParsedLink`: `{ kind: LinkKind; raw: string; targetTitle?: string; alias?: string; targetBlockId?: string; sourceBlockId?: string | null }`
- `BacklinkItem`: `{ linkId: string; kind: LinkKind; sourceDocId: string; sourceTitle: string; sourceIcon: string | null; sourceBlockId: string | null; snippet: string; updatedAt: number }`
- `UnlinkedMention`: `{ sourceDocId: string; sourceTitle: string; sourceIcon: string | null; blockId: string | null; snippet: string; matchText: string }`
- `BlockSearchHit`: `{ blockId: string; docId: string; docTitle: string; docIcon: string | null; blockType: string; plainText: string }`
- `TransclusionPayload`: `{ found: boolean; blockId?: string; docId: string; docTitle: string; docIcon: string | null; blockType?: string; contentJson?: unknown; plainText: string; backlinkCount: number }`
- `GraphNode`: `{ id: string; kind: 'document' | 'tag'; label: string; icon: string | null; degree: number; group: string | null; wordCount: number }`
- `GraphEdge`: `{ source: string; target: string; kind: LinkKind | 'tag' }`
- `GraphData`: `{ nodes: GraphNode[]; edges: GraphEdge[] }`
- `GraphQueryOptions`: `{ centerDocId?: string; depth?: 1 | 2; includeTags?: boolean; includeOrphans?: boolean; tagId?: string; search?: string }`
- `KnowledgeIpcContract`:
  - `'knowledge:syncDocumentLinks': (docId: string) => { syncedCount: number }`
  - `'knowledge:getBacklinks': (docId: string) => { backlinks: BacklinkItem[]; unlinkedMentions: UnlinkedMention[]; blockBacklinkCounts: Record<string, number> }`
  - `'knowledge:linkMention': (input: { sourceDocId: string; targetDocId: string; targetTitle: string }) => { updated: boolean }`
  - `'knowledge:searchBlocks': (query: string, limit?: number) => BlockSearchHit[]`
  - `'knowledge:resolveTransclusion': (input: { docId?: string; blockId?: string }) => TransclusionPayload`
  - `'knowledge:getGraph': (options?: GraphQueryOptions) => GraphData`
- Export pure `parseLinksFromText(text: string): ParsedLink[]` and `extractLinksFromRichDoc(doc: unknown): ParsedLink[]` (supporting BOTH raw Markdown syntax `[[Title]]`, `[[Title|Alias]]`, `![[Title]]`, `((uuidv7))`, `!((uuidv7))` AND TipTap structured link/embed nodes!) + `knowledgeArgValidators`.

---

## 4. Main Process Services (`src/main/features/knowledge/`)

1. **`linkRepo.ts`**:
   - `syncDocumentLinks(db: Connection, docId: string)`:
     - Reads the document's `content_json`, `plain_text`, and active `blocks`.
     - Extracts all outgoing links (WikiLinks resolved case-insensitively by active document `title`, BlockRefs resolved via `blocks.id -> blocks.doc_id`).
     - Transactionally replaces active outgoing rows in `links` table for `source_doc_id = docId` (prevents duplicates, ignores self-loop noise where appropriate while supporting intra-doc block refs).
   - `getBacklinks(db: Connection, docId: string)`:
     - Returns grouped `BacklinkItem[]` with clean contextual snippet from the referencing block/paragraph.
     - Computes `blockBacklinkCounts: Record<string, number>` (count of incoming refs per `target_block_id`).
     - Computes `unlinkedMentions`: searches active documents (excluding `docId` and docs already linking to `docId` on that exact match) whose `plain_text` contains the current document's title (skipping empty or 1-char titles to avoid noise).
   - `linkMention(manager: VaultManager, input)`: Converts first unlinked occurrence of `targetTitle` in `sourceDocId` into `[[targetTitle]]`, updates the document, and re-syncs links!
   - `searchBlocks(db: Connection, query: string, limit = 20)`: Fast search across `blocks` joined with active `documents` (supports Chinese & English substring matching).
   - `resolveTransclusion(db: Connection, input)`: Returns `TransclusionPayload` for either a specific `blockId` or document summary/excerpt, plus live `backlinkCount`.
2. **`graphService.ts`**:
   - `getGraph(db: Connection, options: GraphQueryOptions = {}): GraphData`:
     - Builds Global Graph from active `documents`, `links`, and (when `includeTags: true`) `tags` + `document_tags`.
     - When `centerDocId` is set, runs BFS up to `depth` (`1` or `2`) to build a crisp Local Graph!
     - Filters by `includeOrphans`, `tagId`, and `search`.
     - Assigns `group` from each document's primary tag or top-level root folder so clusters color naturally.
3. **`index.ts`**:
   - Exports `LinkRepo`, `GraphService`, `createKnowledgeHandlers(manager: VaultManager)`.

---

## 5. Renderer Feature (`src/renderer/features/knowledge/`)

**CRITICAL VISUAL QUALITY BAR**: Strictly follow `docs/DESIGN_SYSTEM.md` (especially **Section 6: Luxury Craftsmanship & Anti-Slop Rules**). Every WikiLink pill, suggestion popover, Transclusion editorial card, backlink snippet, and `d3-force` Canvas graph must achieve Obsidian × Arc × Craft flagship macOS finish — smooth opacity easing on hover spotlight, zoom-aware anti-aliased labels, frosted floating HUD controls, `motion/react` spring popovers, and seamless live adaptation to all 3 OKLCH themes:

1. **`createKnowledgeExtensions.ts`** (Clean TipTap plugin pack ready to pass into `BlockEditor.extraExtensions`):
   - `WikiLinkNode`: Inline styled pill (`[[Title]]` / alias) with hover preview tooltip and click-to-open callback.
   - `BlockRefNode`: Inline subtle badge (`((block excerpt))`) with click-to-jump to target doc & block.
   - `TransclusionCardNode`: Block-level live embed card (`!((blockId))` or `![[docId]]`) with subtle left accent bar, source page header & jump button, rendered content body, live refresh when source updates, and explicit **circular-embed detection** (`检测到循环引用`)!
   - `[[` Suggestion popup (`@floating-ui/react`): Fuzzy searches vault documents + offers `新建页面「<query>」` when no exact match exists; respects Chinese IME `isComposing`!
   - `((` Suggestion popup (`@floating-ui/react`): Live searches vault blocks (`searchBlocks`), lets user insert either **引用芯片 (Block Ref)** or **实时嵌入卡片 (Live Embed)**.
2. **`BacklinksPanel.tsx`**:
   - Upgrade for the Right Inspector's `连接` tab!
   - Top collapsible **Local Graph Mini-Widget** (with 1-hop / 2-hop toggle and "在主视图打开全局图谱" button).
   - **反向链接 (Linked Mentions)** section: grouped by source page with highlighted snippet & click-to-open.
   - **未链接提及 (Unlinked Mentions)** section: shows matched snippets with one-click `转为双链` button.
3. **`KnowledgeGraphView.tsx` & `LocalGraphWidget.tsx`**:
   - Built with **`d3-force`** + **High-DPI (`devicePixelRatio`) HTML5 Canvas** for silky 60fps pan, zoom (mouse wheel & zoom buttons), drag-pin node, fit-to-view, and click-to-open!
   - Dynamically reads computed CSS custom properties (`--bg-canvas`, `--text-primary`, `--text-secondary`, `--accent`, `--border-strong`) so switching between `warm-paper`, `crisp-light`, and `deep-obsidian` immediately updates graph colors!
   - Hovering any node smoothly highlights the node + its 1-hop edges/neighbors and dims unrelated nodes; displays clean crisp labels scaled by zoom level.
   - Sleek floating control popover in Global Graph: search filter, toggle Tags, toggle Orphans, force sliders (斥力 / 连线距离 / 中心引力), node/edge counter.
4. **Barrel Export (`src/renderer/features/knowledge/index.ts`)**: Exports `createKnowledgeExtensions`, `BacklinksPanel`, `KnowledgeGraphView`, `LocalGraphWidget`, `TransclusionCard`, and CSS.

---

## 6. Verification Checklist (Must All Pass Before Finishing)

1. Run with Node 24 PATH: `export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"`
2. `pnpm typecheck` passes with **0 errors** (no `any`).
3. Write thorough Vitest tests in `tests/unit/knowledge.test.ts`:
   - Parsing `[[Page]]`, `[[Page|Alias]]`, `![[Page]]`, `((blockId))`, `!((blockId))` from both Markdown text and TipTap JSON.
   - `LinkRepo.syncDocumentLinks`: inserts/updates/removes links transactionally, resolves Chinese titles, resolves block IDs to parent documents.
   - `LinkRepo.getBacklinks`: returns backlinks, accurate `blockBacklinkCounts`, and detects `unlinkedMentions` without false positives on already-linked titles.
   - `LinkRepo.linkMention`: converts unlinked mention to `[[Title]]` and refreshes links.
   - `GraphService.getGraph`: global graph with/without tags & orphans, and local BFS graph at depth 1 vs depth 2.
4. `pnpm test` passes 100% (all existing 41 M0 tests + your new tests).
5. `pnpm build` passes cleanly.
6. Confirm `git status` shows ONLY files within your allowed paths. Do NOT commit.
