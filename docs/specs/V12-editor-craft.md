# V1.2 Track 1 — 编辑器写作与剪贴板手感精修（`feat/v12-editor-craft`）

## 1. 目标与产品定位

将 HJM·NOTE 的块级富文本编辑器打磨至 **Notion × Craft × Linear 融合级别的零摩擦写作手感**，重点补齐日常高频触发的 5 个基础底座能力：
1. **智能 Markdown 粘贴（`⌘V` 智能解析 / `⌘⇧V` 纯文本粘贴）**：从网页、AI 对话、GitHub 或其他笔记复制 Markdown 粘贴到正文时，自动识别并转为原生富文本块（标题、列表、待办、引用、围栏代码块、行内格式与 **GFM 表格**）。
2. **选区粘贴 URL 自动包裹超链接 + 链接悬停微工具条**：选中文字直接 `⌘V` 粘贴 URL 自动把选区变为超链接而不覆盖文字；悬停已有链接浮现精致微胶囊（打开 / 复制链接 / 编辑 / 移除）。
3. **块与文档级「复制为 Markdown」+ 块快捷复制（`⌘D`）**：一键把单个内容块或整篇文档复制为纯净 Markdown，块手柄与快捷键支持无缝克隆当前块（新分配 UUIDv7 `blockId`）。
4. **语义文字色与块背景色（纯 OKLCH 6 组）**：在浮动格式条与块手柄菜单新增三套主题自动适配的高可读语义文字色与柔和块底色。
5. **代码块专业化升级**：支持行号开关、自动换行开关、更丰富的常用语言选择器（20+ 种），保留已有 Tab 缩进与弹性复制反馈。

---

## 2. 严格文件所有权边界（零合并冲突）

### 允许修改 / 新增的文件
- `src/renderer/features/editor/**`（含 `BlockEditor.tsx`、`commands.ts`、`editor.css`、`blocks.css`、`surfaces.css`、`index.ts`、`components/*`、`extensions/*`，以及新增纯工具/扩展文件如 `markdownPaste.ts`、`extensions/ToneExtensions.ts`、`components/LinkHoverPopover.tsx`）
- `src/shared/contracts/editor.ts`（仅当需要增强 `markdownToRichDoc` 支持 GFM 表格/删除线/斜体等解析时修改，必须 100% 保持既有导出与现有测试兼容）
- `tests/unit/v12EditorCraft.test.ts`（新增全面单元测试 + 打包验证）

### 严格禁止修改的文件
- ❌ `src/main/*`、`src/preload/*`、`src/shared/types.ts`、`src/shared/ipc.ts`、`src/shared/commands.ts`
- ❌ `src/shared/contracts/{canvas,database,desktop,knowledge,portability,tasks,workbench}.ts`
- ❌ `src/renderer/components/*`、`src/renderer/stores/*`、`src/renderer/App.tsx`
- ❌ `src/renderer/features/{workbench,desktop,database,canvas,knowledge,portability,tasks}/*`
- ❌ `electron.vite.config.ts`、`package.json`

---

## 3. 核心工程规格

### 3.1 智能 Markdown 粘贴与选区贴链（`markdownPaste.ts` + `BlockEditor.tsx`）
- **独立纯函数解析模块**（`src/renderer/features/editor/markdownPaste.ts`，便于 Vitest 直接单元测试）：
  - `looksLikeMarkdown(text: string): boolean`：保守但精准地识别真正包含 Markdown 结构的剪贴板文本（避免把普通纯文本误拆或丢空白）：
    - 识别块级语法：ATX 标题（`^#{1,6}\s+`）、围栏代码块（`` ^``` ``）、引用（`^>\s+`）、无序/有序/待办列表（`^[-*+]\s+` / `^\d+\.\s+` / `^[-*+]\s+\[[ xX]\]\s+`）、分割线（`^---+$`）、**GFM 表格**（表头行 `| a | b |` + 分隔行 `| --- | --- |`）；
    - 识别行内语法：成对 `**加粗**`、`` `代码` ``、`[标题](https://...)`、`~~删除线~~`；
    - 如果当前光标在 `codeBlock` / `mermaidBlock` / `mathBlock` 内，**绝不触发 Markdown 富文本解析**，直接原样粘贴代码文本！
  - `parseMarkdownForPaste(text: string): ProseMirrorNode[]`：
    - 支持解析 GFM 表格为 TipTap `table` → `tableRow` → `tableHeader` / `tableCell` 节点；
    - 支持解析粗体、斜体（`*text*`）、删除线（`~~text~~`）、行内代码、合法链接（通过 `isEditorLink` 校验防 `javascript:` XSS）、`[[双链]]` 保留原文、列表嵌套、待办列表、围栏代码块与 Mermaid 块；
    - 所有顶层块自动分配新的 UUIDv7 `blockId`（满足 `richBlockDocSchema`）。
  - **纯文本粘贴逃生口（`⌘⇧V` / `Ctrl+Shift+V`）**：监听 `keydown` 记录本次粘贴为纯文本模式（或在 `paste` 阶段识别），跳过 Markdown 与 HTML 富文本解析，原样插入纯文本。
  - **选区粘贴 URL 自动包裹超链接**：
    - 当编辑器处于非空文本选区（`!selection.empty && selection instanceof TextSelection`）且剪贴板纯文本去除首尾空白后满足 `isEditorLink(trimmed)`（`https://` / `http://` / `mailto:`），且光标不在代码块内：
    - 拦截默认覆盖行为，改为对当前选区执行 `editor.chain().focus().setLink({ href: trimmed }).run()`！
  - **优先级顺序**：图片文件粘贴 → 选区粘贴 URL → 若非纯文本模式且无富文本 HTML（或来自纯文本/AI Markdown 片段且 `looksLikeMarkdown(plain)`）则解析 Markdown 块 → 否则交给 ProseMirror 默认粘贴。
  - 中文 IME 安全：组字期间不拦截。

### 3.2 链接悬停微工具条（`components/LinkHoverPopover.tsx`）
- 在编辑器内悬停或将光标置于 `a[href]`（排除内部 `action:` 引导链接）时，200ms 延迟后优雅浮现轻量毛玻璃微胶囊（`@floating-ui/react` + `motion/react` `SPRING_SNAPPY`）：
  - 显示截断后的目标地址（最长 ~34 字符，带完整 `title`）；
  - 4 个紧凑操作按钮：**新标签/外部打开**（通过 `onOpenExternalUrl` 可选回调或 `window.open(..., '_blank', 'noopener')`）、**复制链接**（带弹性打勾反馈）、**编辑链接**（内联输入框修改地址，严格走 `isEditorLink` 校验）、**取消链接**（仅编辑模式可用）。
- 在 `BlockEditorProps` 新增可选回调 `onOpenExternalUrl?: (url: string) => void`（供 Integration 接入 Electron `shell.openExternal`）。

### 3.3 复制为 Markdown + 块快捷复制（`⌘D`）
- 复用只读导入 `richDocToMarkdown`（来自 `../../../shared/contracts/portability`）：
  - 导出工具函数 `serializeBlockToMarkdown(node: ProseMirrorNode): string` 与 `serializeDocToMarkdown(doc: RichBlockDoc): string`；
  - 在 `BlockHandleGutter.tsx` 块操作菜单中新增：
    - **「复制为 Markdown」**：将当前顶层块转为 Markdown 写入剪贴板并给出弹性打勾状态反馈；
    - **「创建副本（`⌘D`）」**：深拷贝当前顶层块并递归刷新所有 `blockId` 为全新 UUIDv7，插入至当前块紧下方并移动焦点；
  - 在 `BlockEditor.tsx` 键盘处理中注册 `⌘D` / `Ctrl+D`（仅当光标不在代码/表格且非 IME 组字态时）触发复制当前顶层块；
  - 在 `BlockEditorHandle` 上暴露 `copyAsMarkdown: () => Promise<boolean>`（供 Integration 接入页面右上角 `...` 菜单与命令面板）。

### 3.4 语义文字色与块背景色（`extensions/ToneExtensions.ts`）
- 严格遵循 `docs/DESIGN_SYSTEM.md` 审美铁律——**零硬编码 Hex**，全部使用 CSS 变量语义 Token（6 组克制编辑部色调）：
  - `default`（默认）、`muted`（浅墨灰）、`note`（暖陶琥珀）、`info`（雾蓝）、`tip`（青苔绿）、`warn`（麦黄）、`danger`（蔷薇红）
  - 全部复用/扩展 `.hjm-editor` 中既有的 `--ed-note / --ed-note-ink` 等 OKLCH 变量，保证 **Warm Paper / Crisp Light / Deep Obsidian** 三套主题对比度均清晰优雅。
- **行内文字色 Mark（`TextTone`）**：扩展 Mark `textTone`，属性 `tone: 'muted' | 'note' | 'info' | 'tip' | 'warn' | 'danger'`，渲染为 `<span data-text-tone="note">`。在 `SelectionBubbleToolbar.tsx` 中将高亮/颜色面板升级为紧凑两行色板：**文字颜色**（`A` 字母色点）+ **荧光高亮**（既有柔和背景色）。
- **顶层块背景色（`BlockToneExtension`）**：为 `paragraph`、`heading`、`blockquote`、`bulletList`、`orderedList`、`taskList`、`callout`、`toggleBlock` 注册全局可选属性 `bgTone: null | 'note' | 'info' | 'tip' | 'warn' | 'danger'`，渲染 `data-bg-tone="note"`（带精致 8px 圆角与柔和内边距，仅当非空时生效，零额外布局抖动）。在 `BlockHandleGutter.tsx` 块菜单中新增「块底色」6 色色板一行，点选即刻切换。

### 3.5 代码块专业化升级（`extensions/CodeBlockNode.tsx` + `blocks.css`）
- 在 `CodeBlockNode` 扩展属性中新增：`showLineNumbers`（`boolean`，默认 `false`）与 `wrapLines`（`boolean`，默认 `false`）；
- 代码块右上角悬浮工具栏新增两个克制图标按钮（带 `aria-pressed` 与提示文案）：
  - **行号开关**（`ListOrdered` / `Hash`）：开启后左侧呈现对齐精准的等宽行号沟槽（`user-select: none`，`font-variant-numeric: tabular-nums`，随代码行数实时更新）；
  - **自动换行开关**（`WrapText`）：开启后切换 `white-space: pre-wrap; overflow-wrap: anywhere`，避免长命令行横向滚动；
- 扩充语言列表（保持全部来自 `lowlight` 的 `common` 集合，不增大包体积）：增加 `TSX`、`JSX`、`Swift`、`Java`、`C++`、`C#`、`PHP`、`Ruby`、`YAML`、`XML`、`Diff`、`GraphQL`、`INI`、`Shell`、`Plaintext` 等共 22+ 常用语言。

---

## 4. 验收标准

1. 运行命令前必须先切换 Node 24：
   ```bash
   export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"
   pnpm typecheck && pnpm test && pnpm build
   ```
2. `tests/unit/v12EditorCraft.test.ts` 全绿，至少覆盖：
   - `looksLikeMarkdown` 与 `parseMarkdownForPaste`（标题、加粗/斜体/删除线、嵌套列表、待办、围栏代码、GFM 表格、安全过滤 `javascript:` 链接、纯文本不误判、顶层块 UUIDv7 唯一且通过 `richBlockDocSchema`）；
   - 选区粘贴 URL 转为链接而非覆盖文本、代码块内粘贴 Markdown 不做富文本转换；
   - `serializeBlockToMarkdown` / `serializeDocToMarkdown` 正确输出标准 Markdown；
   - 块克隆（`⌘D`）生成全新 UUIDv7 且保留内容与格式；
   - `TextTone` Mark、`BlockToneExtension` 的 `bgTone` 属性及 `CodeBlockNode` 的 `showLineNumbers` / `wrapLines` 序列化与反序列化完整通过 `richBlockDocSchema`；
   - 独立打包检查确认所有新增导出与 CSS 类完整输出、零 Node/Electron 依赖泄露。
3. 严守 `docs/DESIGN_SYSTEM.md`，零硬编码 Hex、零 `any`、所有动效尊重 `prefers-reduced-motion`。
