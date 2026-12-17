> 已被 `docs/release-0.3.1.md`（0.3.1 正式版）取代；本文保留为预发布历史记录。

# Duplex 0.3.1-beta.2（预发布）

0.3.1-beta.2 基于 0.3.0，把一批浏览器协作与后端能力合入预发布分支。**0.3.0 仍是当前 Latest 稳定版**；本版暂未提供签名安装包，建议源码构建或等正式版。

## 新增能力

- **任务核对/证据流**：动作核对报告、字段读回一致性、待核对提交、确认任务完成、单任务暂停/继续
- **前台输入队列**：AI 输入按到达顺序执行；人工修改同一字段会中断当前填写；人工操作会让此前的观察失效
- **权限收紧**：Codex 浏览器权限分级、只读表达式白名单、跨域 iframe 显式授权
- **DeepSeek Harness 集成**：新建/续聊/历史镜像，使用本机 Harness 和用户自己的凭据
- **浏览器 UI**：浏览器菜单（缩放/分屏/打印/下载/DevTools）、收藏夹、统一设置页、AI 工作区
- **模型诊断**：连接测试、错误分类、Responses 截图输入能力探测

## 本次后端修缮

- **Harness 启动探测**：只有应用包内 CLI 真实存在时才走 desktop 启动；新增 `DUPLEX_DSH_BIN` 覆盖，避免 availability 误报和 `spawn ENOENT`
- **协议错误可诊断**：ACP 协议版本不匹配时回报实际版本，而不是笼统“不可用”
- **权限白名单防漂移**：导出权限工具名集合，新增测试保证每个名字都真实存在于工具注册表
- **中止语义**：前台输入队列把非 Error 的 abort reason 归一化成正常异常
- **MCP 版本同步**：bridge 版本跟随 `package.json`
- **菜单主题**：浏览器菜单改用应用 `--bg-elev` / `--line` / `--bg-btn-hover` token，不再硬编码自己的亮暗配色
- **起始页插图恢复**：beta.1 误把默认背景设成 `'none'`，升级后内置插图消失；已恢复默认 `'default'`，读取逻辑接受显式 `'none'`，切换背景实时生效
- **发布卫生**：补齐本发布说明，README 标注预发布状态

## 验证

- `npm run typecheck` ✅
- `npx vitest run`：881 passed / 5 skipped（82 文件）
- `npm run build` ✅
- 新增 `tests/backend-hardening.test.ts`（4 项不变量）

## 已知限制

- 未签名、未构建安装包；Windows SmartScreen 会拦截未签名包
- DeepSeek Harness 依赖本机安装；不支持时会明确报错，但尚无版本范围探测
- 开始页自定义背景仍以 base64 存在设置 JSON 中（最多 6MB），后续应迁移到资产库
- `src/main/index.ts` 仍然偏大；菜单/DevTools/任务 IPC 可继续拆模块
- Harness 读本地 `~/.dsh/sessions`，属于隐私敏感面；发布前应在界面上说明
- 本版只做了源码门禁与静态审查，未做完整 UI 走查和打包 E2E
