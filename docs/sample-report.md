# 样例报告

用仓库自带的 [`examples/miniapp-demo`](../examples/miniapp-demo) 跑一遍三个工具。
以下输出全部来自真实运行，只把本机绝对路径替换成了 `<repo>`；三段 `text` 块由
[`scripts/sample-report.mjs`](../scripts/sample-report.mjs) 生成，改检查项后重跑脚本即可，
不要手改数字（CI 会比对）。

> `examples/miniapp-demo` 是**故意保留问题的演示结构**，不是可运行模板：
> 它模拟一个提审前最容易被打回的小程序——调了隐私接口但没声明、没开隐私开关、
> 没配 `permission` 授权文案、tabBar 超限且图标缺失、有静默失败点、
> 带一张没被引用的 1.17 MB 设计稿。

## 运行方式

在 DSH 里装好插件后，分别调用（`path` 指向含 `app.json` 的那一层）：

```text
miniapp_privacy_scan({ path: "<repo>/examples/miniapp-demo" })
miniapp_asset_audit({ path: "<repo>/examples/miniapp-demo" })
miniapp_release_check({ path: "<repo>/examples/miniapp-demo" })
```

`miniapp_release_check` 会同时跑上面两项；它们不是替代关系——release_check 给结论，
另外两个给逐条明细。

## 1. `miniapp_privacy_scan`

<!-- BEGIN:privacy -->
```text
miniapp_privacy_scan <repo>/examples/miniapp-demo
15 source files scanned · 5 privacy categories hit · heuristic only

## 0. 隐私开关与授权链路
__usePrivacyCheck__ : 未设置 ⚠
  授权弹窗回调       onNeedPrivacyAuthorization app.js:7, app.js:8
  调用前授权门       requirePrivacyAuthorize    未发现文本引用（不代表不存在）
  打开协议原文       openPrivacyContract        未发现文本引用（不代表不存在）
  查询授权状态       getPrivacySetting          未发现文本引用（不代表不存在）

  ✅ 授权入口文本：onNeedPrivacyAuthorization

## 1. 历史映射命中的待核对项（5 类）
后台路径：设置 → 服务内容声明 → 用户隐私保护指引
[1] 收集你的位置信息  (1 处)
      pages/index/index.js:16  →  wx.getLocation
[2] 读取你的剪切板  (3 处)
      pages/index/index.js:35  →  wx.getClipboardData
      utils/clip.js:4  →  wx.getClipboardData
      utils/clip.js:10  →  wx.setClipboardData
[3] 收集你的手机号  (1 处)
      pages/index/index.wxml:13  →  open-type="getPhoneNumber"
[4] 收集你的昵称、头像  (2 处)
      pages/index/index.wxml:14  →  open-type="chooseAvatar"
      pages/profile/profile.js:9  →  wx.getUserProfile
[5] 使用你的相册(仅写入)权限  (1 处)
      pages/profile/profile.js:20  →  wx.saveImageToPhotosAlbum

  ⚠ 后台会按提交版本自动把调用到的接口标为必填，标红的一律不能漏。
  扫描结果不能直接决定该勾选哪些项，必须与真实功能核对。

## 2. requiredPrivateInfos 校验
  配置文件 : app.json
  当前声明 : []（空）
  待核对：发现 wx.getLocation 直接调用，app.json 未列出该项
     若当前规则要求，运行时会报：getLocation:fail the api need to be declared in the requiredPrivateInfos field in app.json
  仅在当前规则要求后再补声明，不要照历史清单改配置。

## 2b. permission 授权文案
  ⚠ 发现位置类调用，但 app.json 没有 permission["scope.userLocation"].desc。
    位置接口的授权弹窗文案来自这个字段；缺了只能在真机上看到默认文案，提审也容易被问用途。

## 3. 静默失败点 fail: () => {}（6 处）
  ! pages/index/index.js:22  ⚠ 需检查  ← fail: () => {},
  ! pages/index/index.js:30  ⚠ 需检查  ← fail: () => {},
  · pages/index/index.js:51  （疑似合理静默：附近 showActionSheet，向上 5 行）
  ! pages/profile/profile.js:15  ⚠ 需检查  ← fail: () => {},
  ! pages/profile/profile.js:23  ⚠ 需检查  ← fail: () => {},
  · pages/profile/profile.js:32  （疑似合理静默：附近 showModal，向上 3 行）

  需检查的 4 处：失败时用户看到的是「点了没反应」，应给可读原因 + console.error(errMsg)。
  ℹ 归属是启发式的（向上回溯 40 行找最近的已知调用），「需检查」项请人工过一眼。
```
<!-- END:privacy -->

## 2. `miniapp_asset_audit`

<!-- BEGIN:asset -->
```text
miniapp_asset_audit <repo>/examples/miniapp-demo
12 assets · 1.17 MB total · budget 2 MB

## 体积构成
  .png     12 个  1.17 MB

## 预算（2 MB / 单个分包）
  ✅ 余量 845.6 KB

## 最大的 10 个
    1.17 MB  assets/images/hero-banner.png
      286 B  assets/images/logo.png
      200 B  assets/badges/badge-silver.png
      199 B  assets/badges/badge-gold.png
      137 B  assets/icons/compass-active.png
      137 B  assets/icons/user.png
      136 B  assets/icons/compass.png
      136 B  assets/icons/home-active.png
      136 B  assets/icons/home.png
      136 B  assets/icons/icon-success.png

## 未见引用（1 个，1.17 MB）
    1.17 MB  assets/images/hero-banner.png

  ⚠ 这些只是「没在源码文本里找到名字」。删之前先确认：
    · 没有被 JSON 配置、云函数或后端下发拼接引用
    · 动态前缀规则命中时会被保留（宁可多留，绝不误删）
```
<!-- END:asset -->

## 3. `miniapp_release_check`

<!-- BEGIN:release -->
```text
miniapp_release_check <repo>/examples/miniapp-demo
33 files · verdict: NEEDS-WORK

## 自动检查
  ✗ tabBar 图标缺失：assets/icons/orders.png（iconPath）, assets/icons/orders-active.png（selectedIconPath）, assets/icons/cart.png（iconPath）, assets/icons/cart-active.png（selectedIconPath）, assets/icons/settings.png（iconPath）
  ✗ tabBar 有 6 项，微信上限是 5
  ✗ app.json 未设置 __usePrivacyCheck__
  ✗ requiredPrivateInfos 可能缺 getLocation
  ⚠ 用了位置接口，但 app.json 没有 permission["scope.userLocation"].desc 授权文案
  ⚠ 4 处静默失败没有错误反馈

  ✗ 必须处理 4 项 · ⚠ 待核对 2 项

## 隐私
  5 类接口命中 · 6 处静默失败 · 声明 0 项

## 资源
  12 个 · 1.17 MB · 未见引用 1 个（1.17 MB）

## 工具查不到的部分
  · 后台「用户隐私保护指引」是否与服务内容一致
  · 「接口设置」里对应接口是否已开通
  · 真机授权弹窗的实际表现
  · 类目、资质、版本号与提审备注

前一节是自动检查，后一节必须人工过。上面两项详细报告用 miniapp_privacy_scan / miniapp_asset_audit 单独看。
```
<!-- END:release -->

## 怎么读这份报告

1. **先看 verdict 与 problems**：`✗` 是提审前必须处理的硬项（示例里有 4 条），
   `⚠` 是需要人工确认的线索（示例里有 2 条）。都处理完才值得跑真机。
2. **隐私映射是「待核对」不是「必填」**：后台会按提交版本自动把调用到的接口标成必填项，
   扫描只是提前把候选摆出来；到底勾哪些，要结合真实功能与后台提示。
3. **`requiredPrivateInfos` 只声明不够**：改完 `app.json` 还要在后台「开发 → 开发管理 →
   接口设置」开通对应接口，否则真机照样 `fail`。
4. **授权链路要看两处**：`__usePrivacyCheck__` 没设置、或者调了隐私接口却找不到
   `onNeedPrivacyAuthorization` / `requirePrivacyAuthorize`，用户就看不到授权弹窗。
   示例工程在 `app.js` 里注册了回调，所以这一条通过。
5. **位置接口还要 `permission` 文案**：`app.json` 的
   `permission["scope.userLocation"].desc` 决定授权弹窗上写什么用途；示例故意没配，
   报告里是 `⚠` 而不是 `✗`——它不阻断运行，但提审时容易被问。
6. **静默失败看 `需检查` 那几行**：示例里 `showActionSheet` / `showModal` 的失败属于用户
   主动取消，被判为「疑似合理静默」；`getLocation`、`request`、`getUserProfile`、
   `saveImageToPhotosAlbum` 四处失败没有错误反馈，需要补 `showToast` / `console.error`。
7. **未见引用不等于可以删**：`badge-*.png` 由 `badge-{{item.level}}.png` 动态拼接引用，
   现在能正确截出 `badge-` 前缀、归为已引用（`icon-*.png` 同理）；真正没被引用的是
   `hero-banner.png` 这张 1.17 MB 设计稿，先确认设计稿/活动页是否已经下线，
   再决定删除或换 WebP。动态前缀的覆盖边界见 [checks.md](checks.md) 的「坑 2」。
8. **工具查不到的部分别跳过**：后台隐私指引、接口开通、真机授权弹窗、类目资质，
   都不在任何静态扫描的覆盖范围内。

检查项的依据、误报边界与覆盖程度见 [checks.md](checks.md)。

## 复现

```bash
git clone https://github.com/Lee2277-t/dsh-miniapp-audit
cd dsh-miniapp-audit
node scripts/sample-report.mjs   # 重新生成本页的三段输出
```
