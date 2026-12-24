# HJM·NOTE Engineering Constitution (AGENTS.md)

You are implementing **HJM·NOTE**, a flagship, Local-First desktop knowledge studio for macOS (cross-platform ready via Electron), fusing the strengths of Notion (block editor + multi-view databases), Obsidian (local vault + bidirectional links + knowledge graph), SiYuan/AFFiNE (block-level transclusion + infinite canvas), and Craft (refined editorial typography & native desktop craftsmanship).

## 1. Runtime & Toolchain (CRITICAL)

- Default shell `PATH` may point to legacy Node v14. **Always** prepend Node 24 before running Node/pnpm commands:
  ```bash
  export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"
  ```
- Package manager: **pnpm** (bundled with Node 24). Never commit `package-lock.json` or `yarn.lock`.
- Language: **TypeScript (`strict: true`)** across `src/main`, `src/preload`, `src/renderer`, and `src/shared`. No `any` unless explicitly justified at an untyped boundary and immediately narrowed.
- SQLite engine: Prefer Node 24 / Electron built-in **`node:sqlite` (`DatabaseSync`)** with WAL mode and FTS5 (`trigram` + `unicode61`), avoiding native ABI rebuild issues between Vitest and Electron.

## 2. Architectural Boundaries

```text
src/
├── shared/          # Pure TypeScript domain models, IPC channel contracts, Zod/type validators, fractional indexing, UUIDv7
├── main/            # Electron main process: window lifecycle, menus, Vault FS, SQLite DB & migrations, services, IPC handlers
├── preload/         # Minimal contextBridge exposing typed `window.hjmnote` API (contextIsolation: true, nodeIntegration: false)
└── renderer/        # React 19 UI: design tokens, Zustand stores, workspace shell, editor, databases, canvas, graph
```

Strict rules:
- `src/renderer` MUST NEVER import Electron, `fs`, `path`, or `node:sqlite`. All persistence and OS integration goes through `window.hjmnote`.
- `src/shared` MUST have zero Node/Electron/DOM dependencies so it imports cleanly in main, preload, renderer, and tests.
- Every persistent entity uses **UUIDv7** IDs, `created_at`, `updated_at`, `deleted_at` (soft delete), and `revision` (integer) so future CRDT sync and AI indexing plug in without schema rewrites.
- All user-initiated mutations follow **Optimistic UI** in the renderer backed by atomic SQLite transactions in main.

## 3. Design & Interaction Quality Bar

Read `docs/DESIGN_SYSTEM.md` before writing UI code. Non-negotiables:
- Follow the exact OKLCH semantic tokens defined in `docs/DESIGN_SYSTEM.md` (Warm Paper Light default, Crisp Light, Deep Obsidian Dark). Never hardcode random hex colors or generic purple/blue AI-template gradients.
- Use `motion/react` spring physics for interactive transitions (sidebar collapse, tab indicator, modal/popover entrance, press feedback). Respect `prefers-reduced-motion`.
- macOS desktop polish: `titleBarStyle: 'hiddenInset'`, drag region (`-webkit-app-region: drag`) with non-draggable interactive controls (`no-drag`), generous traffic-light clearance (`pl-[78px]` when sidebar collapsed or inside top rail), crisp 1px borders, clean keyboard focus rings.
- All core actions must be keyboard-accessible and registered in the Command Palette (`⌘K`).

## 4. Verification & Testing Rules

- Every main-process service, SQLite migration, FTS5 search query, and shared utility must have Vitest unit/integration tests under `tests/unit/`.
- Keep Electron E2E smoke tests under `tests/e2e/` runnable headlessly/on macOS via Playwright.
- Before reporting any task complete, verify `pnpm typecheck`, `pnpm test`, and `pnpm build` (whenever `node_modules` is installed).
