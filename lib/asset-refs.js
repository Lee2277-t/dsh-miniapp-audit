// 资源引用对账：静态文件名匹配 + 动态引用前缀提取。
//
// 独立成模块的原因：index.js 顶部 import 了宿主包（@deepseek-ai/*），CI 与单测环境
// 没有安装依赖；这段是纯文本逻辑，只依赖 Node 内置能力，可以直接 `node tests/...` 跑。
//
// 原则：宁可多留，绝不误删。截出来的前缀只用于「认为这个资源可能被引用」，
// 截不出来时退回旧行为（按未见引用报告），不猜、不扩宽到把所有资源都当成已引用。

// 参与审计的资源扩展名 / 可能包含引用的源码扩展名
export const ASSET_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.ico', '.mp3', '.wav', '.m4a', '.aac', '.mp4'])
export const SRC_EXT = new Set(['.js', '.wxml', '.wxss', '.wxs', '.json', '.ts'])

// 前缀太短会把太多资源当成已引用（例如 'a' 会命中所有以 a 开头的文件），保持 2 个字符起。
export const MIN_PREFIX_LEN = 2

const PREFIX_CHARS = /^[\p{L}\p{N}_.-]+$/u
const HAS_ALNUM = /[\p{L}\p{N}]/u
const BASENAME_SEP = /[\\/]/

// 字符串字面量里的转义：'assets\\icons\\icon-' -> 'assets\icons\icon-'
function unescapeLiteral(s) {
  return s.replace(/\\(.)/g, '$1')
}

// 把一段字面量收敛成「资源 basename 的前缀」：
//   '/assets/badges/badge-' -> 'badge-'
//   'icon-'                 -> 'icon-'
// 路径部分丢弃；不像文件名前缀的（含空格、冒号、引号等）直接放弃。
function toPrefix(literal) {
  if (!literal) return null
  const base = literal.split(BASENAME_SEP).pop()
  if (!base) return null
  const prefix = base.trim()
  if (prefix.length < MIN_PREFIX_LEN) return null
  if (!PREFIX_CHARS.test(prefix)) return null
  if (!HAS_ALNUM.test(prefix)) return null
  return prefix
}

/**
 * 从一份源码文本里提取「保守前缀」。
 *
 * 支持：
 *   WXML / WXSS / JSON 模板占位   badge-{{item.level}}.png  -> badge-
 *                                 /assets/icons/icon-{{tone}}.png -> icon-
 *   字符串拼接（单/双引号）       'badge-' + level           -> badge-
 *                                 "icon-" + tone             -> icon-
 *   模板字符串                    `badge-${level}.png`       -> badge-
 *
 * 截不出前缀的写法（如 `{{icon}}--{{tone}}.svg`、`name + '-active.png'`）不会硬猜：
 * 没有前缀就退回「未见引用」报告，让人自己核对。
 *
 * @param {string} text
 * @returns {Set<string>} 去重后的前缀集合
 */
export function extractDynamicPrefixes(text) {
  const prefixes = new Set()
  if (typeof text !== 'string' || text.length === 0) return prefixes

  const add = (literal) => {
    const prefix = toPrefix(literal)
    if (prefix) prefixes.add(prefix)
  }

  // 1) 模板占位：从每个 {{ 往前截字面前缀。
  //    只看紧挨着的字面量，跨过引号 / 空格 / 等号就停，所以不会把整个属性值吃进来。
  let idx = text.indexOf('{{')
  while (idx !== -1) {
    const window = text.slice(Math.max(0, idx - 200), idx)
    const m = window.match(/([\p{L}\p{N}_.\-/\\]+)$/u)
    if (m) add(m[1])
    idx = text.indexOf('{{', idx + 2)
  }

  // 2) 字符串拼接：字面量在前、+ 在后。
  for (const m of text.matchAll(/'((?:\\.|[^'\\\n]){1,200})'\s*\+/g)) add(unescapeLiteral(m[1]))
  for (const m of text.matchAll(/"((?:\\.|[^"\\\n]){1,200})"\s*\+/g)) add(unescapeLiteral(m[1]))

  // 3) 模板字符串：反引号里第一个 ${ 之前的静态部分。
  for (const m of text.matchAll(/`((?:\\.|[^`\\]){1,200}?)\$\{/g)) add(unescapeLiteral(m[1]))

  return prefixes
}

/**
 * 在一批源码文本里做引用对账。
 *
 * @param {{ assetBasenames: Iterable<string>, sourceTexts: Iterable<string> }} input
 * @returns {{ referenced: Set<string>, dynamicPrefixes: Set<string> }}
 */
export function collectReferences({ assetBasenames, sourceTexts }) {
  const referenced = new Set()
  const dynamicPrefixes = new Set()
  for (const text of sourceTexts) {
    for (const name of assetBasenames) {
      if (text.includes(name)) referenced.add(name)
    }
    for (const prefix of extractDynamicPrefixes(text)) dynamicPrefixes.add(prefix)
  }
  return { referenced, dynamicPrefixes }
}

/**
 * 资源是否可认为「被引用」：静态文件名命中，或 basename 命中某个动态前缀。
 *
 * @param {string} basename
 * @param {Set<string>} referenced
 * @param {Set<string>} dynamicPrefixes
 */
export function isAssetReferenced(basename, referenced, dynamicPrefixes) {
  if (referenced.has(basename)) return true
  for (const prefix of dynamicPrefixes) {
    if (basename.startsWith(prefix)) return true
  }
  return false
}
