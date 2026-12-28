# V1.3 Track 2 — HJM·Cloud Admin 轻量旗舰后台管理前端（`feat/v13-admin-console`）

## 1. 目标与设计标准

构建内嵌于 `HJM·Cloud` 单容器的 **旗舰级后台管理前端（`server/admin-ui/`）**，供管理员通过 `https://note.sunwell.best/admin`（或自定义 `ADMIN_PATH`）直观治理公网开放注册用户、存储配额、邀请码、云端 AI 体验代理开关与服务端健康备份。

**审美红线（必须严格遵守 `docs/DESIGN_SYSTEM.md`）**：
- 复刻 HJM·NOTE 标志性的 **Warm Paper Light（默认）+ Deep Obsidian Dark** 两套 OKLCH 语义令牌与暖陶土点缀色；
- **零硬编码十六进制颜色**（纯 OKLCH CSS 变量）、零廉价蓝紫渐变、零粗糙原生 `alert/prompt/confirm`；
- 关键切换与弹窗使用 `motion/react` 弹簧微动效，严格遵守 `prefers-reduced-motion`；
- 信息密度高但呼吸感充沛（精致表格行高、清晰配额进度条、温和状态微胶囊、响应式支持平板与桌面）。

---

## 2. 严格文件所有权边界（零合并冲突）

### 允许新增 / 修改的文件
- `server/admin-ui/index.html`
- `server/admin-ui/vite.config.ts`（必须设置 `base: './'`，确保部署在 `/admin` 或任意自定义 `ADMIN_PATH` 下静态资源均正常加载；输出目录为 `../dist/admin`）
- `server/admin-ui/tsconfig.json`
- `server/admin-ui/src/**/*`（`main.tsx`, `App.tsx`, `styles/tokens.css`, `styles/admin.css`, `api/adminClient.ts`, `utils/format.ts`, `components/*`, `pages/*`）
- `tests/unit/v13AdminConsole.test.ts`（纯 `.ts` 单元测试，不直接导入 `.tsx` 以保持与根 `tsconfig.node.json` 兼容）

### 严格禁止修改的文件
- ❌ `server/src/**`、`server/package.json`、`deploy/**`
- ❌ `src/**`（含 `src/shared/contracts/*`，只读导入 `../../src/shared/contracts/sync`）
- ❌ 根目录 `package.json`、`pnpm-lock.yaml`、`tsconfig*.json`

---

## 3. 核心功能与页面规格

所有请求类型与字段严格从 `../../../src/shared/contracts/sync` 导入，API 基础路径自动相对当前域名的 `/api/v1`（无需硬编码域名）。

### 3.1 管理员登录门禁（`LoginView.tsx`）
- 精致暖纸居中卡片（带 HJM·NOTE 暖陶标志与「HJM·Cloud 管理台」副标题）；
- 输入管理员邮箱与密码调用 `POST /api/v1/auth/login`（`platform: 'web'`, `deviceName: 'HJM·Cloud Admin'`）；
- 校验返回 `user.role === 'admin'`：若非管理员则优雅提示「该账号没有管理员权限」并自动清理令牌；
- Access Token 仅存内存 + 可选 `sessionStorage` 刷新令牌，遇 401 自动尝试 `/api/v1/auth/refresh`，失败则平滑退回登录态。

### 3.2 左侧精致导航壳（`AdminShell.tsx`）
4 个主视图切换（带 `motion/react` `layoutId` 滑块指示器）+ 顶栏主题切换（暖纸 / 深黑曜石）+ 管理员账号徽标与安全登出：
1. **总览仪表盘（`OverviewPage.tsx`）**：
   - 4 张核心指标卡：注册用户数（含 7 日活跃/封禁计数）、活跃同步设备与总实体数、存储占用与去重节省率（附落地机磁盘水位可视化条）、今日与 7 日云端 AI 代理调用量；
   - 服务运行状态条：运行时长、`cloud.db` 体积、当前注册模式徽章、AI 代理状态徽章、一键刷新按钮。
2. **用户与配额治理（`UsersPage.tsx`）**：
   - 搜索框（按邮箱/昵称防抖检索）+ 状态分段筛选（`全部 / 正常 / 已封禁`）+ 分页器；
   - 精致数据表：用户邮箱与角色徽标、状态徽章、设备数与实体数、**存储用量进度条（已用 / 配额）**、今日 AI 次数（已用 / 限额）、最近活跃时间；
   - 行操作菜单 / 抽屉（全部采用原生感模态框，禁 `window.prompt`）：
     - **调整配额**：快捷预设（500MB / 2GB / 5GB / 10GB / 自定义）+ 单人 AI 日限额调整；
     - **封禁 / 解封**：带二次确认提示「封禁将立即吊销该用户所有 Mac 设备登录态」；
     - **重置密码**：输入新密码（≥ 8 位）并强制该用户重新登录；
     - **设备清单抽屉**：查看该用户已登录设备并一键远程踢出。
3. **运行策略与 AI 代理（`ControlsPage.tsx`）**：
   - **开放注册治理卡片**：三态分段选择器（`公开开放注册` / `仅限邀请码` / `暂停新注册`）、默认存储配额与单附件上限配置、保存后即时热生效；
   - **邀请码工作室**：选择生成数量（1–50）、可用次数与有效期一键批量生成；支持一键复制单个或全部邀请码、查看已用/剩余次数与作废；
   - **云端 AI 体验代理卡片**：总开关、上游兼容 API 地址、模型名称、API Key 安全覆写框（仅展示「已配置 / 未配置」状态，不回显明文）、默认每账号每日免费次数；表单脏状态提示与保存反馈。
4. **运维与审计（`OpsAuditPage.tsx`）**：
   - 运维动作卡：**立即在线热备份数据库（`POST /api/v1/admin/ops/backup`）** 与 **清理孤儿附件（`POST /api/v1/admin/ops/gc`）**，执行后清晰展示生成文件名/回收字节数；
   - 审计日志时间线：展示最近管理员操作（操作人、动作类型标签、目标、详情、时间）。

### 3.3 纯逻辑与 API 客户端层（`adminClient.ts` + `format.ts`）
- `adminClient.ts` 完整封装全部 `/api/v1/auth/*` 与 `/api/v1/admin/*` 调用，支持依赖注入 `fetch` 与 token 自动续期重试，统一解析后端中文错误信息；
- `format.ts` 提供字节格式化（`formatBytes`）、去重节省率计算（`computeDedupRatio`）、配额水位等级判断（`normal` / `warning` / `danger`）、相对时间与运行时间格式化。

---

## 4. 必跑验证与构建要求

1. `tests/unit/v13AdminConsole.test.ts` 覆盖：`adminClient` 登录鉴权与非管理员拦截、401 自动 refresh 重试、全量 Admin API 请求构造与错误处理、`format.ts` 字节/去重/水位边界测试；
2. 使用根目录 Vite 完整执行生产构建确认 `server/dist/admin/index.html` 与相对路径资源生成零报错：
   ```bash
   export PATH="/usr/local/share/nvm/versions/node/v24.19.0/bin:$PATH"
   pnpm exec vite build --config server/admin-ui/vite.config.ts
   pnpm exec tsc --noEmit -p server/admin-ui/tsconfig.json
   pnpm typecheck
   pnpm vitest run tests/unit/v13AdminConsole.test.ts
   ```
   （注意：不要把编译产物 `server/dist/` 提交进 Git，确保测试验证构建成功即可，若构建产生了 `server/dist/` 记得保持工作区干净或由 `.gitignore` 忽略。）
