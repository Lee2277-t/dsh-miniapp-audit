# miniapp-audit

**中文** · [English](README.en.md)

[![ci](https://github.com/Lee2277-t/miniapp-audit/actions/workflows/ci.yml/badge.svg)](https://github.com/Lee2277-t/miniapp-audit/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

> 原名 `dsh-miniapp-audit`（npm 包名 `dsh-miniapp-audit` 保持兼容，旧 GitHub 地址自动 301 跳转）。现已内置全宿主通用 stdio MCP 服务（`bin/mcp-server.mjs` + `server.json`），可直接接入 Antigravity / Claude Code / Codex / Cursor / OpenCode / Windsurf / Cline / DSH。

微信小程序提交审核之前，先把能机器查的部分查一遍：隐私接口与后台声明是否对得上、
`requiredPrivateInfos` 是否漏项、授权链路（`__usePrivacyCheck__` / `onNeedPrivacyAuthorization`）
是否接上、位置授权文案配没配、有没有静默失败点、主包与分包体积、未引用资源是否超标。

**[样例报告](docs/sample-report.md)**：自带 demo 的真实扫描输出（NEEDS-WORK 一份） ｜
**[检查项与已知误报](docs/checks.md)**：每条规则的依据、误报边界、覆盖程度 ｜
**[30 秒上手](#30-秒上手)**

## 全宿主 MCP 接入

```json
{
  "mcpServers": {
    "miniapp-audit": {
      "command": "node",
      "args": ["/path/to/miniapp-audit/bin/mcp-server.mjs"]
    }
  }
}
```

兼容 stdio JSON-RPC 2.0（NDJSON 与 `Content-Length` 双帧格式），暴露 `miniapp_release_check`、`miniapp_privacy_scan`、`miniapp_asset_audit`。

## 30 秒上手

```bash
# 1. 装进当前 DSH profile
dsh plugin add github:Lee2277-t/miniapp-audit
```

```text
# 2. 提审前先把三个工具跑一遍（path 指向含 app.json 的那一层）
miniapp_release_check({ path: "D:/work/my-miniapp" })
miniapp_privacy_scan({ path: "D:/work/my-miniapp" })   # 逐条隐私线索
miniapp_asset_audit({ path: "D:/work/my-miniapp" })    # 体积与引用对账
```

`miniapp_release_check` 先给结论和问题清单；另外两个工具给文件与行号级别的明细。
仓库里有一份可扫描的演示工程（[`examples/miniapp-demo`](examples/miniapp-demo)），
它的完整输出就是 [docs/sample-report.md](docs/sample-report.md)。

## 为什么

小程序被驳回最常见的原因不是功能不行，是**隐私声明和实际调用对不上**：
代码里调了 `wx.getLocation`，后台的「用户隐私保护指引」里没勾对应项；
或者 `requiredPrivateInfos` 漏了声明，真机上直接 `fail`。

这类问题的共同点是：**代码里看得见，界面上看不见**。提审前翻一遍源码不现实，
提审后被打回又得重来一轮。这个插件就是把这一步变成一条命令。

## 三个工具

### `miniapp_privacy_scan`

扫隐私接口调用，逐条给文件与行号：

```text
## 1. 历史映射命中的待核对项（5 类）
[1] 收集你的位置信息  (1 处)
      pages/index/index.js:16  →  wx.getLocation
[2] 读取你的剪切板  (3 处)
      pages/index/index.js:35  →  wx.getClipboardData
      …
[3] 收集你的手机号  (1 处)
      pages/index/index.wxml:13  →  open-type="getPhoneNumber"
[4] 收集你的昵称、头像  (2 处)
      pages/index/index.wxml:14  →  open-type="chooseAvatar"
      …
[5] 使用你的相册(仅写入)权限  (1 处)
      pages/profile/profile.js:20  →  wx.saveImageToPhotosAlbum

## 2. requiredPrivateInfos 校验
  待核对：发现 wx.getLocation 直接调用，app.json 未列出该项

## 2b. permission 授权文案
  ⚠ 发现位置类调用，但 app.json 没有 permission["scope.userLocation"].desc。

## 3. 静默失败点 fail: () => {}（6 处）
  ! pages/index/index.js:22  ⚠ 需检查  ← fail: () => {},
  · pages/index/index.js:51  （疑似合理静默：附近 showActionSheet，向上 5 行）
  …
```

覆盖 21 类：昵称头像、位置、地址、发票、步数、手机号、车牌、照片视频、文件、
麦克风、摄像头、蓝牙、相册、通讯录、日历、四类传感器、剪切板。
完整节选见 [docs/sample-report.md](docs/sample-report.md) 的第 1 节。

**静默失败那一节是重点。** `fail: () => {}` 让用户在失败时看到的是「点了没反应」。
但并不是所有静默都该报——`wx.showModal` 用户主动取消是正常的。
判断方式是向上回溯 40 行、取**缩进最小**的那个调用（最外层对象字面量）：

```js
wx.showActionSheet({
  success: () => { wx.showModal({ ... }) },
  fail: () => {}          // 属于外层 showActionSheet，不是 showModal
})
```

只看「最近」或只看缩进层级都会判错，细节见 [docs/checks.md 的「坑 1」](docs/checks.md#坑-1静默失败的-fail-到底属于谁)。

### `miniapp_asset_audit`

```text
## 预算（2 MB / 单个分包）
  ✅ 余量 845.6 KB
## 最大的 10 个
    1.17 MB  assets/images/hero-banner.png
## 未见引用（1 个，1.17 MB）
    1.17 MB  assets/images/hero-banner.png
    …
```

原则是**宁可多留，绝不误删**。能从源码截出前缀的动态引用会保守保留，例如
`badge-{{item.level}}.png`、`'prefix-' + name`、`` `icon-${tone}.png` ``；
截不出前缀的写法（`{{icon}}--{{tone}}.svg`、`name + '-active.png'`）仍按「未见引用」
报告。报告里说的是「没在源码文本里找到名字」，不是「可以删」。边界见
[docs/checks.md 的「坑 2」](docs/checks.md#坑-2未见引用不等于可以删--动态拼接引用)。

### `miniapp_release_check`

把上面两项合成一份提审前报告，外加基础配置检查：

```text
## 自动检查
  ✗ tabBar 图标缺失：assets/icons/orders.png（iconPath）, …
  ✗ tabBar 有 6 项，微信上限是 5
  ✗ app.json 未设置 __usePrivacyCheck__
  ✗ requiredPrivateInfos 可能缺 getLocation
  ⚠ 用了位置接口，但 app.json 没有 permission["scope.userLocation"].desc 授权文案
  ⚠ 4 处静默失败没有错误反馈

  ✗ 必须处理 4 项 · ⚠ 待核对 2 项

## 工具查不到的部分
  · 后台「用户隐私保护指引」是否与服务内容一致
  · 「接口设置」里对应接口是否已开通
  · 真机授权弹窗的实际表现
```

每条问题带 `severity`（`error` = 必须处理，`warn` = 待核对），结构化结果在
`data.problems[]` 里，可以直接拿去做门禁。最后那一节是刻意留的：工具只负责把要核对的地方
摆出来，不能替你下合规结论。

## 检查项与误报边界

十三条规则各自查什么、依据哪份官方文档、哪里会误报/漏报、覆盖到什么程度，
整理在 [docs/checks.md](docs/checks.md)。这里只强调三点：

- 全部是**静态文本扫描**：不执行 JS、不跑小程序、不访问微信后台；
- 隐私映射的 21 类是**历史整理**，规则一年改几次，以后台提示和官方文档为准；
- 正则命中一律只是**线索**，报告里每一处都带文件与行号，方便你逐条核对。

1.1.0 新增的三条都是「代码里看得见、界面上看不见」的问题：

| 新检查 | 报什么 | 级别 |
| --- | --- | --- |
| 授权链路 | 调了隐私接口，却找不到 `onNeedPrivacyAuthorization` / `requirePrivacyAuthorize`；或 `__usePrivacyCheck__` 被显式关掉 | `✗` |
| 授权文案 | 用了位置接口，`app.json` 没有 `permission["scope.userLocation"].desc` | `⚠` |
| 分包体积 | 按 `subPackages[].root` 归属主包与各分包，分别对照上限（不再拿资源总和估算） | `✗` |

## 测试

```bash
npm test                                  # node --test "tests/*.test.mjs"
node scripts/sample-report.mjs            # 重新生成 docs/sample-report.md 的三段输出
node scripts/sample-report.mjs --check    # CI 用：样例报告是否与当前检查一致
```

行为夹具都用 `node:fs` 写在系统临时目录里（干净工程、隐私未声明、授权链路缺失、
permission 文案缺失、tabBar 图标缺失/超限、分包超预算、动态引用前缀……），
不联网、不需要 `npm install`。CI 每次 push 都会跑测试，并比对样例报告是否过期。

## English

`dsh-miniapp-audit` is a DSH plugin that checks a WeChat mini program before it is
submitted for review. It maps privacy-API usage (21 categories) to the console's
user-privacy guideline items, validates `requiredPrivateInfos`, the privacy switch and the
authorization chain (`onNeedPrivacyAuthorization`), flags a missing
`permission["scope.userLocation"].desc`, points out silent `fail: () => {}` handlers, and
audits package weight per subpackage, tabBar config and unreferenced assets. Every lead
carries a file and line so it can be verified by hand — the scan runs locally, never
executes the mini program and never replaces the console review. A runnable demo and its
real report are in [`examples/miniapp-demo`](examples/miniapp-demo) and
[docs/sample-report.md](docs/sample-report.md); the rule table with known false positives
is [docs/checks.md](docs/checks.md).

## 安装

```bash
dsh plugin add github:Lee2277-t/dsh-miniapp-audit
```

## 配置

```yaml
maxFindings: 60
packageLimitMB: 2
```

## 立场

**这是线索，不是结论。** 映射表来自历史整理，规则一年改几次，可能过时。
报告里每一处都带文件与行号，就是为了让你能自己去核对。

工具不访问后台、不执行真机测试、不判断类目与资质。

## 许可

MIT。
