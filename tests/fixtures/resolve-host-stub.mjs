// ESM loader hook：把宿主提供的 @deepseek-ai/dsh-tools 解析到本地桩。
//
// 只在测试子进程里注册（见 e2e-probe.mjs 的 register() 调用）。其它 specifier 一律
// 交给默认解析，不碰 @deepseek-ai/schemastery 等真正装着的依赖。
//
// 这样做的边界：桩替代的是宿主的 defineTool，插件源码一行不改；测试断言的仍然是
// 插件交给 defineTool 的东西和它自己 execute 的行为。

const STUB_URL = new URL('./host-dsh-tools-stub.mjs', import.meta.url).href

export async function resolve(specifier, context, nextResolve) {
  if (specifier === '@deepseek-ai/dsh-tools') {
    return { url: STUB_URL, format: 'module', shortCircuit: true }
  }
  return nextResolve(specifier, context)
}
