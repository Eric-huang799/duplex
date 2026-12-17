# 发布流程（严格版）

目标：**main 上任何时间点都能发版；版本、说明、产物、自动更新四件事对得上。**

## 唯一真相源

| 内容 | 位置 |
| --- | --- |
| 版本号 | `package.json` 的 `version` |
| 发布说明 | `docs/release-<version>.md` |
| 变更列表 | `CHANGELOG.md` |
| 自动更新源 | GitHub Releases（`electron-builder` 的 GitHub provider） |
| 构建产物 | CI 的 `release/*.exe` / `*.dmg` / `*.AppImage` + `latest*.yml` + `*.blockmap` |

版本号必须与 tag 完全一致；CI 会在打包前运行 `scripts/check-release.mjs`，不一致直接失败。

## 发版步骤

1. 从 `main` 拉分支，完成改动并通过 `npm run typecheck`、`npx vitest run`、`npm run build`。
2. 升级版本（`npm version <x.y.z> --no-git-tag-version`），补 `docs/release-<version>.md` 与 `CHANGELOG.md`。
3. 本地跑 `npm run release:check -- v<version>`。
4. 提交并合并到 `main`；确认 `main` 的 CI 绿。
5. 打 annotated tag 并推送：`git tag -a v<version> -m "Duplex <version>"`、`git push origin v<version>`。
6. 等 `build` workflow 完成：三平台打包、上传安装器与 `latest*.yml`，release 自动标记 Latest；带 `-beta` 的 tag 保持 prerelease。
7. 在一台**旧版本**安装包上验证：启动后 30 分钟内应发现更新、后台下载、退出时安装；设置页的「重启并更新」可用。
8. 发布后不再移动 tag。发现严重问题就发新的 patch 版本，**不要删除旧产物**（自动更新客户端可能正在下载它）。

## CI 门禁

- tag 构建必须通过：typecheck → 全量测试 → `release:check` → 打包。
- Windows/macOS 正式包应配置代码签名证书（如 `WINDOWS_CSC_LINK` / `WINDOWS_CSC_KEY_PASSWORD`，mac 用对应证书 secret）；未配置签名的构建只能用于内部测试，不应当成正式版发布。
- 上传产物必须包含 `latest.yml` / `latest-mac.yml` / `latest-linux.yml` 与 blockmap，否则自动更新会静默失效。
- 正式 release 才允许 `--latest`；预发布不得抢 Latest（GitHub 会拒绝，CI 已区分）。

## 自动更新

- 仅在**打包版本**启用：`app.isPackaged` 且 `resources/app-update.yml` 存在；开发态永不联网检查。
- 启动 15 秒后检查一次，之后每 30 分钟检查；网络恢复时渲染层会立刻再触发一次。
- 发现新版本后 `autoDownload = true` 后台下载，`autoInstallOnAppQuit = true`；下载完成时界面提示「重启并更新」。
- 更新源固定为 `github.com/Eric-huang799/duplex` 的 **Latest** release；预发布不会推给正式用户。
- 回滚：不要撤回/替换已发布产物；发更高版本的修复包，让客户端自然升级。

## 禁止事项

- 不要手工往 GitHub Release 上传与 CI 不一致的安装包。
- 不要在 `main` 上直接改版本号后不更新说明/tag。
- 不要 force-push `main` 或移动已发布 tag。
- 不要把未签名、未带 `latest*.yml` 的构建当作正式版发布。
