// 行为测试：动态引用前缀提取 + 资源引用对账。
//
// 跑法：node tests/asset-refs.test.mjs
// 覆盖：
//   · 模板占位 {{…}}：badge-{{item.level}}.png 截出 badge-（回归：不能再算成 badge--）
//   · 字符串拼接：'badge-' + level / "badge-" + level / 带路径的拼接
//   · 模板字符串：`badge-${level}.png` / `/assets/icons/icon-${tone}.png`
//   · 静态引用不误伤：精确文件名命中、无关资源不因前缀被吞掉、截不出前缀的写法不硬猜
//   · 自带样例工程 examples/miniapp-demo：badge-* / icon-* 归为已引用，只剩 hero-banner.png

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'node:test'

import {
  ASSET_EXT,
  SRC_EXT,
  collectReferences,
  extractDynamicPrefixes,
  isAssetReferenced,
} from '../lib/asset-refs.js'

const repoRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const demoRoot = path.join(repoRoot, 'examples', 'miniapp-demo')

function prefixes(text) {
  return [...extractDynamicPrefixes(text)]
}

function walkFiles(root) {
  const out = []
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.git') continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) visit(full)
      else if (entry.isFile()) out.push(full)
    }
  }
  visit(root)
  return out
}

// ---------------------------------------------------------------- 模板占位

describe('模板占位 {{…}}', () => {
  test('badge-{{item.level}}.png 截出 badge-（回归：不能算成 badge--）', () => {
    const text = '<image src="/assets/badges/badge-{{item.level}}.png" />'
    assert.deepEqual(prefixes(text), ['badge-'])
    assert.equal(extractDynamicPrefixes(text).has('badge--'), false)
  })

  test('icon-{{item.tone}}.png 截出 icon-', () => {
    assert.deepEqual(prefixes('<image src="/assets/icons/icon-{{item.tone}}.png" class="tag-icon" />'), ['icon-'])
  })

  test('无字面前缀的模板占位不产生垃圾前缀', () => {
    for (const text of [
      '<view wx:for="{{badges}}" wx:key="level" class="badge">',
      '<view>当前位置：{{latitude}}, {{longitude}}</view>',
      '<image src="{{avatarUrl}}" class="avatar" />',
      '{{icon}}--{{tone}}.svg',
      '<image src="/assets/icons/{{tone}}.png" />',
    ]) {
      assert.deepEqual(prefixes(text), [], `不应提取前缀：${text}`)
    }
  })

  test('中文文件名前缀也支持', () => {
    assert.deepEqual(prefixes('<image src="/assets/images/图标-{{type}}.png" />'), ['图标-'])
  })

  test('紧邻的字面量才取，不跨过引号或等号', () => {
    assert.deepEqual(prefixes('src="/assets/a/{{x}}" class="tag-{{y}}"'), ['tag-'])
  })
})

// ---------------------------------------------------------------- 字符串拼接

describe('字符串拼接', () => {
  test("单引号：'badge-' + level", () => {
    assert.deepEqual(prefixes("const src = 'badge-' + level"), ['badge-'])
  })

  test('双引号："badge-" + level', () => {
    assert.deepEqual(prefixes('const src = "badge-" + level'), ['badge-'])
  })

  test("带路径的拼接：'/assets/badges/badge-' + level + '.png' 只留 basename 前缀", () => {
    assert.deepEqual(prefixes("const src = '/assets/badges/badge-' + level + '.png'"), ['badge-'])
  })

  test('跨行拼接也能截出前缀', () => {
    assert.deepEqual(prefixes("const src = 'badge-' +\n  level"), ['badge-'])
  })

  test('截不出前缀的写法不硬猜（变量在前 / 只有后缀 / 太短）', () => {
    for (const text of [
      "const src = prefix + '-active.png'",
      "const src = name + '.png'",
      "const src = 'a' + x",
      "const src = 'error: ' + msg",
    ]) {
      assert.deepEqual(prefixes(text), [], `不应提取前缀：${text}`)
    }
  })
})

// ---------------------------------------------------------------- 模板字符串

describe('模板字符串', () => {
  test('`badge-${level}.png` 截出 badge-', () => {
    assert.deepEqual(prefixes('const src = `badge-${level}.png`'), ['badge-'])
  })

  test('`/assets/icons/icon-${tone}.png` 截出 icon-', () => {
    assert.deepEqual(prefixes('const src = `/assets/icons/icon-${tone}.png`'), ['icon-'])
  })

  test('多个占位符只取第一个 ${ 之前的静态部分', () => {
    assert.deepEqual(prefixes('const src = `badge-${a}-${b}.png`'), ['badge-'])
  })

  test('占位符在前时不硬猜', () => {
    assert.deepEqual(prefixes('const src = `${prefix}-active.png`'), [])
  })
})

// ---------------------------------------------------------------- 引用对账

describe('引用对账', () => {
  test('静态文件名命中：精确引用，不会连带同前缀的其它文件', () => {
    const assetNames = ['home.png', 'home-active.png', 'hero-banner.png']
    const { referenced, dynamicPrefixes } = collectReferences({
      assetBasenames: assetNames,
      sourceTexts: ['<image src="/assets/icons/home.png" />'],
    })
    assert.deepEqual([...referenced], ['home.png'])
    assert.equal(isAssetReferenced('home.png', referenced, dynamicPrefixes), true)
    assert.equal(isAssetReferenced('home-active.png', referenced, dynamicPrefixes), false)
    assert.equal(isAssetReferenced('hero-banner.png', referenced, dynamicPrefixes), false)
  })

  test('静态引用不被动态前缀规则吞掉：只有真正未引用的才留下', () => {
    const assetNames = ['logo.png', 'logo-dark.png']
    const { referenced, dynamicPrefixes } = collectReferences({
      assetBasenames: assetNames,
      sourceTexts: ['<image class="hero" src="/assets/images/logo.png" />'],
    })
    const unused = assetNames.filter((n) => !isAssetReferenced(n, referenced, dynamicPrefixes))
    assert.deepEqual(unused, ['logo-dark.png'])
  })

  test("'prefix-' + name 让 prefix-*.png 归为已引用，其它资源不受影响", () => {
    const assetNames = ['prefix-icon.png', 'unrelated.png']
    const { referenced, dynamicPrefixes } = collectReferences({
      assetBasenames: assetNames,
      sourceTexts: ["const src = 'prefix-' + name + '.png'"],
    })
    assert.ok(dynamicPrefixes.has('prefix-'))
    assert.deepEqual(
      assetNames.filter((n) => !isAssetReferenced(n, referenced, dynamicPrefixes)),
      ['unrelated.png'],
    )
  })

  test('模板占位前缀只保留匹配的资源', () => {
    const assetNames = ['badge-gold.png', 'badge-silver.png', 'icon-success.png', 'hero-banner.png']
    const { referenced, dynamicPrefixes } = collectReferences({
      assetBasenames: assetNames,
      sourceTexts: ['<image src="/assets/badges/badge-{{item.level}}.png" />'],
    })
    assert.ok(dynamicPrefixes.has('badge-'))
    assert.deepEqual(
      assetNames.filter((n) => !isAssetReferenced(n, referenced, dynamicPrefixes)),
      ['icon-success.png', 'hero-banner.png'],
    )
  })

  test('空源码文本：全部资源仍是未见引用', () => {
    const assetNames = ['a.png']
    const { referenced, dynamicPrefixes } = collectReferences({ assetBasenames: assetNames, sourceTexts: [] })
    assert.equal(isAssetReferenced('a.png', referenced, dynamicPrefixes), false)
  })
})

// ---------------------------------------------------------------- 样例工程回归

describe('样例工程 examples/miniapp-demo', () => {
  const files = walkFiles(demoRoot)
  const assets = files.filter((f) => ASSET_EXT.has(path.extname(f).toLowerCase()))
  const sources = files.filter((f) => SRC_EXT.has(path.extname(f).toLowerCase()))
  const assetNames = assets.map((f) => path.basename(f))
  const sourceTexts = sources.map((f) => fs.readFileSync(f, 'utf8'))
  const { referenced, dynamicPrefixes } = collectReferences({ assetBasenames: assetNames, sourceTexts })
  const unused = assetNames.filter((n) => !isAssetReferenced(n, referenced, dynamicPrefixes))

  test('动态前缀正确截出 badge- 与 icon-', () => {
    assert.ok(dynamicPrefixes.has('badge-'))
    assert.ok(dynamicPrefixes.has('icon-'))
  })

  test('badge-* / icon-* 归为已引用，不再是「未见引用」', () => {
    for (const name of ['badge-gold.png', 'badge-silver.png', 'icon-success.png', 'icon-warning.png']) {
      assert.equal(unused.includes(name), false, `${name} 不应出现在未见引用里`)
    }
  })

  test('真正没被引用的 hero-banner.png 仍然被标出', () => {
    assert.deepEqual(unused, ['hero-banner.png'])
  })

  test('静态引用仍然有效（logo.png / tabBar 图标）', () => {
    assert.ok(referenced.has('logo.png'))
    assert.ok(referenced.has('home.png'))
    assert.ok(referenced.has('compass-active.png'))
  })

  test('资源总数与样例报告一致（12 个）', () => {
    assert.equal(assets.length, 12)
  })
})
