# 检查项、依据与已知误报

这张表说明 `dsh-miniapp-audit` **实际**检查了什么、依据是什么、哪里会误报、覆盖到什么程度。
所有规则都来自 [`lib/scan.js`](../lib/scan.js) 与 [`lib/asset-refs.js`](../lib/asset-refs.js)
里的常量与启发式：不做 AST 解析、不执行 JS、不访问微信后台、不跑真机。

> 这是线索，不是合规结论。微信规则一年改几次，表里的「依据」只代表整理时的官方口径；
> 提审前仍以后台提示与官方文档为准。

## 检查项

| # | 检查项 | 依据 | 已知误报 / 漏报 | 覆盖程度 |
|---|--------|------|------------------|----------|
| 1 | 隐私接口调用映射，21 类：昵称头像、位置、地址、发票、微信运动步数、手机号、车牌、照片/视频、文件、麦克风、摄像头、蓝牙、相册写入、通讯录写入、日历写入、四类传感器、剪切板 | 后台「设置 → 服务内容声明 → 用户隐私保护指引」的项名，以及各接口官方文档中的调用方式 | 误报：注释行已跳过，但普通字符串、变量名、被二次封装的 SDK 可能命中；漏报：`wx[name]()` 之类的动态调用、跨文件常量拼接 | 文本级逐行匹配 `.js/.wxml/.ts`；**不扫 JSON**（`app.json` 里的 `scope.userLocation` 是声明不是调用），不做 AST、不跟变量 |
| 2 | `requiredPrivateInfos` 地理位置声明：getLocation、getFuzzyLocation、chooseLocation、choosePoi、onLocationChange、startLocationUpdate、startLocationUpdateBackground | `app.json` 的 `requiredPrivateInfos` 字段与官方公告 | 误报：多环境 `app.json`、`miniprogramRoot` 不在根目录、只经封装间接调用的项目；漏报：动态声明或拆分到子包配置 | 只对照根级 `app.json` 的精确数组 + 直接 `wx.<api>(` 文本调用（走「2. requiredPrivateInfos 校验」与问题 `required-private-infos`） |
| 3 | 互斥声明：`getLocation` 与 `getFuzzyLocation` 不应同时声明 | 当前官方口径：位置类接口声明互斥 | 规则随官方调整即过时；不区分基础库版本 | 只对声明数组做静态对照 |
| 4 | 隐私授权链路探针：`onNeedPrivacyAuthorization`、`requirePrivacyAuthorize`、`openPrivacyContract`、`getPrivacySetting` | 隐私授权接口文档 | 误报：出现文本 ≠ 接入正确；漏报：封装后改名、运行时才挂上的回调 | 存在性提示（文件:行）；探针结果同时供第 11 条判定 |
| 5 | `__usePrivacyCheck__` 开关：显式 true / 显式 false / 未设置 | `app.json` 隐私协议开关说明 | 误报：历史项目/新基础库的默认行为可能不同，是否必须显式设置随官方口径变化 | 读取 `app.json` 的显式值；未设置由第 11 条报 `✗`，显式 false 且调了隐私接口由第 11 条单独报 |
| 6 | 静默失败 `fail: () => {}` | 小程序交互反馈规范：失败要让用户知道 | 误报：用户主动取消（showModal / showActionSheet / vibrate / hideLoading 等）、非关键调用、外层已统一处理；漏报：`fail(err) { /* 空 */ }` 与 `catch {}` 写法 | 启发式：向上回溯 40 行，取缩进最小的已知调用作为归属（见下方「坑 1」）；按 `⚠` 级别进问题清单 |
| 7 | `app.json` 基础项：可解析、`pages` 非空、页面文件在磁盘上 | `app.json` 配置文档；页面路由必须能落地 | 误报：`miniprogramRoot` / 自定义目录只在 `pages/`、`miniprogram/`、`src/` 三种候选里找；漏报：分包页面不检查 | 只读根级 `app.json` |
| 8 | tabBar：图标文件存在、`list` 不超过 5 项 | tabBar 官方限制 | 误报：无；但只校验本地文件存在，不校验图片尺寸/格式/网络路径；漏报：自定义 tabBar、`iconPath` 写成 `{{}}` 动态值 | 只查主包 `tabBar.list` |
| 9 | 资源体积预算：默认 2 MB / 单个分包 | 分包大小限制 | 误报：不识别分包归属，按整个工程的资产总和估算，多分包项目会被高估——**有 `subPackages` 时改用第 13 条**；漏报：只统计图片/音视频扩展名 | 常见图片/音视频扩展名的字节求和 |
| 10 | 未见引用资源 | 源码文本引用对账 | 误报：从源码文本推断不出名字的动态引用（见「坑 2」）、JSON/云端下发、路径大小写差异；漏报：运行时才决定的资源 | 静态文件名精确匹配 + 动态前缀保守保留；前缀来自模板占位、字符串拼接、模板字符串（`lib/asset-refs.js`），截不出前缀的写法仍按未见引用报告 |
| 11 | 隐私授权链路：调用了隐私接口却找不到任何授权入口（`onNeedPrivacyAuthorization` / `requirePrivacyAuthorize`），或把 `__usePrivacyCheck__` 显式关掉 | 用户隐私保护指引与授权接口：需要在 `app.js` 注册 `wx.onNeedPrivacyAuthorization`，用户同意后把 `agree` 回传给后端，接口才能被放行 | 误报：授权入口在封装的 SDK / 模板字符串 / 动态注册里，文本没出现；只在小程序某个页面注册；漏报：完全不注册但基础库版本较老、走不到弹窗的实现 | 只看源码里有没有这两个 API 名，判断不了注册时机、回调实现与 `agree` 是否回传；有隐私调用才检查 |
| 12 | 位置授权文案 `permission["scope.userLocation"].desc`：有位置类调用但 `app.json` 没配（或配了空串） | `app.json` 配置文档的 `permission` 字段：位置接口的授权弹窗文案与用途说明来自这里 | 误报：`miniprogramRoot` 不在根目录、文案放在其它构建产物里、只在子包用位置接口；漏报：动态生成的 `app.json`、`permission` 键写成变量 | 只读根级 `app.json` 的 `permission['scope.userLocation'].desc`，非空才算配置；没有位置调用时跳过 |
| 13 | 分包体积归属：按 `subPackages[].root` 把文件归到主包 / 各分包，分别对照上限 | 分包加载与体积限制：主包与单个分包各有上限 | 误报：`subPackages` 由脚本生成、root 前缀重叠（按最长前缀归属）、把云函数目录也算进来；漏报：没声明 `subPackages` 时退回第 9 条的资源总和口径 | 统计包内**所有文件**（不只资源），最长前缀归属；不做代码压缩率估算 |

依据链接：

- [app.json 配置（permission / requiredPrivateInfos / tabBar / subPackages）](https://developers.weixin.qq.com/miniprogram/dev/reference/configuration/app.html)
- [用户隐私保护指引与授权接口](https://developers.weixin.qq.com/miniprogram/dev/framework/user-privacy/PrivacyAuthorize.html)
- [分包加载与体积限制](https://developers.weixin.qq.com/miniprogram/dev/framework/subpackages/basic.html)

## 问题级别

`miniapp_release_check` 的每条问题都有 `severity`，报告里对应不同符号：

| 级别 | 符号 | 含义 | 涉及检查 |
|------|------|------|----------|
| `error` | `✗` | 提审前必须处理：要么真机直接报错，要么用户看不到授权弹窗 | 7、8、11、2、13、9 |
| `warn` | `⚠` | 需要人工确认的线索：不阻断运行，但容易被审核问用途或让用户「点了没反应」 | 6、12 |

结构化结果在工具的 `data.problems[]` 里：`{ code, severity, message }`，可以直接喂给脚本做门禁。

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
| `` `/assets/icons/icon-${tone}.png` ``（模板字符串，写在 `.js` 里） | `icon-` |

`examples/miniapp-demo` 里 `badge-gold.png` / `badge-silver.png` / `icon-success.png` /
`icon-warning.png` 现在都归为已引用，只剩真正没被引用的 `hero-banner.png`。

仍然覆盖不了的写法（会继续按「未见引用」报告，请人工确认）：

- 前缀本身是变量：`{{icon}}--{{tone}}.svg`、`` `${prefix}-active.png` ``；
- 后缀拼接：`name + '-active.png'`（只截前缀，不截后缀）；
- WXML 里的 `${tone}` 不是 WXML 语法，扫描器只在 `.js` 的模板字符串里认它；
- 后端下发 / 云端配置里的名字、大小写与真实文件不一致的路径。

删资源前至少确认三件事：

1. 没有被 JSON 配置、云函数、后端下发拼接引用；
2. 不是 `{{...}}` / 字符串拼接出来的运行时名字；
3. 灰度或回滚版本里没有人在引用。

### 坑 3：授权文案只在 `app.json`，而且要求非空

第 12 条只看 `permission["scope.userLocation"].desc` 这一个字段：

```json
{
  "permission": {
    "scope.userLocation": { "desc": "用于展示你附近的门店" }
  }
}
```

字段缺失、或者 `desc` 是空串，都会报 `⚠`。工程用 `miniprogramRoot` 把 `app.json`
放在别处时，这条会漏——那种结构请直接看工具输出里的「配置文件」一行是否为 `app.json`。

## 覆盖程度

- **静态文本扫描**：只看文件内容，不执行 JS、不跑小程序、不访问微信后台。
- **不覆盖**：类目/资质/版本号/提审备注、后台「用户隐私保护指引」的实际勾选、
  「接口设置」是否开通、真机授权弹窗表现。
- **已知边界**：映射表来自历史整理，规则可能过时；启发式归属会误判；正则命中一律只是线索。
- **行为测试**：`node --test "tests/*.test.mjs"` 覆盖上表 1–13 的命中/不误报夹具，
  样例报告的数字也由测试锁定（`tests/scan.test.mjs` 的「examples/miniapp-demo 回归」）。
