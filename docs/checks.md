# 检查项、依据与已知误报

这张表说明 `dsh-miniapp-audit` **实际**检查了什么、依据是什么、哪里会误报、覆盖到什么程度。
所有规则都来自 [`index.js`](../index.js) 与 [`lib/asset-refs.js`](../lib/asset-refs.js)
里的常量与启发式：不做 AST 解析、不执行 JS、不访问微信后台、不跑真机。

> 这是线索，不是合规结论。微信规则一年改几次，表里的「依据」只代表整理时的官方口径；
> 提审前仍以后台提示与官方文档为准。

## 检查项

| # | 检查项 | 依据 | 已知误报 / 漏报 | 覆盖程度 |
|---|--------|------|------------------|----------|
| 1 | 隐私接口调用映射，21 类：昵称头像、位置、地址、发票、微信运动步数、手机号、车牌、照片/视频、文件、麦克风、摄像头、蓝牙、相册写入、通讯录写入、日历写入、四类传感器、剪切板 | 后台「设置 → 服务内容声明 → 用户隐私保护指引」的项名，以及各接口官方文档中的调用方式 | 误报：注释行已跳过，但普通字符串、变量名、被二次封装的 SDK 可能命中；漏报：`wx[name]()` 之类的动态调用、跨文件常量拼接 | 文本级逐行匹配 `.js/.wxml/.json/.ts`，不做 AST、不跟变量 |
| 2 | `requiredPrivateInfos` 地理位置声明：getLocation、getFuzzyLocation、chooseLocation、choosePoi、onLocationChange、startLocationUpdate、startLocationUpdateBackground | `app.json` 的 `requiredPrivateInfos` 字段与官方公告 | 误报：多环境 `app.json`、`miniprogramRoot` 不在根目录、只经封装间接调用的项目；漏报：动态声明或拆分到子包配置 | 只对照根级 `app.json` 的精确数组 + 直接 `wx.<api>(` 文本调用 |
| 3 | 互斥声明：`getLocation` 与 `getFuzzyLocation` 不应同时声明 | 当前官方口径：位置类接口声明互斥 | 规则随官方调整即过时；不区分基础库版本 | 只对声明数组做静态对照 |
| 4 | 隐私授权链路探针：`onNeedPrivacyAuthorization`、`requirePrivacyAuthorize`、`openPrivacyContract`、`getPrivacySetting` | 隐私授权接口文档 | 误报：出现文本 ≠ 接入正确；漏报：封装后改名、运行时才挂上的回调 | 存在性提示（文件:行），不判断调用顺序、参数与返回值 |
| 5 | `__usePrivacyCheck__` 开关 | `app.json` 隐私协议开关说明 | 误报：历史项目/新基础库的默认行为可能不同，是否必须显式设置随官方口径变化 | 读取 `app.json` 的显式值（true / false / 未设置）；`miniapp_release_check` 只把「未设置」列为问题 |
| 6 | 静默失败 `fail: () => {}` | 小程序交互反馈规范：失败要让用户知道 | 误报：用户主动取消（showModal / showActionSheet / vibrate / hideLoading 等）、非关键调用、外层已统一处理；漏报：`fail(err) { /* 空 */ }` 与 `catch {}` 写法 | 启发式：向上回溯 40 行，取缩进最小的已知调用作为归属（见下方「坑 1」） |
| 7 | `app.json` 基础项：可解析、`pages` 非空、页面文件在磁盘上 | `app.json` 配置文档；页面路由必须能落地 | 误报：`miniprogramRoot` / 自定义目录只在 `pages/`、`miniprogram/`、`src/` 三种候选里找；漏报：分包页面不检查 | 只读根级 `app.json` |
| 8 | tabBar：图标文件存在、`list` 不超过 5 项 | tabBar 官方限制 | 误报：无；但只校验本地文件存在，不校验图片尺寸/格式/网络路径；漏报：自定义 tabBar | 只查主包 `tabBar.list` |
| 9 | 资源体积预算：默认 2 MB / 单个分包 | 分包大小限制 | 误报：不识别分包归属，按整个工程的资产总和估算，多分包项目会被高估 | 常见图片/音视频扩展名的字节求和 |
| 10 | 未见引用资源 | 源码文本引用对账 | 误报：从源码文本推断不出名字的动态引用（见「坑 2」）、JSON/云端下发、路径大小写差异；漏报：运行时才决定的资源 | 静态文件名精确匹配 + 动态前缀保守保留；前缀来自模板占位、字符串拼接、模板字符串（`lib/asset-refs.js`），截不出前缀的写法仍按未见引用报告 |

依据链接：

- [app.json 配置（requiredPrivateInfos / tabBar / subPackages）](https://developers.weixin.qq.com/miniprogram/dev/reference/configuration/app.html)
- [用户隐私保护指引与授权接口](https://developers.weixin.qq.com/miniprogram/dev/framework/user-privacy/PrivacyAuthorize.html)
- [分包加载与体积限制](https://developers.weixin.qq.com/miniprogram/dev/framework/subpackages/basic.html)

## 常见坑

### 坑 1：静默失败的 `fail` 到底属于谁

```js
wx.showActionSheet({
  success: () => { wx.showModal({ ... }) },
  fail: () => {}          // 属于外层 showActionSheet：用户主动取消是正常结果
})
```

只看「最近出现的调用」会把上面的 `fail` 记到 `showModal` 头上，判成「需检查」；
只看缩进也可能被嵌套对象骗过。工具的做法是向上回溯 40 行，在所有已知调用里取缩进
最小的那个（最外层对象字面量）。

在自带示例里可以对照两处：

- `examples/miniapp-demo/pages/index/index.js` 的 `openFilter()`：`fail` 归到
  `showActionSheet`，报告为「疑似合理静默」；
- 同文件的 `locate()`：`wx.getLocation` 的 `fail` 没有可归因的调用，报告为「需检查」。

扫描结果里的「疑似合理静默：附近 showActionSheet，向上 N 行」也只是线索，
仍然建议人看一眼。

### 坑 2：「未见引用」不等于可以删 —— 动态拼接引用

```xml
<image src="/assets/badges/badge-{{item.level}}.png" />
```

资源审计在源码里找文件名或可辨认的前缀；`badge-gold.png` 这类只在运行期拼出来的名字，
如果前缀截不出来，就会被列进「未见引用」。1.0.1 起前缀提取支持三种常见写法
（实现在 [`lib/asset-refs.js`](../lib/asset-refs.js)）：

| 写法 | 截出的前缀 |
| --- | --- |
| `badge-{{item.level}}.png`（WXML / WXSS / JSON 模板占位） | `badge-` |
| `'/assets/badges/badge-' + level`（单/双引号字符串拼接） | `badge-` |
| `` `/assets/icons/icon-${tone}.png` ``（模板字符串） | `icon-` |

`examples/miniapp-demo` 里 `badge-gold.png` / `badge-silver.png` / `icon-success.png` /
`icon-warning.png` 现在都归为已引用，只剩真正没被引用的 `hero-banner.png`。

仍然覆盖不了的写法（会继续按「未见引用」报告，请人工确认）：

- 前缀本身是变量：`{{icon}}--{{tone}}.svg`、`` `${prefix}-active.png` ``；
- 后缀拼接：`name + '-active.png'`（只截前缀，不截后缀）；
- 后端下发 / 云端配置里的名字、大小写与真实文件不一致的路径。

删资源前至少确认三件事：

1. 没有被 JSON 配置、云函数、后端下发拼接引用；
2. 不是 `{{...}}` / 字符串拼接出来的运行时名字；
3. 灰度或回滚版本里没有人在引用。

## 覆盖程度

- **静态文本扫描**：只看文件内容，不执行 JS、不跑小程序、不访问微信后台。
- **不覆盖**：类目/资质/版本号/提审备注、后台「用户隐私保护指引」的实际勾选、
  「接口设置」是否开通、真机授权弹窗表现。
- **已知边界**：映射表来自历史整理，规则可能过时；启发式归属会误判；正则命中一律只是线索。
