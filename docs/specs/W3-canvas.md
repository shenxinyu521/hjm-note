# Wave 3 Track 1 Specification — Infinite Whiteboard & Spatial Knowledge Canvas (`W3-canvas`)

## 1. Mission

Build HJM·NOTE's **AFFiNE / Heptabase / Apple Freeform-class Infinite Whiteboard**, seamlessly fusing spatial thinking with live documents and blocks:
- Zoomable/pannable 60fps infinite canvas with subtle dot grid, smart alignment snap guides, minimap, and undo/redo history.
- Sticky notes (5 calibrated OKLCH paper tones), geometric shapes (`rect`, `rounded`, `diamond`, `ellipse`), grouping **Frames** (moving a frame translates its contained nodes), smooth freehand pen strokes (SVG Catmull-Rom/quadratic smoothing), local image cards, and smart magnetic curved connectors/arrows with editable labels.
- **Killer Fusion — Live Embedded Document Cards & Block Cards**: place any document or block from the vault onto the canvas, preview its content, or toggle live inline editing (via a `renderDocument?: (docId: string) => ReactNode` slot for `BlockEditor`) with bidirectional sync!

Read `AGENTS.md` and `docs/DESIGN_SYSTEM.md` (especially Section 6). No new npm dependencies are needed — use React 19, `motion/react`, `lucide-react`, `zod`, `@floating-ui/react`, and high-DPI SVG + GPU-transformed DOM layers.

---

## 2. STRICT Parallel Ownership Boundary (ZERO MERGE CONFLICTS)

You are running in parallel with 2 other Wave 3 Codex Worktree threads.
- **ONLY create/edit files inside these paths**:
  - `src/shared/contracts/canvas.ts`
  - `src/main/features/canvas/**`
  - `src/renderer/features/canvas/**`
  - `tests/unit/canvas*.test.ts`
- **NEVER touch**: `package.json`, `pnpm-lock.yaml`, `src/main/index.ts`, `src/main/ipc/registerHandlers.ts`, `src/main/vault/*`, `src/main/db/*`, `src/preload/index.ts`, `src/shared/ipc.ts`, `src/shared/types.ts`, `src/renderer/App.tsx`, `src/renderer/components/*`, or `src/renderer/stores/*`.

---

## 3. Shared Contract (`src/shared/contracts/canvas.ts`)

Export pure TypeScript domain types, Zod validators, and pure geometry utilities:
- `CanvasViewport`: `{ x: number; y: number; zoom: number }` (`zoom` clamped `[0.15, 3.0]`)
- `CanvasNodeKind`: `'sticky' | 'shape' | 'frame' | 'text' | 'image' | 'drawing' | 'document_card' | 'block_card'`
- `CanvasTone`: `'paper' | 'terracotta' | 'amber' | 'sage' | 'sky' | 'lavender'`
- `CanvasNode`: `{ id: string; canvasId: string; kind: CanvasNodeKind; x: number; y: number; width: number; height: number; zIndex: number; refDocId: string | null; refBlockId: string | null; data: CanvasNodeData; updatedAt: number }`
- `CanvasEdge`: `{ id: string; canvasId: string; sourceNodeId: string; targetNodeId: string; sourceAnchor?: 'auto' | 'top' | 'right' | 'bottom' | 'left'; targetAnchor?: 'auto' | 'top' | 'right' | 'bottom' | 'left'; label: string | null; style: { dashed?: boolean; arrowStart?: boolean; arrowEnd?: boolean; tone?: CanvasTone }; updatedAt: number }`
- `CanvasSummary` & `CanvasDetail` (`canvas`, `nodes`, `edges`)
- Pure geometry helpers (`computeSnapGuides`, `computeSmartAnchorPath`, `getNodesInsideFrame`, `computeBoundingBox`, `screenToCanvas`, `canvasToScreen`, `simplifyStrokePoints`) — all unit-tested!
- `CanvasIpcContract`:
  - `'canvases:list': () => CanvasSummary[]`
  - `'canvases:get': (canvasId: string) => CanvasDetail | null`
  - `'canvases:create': (input: CreateCanvasInput) => CanvasDetail`
  - `'canvases:update': (canvasId: string, patch: UpdateCanvasInput) => CanvasDetail`
  - `'canvases:delete': (canvasId: string) => { ok: true }`
  - `'canvases:saveGraph': (input: SaveCanvasGraphInput) => CanvasDetail` (atomic batch upsert/delete of nodes, edges, and viewport so undo/redo and drags persist cleanly in 1 transaction!)
- Export `canvasArgValidators` (Zod schemas).

---

## 4. Main Process Services (`src/main/features/canvas/`)

1. **`canvasRepo.ts`**:
   - Uses existing `canvases`, `canvas_nodes`, `canvas_edges` tables from `migrations.ts` v1 via `VaultManager` (`manager.db`).
   - Full CRUD + atomic `saveGraph` transaction (reconciling nodes, edges, and `viewport_json`, soft-deleting removed nodes/edges, bumping `revision` and `updated_at`).
   - `ensureShowcaseCanvas(manager: VaultManager)`: Idempotently seeds 1 luxury showcase whiteboard **「知识架构空间板」** (if no active canvases exist) containing:
     - 1 grouping Frame (`核心理念`), 2 calibrated pastel sticky notes, 1 geometric flow shape, 2 live `document_card` nodes referencing the seeded welcome/architecture docs (if present), and clean curved labeled arrows connecting them!
2. **`index.ts`**: Exports `CanvasRepo`, `ensureShowcaseCanvas`, `createCanvasHandlers(manager: VaultManager)`.

---

## 5. Renderer Feature (`src/renderer/features/canvas/`)

**CRITICAL VISUAL QUALITY BAR**: Strictly follow `docs/DESIGN_SYSTEM.md` Section 6 — achieve **Apple Freeform × Craft × Figma** luxury calm:
1. **`CanvasWorkspace.tsx`**:
   - Props:
     ```ts
     export interface CanvasWorkspaceProps {
       canvasId: string
       api?: CanvasApi
       onOpenDocument?: (docId: string, blockId?: string) => void
       renderDocumentCard?: (docId: string) => ReactNode // Optional live BlockEditor slot when user clicks "展开编辑" on a document card!
       onUploadAsset?: (input: SaveAssetInput) => Promise<AssetRecord>
     }
     ```
   - Smooth 60fps infinite pan (Space+drag / middle-mouse / two-finger trackpad scroll) & pinch/Ctrl+wheel zoom centered on cursor using GPU `transform: translate3d(...) scale(...)` + subtle theme-reactive radial dot grid that scales gracefully!
   - **Floating Frosted Bottom Dock** (`backdrop-filter: blur(20px)`, `--shadow-popover`, `motion` `layoutId` active tool pill):
     - Select (`V`), Hand/Pan (`H`), Sticky Note (`S`), Shape (`R`), Frame (`F`), Pen Draw (`P`), Connector (`C`), Add Document/Block Card (`D`), Image (`I`), Undo (`⌘Z`) / Redo (`⇧⌘Z`).
   - **Floating Contextual Style Bar** when 1+ nodes or an edge is selected: low-chroma OKLCH tone swatches (light pastel + dark translucent glass!), shape switcher, line dashed/arrow toggles, layer bring-front/send-back, duplicate, delete.
   - **Smart Alignment Guides**: Crisp `1px` `--accent` alignment snap lines appearing while dragging nodes to align edges/centers with neighbors.
   - **Marquee Box Selection** (`drag on empty canvas`), multi-select group drag, corner resize handles with aspect lock, **Frame auto-containment** (dragging a Frame moves nodes whose center lies inside it!).
   - **Live Document & Block Cards**: Crisp Craft-style floating card with page icon, title, excerpt/live content, `"展开编辑"` toggle (mounts `renderDocumentCard` inside the card if provided!), and `"打开页面 ↗"` jump button. Includes clean floating Picker popover to add any vault document or block onto the canvas!
   - **Bottom-Right Frosted Minimap & Zoom HUD**: Live scaled overview of all nodes + viewport rectangle (click/drag minimap to pan!) + Zoom `%` + Fit-to-Screen (`⇧1`) button.
   - **Zero raw browser controls, zero hardcoded hex colors, flawless OKLCH contrast in `warm-paper`, `crisp-light`, and `deep-obsidian`.**

---

## 6. Verification Checklist

1. `export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"`
2. `pnpm typecheck` passes with **0 errors** (zero `any`, zero renderer boundary violations).
3. Comprehensive Vitest tests in `tests/unit/canvas.test.ts`:
   - Pure geometry: coordinate conversions, snap guide alignment, frame containment, smart curved anchor paths, stroke simplification.
   - `CanvasRepo`: CRUD, atomic `saveGraph` batch upsert/delete & viewport persistence, showcase seeding idempotency, soft delete.
   - Undo/redo canvas command stack unit tests.
4. `pnpm test` passes 100% (all 214 existing tests + your new tests).
5. `pnpm build` passes cleanly.
6. Confirm `git status` shows ONLY files within your allowed paths. Do NOT commit.
