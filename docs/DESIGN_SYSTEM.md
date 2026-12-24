# HJM·NOTE Design System Specification

> **Aesthetic Direction**: **Craft-grade Warm Editorial Minimalism** (default) with a **Linear-inspired Crisp Minimal** light variant and a **Deep Obsidian** dark mode. Calm, tactile, typographically disciplined, zero visual noise, built for hours of deep thinking on macOS Retina displays.

---

## 1. Color System (OKLCH Semantic Tokens)

All colors are defined via CSS custom properties in `src/renderer/styles/tokens.css` using OKLCH for perceptual uniformity across themes.

### 1.1 Theme: `warm-paper` (Default Light)
- `--bg-canvas`: `oklch(0.985 0.006 85)` — Warm fine cotton paper for reading & writing
- `--bg-sidebar`: `oklch(0.962 0.008 82)` — Subtle warm stone sidebar surface (pairs with macOS vibrancy)
- `--bg-elevated`: `oklch(0.996 0.003 85)` — Cards, popovers, command palette
- `--bg-hover`: `oklch(0.935 0.010 82)` — Tactile warm hover fill
- `--bg-active`: `oklch(0.912 0.014 80)` — Active tree item / pressed surface
- `--border-subtle`: `oklch(0.905 0.008 82)` — Hairline structural dividers
- `--border-strong`: `oklch(0.845 0.012 80)` — Inputs, badges, focus framing
- `--text-primary`: `oklch(0.215 0.012 65)` — Deep warm charcoal ink (never harsh `#000`)
- `--text-secondary`: `oklch(0.465 0.012 70)` — Metadata, breadcrumbs, secondary labels
- `--text-muted`: `oklch(0.615 0.010 75)` — Placeholders, timestamps, shortcut hints
- `--accent`: `oklch(0.555 0.145 45)` — Refined burnt terracotta / amber ink accent
- `--accent-soft`: `oklch(0.942 0.032 55)` — Subtle selection / active chip tint
- `--accent-foreground`: `oklch(0.990 0.004 85)` — Text on accent surfaces
- `--danger`: `oklch(0.575 0.195 25)` — Destructive actions
- `--success`: `oklch(0.565 0.135 152)` — Synced/saved/done indicators

### 1.2 Theme: `crisp-light` (Linear Minimal Light)
- `--bg-canvas`: `oklch(0.995 0.002 250)`
- `--bg-sidebar`: `oklch(0.972 0.003 250)`
- `--bg-elevated`: `oklch(1.0 0 0)`
- `--bg-hover`: `oklch(0.946 0.004 250)`
- `--bg-active`: `oklch(0.922 0.006 250)`
- `--border-subtle`: `oklch(0.915 0.004 250)`
- `--border-strong`: `oklch(0.845 0.006 250)`
- `--text-primary`: `oklch(0.185 0.008 260)`
- `--text-secondary`: `oklch(0.460 0.010 260)`
- `--text-muted`: `oklch(0.610 0.008 260)`
- `--accent`: `oklch(0.520 0.165 255)` — Crisp cobalt ink
- `--accent-soft`: `oklch(0.945 0.025 255)`
- `--accent-foreground`: `oklch(0.995 0 0)`

### 1.3 Theme: `deep-obsidian` (Dark Mode)
- `--bg-canvas`: `oklch(0.175 0.008 260)` — Rich charcoal slate (low eye strain)
- `--bg-sidebar`: `oklch(0.150 0.008 260)` — Slightly deeper rail for clean hierarchy
- `--bg-elevated`: `oklch(0.210 0.010 260)` — Floating panels, command palette, popovers
- `--bg-hover`: `oklch(0.245 0.010 260)`
- `--bg-active`: `oklch(0.280 0.014 258)`
- `--border-subtle`: `oklch(0.255 0.010 260)`
- `--border-strong`: `oklch(0.340 0.012 260)`
- `--text-primary`: `oklch(0.935 0.006 85)` — Warm off-white ink
- `--text-secondary`: `oklch(0.715 0.008 260)`
- `--text-muted`: `oklch(0.545 0.008 260)`
- `--accent`: `oklch(0.710 0.135 55)` — Luminous warm amber-gold in dark mode
- `--accent-soft`: `oklch(0.275 0.045 55)`
- `--accent-foreground`: `oklch(0.165 0.010 60)`

---

## 2. Typography & CJK Editorial Craft

- **UI Font Stack**: `-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif`
- **Document Editorial Stack** (toggleable between Sans / Serif / Mono per page):
  - Sans (default): `-apple-system, "SF Pro Display", "PingFang SC", "Noto Sans SC", sans-serif`
  - Serif: `"New York", "Iowan Old Style", "Songti SC", "Noto Serif SC", Georgia, serif`
  - Mono: `"SF Mono", "JetBrains Mono", ui-monospace, Menlo, monospace`
- **Type Scale**:
  - Page Title (H0): `34px / 1.22`, weight `700`, tracking `-0.025em`
  - H1: `24px / 1.3`, weight `650`, tracking `-0.02em`
  - H2: `19px / 1.38`, weight `600`, tracking `-0.015em`
  - H3: `16px / 1.45`, weight `600`
  - Document Body: `15.5px / 1.75` (optimal Chinese + English long-form reading line height), max readable line width `740px` (or Full Width toggle)
  - Sidebar / UI Label: `13px / 1.4`, weight `450` (active `550`)
  - Caption / Kbd / Badge: `11.5px / 1.3`, `tabular-nums` for counts & timestamps

---

## 3. Geometry, Spacing & Elevation

- **Base Grid**: `4px` unit (`4, 8, 12, 16, 20, 24, 32, 48`).
- **Nested Border Radius Rule**: Outer radius = Inner radius + Padding.
  - Window / Dialog: `14px`
  - Elevated Popover / Command Palette: `12px` (inner items `8px` with `4px` container padding)
  - Cards / Callouts: `10px`
  - Buttons / Tree Rows / Tabs: `7px`
  - Kbd chips / Badges: `5px`
- **Layered Ambient Elevation**:
  - `--shadow-popover`: `0 1px 2px oklch(0 0 0 / 0.06), 0 8px 24px -4px oklch(0 0 0 / 0.10), 0 0 0 1px var(--border-subtle)`
  - `--shadow-modal`: `0 4px 12px oklch(0 0 0 / 0.08), 0 24px 56px -12px oklch(0 0 0 / 0.22), 0 0 0 1px var(--border-strong)`
  - Dark mode overlays add a subtle top inner hairline highlight: `inset 0 1px 0 oklch(1 0 0 / 0.05)`.

---

## 4. Motion Language (`motion/react` Spring Physics)

No sluggish linear fades. Every transition feels immediate, crisp, and interruptible:
- `SPRING_SNAPPY`: `{ type: "spring", stiffness: 520, damping: 36, mass: 0.7 }` — Tabs active indicator (`layoutId`), button micro-press, popover open.
- `SPRING_PANEL`: `{ type: "spring", stiffness: 380, damping: 34, mass: 0.85 }` — Left sidebar / Right inspector collapse & expand.
- `SPRING_MODAL`: `{ type: "spring", stiffness: 460, damping: 34, mass: 0.75 }` — Command Palette (`⌘K`), Quick Switcher (`⌘O`), Vault modal.
- Press micro-feedback on interactive icon/action buttons: `active:scale-[0.97] transition-transform duration-75`.
- Respect `@media (prefers-reduced-motion: reduce)` by collapsing spatial travel to instant opacity.

---

## 5. Desktop Chrome & Micro-Interaction Checklist

- **macOS Titlebar (`38px` height)**:
  - `titleBarStyle: 'hiddenInset'`, traffic lights positioned cleanly at `{ x: 14, y: 12 }`.
  - When left sidebar is open, the sidebar top header (`38px`) reserves `76px` left clearance for traffic lights and provides a `-webkit-app-region: drag` strip plus the collapse toggle.
  - When left sidebar is collapsed, the center tab bar automatically shifts right (`pl-[78px]`) via smooth spring transition so traffic lights never collide with tabs or controls.
- **Zero-clutter Empty States & Loading**: Clean typography, keyboard shortcut hints (`⌘N`, `⌘K`, `⌘O`), never raw JSON dumps or ugly spinners.
- **Keyboard Focus Visibility**: `:focus-visible` shows a `2px` offset ring in `--accent` at 45% opacity; mouse clicks never show ugly browser outlines.

---

## 6. Luxury Craftsmanship & Anti-Slop Rules (Wave 2+ Complex Surfaces)

HJM·NOTE must look and feel like a **flagship \$15/month macOS studio product (Craft × Linear × Notion × Arc)** — NEVER like a generic engineer prototype or cheap AI-generated admin template. Every Wave 2+ UI component MUST obey these standards:

### 6.1 Universal Luxury Guardrails (Hard Red Lines)
- **Zero raw browser chrome**: Never ship unstyled `<select>`, `<input type="checkbox">`, `<input type="date">`, or harsh browser scrollbars/focus outlines. Build crisp token-styled custom controls (or Radix primitives) with tactile press feedback (`active:scale-[0.97]`) and `motion/react` transitions.
- **Progressive disclosure (calm by default)**: Hide secondary row actions, block handles, column resize grips, and card quick-buttons until hover or focus (`opacity: 0` → `opacity: 1` over `120ms`). An idle document or database should feel spacious, editorial, and serene.
- **Low-chroma calibrated semantic palette** (for Status / Select / Callout / Tag pills):
  - Never use harsh primary RGB/hex colors (`#ef4444`, `#3b82f6`, `#22c55e`, `#a855f7`).
  - Use subtle OKLCH pastel surface + deeper matching ink in light themes (e.g., surface `L=0.93–0.95, C=0.025–0.045`, text `L=0.38–0.46, C=0.09–0.13`) and dark translucent glass tint + luminous ink in `deep-obsidian` (surface `L=0.25–0.28, C=0.035–0.055`, text `L=0.78–0.85, C=0.09–0.13`).
- **Every overlay/state change is spring-animated**:
  - Slash menu, bubble toolbar, filter/sort popovers, select pickers: `motion` scale `0.97 → 1` + `y: 4 → 0` + opacity `0 → 1` with `SPRING_SNAPPY`.
  - Side-peek drawers, modals, lightbox: `AnimatePresence` + `SPRING_MODAL` / `SPRING_PANEL` with frosted backdrop (`backdrop-filter: blur(12px)`).
  - Tab bars & view switchers: shared `layoutId` spring pill/underline indicator.

### 6.2 Per-Surface Visual Excellence Standards
1. **Block Editor (`W2-editor`)**:
   - Slash Menu & Bubble Toolbar: Frosted `--bg-elevated` surface (`--shadow-popover`, `12px` radius, `4px` inner padding, `8px` active item radius), categorized micro-headings (`11px`, `--text-muted`), `28px` bordered icon tiles, right-aligned shortcut hints.
   - Left Block Gutter: Whisper-quiet `+` and `⋮⋮` handles that fade in cleanly on block hover without shifting text alignment; dragging shows a crisp `2px` `--accent` insertion beam with a `6px` circular cap.
   - Callouts / Code Blocks / Toggles / Math / Mermaid: Calm `10px` rounded cards with `1px` `--border-subtle`, generous internal breathing room (`14px 16px`), subtle floating language/copy controls in code blocks, smooth chevron spring rotation on toggles.
2. **Split Workbench, Tree DnD & Daily Calendar (`W2-workbench`)**:
   - Split Panes: `1px` `--border-subtle` dividers that smoothly highlight to `--accent` on hover/drag; active pane has crisp tab text & `layoutId` pill while inactive panes subtly recede (`--text-secondary`).
   - Tree Drag-and-Drop: Elevated translucent drag pill (`scale: 1.02`, `--shadow-popover`) + razor-sharp `2px` `--accent` insertion beam with left circular cap (or soft `--accent-soft` highlight when dropping inside a folder).
   - Daily Calendar: Apple/Craft-grade calm grid with `tabular-nums`, circular `26px` date cells, `4px` terracotta dot under active daily-note dates, hairline ring on today.
3. **Knowledge Network & Graph (`W2-knowledge`)**:
   - WikiLinks: Editorial inline link in `--accent` with soft underline + tiny `↗` icon (never garish default blue links).
   - Transclusion Cards: Refined editorial excerpt card with `2.5px` `--accent` left rail, subtle warm background tint, whisper-quiet source breadcrumb + jump button.
   - Knowledge Graph Canvas: Crisp high-DPI (`devicePixelRatio`) antialiasing, smooth animated hover spotlight (1-hop neighborhood glows at `1.0`, unrelated nodes smoothly ease to `0.12` opacity), soft radial halo on active node, zoom-aware label fade (no unreadable text soup), floating frosted-glass control HUD.
4. **Multi-View Databases (`W2-database`)**:
   - Table View: Airy `38px` rows with hairline horizontal dividers only (no harsh spreadsheet box grid), floating `打开 ↗` peek chip gliding in on title-cell hover, crisp inline editors with zero layout jump, refined muted footer aggregations.
   - Kanban Board: Calm rounded cards (`10px` radius, `--bg-elevated`, `1px` `--border-subtle`), tactile lift shadow + subtle `1.2deg` tilt while dragging, clean column headers with status dot + `tabular-nums` count.
   - Calendar / Gallery / List Views: Generous whitespace, editorial card typography, smooth hover micro-transitions, and a Craft/Notion-grade `520px` spring Side-Peek Drawer.

