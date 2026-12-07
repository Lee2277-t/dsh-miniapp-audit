# miniapp-demo

`dsh-miniapp-audit` 的演示小程序结构，**不是可运行模板**。

它刻意保留了提审前最容易被驳回的几类写法：

- 调用了 `wx.getLocation`，但 `app.json` 没有 `requiredPrivateInfos` 声明
- 调用了手机号、头像、相册、剪切板接口，但没设置 `__usePrivacyCheck__`
- 若干 `fail: () => {}` 静默失败点，其中两处是用户主动取消（合理），四处需要补错误反馈
- tabBar 有 6 项（超过微信上限 5 项），并故意缺少 6 个图标文件
- `assets/images/hero-banner.png` 没有被源码引用
- `assets/badges/badge-*.png` 只通过 `badge-{{item.level}}.png` 动态拼接引用

扫描它：

```text
miniapp_release_check({ path: "dsh-miniapp-audit/examples/miniapp-demo" })
```

完整输出见 [docs/sample-report.md](../../docs/sample-report.md)。
