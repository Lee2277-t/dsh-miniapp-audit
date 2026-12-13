// 宿主 @deepseek-ai/dsh-tools 的桩（只在测试的子进程里通过 ESM loader hook 顶上）。
//
// 为什么需要：这个包是可选的 peer 依赖，由 DSH 宿主的 app.asar 提供，本机 node_modules
// 里没有它，所以 `import '../index.js'` 会直接 ERR_MODULE_NOT_FOUND。e2e 要跑的是插件
// 自己的入口，不是宿主的实现，所以用一个行为等价的桩把它顶掉。
//
// 桩按真实 defineTool 的可观察行为实现（见 @deepseek-ai/dsh-tools/src/schema.ts）：
//   1. 把 parameters 规格（{ 键: { type, required } }）编译成 JSON Schema；
//   2. 执行前校验参数，违规抛 ToolArgsError（宿主把它变成普通错误结果，见 README 的
//      「模型参数在执行前被校验；无效输入变成普通错误结果」）；
//   3. 校验通过后调用作者写的 execute，并原样转发 output.render。
// 额外做一件事：把每次收到的原始 options 记在 globalThis 上，让 e2e 能断言插件交给
// defineTool 的是什么（名字、描述、参数规格、render、execute），而不是断言桩的产物。

export class ToolArgsError extends Error {
  constructor(violations) {
    super(`invalid tool arguments: ${violations.join('; ')}`)
    this.name = 'ToolArgsError'
    this.violations = violations
  }
}

const TYPE_CHECKS = {
  string: (v) => typeof v === 'string',
  number: (v) => typeof v === 'number' && Number.isFinite(v),
  boolean: (v) => typeof v === 'boolean',
  object: (v) => typeof v === 'object' && v !== null && !Array.isArray(v),
  array: (v) => Array.isArray(v),
}

// { path: { type: 'string', required: true } } -> JSON Schema 形态
function parametersToJsonSchema(parameters = {}) {
  const properties = {}
  const required = []
  for (const [key, spec] of Object.entries(parameters)) {
    properties[key] = { type: spec.type }
    if (spec.description) properties[key].description = spec.description
    if (spec.required) required.push(key)
  }
  const schema = { type: 'object', properties }
  if (required.length) schema.required = required
  return schema
}

function validateArguments(parameters, args) {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) {
    return ['$: expected an object']
  }
  const violations = []
  for (const [key, spec] of Object.entries(parameters ?? {})) {
    const value = args[key]
    if (value === undefined) {
      if (spec.required) violations.push(`${key}: required`)
      continue
    }
    const check = TYPE_CHECKS[spec.type]
    if (check && !check(value)) violations.push(`${key}: expected ${spec.type}`)
  }
  return violations
}

export const recorded = []

function record(options) {
  recorded.push(options)
  globalThis.__dshToolStub = { recorded, ToolArgsError, defineTool }
}

export function defineTool(options) {
  if (!options || typeof options !== 'object') throw new Error('defineTool: options object is required')
  const { name, description, parameters, output } = options
  if (typeof name !== 'string' || name.length === 0) throw new Error('defineTool: name must be a non-empty string')
  if (typeof options.execute !== 'function') throw new Error(`defineTool(${name}): execute must be a function`)
  if (!output || typeof output.render !== 'function') throw new Error(`defineTool(${name}): output.render must be a function`)

  record(options)

  const userExecute = options.execute
  const userRender = output.render
  return {
    name,
    description: String(description ?? ''),
    parameters: parametersToJsonSchema(parameters),
    output: {
      schema: { ...output.schema },
      render: (args, value) => userRender(args, value),
    },
    async execute(args) {
      const violations = validateArguments(parameters, args)
      if (violations.length > 0) throw new ToolArgsError(violations)
      return userExecute(args, {})
    },
  }
}

// 让「加载了桩」这件事在子进程里可判断（插件入口 import 成功即已加载）。
globalThis.__dshToolStub = { recorded, ToolArgsError, defineTool }
