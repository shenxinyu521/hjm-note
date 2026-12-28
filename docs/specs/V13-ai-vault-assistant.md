# V1.3 Track 5 — Ask My Vault 全库双链溯源问答、智能整理与日记复盘（`feat/v13-ai-vault-assistant`）

## 1. 目标与产品灵魂

交付 HJM·NOTE 最具护城河的 **知识库原生 AI 体验**——绝不做泛用套壳聊天框，而是让 AI 真正读懂你的本地知识库、给每一句回答标明可点击的 `[[原文双链]]` 溯源，并替你完成高价值的整理与复盘工作：
1. **本地混合检索引擎（`vaultRetriever.ts`）**：零重型外部向量库二进制负担，基于已有 SQLite FTS5（`trigram` + `unicode61`）进行多关键词切分召回，再综合「标题命中权重、正文块精准定位、标签重合、最近更新时间、双链邻域」重排，毫秒级输出带 `blockId` 与精准片段的 `VaultCitation[]`；
2. **Ask My Vault 溯源问答抽屉（`⌘⇧A`）**：支持范围切换（「全知识库 / 当前文件夹 / 当前文档」）、多轮追问、流式回答中实时把 `[1]` `[2]` 渲染为可点击的暖纸 **`[[文档标题]]` 引用胶囊**（点击立即跳转原文档并高亮原块），支持一键「将回答存为新文档」；
3. **当前文档「一键智能整理」**：分析当前文档并对照全库已有标签与历史笔记，给出可勾选的三类建议——推荐已有/新标签、**发现库里忘记建立双链的相关旧笔记（一键插入 `[[双链]]`）**、提炼正文隐含待办为 `- [ ]`；
4. **「今日日记 / 近 7 天周报」一键复盘**：读取今日日记时间轴与待办进度（或近 7 天活跃文档与速记），一键流式生成结构化复盘摘要，支持一键追加进日记或新建周报文档。

共享契约已预埋于 `src/shared/contracts/ai.ts`，**禁止修改契约文件**。

---

## 2. 严格文件所有权边界（零合并冲突）

### 允许新增 / 修改的文件
- `src/main/features/ai/rag/vaultRetriever.ts`（本地 SQLite FTS5 多路召回 + 重排 + 块级定位 + 文件夹递归作用域 + 近 7 天/今日日记上下文收集器）
- `src/main/features/ai/rag/vaultPrompts.ts`（Ask My Vault 严格溯源系统提示词、智能整理严格 JSON 输出提示词、今日/周报复盘编辑部提示词）
- `src/main/features/ai/rag/citationParser.ts`（纯 TS 解析器：从回答文本中提取 `[1]`/`[2]` 引用标号并切分为普通文本与引用节点、以及稳健解析模型返回的智能整理 JSON）
- `src/main/features/ai/rag/vaultAssistantService.ts`（组合 `vaultRetriever` + 注入的 `AiTextStreamer`，实现 `askVaultStream`、`reviewStream`、`organizeDocument`）
- `src/main/features/ai/rag/index.ts`
- `src/renderer/features/ai/assistant/CitationRenderer.tsx`（将带 `[1]` `[2]` 标记的流式/静态回答渲染为精致排版 + 可点击 `[[文档名]]` 溯源微胶囊与底部来源卡片列表）
- `src/renderer/features/ai/assistant/VaultAssistantDrawer.tsx`（右侧抽屉式「知识库副驾驶」：顶部范围分段器 `全库 / 当前目录 / 当前文档`、快捷引导问题、多轮流式对话区、溯源引用直达、`Esc`/中止按钮、一键「存为新文档」、清空会话、以及切换至「智能整理」与「周期复盘」标签）
- `src/renderer/features/ai/assistant/SmartOrganizeCard.tsx`（一键分析当前文档后呈现三组精致可勾选建议卡片：推荐标签一键应用、隐藏相关笔记一键插入 `[[双链]]`、提炼待办一键追加）
- `src/renderer/features/ai/assistant/DailyReviewPanel.tsx`（一键生成「今日复盘」或「近 7 天周报」，展示参考源胶囊，流式预览后一键「追加到今日日记」或「另存为复盘文档」）
- `src/renderer/features/ai/assistant/ai-assistant.css`（纯 OKLCH 语义令牌，完美兼容三主题）
- `src/renderer/features/ai/assistant/index.ts`
- `tests/unit/v13AiVault.test.ts`

### 严格禁止修改的文件
- ❌ `server/**`、`deploy/**`
- ❌ `src/shared/**`、`src/main/index.ts`、`src/main/ipc/*`、`src/preload/*`
- ❌ `src/main/features/ai/providers/**`、`src/renderer/features/ai/inline/**`、`src/renderer/features/ai/settings/**`（Track 4 独占）
- ❌ `src/main/features/sync/**`、`src/renderer/features/sync/**`（Track 3 独占）
- ❌ `src/renderer/App.tsx`、`src/renderer/components/*`、`src/renderer/stores/*`

---

## 3. 核心工程规格

### 3.1 零耦合接口约定（与 Track 4 解耦）
`vaultAssistantService.ts` 仅依赖一个轻量本地定义（与 Track 4 `AiTextStreamer` 结构完全同构）：
```ts
export interface VaultAiStreamer {
  streamChat(
    messages: AiChatMessage[],
    options?: { temperature?: number; maxTokens?: number; signal?: AbortSignal }
  ): AsyncGenerator<string, { quota?: AiCloudQuota }, void>
  completeChat(
    messages: AiChatMessage[],
    options?: { temperature?: number; maxTokens?: number; signal?: AbortSignal }
  ): Promise<string>
}
```
这样 Track 5 完全不需要导入 Track 4 的文件，单测中可注入 Fake Streamer 验证全链路！

### 3.2 本地混合检索与重排（`vaultRetriever.ts`）
- **关键词提取（中英双语）**：从自然语言提问（如「上周关于云同步架构的决策是什么」）中去除中英文停用词，抽取核心中文词组（2–4 字滑窗与高频片段）与英文词元，避免整句直查 FTS5 导致 0 命中。
- **作用域精准约束**：
  - `scope === 'document'`：直接加载 `scopeId` 对应文档与块列表，精确返回最相关块；
  - `scope === 'folder'`：使用 SQLite `WITH RECURSIVE subtree` 收集该文件夹下所有子孙文档 ID 限定检索范围；
  - `scope === 'vault'`：检索全库 `deleted_at IS NULL AND kind NOT IN ('template')`。
- **多因子打分重排**：
  - 标题命中加权 + 正文 FTS5/词元覆盖率 + 标签名称命中加权 + 近 30 天时间衰减加分 + 双链入度轻微加分；
  - 针对每篇入选文档（默认 Top 6 篇，总上下文严格控在 ~8000 字符内防止撑爆窗口），查询其 `blocks` 表找出命中得分最高的段落块 `blockId` 与前后语境作为 `snippet`，生成带连续编号 `index: 1..N` 的 `VaultCitation[]`。
- **零命中优雅处理**：若库内确实无相关笔记，返回空 `citations: []`，并在提示词中明确告知模型「当前知识库未检索到相关记录，请坦诚说明而不要编造笔记内容」。

### 3.3 智能整理与隐藏双链发现（`organizeDocument`）
1. 读取目标文档 `docId` 标题、正文、已有标签与已有出链 `links`；
2. 利用 `vaultRetriever` 以该文档标题 + 正文核心词检索全库，过滤掉自身及**已经建立过双链**的文档，筛选出 Top 8 篇「候选未链接相关旧笔记」以及全库已有 `tags` 列表，连同正文一起交给模型；
3. 强制要求模型返回严格 JSON（`citationParser.ts` 内置容错提取器，能自动剥离 ```json 代码围栏并做 Zod 校验与字段降级，绝不因模型多写一句话而崩溃）：
   - `summary`：一句话摘要；
   - `suggestedTags`：优先匹配全库已有标签（回填 `existingTagId`），也可提议最多 2 个新标签；
   - `suggestedLinks`：仅允许从真实候选文档 ID 中挑选（后端二次白名单校验，杜绝模型幻觉编造不存在的文档 ID！）；
   - `extractedTasks`：从正文抽取的清晰待办事项数组。

### 3.4 今日日记与近 7 天周报复盘（`reviewStream`）
- `period === 'today'`：收集指定 `dailyKey`（默认今日）日记内容、当天新建或修改的文档摘要、以及当天相关待办完成/未完成状态，生成对应 `VaultCitation[]` 后流式输出结构化今日复盘（今日核心进展 / 灵感沉淀 / 明日优先事项）。
- `period === 'week'`：收集近 7 天内更新的日记与文档（按时间与字数择优 Top 10），生成 `VaultCitation[]` 后流式输出周报（本周关键产出 / 知识沉淀主题 / 下周行动建议）。

### 3.5 抽屉 UI 与视觉质感（`src/renderer/features/ai/assistant/`）
- 所有组件通过 props 接收动作回调（`onOpenCitation(docId, blockId)`、`onSaveAsDocument(title, markdown)`、`onAppendToDaily(markdown)`、`onApplyTags(docId, tagNames)`、`onInsertLinks(docId, targetTitles)`、`onAppendTasks(docId, tasks)`），零直接耦合 `window.hjmnote`；
- **视觉工艺**：沿用 `docs/DESIGN_SYSTEM.md` 全部 OKLCH 令牌，零硬编码 hex；引用胶囊采用暖纸轻边框 + 小号数字角标 + 悬停柔和抬起（`motion/react` 弹簧，遵守 `prefers-reduced-motion`）；空状态提供 3 个自然克制的快捷提问建议按钮，毫无营销感。

---

## 4. 必跑验收测试（`tests/unit/v13AiVault.test.ts`）

基于真实本地 SQLite `vault.db` 集成测试覆盖：
1. `vaultRetriever.ts`：中文自然语言提问精准召回相关文档并给出准确 `blockId`、文件夹递归作用域隔离、单文档作用域、软删除文档排除、空库零命中处理；
2. `citationParser.ts`：`[1]` / `[1][2]` / 越界标号容错解析，以及带 Markdown 代码围栏与脏前缀的智能整理 JSON 健壮解析；
3. `vaultAssistantService.ts`：
   - `askVaultStream` 全流程（先发 `citations` 事件 → 逐段发 `delta` → 发 `done`，支持中途 `abort`）；
   - `organizeDocument` 白名单过滤模型幻觉文档 ID + 匹配已有 `existingTagId` + 排除已互链文档；
   - `reviewStream` 今日复盘与近 7 天周报正确收集时间窗口内日记与活跃文档。

验证命令（运行前先 prepend Node 24 PATH）：
- `pnpm typecheck`
- `pnpm vitest run tests/unit/v13AiVault.test.ts`
