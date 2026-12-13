// e2e 探针：在独立的 node 进程里跑插件入口。
//
// 为什么单独一个进程：
//   · 插件入口 import 的是宿主提供的 @deepseek-ai/dsh-tools（本机没装），
//     用 ESM loader hook 把那条 specifier 顶成本地桩，不能污染测试进程；
//   · 插件在真实主机里就是被这样加载的：import 入口 -> apply(ctx) -> ctx.tools.register。
//
// 跑法（由 tests/e2e.test.mjs 调用，stdout 被重定向到临时文件）：
//   node tests/fixtures/e2e-probe.mjs '<fixtures JSON>'
//
// 输出：一行 JSON（父进程只做断言，不再复述这份逻辑）。

import { register } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..', '..')
const fixtures = JSON.parse(process.argv[2] ?? '{}')

// 宿主模块的桩只在 import 插件入口之前注册一次。
register('./resolve-host-stub.mjs', import.meta.url)

const result = { imported: false, error: null, phase: 'import', entry: null, passes: {}, raw: {} }

async function main() {
  try {
    const entry = await import(pathToFileURL(path.join(pluginRoot, 'index.js')).href)
    result.imported = true
    result.entry = inspectEntry(entry)
    result.phase = 'apply-A'
    result.passes.A = await runPass(entry, undefined, { full: true })
    result.phase = 'apply-B'
    result.passes.B = await runPass(entry, { maxFindings: 1, packageLimitMB: 0.05 }, { full: false })
    result.phase = 'raw'
    result.raw = await inspectRawTool()
    result.phase = 'done'
  } catch (error) {
    // 失败也输出 JSON：父进程能给出「哪一步、什么错」，而不是只看到退出码或空 stdout。
    result.error = { phase: result.phase, ...describeError(error) }
  }
  process.stdout.write(JSON.stringify(result))
}

// main() 在文件末尾调用：上面那些 const（TOOL_ORDER 等）必须先完成初始化。

// ---------------------------------------------------------------- 入口

function inspectEntry(entry) {
  const Config = entry.Config
  const info = {
    name: entry.name,
    nameKind: typeof entry.name,
    inject: entry.inject,
    injectKind: Array.isArray(entry.inject) ? 'array' : typeof entry.inject,
    applyKind: typeof entry.apply,
    applyArity: typeof entry.apply === 'function' ? entry.apply.length : null,
    configKind: typeof Config,
    configDefault: null,
    configOverride: null,
    configCallError: null,
  }
  // schemastery 的 schema 是可直接调用的函数：宿主就是这么取默认值 / 套用配置的。
  if (typeof Config === 'function') {
    try {
      info.configDefault = Config({})
      info.configOverride = Config({ maxFindings: 5 })
    } catch (error) {
      info.configCallError = describeError(error)
    }
  }
  return info
}

// ---------------------------------------------------------------- 假 ctx

function makeContext() {
  const state = {
    registrations: [],
    injected: [],
    effects: [],
    listeners: [],
    touched: [],
  }

  const tools = {
    register(definition) {
      state.registrations.push(definition)
      // 真实 registry 的 register 返回 disposer；插件不依赖返回值，这里给一个空 disposer。
      return () => {}
    },
  }

  const target = {
    tools,
    inject(name) {
      state.injected.push(name)
    },
    effect(callback) {
      state.effects.push(typeof callback)
      return () => {}
    },
    on(event) {
      state.listeners.push(String(event))
    },
    logger: {
      info() {},
      warn() {},
      error() {},
      debug() {},
    },
  }

  const ctx = new Proxy(target, {
    get(object, property) {
      state.touched.push(String(property))
      return object[property]
    },
  })

  return { ctx, state }
}

// ---------------------------------------------------------------- 一次 apply + 执行

const TOOL_ORDER = [
  ['privacy', 'miniapp_privacy_scan'],
  ['assets', 'miniapp_asset_audit'],
  ['release', 'miniapp_release_check'],
]

async function runPass(entry, config, { full }) {
  const stub = globalThis.__dshToolStub ?? { recorded: [] }
  const recordedBefore = stub.recorded.length

  const { ctx, state } = makeContext()
  entry.apply(ctx, config)

  const rawOptions = stub.recorded.slice(recordedBefore)
  const byName = new Map(state.registrations.map((definition) => [definition.name, definition]))

  const pass = {
    config: config ?? null,
    registerCount: state.registrations.length,
    registrationNames: state.registrations.map((definition) => definition.name),
    touched: state.touched,
    injected: state.injected,
    effects: state.effects,
    listeners: state.listeners,
    rawOptions: rawOptions.map(summarizeOptions),
    definitions: state.registrations.map(summarizeDefinition),
    runs: {},
    errors: {},
    layouts: {},
  }

  for (const [key, toolName] of TOOL_ORDER) {
    const definition = byName.get(toolName)
    if (!definition) continue
    const run = { text: null, error: null }
    try {
      run.text = String(await definition.execute({ path: fixtures.root }, {}))
    } catch (error) {
      run.error = describeError(error)
    }
    pass.runs[key] = run
  }

  if (full) {
    // 布局单独跑 privacy + release：配置文件路径写在 privacy 报告里，
    // 结论（READY / NEEDS-WORK）写在 release 报告里。
    const release = byName.get('miniapp_release_check')
    const privacy = byName.get('miniapp_privacy_scan')
    for (const [key, root] of Object.entries(fixtures.layouts ?? {})) {
      const layout = { privacy: null, release: null }
      for (const [slot, definition] of [['privacy', privacy], ['release', release]]) {
        if (!definition) continue
        try {
          layout[slot] = { text: String(await definition.execute({ path: root }, {})), error: null }
        } catch (error) {
          layout[slot] = { text: null, error: describeError(error) }
        }
      }
      pass.layouts[key] = layout
    }

    // 错误路径矩阵：三个工具 × 六种输入。断言的是「不抛未捕获异常」。
    for (const [toolName, definition] of state.registrations.map((d) => [d.name, d])) {
      const cases = {}
      for (const [caseName, args] of [
        ['missingPath', {}],
        ['wrongPathType', { path: 123 }],
        ['emptyPath', { path: '' }],
        ['pathNotFound', { path: fixtures.missingPath }],
        ['pathIsFile', { path: fixtures.filePath }],
        ['pathIsEmptyDir', { path: fixtures.emptyDir }],
      ]) {
        try {
          cases[caseName] = { threw: false, returned: String(await definition.execute(args, {})) }
        } catch (error) {
          cases[caseName] = { threw: true, error: describeError(error) }
        }
      }
      pass.errors[toolName] = cases
    }
  }

  return pass
}

// 插件自己交给 defineTool 的那份对象（没有宿主校验时的原始 execute），
// 用来对比「宿主校验」与「插件自身兜底」两层的边界。
async function inspectRawTool() {
  const stub = globalThis.__dshToolStub ?? { recorded: [] }
  const options = stub.recorded[0]
  if (!options) return { available: false }
  const raw = { available: true, emptyArgs: null, noArgs: null, wrongTypeArgs: null }
  try {
    raw.emptyArgs = { threw: false, returned: String(await options.execute({})) }
  } catch (error) {
    raw.emptyArgs = { threw: true, error: describeError(error) }
  }
  try {
    raw.wrongTypeArgs = { threw: false, returned: String(await options.execute({ path: 42 })) }
  } catch (error) {
    raw.wrongTypeArgs = { threw: true, error: describeError(error) }
  }
  try {
    raw.noArgs = { threw: false, returned: String(await options.execute()) }
  } catch (error) {
    raw.noArgs = { threw: true, error: describeError(error) }
  }
  return raw
}

// ---------------------------------------------------------------- 汇总（全部 JSON 安全）

function summarizeOptions(options) {
  const parameters = options.parameters ?? {}
  const pathParameter = parameters.path ?? null
  return {
    name: options.name,
    descriptionKind: typeof options.description,
    descriptionLength: String(options.description ?? '').length,
    parameterKeys: Object.keys(parameters),
    pathParameter: pathParameter
      ? { type: pathParameter.type, required: pathParameter.required, hasDescription: typeof pathParameter.description === 'string' }
      : null,
    outputSchema: options.output?.schema ?? null,
    hasExecute: typeof options.execute === 'function',
    hasRender: typeof options.output?.render === 'function',
  }
}

function summarizeDefinition(definition) {
  let rendered = null
  let renderError = null
  try {
    rendered = definition.output.render({}, 'TEXT')
  } catch (error) {
    renderError = describeError(error)
  }
  return {
    name: definition.name,
    parameters: definition.parameters,
    outputSchema: definition.output?.schema ?? null,
    rendered,
    renderError,
    hasExecute: typeof definition.execute === 'function',
  }
}

function describeError(error) {
  return {
    name: error?.name ?? 'unknown',
    message: String(error?.message ?? error).slice(0, 400),
    violations: Array.isArray(error?.violations) ? error.violations : null,
  }
}

// 放在最后：先让上面的 const（TOOL_ORDER 等）完成初始化，再执行。
await main()
