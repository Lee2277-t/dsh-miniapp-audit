// 三个工具的定义（纯对象，不依赖 DSH 运行时）。
//
// index.js 只负责把它们交给 defineTool / ctx.tools.register；测试直接调用
// createPrivacyTool().execute(...)，跑的是同一份实现和同一段提示词。

import { assetScan, privacyScan, releaseCheck, resolveMiniRoot, walk } from './scan.js'

export const PRIVACY_DESCRIPTION =
  'Scan a WeChat mini program for privacy-API usage that must be declared in the ' +
  'user-privacy guideline: nickname/avatar, location, phone, media, microphone, camera, ' +
  'clipboard and sensors, each with file and line. Also checks requiredPrivateInfos ' +
  'declarations, the authorization chain, and silent `fail: () => {}` points that leave ' +
  'users with no feedback. Heuristic leads, not a compliance verdict.'

export const ASSET_DESCRIPTION =
  'Audit a mini program package: total image and audio weight against the per-package ' +
  'limit, composition by extension, the largest files, and assets whose names never ' +
  'appear in source. Semi-dynamic references are kept conservatively — it reports ' +
  'candidates for review, never a delete list.'

export const RELEASE_DESCRIPTION =
  'One report before submitting a mini program for review: combines the privacy and asset ' +
  'scans with basic configuration checks (pages on disk, tabBar icons, tab count, ' +
  'requiredPrivateInfos, permission copy, package budget) and separates what was checked ' +
  'automatically from what only a human can verify in the console.'

function makeTool(toolName, description, run) {
  return {
    name: toolName,
    description,
    parameters: {
      path: { type: 'string', required: true, description: '微信小程序工程根目录（含 app.json 的那一层）。' },
    },
    output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
    async execute(args) {
      const r = resolveMiniRoot(args.path)
      if (r.error) return r.error
      const files = walk(r.root)
      if (files.length === 0) return `ERROR: 目录是空的：${r.root}`
      return run(r.root, files)
    },
  }
}

export function createPrivacyTool(config = {}) {
  return makeTool('miniapp_privacy_scan', PRIVACY_DESCRIPTION, (root, files) => privacyScan(root, files, config).text)
}

export function createAssetTool(config = {}) {
  return makeTool('miniapp_asset_audit', ASSET_DESCRIPTION, (root, files) => assetScan(root, files, config).text)
}

export function createReleaseTool(config = {}) {
  return makeTool('miniapp_release_check', RELEASE_DESCRIPTION, (root, files) => releaseCheck(root, files, config).text)
}
