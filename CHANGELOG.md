# 更新日志

## 1.1.0 — 2026-12-08

### 新增检查（三条，都有官方依据与夹具）

- **隐私授权链路**：调用了隐私接口，却找不到 `onNeedPrivacyAuthorization` /
  `requirePrivacyAuthorize` 任何一处文本，或在 `app.json` 里把 `__usePrivacyCheck__`
  显式设成 `false`。级别 `error`。
- **位置授权文案**：用了位置类接口，但 `app.json` 没有
  `permission["scope.userLocation"].desc`（或为空串）。级别 `warn`。
- **分包体积归属**：按 `subPackages[].root` 把文件归到主包与各分包，分别对照
  `packageLimitMB`（默认 2 MB），不再拿资源总和估算多分包工程。级别 `error`。

### 改进

- `miniapp_release_check` 的每条问题带 `severity`（`error` / `warn`）与 `code`，
  报告分别用 `✗` / `⚠` 输出，并给出「必须处理 N 项 · 待核对 N 项」汇总；
  结构化结果在 `data.problems[]`，可直接做门禁。
- 隐私扫描不再把 `app.json` 的 `scope.userLocation` 声明算成「接口调用」：
  扫描源码只取 `.js/.wxml/.ts`，已正确配置 `permission` 的工程不再凭空多一类命中。
- `miniapp_privacy_scan` 新增「2b. permission 授权文案」小节和授权入口结论行。

### 测试与文档

- 新增 `tests/scan.test.mjs`（27 项）：临时目录夹具覆盖隐私未声明、开关关掉、
  授权链路缺失、permission 文案缺失、tabBar 图标缺失/超限、页面缺失、单包与分包超预算、
  动态引用前缀、干净工程通过，并锁定 `examples/miniapp-demo` 的报告数字。
  整个套件一条命令：`node --test "tests/*.test.mjs"`（51 项，含 1.0.1 的 24 项资源引用测试）。
- 新增 `scripts/sample-report.mjs`：`docs/sample-report.md` 的三段输出由它生成，
  `--check` 供 CI 比对，样例报告不再手写数字。
- 同步更新 [docs/checks.md](docs/checks.md)：检查项 13 条，补「问题级别」表与「坑 3」。
- 检查实现拆到 [`lib/scan.js`](lib/scan.js)、工具定义拆到 [`lib/tools.js`](lib/tools.js)：
  插件与测试跑同一份代码，测试不需要 `npm install`。
- CI 增加 `node --test "tests/*.test.mjs"` 与样例报告一致性检查。

## 1.0.1 — 2026-12-08

- 修 `asset-audit` 的动态引用前缀提取：模板占位、字符串拼接、模板字符串不再误报，
  `badge-*` / `icon-*` 正确归为已引用。
- 补样例报告、检查项表格与 30 秒上手。

## 1.0.0 — 2026-11-21

首个版本：`miniapp_privacy_scan`、`miniapp_asset_audit`、`miniapp_release_check` 三个工具，
21 类隐私接口映射、`requiredPrivateInfos` 校验、静默失败归属、资源引用对账。
