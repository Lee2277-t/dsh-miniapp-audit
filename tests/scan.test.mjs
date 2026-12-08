// 行为测试：隐私、配置、体积、资源引用与提审前总检查。
//
// 跑法：
//   node --test "tests/*.test.mjs"    （整个套件，含 asset-refs.test.mjs）
//   node tests/scan.test.mjs          （只跑这个文件）
//
// 夹具全部用 node:fs 写在系统临时目录里，跑完删掉；不联网、不依赖 DSH 运行时。
// 断言的是真实的报告文本、问题清单（code / severity / message）和结构化字段。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'node:test'

import {
  fmtKB,
  packageSizes,
  privacyScan,
  releaseCheck,
  assetScan,
  walk,
} from '../lib/scan.js'
import { createAssetTool, createPrivacyTool, createReleaseTool } from '../lib/tools.js'

const repoRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const demoRoot = path.join(repoRoot, 'examples', 'miniapp-demo')

// ---------------------------------------------------------------- 夹具工具

const created = []
function tmpApp(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'miniapp-audit-fixture-'))
  created.push(dir)
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content, null, 2), 'utf8')
  }
  return dir
}
process.on('exit', () => {
  for (const dir of created) fs.rmSync(dir, { recursive: true, force: true })
})

function scan(root, config = {}) {
  const files = walk(root)
  return { files, privacy: privacyScan(root, files, config), assets: assetScan(root, files, config), release: releaseCheck(root, files, config) }
}
function codes(release) {
  return release.data.problems.map((p) => p.code)
}
function page(name = 'index') {
  return {
    [`pages/${name}/${name}.js`]: `Page({ data: {} })\n`,
    [`pages/${name}/${name}.wxml`]: '<view>hi</view>\n',
  }
}

const CLEAN_APP = {
  'app.json': {
    pages: ['pages/index/index'],
    __usePrivacyCheck__: true,
    permission: { 'scope.userLocation': { desc: '用于展示你附近的门店' } },
  },
  'app.js': "App({ onLaunch() { if (wx.onNeedPrivacyAuthorization) wx.onNeedPrivacyAuthorization((resolve) => resolve({ event: 'agree' })) } })\n",
  ...page(),
  'assets/images/logo.png': 'x'.repeat(64),
  'pages/index/index.wxml': '<image src="/assets/images/logo.png" />\n',
}

// ---------------------------------------------------------------- 干净工程

describe('干净工程', () => {
  test('三个工具都不报问题，release_check 判定 READY', () => {
    const root = tmpApp(CLEAN_APP)
    const { release, privacy, assets } = scan(root)

    assert.equal(release.data.verdict, 'READY')
    assert.deepEqual(release.data.problems, [])
    assert.match(release.text, /verdict: READY/)
    assert.match(release.text, /## 自动检查\n {2}全部通过 ✅/)
    assert.equal(privacy.data.hits, 0)
    assert.equal(privacy.data.silent, 0)
    assert.equal(assets.data.unused, 0)
    assert.match(assets.text, /全部有引用 ✅/)
  })

  test('用到了隐私接口、也有授权入口 + 权限文案：不报授权链路问题', () => {
    const root = tmpApp({
      ...CLEAN_APP,
      'app.json': {
        pages: ['pages/index/index'],
        __usePrivacyCheck__: true,
        permission: { 'scope.userLocation': { desc: '用于展示附近门店' } },
        requiredPrivateInfos: ['getLocation'],
      },
      'pages/index/index.js': 'Page({ onLoad() { wx.getLocation({ type: "gcj02", fail: () => wx.showToast({ title: "定位失败" }) }) } })\n',
    })
    const { release, privacy } = scan(root)

    assert.equal(privacy.data.hits > 0, true)
    assert.deepEqual(privacy.data.authProbes, ['onNeedPrivacyAuthorization'])
    assert.equal(privacy.data.hasLocationDesc, true)
    assert.deepEqual(codes(release), [])
  })
})

// ---------------------------------------------------------------- 隐私

describe('隐私：接口调用与 app.json 对不上', () => {
  const dirty = tmpApp({
    'app.json': { pages: ['pages/index/index'] },
    'app.js': 'App({ onLaunch() {} })\n',
    ...page(),
    'pages/index/index.js': [
      'Page({',
      '  onLoad() { wx.getLocation({ type: "gcj02", fail: () => {} }) },',
      '  login() { wx.getUserProfile({ desc: "头像", success: () => {} }) },',
      '  copy() { wx.getClipboardData({ success: () => {} }) },',
      '})',
      '',
    ].join('\n'),
  })
  const { privacy, release } = scan(dirty)

  test('隐私接口命中 3 类，逐条带文件与行号', () => {
    assert.equal(privacy.data.hits, 3)
    assert.match(privacy.text, /## 1\. 历史映射命中的待核对项（3 类）/)
    assert.match(privacy.text, /收集你的位置信息 {2}\(1 处\)\n {6}pages\/index\/index\.js:2 {2}→ {2}wx\.getLocation/)
    assert.match(privacy.text, /读取你的剪切板 {2}\(1 处\)\n {6}pages\/index\/index\.js:4 {2}→ {2}wx\.getClipboardData/)
  })

  test('未设置 __usePrivacyCheck__ 单独报一条', () => {
    assert.match(privacy.text, /__usePrivacyCheck__ : 未设置 ⚠/)
    assert.ok(codes(release).includes('privacy-switch-unset'))
    assert.match(release.text, /✗ app\.json 未设置 __usePrivacyCheck__/)
  })

  test('有隐私调用但没有任何授权入口：报 privacy-auth-missing', () => {
    assert.deepEqual(privacy.data.authProbes, [])
    assert.ok(codes(release).includes('privacy-auth-missing'))
    assert.match(release.text, /✗ 调用了隐私接口，但没有任何授权入口（onNeedPrivacyAuthorization \/ requirePrivacyAuthorize）/)
    assert.match(privacy.text, /命中了隐私接口，但没有任何授权入口文本/)
  })

  test('location 调用但未声明 requiredPrivateInfos：报 required-private-infos', () => {
    assert.deepEqual(privacy.data.missingGeo, ['getLocation'])
    assert.ok(codes(release).includes('required-private-infos'))
    assert.match(release.text, /✗ requiredPrivateInfos 可能缺 getLocation/)
  })

  test('静默失败记 1 处、按 warn 级别输出', () => {
    assert.equal(privacy.data.silent, 1)
    assert.equal(privacy.data.needsCheck, 1)
    const silent = release.data.problems.find((p) => p.code === 'silent-failure')
    assert.equal(silent.severity, 'warn')
    assert.match(release.text, /⚠ 1 处静默失败没有错误反馈/)
  })

  test('severity 汇总：3 项必须处理 / 2 项待核对，整体 NEEDS-WORK', () => {
    assert.equal(release.data.verdict, 'NEEDS-WORK')
    assert.equal(release.data.errors, 3)
    assert.equal(release.data.warns, 2)
    assert.match(release.text, /✗ 必须处理 3 项 · ⚠ 待核对 2 项/)
  })
})

describe('隐私：开关状态', () => {
  test('显式 __usePrivacyCheck__: false + 调了隐私接口 → privacy-switch-off，且不重复报授权链路', () => {
    const root = tmpApp({
      'app.json': { pages: ['pages/index/index'], __usePrivacyCheck__: false },
      'app.js': 'App({})\n',
      ...page(),
      'pages/index/index.js': 'Page({ copy() { wx.setClipboardData({ data: "x" }) } })\n',
    })
    const { release, privacy } = scan(root)

    assert.equal(privacy.data.privacyOn, false)
    assert.deepEqual(codes(release), ['privacy-switch-off'])
    assert.match(release.text, /✗ app\.json 把 __usePrivacyCheck__ 显式设成 false/)
    assert.match(privacy.text, /__usePrivacyCheck__ 被显式关掉/)
  })

  test('开关为 false 但没有隐私调用：不报问题', () => {
    const root = tmpApp({
      'app.json': { pages: ['pages/index/index'], __usePrivacyCheck__: false },
      'app.js': 'App({})\n',
      ...page(),
    })
    assert.deepEqual(codes(scan(root).release), [])
  })
})

describe('隐私：permission 授权文案（新检查）', () => {
  test('用到位置但缺 permission["scope.userLocation"].desc：warn 级别', () => {
    const root = tmpApp({
      'app.json': { pages: ['pages/index/index'], __usePrivacyCheck__: true, requiredPrivateInfos: ['getLocation'] },
      'app.js': "App({ onLaunch() { wx.onNeedPrivacyAuthorization(() => {}) } })\n",
      ...page(),
      'pages/index/index.js': 'Page({ onLoad() { wx.getLocation({ fail: () => wx.showToast({ title: "失败" }) }) } })\n',
    })
    const { release, privacy } = scan(root)

    assert.equal(privacy.data.locationUsed, true)
    assert.equal(privacy.data.hasLocationDesc, false)
    const problem = release.data.problems.find((p) => p.code === 'location-permission-desc')
    assert.equal(problem.severity, 'warn')
    assert.match(problem.message, /permission\["scope\.userLocation"\]\.desc/)
    assert.match(privacy.text, /## 2b\. permission 授权文案\n {2}⚠ 发现位置类调用/)
  })

  test('没有位置调用时跳过这条检查（不误报）', () => {
    const root = tmpApp({
      'app.json': { pages: ['pages/index/index'], __usePrivacyCheck__: true },
      'app.js': 'App({})\n',
      ...page(),
      'pages/index/index.js': 'Page({ copy() { wx.getClipboardData({ success: () => {} }) } })\n',
    })
    const { release, privacy } = scan(root)

    assert.equal(privacy.data.locationUsed, false)
    assert.equal(codes(release).includes('location-permission-desc'), false)
    assert.match(privacy.text, /本工程未见位置类调用，跳过 permission\.scope\.userLocation 检查/)
  })
})

// ---------------------------------------------------------------- 提审配置

describe('release_check：tabBar 与页面', () => {
  test('缺 tabBar 图标：逐条列出路径与字段名', () => {
    const root = tmpApp({
      'app.json': {
        pages: ['pages/index/index', 'pages/about/about'],
        __usePrivacyCheck__: true,
        tabBar: {
          list: [
            { pagePath: 'pages/index/index', text: '首页', iconPath: 'assets/icons/home.png', selectedIconPath: 'assets/icons/home-active.png' },
            { pagePath: 'pages/about/about', text: '关于', iconPath: 'assets/icons/about.png', selectedIconPath: 'assets/icons/about-active.png' },
          ],
        },
      },
      'app.js': 'App({})\n',
      ...page('index'),
      ...page('about'),
    })
    const { release } = scan(root)

    assert.deepEqual(codes(release), ['tabbar-icon-missing'])
    assert.match(release.text, /✗ tabBar 图标缺失：assets\/icons\/home\.png（iconPath）/)
    assert.match(release.text, /assets\/icons\/about-active\.png（selectedIconPath）/)
  })

  test('tabBar 超过 5 项：报错并给出上限', () => {
    const list = [0, 1, 2, 3, 4, 5].map((i) => ({ pagePath: `pages/p${i}/p${i}`, text: `p${i}`, iconPath: 'assets/icons/home.png' }))
    const files = { 'app.json': { pages: list.map((l) => l.pagePath), __usePrivacyCheck__: true, tabBar: { list } }, 'app.js': 'App({})\n', 'assets/icons/home.png': 'x' }
    for (const [i] of [0, 1, 2, 3, 4, 5].entries()) Object.assign(files, page(`p${i}`))
    const root = tmpApp(files)
    const { release } = scan(root)

    assert.ok(codes(release).includes('tabbar-too-many'))
    assert.match(release.text, /✗ tabBar 有 6 项，微信上限是 5/)
  })

  test('页面在磁盘上找不到 / app.json 缺失：都能定位', () => {
    const root = tmpApp({ 'app.json': { pages: ['pages/gone/gone'], __usePrivacyCheck__: true }, 'app.js': 'App({})\n' })
    assert.ok(codes(scan(root).release).includes('pages-missing'))

    const empty = tmpApp({ 'app.js': 'App({})\n', ...page() })
    const { release } = scan(empty)
    assert.ok(codes(release).includes('app-json-missing'))
    assert.match(release.text, /✗ app\.json 不存在/)
  })
})

// ---------------------------------------------------------------- 体积

describe('体积预算', () => {
  test('没有分包声明：沿用资源总和口径', () => {
    const root = tmpApp({
      'app.json': { pages: ['pages/index/index'], __usePrivacyCheck__: true },
      'app.js': 'App({})\n',
      ...page(),
      'assets/images/hero.png': 'x'.repeat(80 * 1024),
    })
    const { release, assets } = scan(root, { packageLimitMB: 0.05 })

    assert.equal(assets.data.overBudget, true)
    assert.equal(release.data.packages, null)
    assert.ok(codes(release).includes('package-over-budget'))
    assert.match(release.text, /✗ 资源 80\.0 KB 超出 0\.05 MB 预算/)
  })

  test('有分包声明：按 app.json 归属逐个对照，主包不背分包的锅', () => {
    const root = tmpApp({
      'app.json': {
        pages: ['pages/index/index'],
        __usePrivacyCheck__: true,
        subPackages: [
          { root: 'packageA', pages: ['pages/a/a'] },
          { root: 'packageB', pages: ['pages/b/b'] },
        ],
      },
      'app.js': 'App({})\n',
      ...page(),
      'packageA/pages/a/a.js': 'Page({})\n',
      'packageA/assets/big.bin': 'x'.repeat(70 * 1024),
      'packageB/pages/b/b.js': 'Page({})\n',
      'packageB/assets/small.bin': 'x'.repeat(1024),
    })
    const { release } = scan(root, { packageLimitMB: 0.05 })

    assert.equal(release.data.packages.length, 3)
    const [main, a, b] = release.data.packages
    assert.equal(main.name, '主包')
    assert.equal(a.name, '分包 packageA')
    assert.ok(b.bytes < 2048)
    assert.match(release.text, /## 包体积（按 app\.json 分包归属，上限 0\.05 MB）/)
    assert.match(release.text, /分包 packageA {2,}70\.0 KB/)

    const over = release.data.problems.filter((p) => p.code === 'package-over-budget')
    assert.equal(over.length, 1)
    assert.match(over[0].message, /^分包 packageA 70\.0 KB 超出 0\.05 MB$/)
  })

  test('主包超限单独报主包', () => {
    const root = tmpApp({
      'app.json': { pages: ['pages/index/index'], __usePrivacyCheck__: true, subPackages: [{ root: 'packageA', pages: ['pages/a/a'] }] },
      'app.js': 'App({})\n',
      ...page(),
      'assets/main.bin': 'x'.repeat(70 * 1024),
      'packageA/pages/a/a.js': 'Page({})\n',
    })
    const over = scan(root, { packageLimitMB: 0.05 }).release.data.problems.filter((p) => p.code === 'package-over-budget')
    assert.equal(over.length, 1)
    assert.match(over[0].message, /^主包 .* 超出 0\.05 MB$/)
  })

  test('packageSizes：按最长前缀归属，package-a 不吃掉 package-ab', () => {
    const files = [
      { rel: 'app.json', path: 'app.json', size: 10 },
      { rel: 'package-ab/x.js', path: 'package-ab/x.js', size: 100 },
      { rel: 'package-a/y.js', path: 'package-a/y.js', size: 200 },
    ]
    const buckets = packageSizes(files, { subPackages: [{ root: 'package-a' }, { root: 'package-ab' }] })
    assert.equal(buckets.find((b) => b.name === '分包 package-a').bytes, 200)
    assert.equal(buckets.find((b) => b.name === '分包 package-ab').bytes, 100)
    assert.equal(buckets[0].bytes, 10)
    assert.equal(packageSizes(files, {}), null)
  })
})

// ---------------------------------------------------------------- 资源

describe('资源审计', () => {
  test('大图没被引用：单独列出，不影响已被引用的资源', () => {
    const root = tmpApp({
      'app.json': { pages: ['pages/index/index'], __usePrivacyCheck__: true },
      'app.js': 'App({})\n',
      ...page(),
      'pages/index/index.wxml': '<image src="/assets/images/logo.png" />\n',
      'assets/images/logo.png': 'x'.repeat(128),
      'assets/images/hero-banner.png': 'x'.repeat(200 * 1024),
    })
    const { assets, release } = scan(root)

    assert.equal(assets.data.count, 2)
    assert.equal(assets.data.unused, 1)
    assert.equal(assets.data.unusedBytes, 200 * 1024)
    assert.match(assets.text, /## 未见引用（1 个，200\.0 KB）\n {3}200\.0 KB {2}assets\/images\/hero-banner\.png/)
    assert.match(release.text, /2 个 · 200\.1 KB · 未见引用 1 个（200\.0 KB）/)
  })

  test('动态引用前缀正确归类：badge-{{…}} 覆盖 badge-*，但不吞掉别的资源', () => {
    const root = tmpApp({
      'app.json': { pages: ['pages/index/index'], __usePrivacyCheck__: true },
      'app.js': 'App({})\n',
      ...page(),
      'pages/index/index.wxml': '<image src="/assets/badges/badge-{{item.level}}.png" />\n',
      'pages/index/index.js': 'const src = `/assets/icons/icon-${tone}.png`\n\nPage({ data: {} })\n',
      'assets/badges/badge-gold.png': 'x'.repeat(100),
      'assets/badges/badge-silver.png': 'x'.repeat(100),
      'assets/icons/icon-success.png': 'x'.repeat(100),
      'assets/images/hero-banner.png': 'x'.repeat(4096),
    })
    const { assets } = scan(root)

    assert.equal(assets.data.unused, 1)
    assert.match(assets.text, /未见引用（1 个，4\.0 KB）\n\s+4\.0 KB\s+assets\/images\/hero-banner\.png/)
  })

  test('配置项 maxFindings 生效：未见引用列表被截断', () => {
    const files = { 'app.json': { pages: ['pages/index/index'], __usePrivacyCheck__: true }, 'app.js': 'App({})\n', ...page() }
    for (let i = 0; i < 5; i++) files[`assets/a${i}.png`] = 'x'
    const { assets } = scan(tmpApp(files), { maxFindings: 2 })

    assert.equal(assets.data.unused, 5)
    assert.match(assets.text, /… 另 3 个/)
  })
})

// ---------------------------------------------------------------- 工具定义

describe('工具定义', () => {
  test('三个工具名字、必填参数与执行结果', async () => {
    const root = tmpApp(CLEAN_APP)
    for (const [factory, toolName] of [
      [createPrivacyTool, 'miniapp_privacy_scan'],
      [createAssetTool, 'miniapp_asset_audit'],
      [createReleaseTool, 'miniapp_release_check'],
    ]) {
      const tool = factory({})
      assert.equal(tool.name, toolName)
      assert.equal(tool.parameters.path.required, true)
      const text = await tool.execute({ path: root })
      assert.match(text, new RegExp(`^${toolName} `))
      assert.deepEqual(tool.output.render({}, text), [{ type: 'text', text }])
    }
  })

  test('路径不存在 / 不是目录 / 空目录都有可读错误', async () => {
    const tool = createReleaseTool({})
    assert.match(await tool.execute({ path: path.join(os.tmpdir(), 'nope-' + Date.now()) }), /^ERROR: path does not exist: /)
    assert.match(await tool.execute({ path: '' }), /^ERROR: path is required\./)
    assert.match(await tool.execute({ path: path.join(repoRoot, 'README.md') }), /^ERROR: not a directory: /)
    assert.match(await tool.execute({ path: tmpApp({}) }), /^ERROR: 目录是空的：/)
  })
})

// ---------------------------------------------------------------- 样例工程回归

describe('examples/miniapp-demo 回归（docs/sample-report.md 的数字来源）', () => {
  const { privacy, assets, release } = scan(demoRoot)

  test('隐私：5 类命中 / 6 处静默失败 / 需检查 4 处 / 授权入口存在', () => {
    assert.equal(privacy.data.hits, 5)
    assert.equal(privacy.data.silent, 6)
    assert.equal(privacy.data.needsCheck, 4)
    assert.deepEqual(privacy.data.authProbes, ['onNeedPrivacyAuthorization'])
    assert.equal(privacy.data.privacyOn, undefined)
  })

  test('资源：12 个 / 未见引用只有 hero-banner.png', () => {
    assert.equal(assets.data.count, 12)
    assert.equal(assets.data.unused, 1)
    assert.equal(fmtKB(assets.data.total), '1.17 MB')
  })

  test('release_check：6 个问题（4 必须处理 + 2 待核对），判定 NEEDS-WORK', () => {
    assert.equal(release.data.verdict, 'NEEDS-WORK')
    assert.equal(release.data.problems.length, 6)
    assert.equal(release.data.errors, 4)
    assert.equal(release.data.warns, 2)
    assert.deepEqual(codes(release), [
      'tabbar-icon-missing',
      'tabbar-too-many',
      'privacy-switch-unset',
      'required-private-infos',
      'location-permission-desc',
      'silent-failure',
    ])
    assert.equal(release.data.packages, null)
  })
})
