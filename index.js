// dsh-miniapp-audit —— 微信小程序提审前的静态自查。
//
// 工具：
//   miniapp_privacy_scan  隐私接口线索、requiredPrivateInfos 声明、授权链路、静默失败点
//   miniapp_asset_audit   资源体积构成、引用对账、2 MB 预算
//   miniapp_release_check 把上面两项合成一份提审前报告，外加基础配置检查
//
// 立场：这些是正则与启发式的「线索」，不是合规结论。报告里每一处都必须带文件与行号，
// 让人能自己去核对。小程序规则一年改几次，工具只负责把要核对的地方摆出来。
//
// 检查实现（lib/scan.js）与工具定义（lib/tools.js）都不依赖 DSH 运行时，
// tests/scan.test.mjs 跑的是同一份代码。

import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createAssetTool, createPrivacyTool, createReleaseTool } from './lib/tools.js'

export const name = 'miniapp-audit'
export const inject = ['tools']

export const Config = Schema.object({
  maxFindings: Schema.number().default(60).description('每类问题最多列出的条数。'),
  packageLimitMB: Schema.number().default(2).description('单个分包体积上限，微信主包限制为 2 MB。'),
})

export function apply(ctx, config) {
  ctx.tools.register(defineTool(createPrivacyTool(config)))
  ctx.tools.register(defineTool(createAssetTool(config)))
  ctx.tools.register(defineTool(createReleaseTool(config)))
}
