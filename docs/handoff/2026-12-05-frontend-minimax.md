# 前端交接 — Duplex 0.3.1-beta.2（给 MiniMax）

> 目的：后端已冻结，前端在这个契约上重做/完善界面，不要改 `src/main/**`、`src/preload/**`、`src/shared/**`。
> 后端状态见 `docs/handoff/2026-12-05-v0.3.1-beta.2-backend.md`；发布说明见 `docs/release-0.3.1-beta.2.md`。

## 1. 基线

| 项 | 值 |
| --- | --- |
| 后端分支 | `feat/0.3.1-beta.2`（已推送） |
| 后端 HEAD | `e80989b` |
| 稳定 master | `9294afd` = 0.3.0，不要动 |
| 版本 | `0.3.1-beta.2` 预发布 |
| 前端起点 | 从 `feat/0.3.1-beta.2` 切 `feat/0.3.1-ui` |

```bash
git fetch origin
git checkout -b feat/0.3.1-ui origin/feat/0.3.1-beta.2
npm install
npm run typecheck
npx vitest run
npm run build
```

Electron 开发：`npm run dev`。Windows 优先。

## 2. 边界（必须遵守）

**只改：**

```
src/renderer/**       （React UI、CSS、i18n 文案使用）
src/canvas/**         （设计画布 UI，如需保持视觉一致）
```

**不要改：**

```
src/main/**           （主进程、IPC、权限、任务、Harness）
src/preload/**        （contextBridge API）
src/shared/**         （类型、协议、i18n 键的结构）
tests/**              （后端门禁；前端可新增自己的测试，但别改现有断言）
package.json 的版本号
```

需要的接口不存在时，**不要自己加 IPC**；在前端 handoff 里记一条“API gap”，让后端补。

现有组件（`BrowserMenu.tsx`、`SettingsPanel.tsx`、`SidePanel.tsx`、`WorkspaceTray.tsx`、`FavoritesPopup.tsx` 等）可以作为参考或重写；行为契约以本文和 `src/renderer/src/env.d.ts` 为准。

## 3. 后端 API 契约（window.cobrowse）

类型定义以 `src/renderer/src/env.d.ts`、`src/shared/protocol.ts`、`src/shared/llm.ts` 为准。下面只列前端需要接的。

### 3.1 浏览器菜单 / 工具菜单

| API | 语义 |
| --- | --- |
| `showToolsMenu({ right, bottom })` | 打开菜单弹窗（独立 BrowserWindow，加载同一 renderer，token 可用） |
| `browserMenuState(): Promise<BrowserMenuState \| null>` | 弹出时读取状态；null 表示当前无活动 tab |
| `browserMenuAction(action: BrowserMenuAction, targetTabId?: number): Promise<{ ok: boolean; zoom?: number }>` | 执行菜单动作；`zoom` 仅缩放类返回 |
| `browserToolsOpen(rowTop: number, focus: boolean)` | 打开“更多工具”子菜单 |
| `browserToolsPointer(inside: boolean)` | 维持/关闭子菜单的指针状态 |
| `browserToolsClose()` | 关闭子菜单 |
| `onBrowserToolsChanged(cb(side, restore))` | 子菜单打开/关闭；`side` 为 `'left' \| 'right' \| null`，`restore` 指示焦点是否归还 |

`BrowserMenuState` 字段：

```ts
devToolsDock: 'right' | 'bottom'
devToolsAvailable: boolean
devToolsOpen: boolean
zoom: number | null
fullscreen: boolean
pageAvailable: boolean
annotationActive: boolean
canReopen: boolean
canSplit: boolean
splitActive: boolean
splitTabs: Array<{ id: number; title: string; url: string }>
shortcuts: { newTab; newTabIncognito; reopenClosed; find; print; devtools; downloads; history; bookmarks; fullscreen }
```

`BrowserMenuAction` 取值：

```
devtoolsRight | devtoolsBottom | close | newTab | newTabIncognito | reopenClosed
zoomIn | zoomOut | zoomReset | fullscreen | bookmarks | history | downloads
extensions | settings | print | savePdf | find | devtools | screenshot
split | endSplit | annotation | copyMarkdown
```

UI 要求：键盘可达、焦点可见、Escape 关闭、分组/分隔线；菜单是独立窗口，不能依赖主窗口 DOM。

### 3.2 收藏夹

| API | 语义 |
| --- | --- |
| `showFavorites({ right, bottom })` | 打开收藏夹弹窗 |
| `favoritesState()` | `{ bookmarks, bookmarkFolders, currentUrl } \| null` |
| `favoritesAction('close' \| 'manage' \| 'save' \| 'open', url?)` | 关闭/管理/收藏当前页/打开收藏；返回 `{ ok, error? }` |
| `onBrowserData(cb)` | 书签/历史/下载快照变化 |

### 3.3 DevTools 分屏

| API | 语义 |
| --- | --- |
| `devToolsToolbarAction(id, dock \| 'close')` | 修改 dock 或关闭 |
| `devToolsResize(id, dock, position)` | 拖动分隔条，position 为像素 |
| `onDevToolsToolbarChanged(cb)` | 推送 `DevToolsToolbar \| null`，据此渲染分屏/分隔条 |

`DevToolsToolbar`：`{ id, dock, bounds, splitterBounds, panelSize }`。

### 3.4 任务核对 / 暂停

| API | 语义 |
| --- | --- |
| `agentTasks(): Promise<AgentTask[]>` | 当前任务列表 |
| `onAgentTasks(cb)` | 任务状态变化推送 |
| `agentPauseTask(id, paused, backgroundSessionId?)` | 暂停/恢复单任务 |
| `agentConfirmReport(partID)` | 用户确认报告 |
| `agentVerifySubmission(partID, pendingId)` | 用户核对提交结果 |
| `agentSend(text, { revisionTask })` | 修改指令/继续任务 |

`AgentTask`：

```ts
{
  id, text, paused,
  tabId?, lastTool?,
  submissionUnverified?, running?: true,
  backgroundSessionId?,
  handoff?: AgentHumanStep,
  handoffBlocked?: 'changed' | 'closed',
  revisionStatus?: 'confirming' | 'needs-detail' | 'ready',
  stoppedAt?: { tool?: string; resultUnverified: boolean }
}
```

任务报告事件 `AgentTaskReportEvent`：`state` 为 `proposed/confirmed/stopped/incomplete/failed`，`checks` 为 `field-verified/value-mismatch/submission-unverified/unverified/error`，带 `pendingSubmissionId`、`submissionReviewed`、`observations`、`tabs`、`omitted`。

UI 规则：

- 不能把“操作已发出”显示成“已完成”；必须走 `pendingSubmissionId` → `agentVerifySubmission`。
- `submissionUnverified`、`handoffBlocked`、`revisionStatus` 必须有明确状态，不要只用一个红点。
- 暂停只暂停该任务，不终止整个会话。

### 3.5 模型连接测试

| API | 语义 |
| --- | --- |
| `agentProviderTest(id): Promise<ProviderTestResult>` | 发一次真实请求（最长 15s） |
| `agentProviderSave(...)` | 保存配置 |

```ts
type ProviderTestResult =
  | { status: 'ok'; images: 'off' | 'configured' | 'unsupported-protocol' }
  | { status: 'auth' | 'model' | 'endpoint' | 'network' | 'timeout' | 'rate-limit' | 'response' }
```

UI 要求：明确写“会发送一次真实请求，可能计费”；错误按 status 给中文文案，不直接展示原始异常；`images` 为配置探测，不等于实际图片已通过。

### 3.6 网页权限

| API | 语义 |
| --- | --- |
| `browserPermissionGet(profile)` | 返回 `CodexBrowserPermissionLevel \| null`（null = 未设置） |
| `browserPermissionSet(profile, level)` | 设置 |
| `onBrowserPermissionChanged(cb)` | 外部变化推送 |

```ts
levels: 'minimal' | 'read' | 'full' | 'dangerous'
profiles: 'builtin' | 'codex' | 'claude' | 'gemini' | 'qwen' | 'deepseek-harness' | 'external'
```

UI 要求：每个等级写清能做什么；“dangerous”必须有确认，不能默认勾选。

### 3.7 开始页背景

| API | 语义 |
| --- | --- |
| `startBackgroundGet()` | `{ mode: 'default' \| 'none' \| 'custom', custom?: { name, src } }` |
| `startBackgroundSet(mode)` | 切换模式 |
| `startBackgroundPick()` | 原生文件选择；返回 `{ ok, background }` 或 `{ ok:false, canceled?, error? }` |

`custom.src` 是 data URL；限制 24MB / 6400 万像素，后端会归一化到 JPEG（≤6MB）。**启动页原插图必须保留**，不要把 `start-bg.jpg` / `start-bg-dark.jpg` 换掉。

### 3.8 功能插件 / 设计画布

| API | 语义 |
| --- | --- |
| `featuresList()` | `{ features: FeatureInfo[], errors: string[] }` |
| `featuresSetEnabled(id, enabled)` | 启停 |
| `featuresInstallFolder()` | 安装外部插件 |
| `featuresInvoke(command, args?, featureId?)` | 调用插件命令（返回 `{ ok, result?, error? }`） |
| `featuresStatus()` / `onFeaturesChanged(cb)` | 状态卡 / 刷新 |
| `designState()` / `designOpenCanvas()` / `designUndo/Commit/Export` | 设计画布状态卡和托盘 |

设计画布仍是**独立推荐插件**，默认启用；禁用后按钮/状态卡/工具消失，数据保留。不要在前端写死设计入口。

### 3.9 主题

| API | 语义 |
| --- | --- |
| `getTheme()` | `{ theme: 'system' \| 'light' \| 'dark' }` |
| `setTheme(theme)` | 切换并持久化 |

## 4. 视觉方向（已定）

- 白天：**C · Sand Studio 暖卡片 + B · Quiet Graphite 冷灰中性**；夜间：**B · Quiet Graphite**
- 主色 `--accent: #a06f58`（亮）/ `#8fa6bb`（暗）；关键动作橙色 `--accent-warm`（亮 `#c4753a` / 暗 `#e29a5c`）
- 使用 CSS token：`--bg-app` / `--bg-panel` / `--bg-elev` / `--line` / `--text-dim` / `--accent-warm`
- **禁止硬编码新的十六进制配色**；菜单、设置、弹窗必须跟随主题
- 字体 Apple 优先栈（`SF Pro Text` 在 `Segoe UI` 前）
- 圆角/阴影：面板 14–18px，卡片用一档细边框 + 一层柔和阴影，不要重投影
- 启动页插图保持不变
- 参考：`docs/visual-concepts/README.md`、`docs/screenshots/theme-light.png`、`theme-dark.png`

## 5. 前端交付物

1. **浏览器菜单**：分组、快捷键、缩放、分屏、DevTools、打印、下载、设置入口
2. **任务面板**：核对报告、字段一致性、待核对提交、暂停/继续、修改指令
3. **权限设置**：4 个等级 + 各 agent profile，危险等级二次确认
4. **模型设置**：provider 列表、连接测试、截图能力标识、错误文案
5. **开始页外观**：默认/无背景/自定义背景，保留原插图
6. **收藏夹 / 统一设置页 / 功能插件区**：与主题一致，键盘可达
7. **设计画布状态卡**：由 feature status 驱动，不写死

## 6. 验收标准

```bash
npm run typecheck     # 必须通过
npx vitest run        # 现有 881 passed / 5 skipped 不能退化
npm run build         # 必须通过
```

UI 验收：

- 亮/暗两套截图（1440 宽，另加 1280 窄屏）无重叠、无横向滚动
- 菜单用键盘可完成：打开 → 方向键 → Enter → Escape；焦点可见
- 任务核对不能出现“未核对却显示完成”
- provider 测试超时 15s 有 loading/超时态，不冻结界面
- 权限 dangerous 有确认，不默认放行
- 开始页背景取消选择不报错
- 无 `console.error`（除预期的网络失败）
- 所有新增颜色来自 token；用 `git diff` 自查没有硬编码 palette

## 7. 后端已知限制（前端需要兜住）

1. Harness 的错误目前有中文硬编码，英文界面需要前端做映射/兜底
2. `DUPLEX_DSH_BIN` 只有环境变量入口，没有设置页；不要假装有
3. 开始页背景仍以 base64 存 JSON，读取可能慢；UI 要显示 loading
4. 后端未做打包 E2E；前端完成后需要一起做一次安装包走查
5. `src/main/index.ts` 仍偏大，但**不要在前端任务里重构后端**
6. 外部 MCP bridge 的静态工具列表问题仍未完全验证，不要依赖它做权限判断

## 8. 交付方式

- 分支：`feat/0.3.1-ui`，PR 目标 `feat/0.3.1-beta.2`
- PR 描述写：改了哪些屏幕、亮/暗截图、验收命令、未解决的 API gap
- 遇到后端缺口：不要改 `src/main/**`，在 PR 标 `backend-gap` 并说明需要的通道/类型
- 后端负责人：本会话；前端完成后由后端做合并与打包
