# miniapp-audit

[中文说明](README.md) · **English** · [Sample Report](docs/sample-report.md)

> Formerly `dsh-miniapp-audit` (npm package name `dsh-miniapp-audit` is preserved for compatibility; GitHub redirects the old URL automatically).

Universal **WeChat Mini Program** pre-submission auditor (works across **all AI harnesses** via stdio MCP + DeepSeek Harness plugin): privacy API vs. declaration alignment, `requiredPrivateInfos` gaps, `__usePrivacyCheck__` / `onNeedPrivacyAuthorization` wiring, location permission copy, silent-failure spots, main/sub-package sizes, and unreferenced assets.

## Tools

- `miniapp_release_check`: Overall pre-submission verdict and prioritized issue list.
- `miniapp_privacy_scan`: File-and-line inventory of privacy API calls.
- `miniapp_asset_audit`: Package size and unreferenced asset reconciliation.

Includes a runnable demo project at [`examples/miniapp-demo`](examples/miniapp-demo).

## Universal MCP Server (Antigravity / Claude Code / Codex / Cursor / OpenCode / DSH)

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

## DSH Plugin Install

```bash
dsh plugin add github:Lee2277-t/miniapp-audit
```

## License

[MIT](LICENSE) © 2026 LeeConstantine
