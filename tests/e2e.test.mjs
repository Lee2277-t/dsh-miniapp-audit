// 端到端测试：插件入口 index.js 在独立 node 进程里被真的加载和执行。
//
// 覆盖的是什么（scan.test.mjs / asset-refs.test.mjs 没覆盖的那一层）：
//   · import('../index.js') 能不能成功、导出的 name / inject / Config / apply 是否正确；
//   · Config 的默认值与覆盖（宿主读的就是这个 schema）；
//   · apply(ctx) 把哪几个工具、以什么顺序交给 ctx.tools.register；
//   · 注册出来的 tool.execute 对真实工程目录返回什么（报告结构与判定行）；
//   · apply 收到的 config 是否真的进了扫描（maxFindings / packageLimitMB）；
//   · 错误输入：缺参数 / 类型不对 / 空串 / 不存在 / 文件 / 空目录，断言不抛未捕获异常；
//   · 工程布局：miniprogram/app.json 的嵌套布局、app.json 语法坏了。
//
// 两个前提，都写在测试里而不是靠环境：
//   1. index.js 依赖宿主提供的 @deepseek-ai/dsh-tools（可选 peer，本机 node_modules 没有），
//      子进程用 ESM loader hook 把它顶成本地桩（tests/fixtures/host-dsh-tools-stub.mjs），
//      桩按真实 defineTool 的行为实现参数校验；插件源码一行不改。
//   2. 子进程的 stdout / stderr 重定向到临时文件读取，不用管道（避免沙箱下的命名管道限制）。
//
// 跑法：node --test "tests/*.test.mjs"

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const pluginRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const PROBE = path.join(pluginRoot, 'tests', 'fixtures', 'e2e-probe.mjs')

const TOOLS = ['miniapp_privacy_scan', 'miniapp_asset_audit', 'miniapp_release_check']

// ---------------------------------------------------------------- 临时目录

const created = []
function tmpDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  created.push(dir)
  return dir
}
process.on('exit', () => {
  for (const dir of created) fs.rmSync(dir, { recursive: true, force: true })
})

function writeApp(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content, null, 2), 'utf8')
  }
  return root
}

// 夹具：一份干净工程（无问题 -> READY）、一份 miniprogram/ 嵌套布局、
// 一份 app.json 语法坏掉的工程，以及错误路径要用的空目录 / 文件 / 不存在路径。
function buildFixtures() {
  const base = tmpDir('miniapp-e2e-')

  const root = writeApp(path.join(base, 'clean'), {
    'app.json': { pages: ['pages/index/index'], __usePrivacyCheck__: true },
    'app.js': 'App({})\n',
    'pages/index/index.js': 'Page({ data: {} })\n',
    'pages/index/index.wxml': '<view>hi</view>\n',
    'assets/a.png': 'x'.repeat(100),
    'assets/b.png': 'x'.repeat(100),
    'assets/c.png': 'x'.repeat(100),
    'assets/hero.png': 'x'.repeat(100 * 1024),
  })

  const miniRoot = writeApp(path.join(base, 'mini'), {
    'miniprogram/app.json': { pages: ['pages/index/index'], __usePrivacyCheck__: true },
    'miniprogram/app.js': 'App({})\n',
    'miniprogram/pages/index/index.wxml': '<view>hi</view>\n',
  })

  const brokenRoot = writeApp(path.join(base, 'broken'), {
    'app.json': '{ nope',
    'app.js': 'App({})\n',
  })

  const emptyDir = tmpDir('miniapp-e2e-empty-')

  return {
    root,
    miniRoot,
    brokenRoot,
    emptyDir,
    filePath: path.join(root, 'app.json'),
    missingPath: path.join(base, 'no-such-dir'),
    layouts: { mini: miniRoot, broken: brokenRoot },
  }
}

// ---------------------------------------------------------------- 子进程

let probe = null

before(() => {
  const fixtures = buildFixtures()
  const scratch = tmpDir('miniapp-e2e-probe-')
  const outFile = path.join(scratch, 'probe.json')
  const errFile = path.join(scratch, 'probe.err')

  // stdio 直接指向文件：不建管道，也不受输出量影响。
  const fdOut = fs.openSync(outFile, 'w')
  const fdErr = fs.openSync(errFile, 'w')
  let run
  try {
    run = spawnSync(process.execPath, [PROBE, JSON.stringify(fixtures)], {
      cwd: pluginRoot,
      stdio: ['ignore', fdOut, fdErr],
      timeout: 120_000,
      windowsHide: true,
    })
  } finally {
    fs.closeSync(fdOut)
    fs.closeSync(fdErr)
  }

  const stdout = fs.readFileSync(outFile, 'utf8')
  const stderr = fs.readFileSync(errFile, 'utf8').trim()

  if (run.error) throw new Error(`e2e 探针子进程启动失败：${run.error.message}`)
  if (run.status !== 0) {
    throw new Error(`e2e 探针子进程退出码 ${run.status}（signal=${run.signal}）\n--- stderr ---\n${stderr.slice(-4000)}`)
  }
  try {
    probe = JSON.parse(stdout)
  } catch {
    throw new Error(`e2e 探针输出不是 JSON（${stdout.length} 字节）\n--- stdout ---\n${stdout.slice(0, 2000)}\n--- stderr ---\n${stderr.slice(-2000)}`)
  }
})

function entry() {
  assert.ok(probe, '探针结果缺失')
  assert.equal(
    probe.imported,
    true,
    `index.js 没能加载（本机没有宿主 @deepseek-ai/dsh-tools，已用桩顶上）：${JSON.stringify(probe.error)}`,
  )
  return probe.entry
}

function pass(name) {
  assert.ok(probe, '探针结果缺失')
  const p = probe.passes?.[name]
  assert.ok(p, `第 ${name} 次 apply(ctx) 没有产出结果${probe.error ? `：${JSON.stringify(probe.error)}` : ''}`)
  return p
}

// ---------------------------------------------------------------- 入口契约

describe('入口契约（index.js）', () => {
  test('导出 name / inject / apply：inject 声明 tools', () => {
    const info = entry()
    assert.equal(info.nameKind, 'string')
    assert.ok(info.name.length > 0, 'name 不能是空串')
    assert.equal(info.injectKind, 'array')
    assert.ok(info.inject.includes('tools'), 'inject 必须声明 tools')
    assert.equal(info.applyKind, 'function')
    assert.ok(info.applyArity >= 1, 'apply 至少要接 ctx')
  })

  test('Config 可调用：默认 maxFindings 60 / packageLimitMB 2，覆盖时只改传入项', () => {
    const info = entry()
    assert.equal(info.configKind, 'function')
    assert.equal(info.configCallError, null)
    assert.deepEqual(info.configDefault, { maxFindings: 60, packageLimitMB: 2 })
    assert.deepEqual(info.configOverride, { maxFindings: 5, packageLimitMB: 2 })
  })
})

// ---------------------------------------------------------------- 注册

describe('apply(ctx) 注册的工具', () => {
  test('恰好注册三个工具，没有重名也没有遗漏', () => {
    const p = pass('A')
    assert.equal(p.registerCount, 3)
    assert.deepEqual([...p.registrationNames].sort(), [...TOOLS].sort())
    assert.equal(new Set(p.registrationNames).size, p.registrationNames.length)
  })

  test('每个工具只有一个必填 path 参数，输出声明成 string，带 render 与 execute', () => {
    const p = pass('A')
    assert.equal(p.rawOptions.length, 3)
    assert.deepEqual(p.rawOptions.map((options) => options.name).sort(), [...TOOLS].sort())
    for (const options of p.rawOptions) {
      assert.ok(TOOLS.includes(options.name))
      assert.equal(options.parameterKeys.length, 1)
      assert.deepEqual(options.parameterKeys, ['path'])
      assert.deepEqual(options.pathParameter, { type: 'string', required: true, hasDescription: true })
      assert.deepEqual(options.outputSchema, { type: 'string' })
      assert.equal(options.hasExecute, true)
      assert.equal(options.hasRender, true)
      assert.equal(options.descriptionKind, 'string')
      assert.ok(options.descriptionLength > 50, `${options.name} 的描述太短，模型看不出用途`)
    }
  })

  test('注册后的定义仍然可用：render 产出 text 内容块', () => {
    const p = pass('A')
    assert.equal(p.definitions.length, 3)
    for (const definition of p.definitions) {
      assert.ok(TOOLS.includes(definition.name))
      assert.equal(definition.hasExecute, true)
      assert.equal(definition.renderError, null)
      assert.deepEqual(definition.rendered, [{ type: 'text', text: 'TEXT' }])
    }
  })

  test('只依赖 ctx.tools：没有用到 inject / effect / on，也没有声明之外的服务', () => {
    const p = pass('A')
    // logger 是 cordis 的免费服务，不需要 inject；除此之外不该出现未见声明的依赖。
    const touched = [...new Set(p.touched)].filter((name) => name !== 'tools' && name !== 'logger')
    assert.deepEqual(touched, [], 'ctx 上出现了 inject 之外的服务依赖')
    assert.ok(p.touched.includes('tools'), '注册必须走 ctx.tools.register')
    assert.deepEqual(p.injected, [])
    assert.deepEqual(p.effects, [])
    assert.deepEqual(p.listeners, [])
  })
})

// ---------------------------------------------------------------- 执行

describe('执行注册后的工具', () => {
  test('三个工具对真实工程目录都返回以工具名开头的报告，不是空串', () => {
    const p = pass('A')
    for (const [key, toolName] of [
      ['privacy', 'miniapp_privacy_scan'],
      ['assets', 'miniapp_asset_audit'],
      ['release', 'miniapp_release_check'],
    ]) {
      const run = p.runs[key]
      assert.equal(run.error, null, `${toolName} 抛异常了：${JSON.stringify(run.error)}`)
      assert.equal(typeof run.text, 'string')
      assert.ok(run.text.startsWith(`${toolName} `), `${toolName} 的报告首行应带工具名，实际：${run.text.slice(0, 80)}`)
      assert.ok(run.text.length > 200, `${toolName} 的报告太短`)
    }
  })

  test('干净工程：release_check 判定 READY，隐私与资源报告各自有结构', () => {
    const p = pass('A')
    assert.match(p.runs.release.text, /verdict: READY/)
    assert.match(p.runs.release.text, /## 自动检查/)
    assert.match(p.runs.privacy.text, /## 0\. 隐私开关与授权链路/)
    assert.match(p.runs.privacy.text, /## 1\. 历史映射命中的待核对项/)
    assert.match(p.runs.assets.text, /## 预算（/)
    assert.match(p.runs.assets.text, /## 未见引用（/)
  })

  test('apply 收到的 config 真的进了扫描：packageLimitMB 与 maxFindings 都生效', () => {
    const clean = pass('A').runs
    const configured = pass('B').runs

    // 同一个工程：默认 2 MB 预算下 READY；把预算压到 0.05 MB 后必须报超限。
    assert.match(clean.release.text, /verdict: READY/)
    assert.match(configured.release.text, /verdict: NEEDS-WORK/)

    // 4 个未见引用资源，maxFindings: 1 只能列 1 个，其余折叠成「另 N 个」。
    assert.match(configured.assets.text, /… 另 3 个/)
    assert.equal(clean.assets.text.includes('… 另'), false, '默认 60 条上限下不该截断')
  })
})

// ---------------------------------------------------------------- 错误输入

describe('错误输入不抛未捕获异常', () => {
  test('缺 path / path 类型不对：被参数校验拦下（ToolArgsError），不是插件崩掉', () => {
    const p = pass('A')
    assert.deepEqual(Object.keys(p.errors).sort(), [...TOOLS].sort())
    for (const toolName of TOOLS) {
      const cases = p.errors[toolName]

      assert.equal(cases.missingPath.threw, true, `${toolName} 缺 path 没有报错`)
      assert.equal(cases.missingPath.error.name, 'ToolArgsError')
      assert.ok(cases.missingPath.error.violations.includes('path: required'))

      assert.equal(cases.wrongPathType.threw, true, `${toolName} 接受了一个数字 path`)
      assert.equal(cases.wrongPathType.error.name, 'ToolArgsError')
      assert.ok(cases.wrongPathType.error.violations.includes('path: expected string'))
    }
  })

  test('空串 / 不存在 / 文件 / 空目录：返回可读的 ERROR 文本，一律不抛', () => {
    const p = pass('A')
    const expectations = {
      emptyPath: 'ERROR: path is required.',
      pathNotFound: 'ERROR: path does not exist: ',
      pathIsFile: 'ERROR: not a directory: ',
      pathIsEmptyDir: 'ERROR: 目录是空的：',
    }
    for (const toolName of TOOLS) {
      const cases = p.errors[toolName]
      for (const [caseName, prefix] of Object.entries(expectations)) {
        const result = cases[caseName]
        assert.equal(result.threw, false, `${toolName} / ${caseName} 抛了异常：${JSON.stringify(result.error)}`)
        assert.equal(typeof result.returned, 'string')
        assert.ok(
          result.returned.startsWith(prefix),
          `${toolName} / ${caseName} 应以「${prefix}」开头，实际：${result.returned.slice(0, 120)}`,
        )
      }
    }
  })

  test('插件自己的 execute 也对缺 path 兜底（不依赖宿主校验）', () => {
    assert.equal(probe.raw.available, true)
    assert.equal(probe.raw.emptyArgs.threw, false)
    assert.match(probe.raw.emptyArgs.returned, /^ERROR: path is required\./)
  })
})

// ---------------------------------------------------------------- 工程布局

describe('工程布局', () => {
  test('miniprogram/ 嵌套布局：app.json 在子目录里也能认到，判定 READY', () => {
    const layout = pass('A').layouts.mini
    assert.equal(layout.privacy.error, null)
    assert.equal(layout.release.error, null)
    assert.match(layout.release.text, /verdict: READY/)
    assert.ok(layout.privacy.text.includes('miniprogram/app.json'), '报告里应指明用的是 miniprogram/app.json')
  })

  test('app.json 语法坏了：报解析失败并判 NEEDS-WORK，不崩', () => {
    const layout = pass('A').layouts.broken
    assert.equal(layout.release.error, null)
    assert.match(layout.release.text, /verdict: NEEDS-WORK/)
    assert.ok(layout.release.text.includes('解析失败'), '应把 app.json 解析失败写进报告')
    assert.match(layout.privacy.text, /解析 app\.json 失败/, '隐私扫描也应标注解析失败')
  })
})
