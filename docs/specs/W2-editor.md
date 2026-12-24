# Wave 2 Track 1 Specification — Flagship TipTap Block Editor & Local Asset Store (`W2-editor`)

## 1. Mission

Build HJM·NOTE's flagship Notion/Craft-grade **TipTap (ProseMirror) Block Editor** and **Local Content-Addressed Asset Engine**, replacing M0's plain textarea once wired in.

Read `AGENTS.md` and `docs/DESIGN_SYSTEM.md` first. All required npm packages (`@tiptap/*`, `lowlight`, `katex`, `mermaid`, `@floating-ui/react`, `motion`, `lucide-react`, `zod`) are **already installed** on `main`.

---

## 2. STRICT Parallel Ownership Boundary (ZERO MERGE CONFLICTS)

You are running in parallel with 3 other Codex Worktree threads.
- **ONLY create/edit files inside these paths**:
  - `src/shared/contracts/editor.ts`
  - `src/main/features/editor/**`
  - `src/renderer/features/editor/**`
  - `tests/unit/editor*.test.ts`
  - `tests/unit/assets*.test.ts`
- **NEVER touch**: `package.json`, `pnpm-lock.yaml`, `src/main/index.ts`, `src/main/ipc/registerHandlers.ts`, `src/main/vault/vaultManager.ts`, `src/main/db/*`, `src/preload/index.ts`, `src/shared/ipc.ts`, `src/shared/types.ts`, `src/renderer/App.tsx`, `src/renderer/components/*`, or `src/renderer/stores/*`.
- All integration wiring into `DocumentStage`, `registerHandlers`, `preload`, and custom `hjm-asset://` protocol registration will happen in a unified post-merge integration step.

---

## 3. Shared Contract (`src/shared/contracts/editor.ts`)

Export pure TypeScript types and Zod schemas (zero Node/DOM deps):
- `RichBlockDoc`: ProseMirror JSON document (`{ type: 'doc'; content?: ProseMirrorNode[] }`) where every top-level block node carries a stable `attrs.blockId` (UUIDv7).
- `OutlineHeading`: `{ blockId: string; level: 1 | 2 | 3; text: string; position: number }`
- `AssetRecord`: `{ id: string; sha256: string; filename: string; mimeType: string; sizeBytes: number; relPath: string; url: string; createdAt: number }`
- `SaveRichDocumentInput`: `{ docId: string; content: RichBlockDoc; plainText: string }`
- `SaveAssetInput`: `{ filename: string; mimeType: string; base64Data: string }` (max 25 MB, validated by Zod)
- `EditorIpcContract`:
  - `'editor:saveRichContent': (input: SaveRichDocumentInput) => DocumentDetail`
  - `'assets:save': (input: SaveAssetInput) => AssetRecord`
  - `'assets:get': (assetId: string) => AssetRecord | null`
  - `'assets:list': () => AssetRecord[]`
- Export `editorArgValidators` (Zod tuple schemas matching `EditorIpcContract`) and `extractOutlineFromDoc(doc: RichBlockDoc): OutlineHeading[]` + `extractPlainTextFromDoc(doc: RichBlockDoc): string` + `markdownToRichDoc(markdown: string): RichBlockDoc` (clean lossless converter so existing M0 seeded documents open seamlessly in TipTap!).

---

## 4. Main Process Services (`src/main/features/editor/`)

1. **`assetService.ts`**:
   - Takes `VaultManager` (use `manager.db` and `manager.vaultRoot`).
   - Computes SHA-256 of incoming buffer; deduplicates against `assets` table (`sha256 UNIQUE`).
   - Writes binary file safely under `<vaultRoot>/assets/<sha256.slice(0,2)>/<sha256>.<ext>` (prevent path traversal, validate extension/mimeType).
   - Returns `AssetRecord` with `url: 'hjm-asset://' + asset.id`.
   - Exports `resolveAssetFilePath(manager: VaultManager, assetId: string): { filePath: string; mimeType: string } | null` so `src/main/index.ts` can wire `protocol.handle('hjm-asset', ...)` in 5 lines during integration.
2. **`richDocumentService.ts`**:
   - `saveRichContent(manager: VaultManager, input: SaveRichDocumentInput): DocumentDetail`:
     - Atomic SQLite transaction updating `documents.content_json`, `documents.plain_text`, `documents.word_count`, `documents.revision`, `documents.updated_at`.
     - Synchronizes top-level blocks in `blocks` table preserving each block's `attrs.blockId` (UUIDv7) and Fractional Index `rank`, soft-deleting removed blocks, and updating BOTH `documents_fts_trigram` and `documents_fts_unicode`!
3. **`index.ts`**:
   - Exports `AssetService`, `RichDocumentService`, `createEditorHandlers(manager: VaultManager)`, `resolveAssetFilePath`.

---

## 5. Renderer Feature (`src/renderer/features/editor/`)

**CRITICAL VISUAL QUALITY BAR**: Strictly follow `docs/DESIGN_SYSTEM.md` (especially **Section 6: Luxury Craftsmanship & Anti-Slop Rules**). Every popup, handle, callout, code block, table, and lightbox must achieve Craft × Notion flagship macOS finish — zero raw browser controls, frosted elevated popovers, `motion/react` spring animations, progressive disclosure on hover, and flawless OKLCH contrast across `warm-paper`, `crisp-light`, and `deep-obsidian`. (`editor.css` imported inside feature):

1. **Core `<BlockEditor />` Component (`BlockEditor.tsx`)**:
   - Props:
     ```ts
     export interface BlockEditorProps {
       docId: string
       initialContent: RichBlockDoc | null
       fallbackMarkdown?: string
       editable?: boolean
       extraExtensions?: AnyExtension[] // Plug-in slot for W2-knowledge ([[WikiLink]], ((BlockRef)), Transclusion) & W2-database (inline DB)
       onSaveRichContent: (input: SaveRichDocumentInput) => void | Promise<void>
       onUploadAsset?: (input: SaveAssetInput) => Promise<AssetRecord>
       onOutlineChange?: (headings: OutlineHeading[]) => void
       onActiveHeadingChange?: (blockId: string | null) => void
       scrollToBlockId?: string | null
     }
     ```
   - Automatically migrates legacy M0 `fallbackMarkdown` (or M0 `{ type: 'doc', content: [{ type: 'paragraph', text }] }` JSON) via `markdownToRichDoc` on first load if needed!
   - **Chinese IME Safety (CRITICAL)**: Never fire `/` slash menu, Enter-split tricks, or keyboard shortcuts while `event.isComposing` is true!

2. **Full TipTap Extension Suite (`extensions/`)**:
   - **`BlockIdExtension`**: Ensures every top-level block (`paragraph`, `heading`, `bulletList`, `orderedList`, `taskList`, `blockquote`, `callout`, `toggleBlock`, `columns`, `codeBlock`, `mathBlock`, `mermaidBlock`, `table`, `imageBlock`) gets a unique UUIDv7 `blockId` attribute (also regenerates duplicate IDs on copy/paste!).
   - **StarterKit + Typography + Placeholder + Link + Underline + Highlight (multicolor)** + **TaskList / TaskItem** (nested checkboxes with smooth check feedback).
   - **`CalloutNode` (React NodeView)**: Clickable icon picker + 5 tones (`note`, `info`, `tip`, `warn`, `danger`) styled with subtle OKLCH tints.
   - **`ToggleNode` (React NodeView)**: Smooth chevron rotate + collapsible nested content body.
   - **`ColumnsNode` & `ColumnNode`**: 2-column / 3-column / 4-column responsive flex layout with subtle hover controls to add/remove columns.
   - **`CodeBlockNode` (React NodeView + `lowlight`)**: Language searchable dropdown (`typescript`, `javascript`, `python`, `rust`, `go`, `sql`, `bash`, `json`, `markdown`, `html`, `css`, `plaintext`), copy-to-clipboard button with checkmark feedback, crisp monospace code typography.
   - **`MathInlineNode` & `MathBlockNode` (KaTeX)**: Click to open clean LaTeX input popover with instant rendered preview & friendly error message for invalid LaTeX.
   - **`MermaidBlockNode` (Mermaid)**: Toggle between live SVG preview and source code editor; adapts cleanly to `data-theme="deep-obsidian"` vs light themes; catches syntax errors gracefully without crashing the editor.
   - **Resizable Table** (`@tiptap/extension-table` + row/cell/header): contextual mini toolbar when cursor inside table (add/delete row/col, toggle header row, delete table).
   - **`ImageBlockNode` (React NodeView)**: Supports drag-drop & paste of image files (calls `onUploadAsset`), resize width slider/handle, caption input, and click-to-open **Lightbox overlay** (`motion` spring zoom).

3. **Floating UI & Block Controls (`components/`)**:
   - **`SlashCommandMenu.tsx`** (`@floating-ui/react` + `motion`): Triggered by `/` at line start or after space; fuzzy searchable in **both Chinese & English** (e.g., `标题`, `h1`, `待办`, `todo`, `提示`, `callout`, `折叠`, `toggle`, `两栏`, `columns`, `代码`, `code`, `公式`, `math`, `图表`, `mermaid`, `表格`, `table`, `图片`, `image`, `分割线`, `hr`); full ArrowUp/ArrowDown/Enter/Esc keyboard navigation.
   - **`SelectionBubbleToolbar.tsx`**: Floating pill on non-empty text selection: Turn-Into selector, Bold, Italic, Underline, Strike, Inline Code, Highlight swatch popover, Link input popover.
   - **`BlockHandleGutter.tsx`**: Hovering any top-level block reveals subtle left gutter `+` (insert paragraph & open slash menu) and `⋮⋮` drag handle (supports dragging block to reorder with crisp horizontal insertion beam + clicking opens block action menu: Turn Into, Duplicate, Copy Block Ref `((blockId))`, Delete).

4. **Barrel Export (`src/renderer/features/editor/index.ts`)**:
   - Exports `BlockEditor`, `BlockEditorProps`, `SlashCommandMenu`, `ImageLightbox`, `createBaseExtensions`, and editor CSS import.

---

## 6. Verification Checklist (Must All Pass Before Finishing)

1. Run with Node 24 PATH: `export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"`
2. `pnpm typecheck` passes with **0 errors** (no `any`).
3. Write thorough Vitest unit/integration tests under `tests/unit/editor.test.ts` and `tests/unit/assets.test.ts`:
   - `markdownToRichDoc` converts M0 welcome content (headings, paragraphs, bullets, inline bold/code/wikilinks) into valid TipTap JSON with unique UUIDv7 `blockId`s.
   - `extractOutlineFromDoc` and `extractPlainTextFromDoc` handle nested nodes (callouts, toggles, columns, tables, task lists).
   - `RichDocumentService.saveRichContent` persists rich JSON, reconciles `blocks` table with preserved `blockId`s and Fractional Index ranks, updates FTS5 trigram + unicode indexes, and survives round-trip search.
   - `AssetService` deduplicates identical buffers by SHA-256, rejects oversized/traversal inputs, resolves stored file paths cleanly.
4. `pnpm test` passes 100% (all existing 41 M0 tests + your new tests).
5. `pnpm build` passes cleanly.
6. Confirm `git status` shows ONLY files within your allowed paths. Do NOT commit unless asked (leave clean changes in your worktree branch for coordinator review).
