// dsh-miniapp-audit —— 微信小程序提审前的静态自查。
//
// 工具：
//   miniapp_privacy_scan  隐私接口线索、requiredPrivateInfos 声明、静默失败点
//   miniapp_asset_audit   资源体积构成、引用对账、2 MB 预算
//   miniapp_release_check 把上面两项合成一份提审前报告，外加基础配置检查
//
// 立场：这些是正则与启发式的「线索」，不是合规结论。报告里每一处都必须带文件与行号，
// 让人能自己去核对。小程序规则一年改几次，工具只负责把要核对的地方摆出来。

import fs from 'node:fs'
import path from 'node:path'
import Schema from '@deepseek-ai/schemastery'
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'miniapp-audit'
export const inject = ['tools']

const MAX_FILES = 20000

export const Config = Schema.object({
  maxFindings: Schema.number().default(60).description('每类问题最多列出的条数。'),
  packageLimitMB: Schema.number().default(2).description('单个分包体积上限，微信主包限制为 2 MB。'),
})

// ---------------------------------------------------------------- 常量

// 后台「用户隐私保护指引」项名 -> 触发它的接口或组件写法
const PRIVACY_MAP = [
  ['收集你的昵称、头像', ['open-type="chooseAvatar"', "type=\"nickname\"", "type='nickname'", 'wx.getUserInfo', 'wx.getUserProfile', 'open-type="userInfo"']],
  ['收集你的位置信息', ['scope.userLocation', 'scope.userLocationBackground', 'scope.userFuzzyLocation', 'wx.getLocation', 'wx.startLocationUpdate', 'wx.getFuzzyLocation', 'moveToLocation']],
  ['收集你选择的位置信息', ['wx.choosePoi', 'wx.chooseLocation']],
  ['收集你的地址', ['wx.chooseAddress']],
  ['收集你的发票信息', ['wx.chooseInvoiceTitle', 'wx.chooseInvoice']],
  ['收集你的微信运动步数', ['scope.werun', 'wx.getWeRunData']],
  ['收集你的手机号', ['open-type="getPhoneNumber"', 'open-type="getRealtimePhoneNumber"']],
  ['收集你的车牌号', ['wx.chooseLicensePlate']],
  ['收集你选中的照片或视频信息', ['wx.chooseImage', 'wx.chooseMedia', 'wx.chooseVideo']],
  ['收集你选中的文件', ['wx.chooseMessageFile']],
  ['访问你的麦克风', ['scope.record', 'wx.startRecord', 'RecorderManager', '<live-pusher', 'wx.joinVoIPChat']],
  ['访问你的摄像头', ['scope.camera', 'wx.createVKSession', '<camera', '<voip-room']],
  ['访问你的蓝牙', ['scope.bluetooth', 'wx.openBluetoothAdapter', 'wx.createBLEPeripheralServer']],
  ['使用你的相册(仅写入)权限', ['scope.writePhotosAlbum', 'wx.saveImageToPhotosAlbum', 'wx.saveVideoToPhotosAlbum']],
  ['使用你的通讯录(仅写入)权限', ['scope.addPhoneContact', 'wx.addPhoneContact']],
  ['使用你的日历(仅写入)权限', ['scope.addPhoneCalendar', 'wx.addPhoneRepeatCalendar', 'wx.addPhoneCalendar']],
  ['调用你的加速传感器', ['wx.startAccelerometer']],
  ['调用你的磁场传感器', ['wx.startCompass']],
  ['调用你的方向传感器', ['wx.startDeviceMotionListening']],
  ['调用你的陀螺仪传感器', ['wx.startGyroscope']],
  ['读取你的剪切板', ['wx.setClipboardData', 'wx.getClipboardData']],
]

// requiredPrivateInfos 里必须声明的地理类接口
const GEO_APIS = ['getLocation', 'getFuzzyLocation', 'chooseLocation', 'choosePoi', 'onLocationChange', 'startLocationUpdate', 'startLocationUpdateBackground']
const MUTEX_PAIRS = [['getLocation', 'getFuzzyLocation']]

// 这些场景失败无需告知用户（用户主动取消或无感知）
const BENIGN_SILENT = ['showModal', 'showActionSheet', 'vibrateShort', 'vibrateLong', 'makePhoneCall', 'hideLoading', 'hideToast', 'stopPullDownRefresh', 'setNavigationBarColor']
const SILENT_LOOKBACK = 40
const SILENT_RE = /fail\s*:\s*(?:\(\s*\)\s*=>\s*\{\s*\}|function\s*\(\s*\)\s*\{\s*\})/

const ASSET_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg', '.ico', '.mp3', '.wav', '.m4a', '.aac', '.mp4'])
const SRC_EXT = new Set(['.js', '.wxml', '.wxss', '.wxs', '.json', '.ts'])

const SKIP_DIRS = new Set(['node_modules', 'miniprogram_npm', '.git', '_trash', 'dist', '.idea'])

// ---------------------------------------------------------------- 文件遍历

function walk(root, limit = MAX_FILES) {
  const out = []
  const visited = new Set()

  const visit = (dir) => {
    if (out.length >= limit) return
    let real
    try {
      real = fs.realpathSync(dir)
    } catch {
      return
    }
    if (visited.has(real)) return
    visited.add(real)

    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (out.length >= limit) return
      if (e.isSymbolicLink()) continue
      const full = path.join(dir, e.name)
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue
        visit(full)
        continue
      }
      if (!e.isFile()) continue
      let st
      try {
        st = fs.statSync(full)
      } catch {
        continue
      }
      out.push({ path: full, rel: path.relative(root, full).split(path.sep).join('/'), size: st.size })
    }
  }

  visit(root)
  return out
}

function readText(file) {
  try {
    if (fs.statSync(file).size > 4 * 1024 * 1024) return null
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

function isComment(line) {
  const t = line.trim()
  return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('<!--')
}

function readAppJson(root) {
  for (const name of ['app.json', 'miniprogram/app.json', 'src/app.json']) {
    const p = path.join(root, name)
    if (!fs.existsSync(p)) continue
    const text = readText(p)
    if (text === null) continue
    try {
      return { data: JSON.parse(text), file: name, error: null }
    } catch (e) {
      return { data: null, file: name, error: e.message }
    }
  }
  return { data: null, file: null, error: null }
}

function fmtKB(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1048576).toFixed(2)} MB`
}

// ---------------------------------------------------------------- 隐私扫描

function privacyScan(root, files, config) {
  const limit = config.maxFindings ?? 60
  const sources = files.filter((f) => ['.js', '.wxml', '.json', '.ts'].includes(path.extname(f.path).toLowerCase()))

  const hits = new Map()
  const silent = []
  const probes = new Map()
  const geoUsed = new Set()

  for (const f of sources) {
    const text = readText(f.path)
    if (text === null) continue
    const lines = text.split(/\r?\n/)

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (isComment(line)) continue

      for (const api of GEO_APIS) {
        if (new RegExp(`\\bwx\\.${api}\\s*\\(`).test(line)) geoUsed.add(api)
      }

      for (const [item, patterns] of PRIVACY_MAP) {
        for (const p of patterns) {
          if (!line.includes(p)) continue
          if (!hits.has(item)) hits.set(item, [])
          const list = hits.get(item)
          if (!list.some((h) => h.file === f.rel && h.pattern === p)) {
            list.push({ file: f.rel, line: i + 1, pattern: p, code: line.trim().slice(0, 120) })
          }
        }
      }

      for (const probe of ['onNeedPrivacyAuthorization', 'requirePrivacyAuthorize', 'openPrivacyContract', 'getPrivacySetting']) {
        if (!line.includes(probe)) continue
        if (!probes.has(probe)) probes.set(probe, [])
        probes.get(probe).push({ file: f.rel, line: i + 1 })
      }

      // 静默失败归属：向上回溯，取缩进最小的候选（最外层对象字面量）。
      // 例：wx.showActionSheet({ success: () => { wx.showModal({...}) }, fail: () => {} })
      // 那个 fail 属于外层 showActionSheet —— 只看「最近」或只看缩进层级都会判错。
      if (SILENT_RE.test(line)) {
        const start = Math.max(0, i - SILENT_LOOKBACK)
        let owner = ''
        let distance = -1
        let bestIndent = Number.MAX_SAFE_INTEGER
        for (let back = 0; back < i - start; back++) {
          const txt = lines[i - 1 - back]
          const kw = BENIGN_SILENT.find((k) => txt.includes(k))
          if (!kw) continue
          const indent = txt.length - txt.trimStart().length
          if (indent < bestIndent) {
            owner = kw
            distance = back
            bestIndent = indent
          }
        }
        silent.push({ file: f.rel, line: i + 1, code: line.trim().slice(0, 120), near: owner, upLines: distance })
      }
    }
  }

  const app = readAppJson(root)
  const declared = app.data?.requiredPrivateInfos ?? []
  const privacyOn = app.data?.__usePrivacyCheck__

  const missingGeo = GEO_APIS.filter((api) => geoUsed.has(api) && !declared.includes(api))
  const mutexViolations = MUTEX_PAIRS.filter(([a, b]) => declared.includes(a) && declared.includes(b))
  const needsCheck = silent.filter((s) => !s.near)

  const lines = []
  lines.push(`miniapp_privacy_scan ${root}`)
  lines.push(`${sources.length} source files scanned · ${hits.size} privacy categories hit · heuristic only`)
  lines.push('')
  lines.push('## 0. 隐私开关与授权链路')
  lines.push(`__usePrivacyCheck__ : ${privacyOn === true ? 'true' : privacyOn === false ? 'false' : '未设置 ⚠'}`)
  for (const [probe, label] of [
    ['onNeedPrivacyAuthorization', '授权弹窗回调'],
    ['requirePrivacyAuthorize', '调用前授权门'],
    ['openPrivacyContract', '打开协议原文'],
    ['getPrivacySetting', '查询授权状态'],
  ]) {
    const loc = probes.get(probe) ?? []
    lines.push(`  ${label.padEnd(12)} ${probe.padEnd(26)} ${loc.length ? `${loc.slice(0, 3).map((l) => `${l.file}:${l.line}`).join(', ')}${loc.length > 3 ? ' …' : ''}` : '未发现文本引用（不代表不存在）'}`)
  }
  lines.push('')

  lines.push(`## 1. 历史映射命中的待核对项（${hits.size} 类）`)
  lines.push('后台路径：设置 → 服务内容声明 → 用户隐私保护指引')
  if (hits.size === 0) {
    lines.push('  未命中当前映射；仍需检查封装、动态调用与 WXML 组件。')
  } else {
    let n = 0
    for (const [item, list] of hits) {
      n++
      if (n > limit) {
        lines.push(`  … 其余 ${hits.size - limit} 类省略`)
        break
      }
      lines.push(`[${n}] ${item}  (${list.length} 处)`)
      for (const h of list.slice(0, 6)) lines.push(`      ${h.file}:${h.line}  →  ${h.pattern}`)
      if (list.length > 6) lines.push(`      … 另 ${list.length - 6} 处`)
    }
  }
  lines.push('')
  lines.push('  ⚠ 后台会按提交版本自动把调用到的接口标为必填，标红的一律不能漏。')
  lines.push('  扫描结果不能直接决定该勾选哪些项，必须与真实功能核对。')
  lines.push('')

  lines.push('## 2. requiredPrivateInfos 校验')
  if (!app.data) {
    lines.push(app.error ? `  解析 ${app.file} 失败：${app.error}` : '  未找到 app.json')
  } else {
    lines.push(`  配置文件 : ${app.file}`)
    lines.push(`  当前声明 : ${declared.length ? declared.join(', ') : '[]（空）'}`)
    if (missingGeo.length === 0) {
      lines.push('  直接调用与声明对照未见缺项；不代表全部位置接口都已覆盖。')
    } else {
      for (const api of missingGeo) {
        lines.push(`  待核对：发现 wx.${api} 直接调用，app.json 未列出该项`)
        lines.push(`     若当前规则要求，运行时会报：${api}:fail the api need to be declared in the requiredPrivateInfos field in app.json`)
      }
      lines.push('  仅在当前规则要求后再补声明，不要照历史清单改配置。')
    }
    for (const [a, b] of mutexViolations) lines.push(`  待核对互斥：${a} 与 ${b} 同时声明，查当前官方规则。`)
    if (declared.length) lines.push('  ℹ 还要在后台「开发 → 开发管理 → 接口设置」开通，光改 app.json 不够。')
  }
  lines.push('')

  lines.push(`## 3. 静默失败点 fail: () => {}（${silent.length} 处）`)
  if (silent.length === 0) lines.push('  未发现 ✅')
  else {
    for (const s of silent) {
      if (s.near) lines.push(`  · ${s.file}:${s.line}  （疑似合理静默：附近 ${s.near}，向上 ${s.upLines} 行）`)
      else lines.push(`  ! ${s.file}:${s.line}  ⚠ 需检查  ← ${s.code}`)
    }
    lines.push('')
    lines.push(`  需检查的 ${needsCheck.length} 处：失败时用户看到的是「点了没反应」，应给可读原因 + console.error(errMsg)。`)
    lines.push('  ℹ 归属是启发式的（向上回溯 40 行找最近的已知调用），「需检查」项请人工过一眼。')
  }

  return { text: lines.join('\n'), data: { hits: hits.size, silent: silent.length, needsCheck: needsCheck.length, missingGeo, declared, privacyOn } }
}

// ---------------------------------------------------------------- 资源审计

function assetScan(root, files, config) {
  const limit = config.maxFindings ?? 60
  const limitMB = config.packageLimitMB ?? 2
  const assets = files.filter((f) => ASSET_EXT.has(path.extname(f.path).toLowerCase()))
  const sources = files.filter((f) => SRC_EXT.has(path.extname(f.path).toLowerCase()))

  const total = assets.reduce((s, a) => s + a.size, 0)
  const byExt = new Map()
  for (const a of assets) {
    const ext = path.extname(a.path).toLowerCase()
    byExt.set(ext, (byExt.get(ext) ?? 0) + a.size)
  }

  // 引用对账：在源码里找出现过的资源文件名或相对路径。
  // 保守原则：只要某个资源名的前缀在动态表达式里出现过，就当它被用到。
  const referenced = new Set()
  const dynamicPrefixes = new Set()
  const assetNames = new Set(assets.map((a) => path.basename(a.path)))

  for (const f of sources) {
    const text = readText(f.path)
    if (text === null) continue
    for (const name of assetNames) {
      if (text.includes(name)) referenced.add(name)
    }
    // 模板里的半动态写法：{{prefix}}{{suffix}}.png / {{icon}}--{{tone}}.svg
    for (const m of text.matchAll(/\{\{\s*([^}]+?)\s*\}\}\s*[-.\w]*\{\{/g)) void m
    for (const m of text.matchAll(/([A-Za-z0-9_-]{2,})-?\{\{/g)) dynamicPrefixes.add(m[1] + '-')
    for (const m of text.matchAll(/'([A-Za-z0-9_-]{2,})\s*\+/g)) dynamicPrefixes.add(m[1])
  }

  const unused = assets.filter((a) => {
    const base = path.basename(a.path)
    if (referenced.has(base)) return false
    for (const p of dynamicPrefixes) {
      if (base.startsWith(p)) return false
    }
    return true
  })

  const large = [...assets].sort((a, b) => b.size - a.size).slice(0, 10)
  const overBudget = total > limitMB * 1024 * 1024

  const lines = []
  lines.push(`miniapp_asset_audit ${root}`)
  lines.push(`${assets.length} assets · ${fmtKB(total)} total · budget ${limitMB} MB`)
  lines.push('')
  lines.push('## 体积构成')
  for (const [ext, size] of [...byExt.entries()].sort((a, b) => b[1] - a[1])) {
    const count = assets.filter((a) => path.extname(a.path).toLowerCase() === ext).length
    lines.push(`  ${ext.padEnd(6)} ${String(count).padStart(4)} 个  ${fmtKB(size)}`)
  }
  lines.push('')
  lines.push(`## 预算（${limitMB} MB / 单个分包）`)
  if (overBudget) {
    lines.push(`  ⚠ 超出 ${fmtKB(total - limitMB * 1048576)}。可以拆分包，或把图片换成 WebP / 上传 CDN。`)
  } else {
    lines.push(`  ✅ 余量 ${fmtKB(limitMB * 1048576 - total)}`)
  }
  lines.push('')
  lines.push('## 最大的 10 个')
  for (const a of large) lines.push(`  ${fmtKB(a.size).padStart(9)}  ${a.rel}`)
  lines.push('')
  lines.push(`## 未见引用（${unused.length} 个，${fmtKB(unused.reduce((s, a) => s + a.size, 0))}）`)
  if (unused.length === 0) lines.push('  全部有引用 ✅')
  else {
    for (const a of unused.slice(0, limit)) lines.push(`  ${fmtKB(a.size).padStart(9)}  ${a.rel}`)
    if (unused.length > limit) lines.push(`  … 另 ${unused.length - limit} 个`)
    lines.push('')
    lines.push('  ⚠ 这些只是「没在源码文本里找到名字」。删之前先确认：')
    lines.push('    · 没有被 JSON 配置、云函数或后端下发拼接引用')
    lines.push('    · 动态前缀规则命中时会被保留（宁可多留，绝不误删）')
  }

  return { text: lines.join('\n'), data: { count: assets.length, total, overBudget, unused: unused.length, unusedBytes: unused.reduce((s, a) => s + a.size, 0) } }
}

// ---------------------------------------------------------------- 提审前总检查

function releaseCheck(root, files, config) {
  const privacy = privacyScan(root, files, config)
  const assets = assetScan(root, files, config)
  const app = readAppJson(root)

  const problems = []
  const lines = []

  // app.json 基础项
  if (!app.data) {
    problems.push(`app.json ${app.error ? '解析失败：' + app.error : '不存在'}`)
  } else {
    const pages = app.data.pages ?? []
    if (pages.length === 0) problems.push('app.json 没有 pages')

    const missingPages = []
    for (const p of pages.slice(0, 200)) {
      const candidates = [`${p}.wxml`, `${p}.js`, path.join('miniprogram', `${p}.wxml`), path.join('src', `${p}.wxml`)]
      if (!candidates.some((c) => fs.existsSync(path.join(root, c)))) missingPages.push(p)
    }
    if (missingPages.length) problems.push(`${missingPages.length} 个页面在磁盘上找不到：${missingPages.slice(0, 5).join(', ')}`)

    const tab = app.data.tabBar?.list ?? []
    const missingIcons = []
    for (const item of tab) {
      for (const key of ['iconPath', 'selectedIconPath']) {
        const p = item[key]
        if (!p) continue
        if (!fs.existsSync(path.join(root, p))) missingIcons.push(`${p}（${key}）`)
      }
    }
    if (missingIcons.length) problems.push(`tabBar 图标缺失：${missingIcons.slice(0, 5).join(', ')}`)

    if (tab.length > 5) problems.push(`tabBar 有 ${tab.length} 项，微信上限是 5`)
  }

  if (privacy.data.privacyOn === undefined) problems.push('app.json 未设置 __usePrivacyCheck__')
  if (privacy.data.missingGeo.length) problems.push(`requiredPrivateInfos 可能缺 ${privacy.data.missingGeo.join(', ')}`)
  if (privacy.data.needsCheck > 0) problems.push(`${privacy.data.needsCheck} 处静默失败没有错误反馈`)
  if (assets.data.overBudget) problems.push(`资源 ${fmtKB(assets.data.total)} 超出 ${config.packageLimitMB ?? 2} MB 预算`)

  lines.push(`miniapp_release_check ${root}`)
  lines.push(`${files.length} files · ${problems.length === 0 ? 'verdict: READY' : 'verdict: NEEDS-WORK'}`)
  lines.push('')
  lines.push('## 自动检查')
  if (problems.length === 0) lines.push('  全部通过 ✅')
  else for (const p of problems) lines.push(`  ✗ ${p}`)
  lines.push('')
  lines.push('## 隐私')
  lines.push(`  ${privacy.data.hits} 类接口命中 · ${privacy.data.silent} 处静默失败 · 声明 ${privacy.data.declared.length} 项`)
  lines.push('')
  lines.push('## 资源')
  lines.push(`  ${assets.data.count} 个 · ${fmtKB(assets.data.total)} · 未见引用 ${assets.data.unused} 个（${fmtKB(assets.data.unusedBytes)}）`)
  lines.push('')
  lines.push('## 工具查不到的部分')
  lines.push('  · 后台「用户隐私保护指引」是否与服务内容一致')
  lines.push('  · 「接口设置」里对应接口是否已开通')
  lines.push('  · 真机授权弹窗的实际表现')
  lines.push('  · 类目、资质、版本号与提审备注')
  lines.push('')
  lines.push('前一节是自动检查，后一节必须人工过。上面两项详细报告用 miniapp_privacy_scan / miniapp_asset_audit 单独看。')

  return { text: lines.join('\n'), data: { problems } }
}

// ---------------------------------------------------------------- 工具

function resolveRoot(args) {
  const raw = String(args.path ?? '').trim()
  if (!raw) return { error: 'ERROR: path is required.' }
  let p = raw
  if (p.startsWith('~')) p = path.join(process.env.USERPROFILE ?? process.env.HOME ?? '', p.slice(1))
  p = path.resolve(p)
  try {
    if (!fs.statSync(p).isDirectory()) return { error: `ERROR: not a directory: ${p}` }
  } catch {
    return { error: `ERROR: path does not exist: ${p}` }
  }
  return { root: p }
}

function makeTool(toolName, description, run) {
  return {
    name: toolName,
    description,
    parameters: {
      path: { type: 'string', required: true, description: '微信小程序工程根目录（含 app.json 的那一层）。' },
    },
    output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
    async execute(args) {
      const r = resolveRoot(args)
      if (r.error) return r.error
      const files = walk(r.root)
      if (files.length === 0) return `ERROR: 目录是空的：${r.root}`
      return run(r.root, files)
    },
  }
}

export function apply(ctx, config) {
  ctx.tools.register(
    defineTool(
      makeTool(
        'miniapp_privacy_scan',
        'Scan a WeChat mini program for privacy-API usage that must be declared in the ' +
          'user-privacy guideline: nickname/avatar, location, phone, media, microphone, camera, ' +
          'clipboard and sensors, each with file and line. Also checks requiredPrivateInfos ' +
          'declarations, the authorization chain, and silent `fail: () => {}` points that leave ' +
          'users with no feedback. Heuristic leads, not a compliance verdict.',
        (root, files) => privacyScan(root, files, config).text,
      ),
    ),
  )

  ctx.tools.register(
    defineTool(
      makeTool(
        'miniapp_asset_audit',
        'Audit a mini program package: total image and audio weight against the per-package ' +
          'limit, composition by extension, the largest files, and assets whose names never ' +
          'appear in source. Semi-dynamic references are kept conservatively — it reports ' +
          'candidates for review, never a delete list.',
        (root, files) => assetScan(root, files, config).text,
      ),
    ),
  )

  ctx.tools.register(
    defineTool(
      makeTool(
        'miniapp_release_check',
        'One report before submitting a mini program for review: combines the privacy and asset ' +
          'scans with basic configuration checks (pages on disk, tabBar icons, tab count, ' +
          'requiredPrivateInfos, package budget) and separates what was checked automatically ' +
          'from what only a human can verify in the console.',
        (root, files) => releaseCheck(root, files, config).text,
      ),
    ),
  )
}
