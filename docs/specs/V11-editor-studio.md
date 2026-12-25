# V1.1 Track 3 — 沉浸长文写作工作室（`feat/v11-editor-studio`）

## 1. 目标与产品体验定位

将 HJM·NOTE 的块级编辑器打磨到 **Craft + Ulysses + Notion 融合水准**，让长文写作既有视觉仪式感，又有顺手的高阶效率工具：
1. **文档内查找与替换浮条（`⌘F` / `⌘⌥F`）**：毛玻璃右上角胶囊浮条，全文实时高亮 + 当前匹配暖陶聚焦 + 单个/全部一键替换。
2. **封面工作室（Cover Studio）**：8 套 OKLCH 艺术与纸感预设封面 + 本地图片上传 + **直接鼠标上下拖拽微调构图焦点**。
3. **正文 `/toc` 实时目录块**：斜杠命令一键插入自动跟踪 H1–H3 标题的目录卡片。
4. **图片交互升级**：拖拽左右手柄自由调宽（30%–100%）、左/中/右对齐与下方斜体题注（Caption）。
5. **聚光灯打字机聚焦模式（Typewriter Spotlight）+ 阅读时长**：开启后当前编辑段落保持视野居中并高亮，其余上下段落柔和退隐，直入心流。

---

## 2. 严格文件所有权边界（零合并冲突）

### 允许修改 / 新增的文件
- `src/renderer/features/editor/*`（含 `extensions/*`, `components/*`, 新增 `covers/*`, `FindReplaceBar.tsx`, `CoverStudio.tsx`, `TocBlockExtension.ts`, `FindReplaceExtension.ts`, `TypewriterExtension.ts`, 更新 `BlockEditor.tsx`, `commands.ts`, `editor.css`, `blocks.css`, `surfaces.css`, `index.ts`）
- `tests/unit/v11EditorPolish.test.ts`（新增完整单元测试与打包验证）

### 严格禁止修改的文件（留给其他 Track 或 Integration）
- ❌ `src/main/*`、`src/preload/*`、`src/shared/types.ts`、`src/shared/ipc.ts`、`src/shared/contracts/desktop.ts`
- ❌ `src/renderer/features/workbench/*`、`src/renderer/features/desktop/*`、`src/renderer/features/database/*`、`src/renderer/features/canvas/*`
- ❌ `src/renderer/App.tsx`、`src/renderer/components/DocumentStage.tsx`、`src/renderer/components/LeftSidebar.tsx`、`src/renderer/components/RightInspector.tsx`

---

## 3. 核心工程规格

### 3.1 文档内查找与替换（`FindReplaceExtension.ts` + `FindReplaceBar.tsx`）
- **ProseMirror Plugin**：
  - 使用 `DecorationSet` 渲染全部匹配（`.ed-find-match`，柔和琥珀底色）与当前选中匹配（`.ed-find-active`，暖陶高对比底色），不污染文档内容与历史栈；
  - 支持区分大小写切换、`nextMatch` / `prevMatch` 循环跳转并平滑滚动到匹配位置；
  - `replaceCurrent` 替换当前项并自动跳至下一项；`replaceAll` 在**单个 ProseMirror Transaction** 内从后往前批量替换（保证一次 `⌘Z` 即可完整撤销！）；
  - 严格中文 IME 防护：监听 `compositionstart / compositionend`（`isComposing` / `keyCode === 229`），拼音组字期间不误触发替换或回车跳转。
- **毛玻璃浮条 UI（`FindReplaceBar.tsx`）**：
  - 通过 `BlockEditor` 的 `⌘F`（查找）与 `⌘⌥F`（查找并替换）唤起（也通过 `BlockEditor` 的 ref/prop 支持外部触发）；
  - 使用 `motion/react` `SPRING_SNAPPY` 从右上角滑入，显示 `3 / 12` 紧凑计数、大小写按钮、`↑ / ↓`、折叠/展开替换行、`替换`、`全部替换`、`Esc` 关闭并还焦回编辑器。

### 3.2 封面工作室（`src/renderer/features/editor/covers/` + `CoverStudio.tsx`）
- **零数据库迁移的封面值编码（纯函数放 `covers.ts`，完全向后兼容 `'mountains'`）**：
  - `'mountains'` → 兼容映射到默认山海晨曦封面（位置 `50`）；
  - `'preset:<id>@<pos>'`（如 `'preset:terracotta-mist@45'`）；
  - `'asset:<assetId>@<pos>'`（本地上传图片通过 `hjm-asset://<assetId>` 加载，`pos ∈ [0, 100]`）。
- **8 套大师级纯 OKLCH 艺术封面预设**（严禁低质紫蓝渐变）：
  1. `mountains`（暖山晨曦 — 延续现有标志性矢量山海）
  2. `terracotta-silk`（暖陶丝绸）
  3. `warm-parchment`（微噪手抄纸）
  4. `cedar-fog`（松林薄雾）
  5. `amber-horizon`（琥珀地平线）
  6. `obsidian-ink`（曜石水墨）
  7. `alpine-mineral`（岩青矿石）
  8. `sage-linen`（鼠尾草亚麻）
- **交互打磨（`CoverBanner` + `CoverStudio` 导出供 `DocumentStage` 接入）**：
  - 鼠标悬停封面右上角优雅浮现毛玻璃胶囊条：`更换封面`、`调整位置`、`移除`；
  - 点击「调整位置」进入拖拽调焦模式：鼠标在封面上直接上下拖拽实时改变 `object-position`（显示精致的 `↕ 拖动调整构图` 提示胶囊），点击「保存位置」或「取消」确认。

### 3.3 正文 `/toc` 实时目录块（`TocBlockExtension.ts`）
- 原子级 TipTap Block 节点（`name: 'tocBlock'`, `group: 'block'`, `atom: true`），自带稳定 UUIDv7 `blockId`（满足 `richBlockDocSchema` 校验）；
- 注册进斜杠菜单 `/toc`（标题「文章目录」，关键词 `toc outline mulu 目录`）；
- React NodeView 实时订阅编辑器文档的 H1–H3 标题（`editor.on('update')`）：
  - 呈现为干净的纸面卡片（标题「目录」+ 缩进清晰的章节列表，点击平滑滚动到对应标题并短暂高亮该标题）；
  - 若文档暂无标题，展示克制引导提示「输入 # 添加标题后，目录将自动生成」。

### 3.4 图片交互升级（拖拽调宽 + 对齐 + 题注）
- 升级现有图片节点扩展属性：`width`（`number | null`，百分比 `30–100`）、`align`（`'left' | 'center' | 'full'`，默认 `'center'`）、`caption`（`string`，默认 `''`）；
- 选中或悬停图片时：
  - 左右两侧浮现精致 4px 垂直圆角拖拽手柄，拖拽实时平滑调宽并吸附 `50% / 75% / 100%`；
  - 顶部浮现轻量对齐切换条（左 / 中 / 宽）与灯箱放大按钮；
  - 图片下方支持点击输入优雅斜体小字题注（Caption），无题注且未选中时不占多余空白。

### 3.5 聚光灯打字机聚焦模式（`TypewriterExtension.ts`）与阅读时长
- 在 `BlockEditor` 上新增可选 prop：`typewriterMode?: boolean`（默认 `false`）；
- 开启时：
  - 通过轻量 ProseMirror Decoration 为当前光标所在顶层块打上 `.ed-spotlight-active` 类，其余兄弟块柔和降不透明度至 `0.34`（鼠标悬停某块时平滑恢复 `0.85` 方便点选）；
  - 敲字换行时，柔和地将当前光标行保持在滚动容器垂直居中附近（尊重 `prefers-reduced-motion`）；
- 导出纯工具函数 `estimateReadingMinutes(wordCount: number): number`（按中文阅读速度约 350 字/分钟估算，最少返回 `1` 分钟）。

---

## 4. 验收标准

- `export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"`
- `pnpm typecheck && pnpm test && pnpm build` 全部通过；
- `tests/unit/v11EditorPolish.test.ts` 全绿（覆盖查找替换算法与单事务撤销、封面值编码向后兼容、`/toc` 节点 schema 与 UUIDv7 校验、图片宽高/对齐/题注持久化、阅读时长计算）；
- 严守 `docs/DESIGN_SYSTEM.md`，三套主题零视觉瑕疵，零硬编码 Hex、零 `any`。
