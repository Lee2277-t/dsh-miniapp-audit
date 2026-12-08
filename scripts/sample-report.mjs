// 重新生成 docs/sample-report.md 里的三段真实输出。
//
//   node scripts/sample-report.mjs          # 覆盖写回
//   node scripts/sample-report.mjs --check  # 只比对，不写；供 CI 检查文档是否过期
//
// 输出全部来自 examples/miniapp-demo 的真实扫描（默认配置），只把工程根目录
// 替换成 <repo>/examples/miniapp-demo。报告里的数字不要手改——改检查项后跑这个脚本。

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { assetScan, privacyScan, releaseCheck, walk } from '../lib/scan.js'

const repoRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const demoRoot = path.join(repoRoot, 'examples', 'miniapp-demo')
const docPath = path.join(repoRoot, 'docs', 'sample-report.md')
const placeholder = '<repo>/examples/miniapp-demo'

// 与 index.js 的 Config 默认值保持一致
const config = { maxFindings: 60, packageLimitMB: 2 }

const files = walk(demoRoot)
const scans = {
  privacy: privacyScan(demoRoot, files, config),
  asset: assetScan(demoRoot, files, config),
  release: releaseCheck(demoRoot, files, config),
}

const render = (text) => text.split(demoRoot.split(path.sep).join('/')).join(placeholder).split(demoRoot).join(placeholder)

let doc = fs.readFileSync(docPath, 'utf8')
for (const [name, scan] of Object.entries(scans)) {
  const begin = `<!-- BEGIN:${name} -->`
  const end = `<!-- END:${name} -->`
  const start = doc.indexOf(begin)
  const stop = doc.indexOf(end)
  if (start === -1 || stop === -1 || stop < start) {
    console.error(`docs/sample-report.md 缺少标记 ${begin} / ${end}`)
    process.exit(2)
  }
  doc = doc.slice(0, start) + `${begin}\n\`\`\`text\n${render(scan.text)}\n\`\`\`\n` + doc.slice(stop)
}

const normalize = (s) => s.replace(/\r\n/g, '\n')
if (process.argv.includes('--check')) {
  const current = normalize(fs.readFileSync(docPath, 'utf8'))
  if (current !== normalize(doc)) {
    console.error('docs/sample-report.md 已过期：跑 node scripts/sample-report.mjs 重新生成')
    process.exit(1)
  }
  console.log('docs/sample-report.md 与当前输出一致')
  process.exit(0)
}

fs.writeFileSync(docPath, doc, 'utf8')
console.log(`已更新 ${path.relative(repoRoot, docPath)}（${files.length} 个文件，${scans.release.data.problems.length} 个问题）`)
