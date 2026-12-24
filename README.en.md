# dsh-miniapp-audit

[中文说明](README.md) · **English** · [Sample Report](docs/sample-report.md)

DeepSeek Harness (DSH) plugin for pre-submission checks on **WeChat Mini Programs**: privacy API vs. declaration alignment, `requiredPrivateInfos` gaps, `__usePrivacyCheck__` / `onNeedPrivacyAuthorization` wiring, location permission copy, silent-failure spots, main/sub-package sizes, and unreferenced assets.

## Tools

- `miniapp_release_check`: Overall pre-submission verdict and prioritized issue list.
- `miniapp_privacy_scan`: File-and-line inventory of privacy API calls.
- `miniapp_asset_audit`: Package size and unreferenced asset reconciliation.

Includes a runnable demo project at [`examples/miniapp-demo`](examples/miniapp-demo).

## Install

```bash
dsh plugin add github:Lee2277-t/dsh-miniapp-audit
```

## License

[MIT](LICENSE) © 2026 LeeConstantine
