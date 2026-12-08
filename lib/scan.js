// dsh-miniapp-audit 的扫描引擎。
//
// 不依赖 DSH 运行时：index.js 只做 Config 与工具注册，lib/tools.js 是三个工具的定义，
// tests/scan.test.mjs 直接调这里的函数。检查项、映射表、报告格式都只有这一处定义。
//
// 立场：这些是正则与启发式的「线索」，不是合规结论。报告里每一处都必须带文件与行号，
// 让人能自己去核对。小程序规则一年改几次，工具只负责把要核对的地方摆出来。

import fs from 'node:fs'
import path from 'node:path'

import { ASSET_EXT, SRC_EXT, collectReferences, isAssetReferenced } from './asset-refs.js'

export const MAX_FILES = 20000

// ---------------------------------------------------------------- 常量

// 后台「用户隐私保护指引」项名 -> 触发它的接口或组件写法
export const PRIVACY_MAP = [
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
export const GEO_APIS = ['getLocation', 'getFuzzyLocation', 'chooseLocation', 'choosePoi', 'onLocationChange', 'startLocationUpdate', 'startLocationUpdateBackground']
export const MUTEX_PAIRS = [['getLocation', 'getFuzzyLocation']]

// 隐私授权链路：两者至少出现一个，否则用户看不到协议弹窗
export const AUTH_PROBES = ['onNeedPrivacyAuthorization', 'requirePrivacyAuthorize']

// 这些场景失败无需告知用户（用户主动取消或无感知）
export const BENIGN_SILENT = ['showModal', 'showActionSheet', 'vibrateShort', 'vibrateLong', 'makePhoneCall', 'hideLoading', 'hideToast', 'stopPullDownRefresh', 'setNavigationBarColor']
export const SILENT_LOOKBACK = 40
const SILENT_RE = /fail\s*:\s*(?:\(\s*\)\s*=>\s*\{\s*\}|function\s*\(\s*\)\s*\{\s*\})/

export const SKIP_DIRS = new Set(['node_modules', 'miniprogram_npm', '.git', '_trash', 'dist', '.idea'])

// ---------------------------------------------------------------- 文件遍历

export function walk(root, limit = MAX_FILES) {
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

export function readText(file) {
  try {
    if (fs.statSync(file).size > 4 * 1024 * 1024) return null
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

export function isComment(line) {
  const t = line.trim()
  return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || t.startsWith('<!--')
}

export function readAppJson(root) {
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

export function fmtKB(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1048576).toFixed(2)} MB`
}

// ---------------------------------------------------------------- 隐私扫描

export function privacyScan(root, files, config = {}) {
  const limit = config.maxFindings ?? 60
  // 只扫可能「调用」隐私接口的源码。app.json 里的 scope.userLocation 是声明，
  // 不是调用；把它算进来会让「已正确配置 permission 的工程」凭空多一类命中。
  const sources = files.filter((f) => ['.js', '.wxml', '.ts'].includes(path.extname(f.path).toLowerCase()))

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
  const permission = app.data?.permission ?? {}

  const missingGeo = GEO_APIS.filter((api) => geoUsed.has(api) && !declared.includes(api))
  const mutexViolations = MUTEX_PAIRS.filter(([a, b]) => declared.includes(a) && declared.includes(b))
  const needsCheck = silent.filter((s) => !s.near)
  const authProbes = AUTH_PROBES.filter((p) => probes.has(p))
  const locationUsed = geoUsed.size > 0 || hits.has('收集你的位置信息') || hits.has('收集你选择的位置信息')
  const locationDesc = permission?.['scope.userLocation']?.desc
  const hasLocationDesc = typeof locationDesc === 'string' && locationDesc.trim().length > 0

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
  if (hits.size > 0 && privacyOn === false) {
    lines.push('  ⚠ __usePrivacyCheck__ 被显式关掉：隐私接口不会触发授权弹窗（详见 release_check 的问题清单）。')
  } else if (hits.size > 0 && authProbes.length === 0) {
    lines.push('  ⚠ 命中了隐私接口，但没有任何授权入口文本：用户看不到《隐私保护指引》弹窗。')
    lines.push('    按当前规则，需要在 app.js 里注册 wx.onNeedPrivacyAuthorization（或调用前先 wx.requirePrivacyAuthorize）。')
  } else if (authProbes.length > 0) {
    lines.push(`  ✅ 授权入口文本：${authProbes.join(' / ')}`)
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
    lines.push('')
    lines.push('## 2b. permission 授权文案')
    if (!locationUsed) {
      lines.push('  本工程未见位置类调用，跳过 permission.scope.userLocation 检查。')
    } else if (hasLocationDesc) {
      lines.push(`  ✅ permission.scope.userLocation.desc 已配置：${locationDesc.trim().slice(0, 60)}`)
    } else {
      lines.push('  ⚠ 发现位置类调用，但 app.json 没有 permission["scope.userLocation"].desc。')
      lines.push('    位置接口的授权弹窗文案来自这个字段；缺了只能在真机上看到默认文案，提审也容易被问用途。')
    }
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

  return {
    text: lines.join('\n'),
    data: {
      hits: hits.size,
      silent: silent.length,
      needsCheck: needsCheck.length,
      missingGeo,
      declared,
      privacyOn,
      authProbes,
      locationUsed,
      hasLocationDesc,
      appFile: app.file,
    },
  }
}

// ---------------------------------------------------------------- 分包体积

// 按 app.json 的 subPackages.root 把文件归到主包 / 各分包。
// 没有分包声明时返回 null：此时沿用「资源总和」口径（对单包工程是准确的）。
export function packageSizes(files, app) {
  const raw = app?.subPackages ?? app?.subpackages
  const subs = (Array.isArray(raw) ? raw : []).filter((s) => s && typeof s.root === 'string' && s.root.trim())
  if (subs.length === 0) return null

  const norm = (r) => r.trim().replace(/^[.\\/]+/, '').replace(/[\\/]+$/, '').split('\\').join('/')
  const buckets = [{ name: '主包', root: null, bytes: 0, files: 0 }]
  for (const s of subs) buckets.push({ name: `分包 ${norm(s.root)}`, root: norm(s.root), bytes: 0, files: 0 })

  for (const f of files) {
    let owner = buckets[0]
    // 取最长前缀，避免 package-a 吞掉 package-ab 的文件
    for (const b of buckets) {
      if (!b.root) continue
      if (f.rel === b.root || f.rel.startsWith(`${b.root}/`)) {
        if (!owner.root || b.root.length > owner.root.length) owner = b
      }
    }
    owner.bytes += f.size
    owner.files += 1
  }
  return buckets
}

// ---------------------------------------------------------------- 资源审计

export function assetScan(root, files, config = {}) {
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

  // 引用对账：在源码里找出现过的资源文件名，再按动态前缀保守保留。
  // 前缀提取规则见 lib/asset-refs.js：模板占位 / 字符串拼接 / 模板字符串。
  const assetNames = new Set(assets.map((a) => path.basename(a.path)))
  // 逐份读取源码，避免把所有文件同时留在内存里
  function* sourceTexts() {
    for (const f of sources) {
      const text = readText(f.path)
      if (text !== null) yield text
    }
  }
  const { referenced, dynamicPrefixes } = collectReferences({ assetBasenames: assetNames, sourceTexts: sourceTexts() })
  const unused = assets.filter((a) => !isAssetReferenced(path.basename(a.path), referenced, dynamicPrefixes))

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

  return {
    text: lines.join('\n'),
    data: {
      count: assets.length,
      total,
      overBudget,
      unused: unused.length,
      unusedBytes: unused.reduce((s, a) => s + a.size, 0),
    },
  }
}

// ---------------------------------------------------------------- 提审前总检查

export function releaseCheck(root, files, config = {}) {
  const privacy = privacyScan(root, files, config)
  const assets = assetScan(root, files, config)
  const app = readAppJson(root)
  const limitMB = config.packageLimitMB ?? 2

  const problems = []
  const lines = []

  // app.json 基础项
  if (!app.data) {
    problems.push({ code: 'app-json-missing', severity: 'error', message: `app.json ${app.error ? '解析失败：' + app.error : '不存在'}` })
  } else {
    const pages = app.data.pages ?? []
    if (pages.length === 0) problems.push({ code: 'pages-empty', severity: 'error', message: 'app.json 没有 pages' })

    const missingPages = []
    for (const p of pages.slice(0, 200)) {
      const candidates = [`${p}.wxml`, `${p}.js`, path.join('miniprogram', `${p}.wxml`), path.join('src', `${p}.wxml`)]
      if (!candidates.some((c) => fs.existsSync(path.join(root, c)))) missingPages.push(p)
    }
    if (missingPages.length) {
      problems.push({ code: 'pages-missing', severity: 'error', message: `${missingPages.length} 个页面在磁盘上找不到：${missingPages.slice(0, 5).join(', ')}` })
    }

    const tab = app.data.tabBar?.list ?? []
    const missingIcons = []
    for (const item of tab) {
      for (const key of ['iconPath', 'selectedIconPath']) {
        const p = item[key]
        if (!p) continue
        if (!fs.existsSync(path.join(root, p))) missingIcons.push(`${p}（${key}）`)
      }
    }
    if (missingIcons.length) {
      problems.push({ code: 'tabbar-icon-missing', severity: 'error', message: `tabBar 图标缺失：${missingIcons.slice(0, 5).join(', ')}` })
    }

    if (tab.length > 5) problems.push({ code: 'tabbar-too-many', severity: 'error', message: `tabBar 有 ${tab.length} 项，微信上限是 5` })
  }

  if (privacy.data.privacyOn === undefined) {
    problems.push({ code: 'privacy-switch-unset', severity: 'error', message: 'app.json 未设置 __usePrivacyCheck__' })
  } else if (privacy.data.privacyOn === false && privacy.data.hits > 0) {
    problems.push({
      code: 'privacy-switch-off',
      severity: 'error',
      message: 'app.json 把 __usePrivacyCheck__ 显式设成 false，但代码里调了隐私接口：授权流程会被跳过',
    })
  }
  // 开关显式关掉时只报「开关」这一条，不重复报授权链路缺失（同一个根因）
  if (privacy.data.hits > 0 && privacy.data.privacyOn !== false && privacy.data.authProbes.length === 0) {
    problems.push({
      code: 'privacy-auth-missing',
      severity: 'error',
      message: '调用了隐私接口，但没有任何授权入口（onNeedPrivacyAuthorization / requirePrivacyAuthorize）',
    })
  }
  if (privacy.data.missingGeo.length) {
    problems.push({ code: 'required-private-infos', severity: 'error', message: `requiredPrivateInfos 可能缺 ${privacy.data.missingGeo.join(', ')}` })
  }
  if (privacy.data.locationUsed && !privacy.data.hasLocationDesc) {
    problems.push({
      code: 'location-permission-desc',
      severity: 'warn',
      message: '用了位置接口，但 app.json 没有 permission["scope.userLocation"].desc 授权文案',
    })
  }
  if (privacy.data.needsCheck > 0) {
    problems.push({ code: 'silent-failure', severity: 'warn', message: `${privacy.data.needsCheck} 处静默失败没有错误反馈` })
  }

  // 体积：有分包声明就按归属逐个对照上限，否则沿用资源总和口径
  const packages = packageSizes(files, app.data)
  const over = []
  if (packages) {
    for (const b of packages) {
      if (b.bytes > limitMB * 1048576) over.push(`${b.name} ${fmtKB(b.bytes)} 超出 ${limitMB} MB`)
    }
  } else if (assets.data.overBudget) {
    over.push(`资源 ${fmtKB(assets.data.total)} 超出 ${limitMB} MB 预算`)
  }
  for (const message of over) problems.push({ code: 'package-over-budget', severity: 'error', message })

  const errors = problems.filter((p) => p.severity === 'error').length
  const warns = problems.length - errors

  lines.push(`miniapp_release_check ${root}`)
  lines.push(`${files.length} files · ${problems.length === 0 ? 'verdict: READY' : 'verdict: NEEDS-WORK'}`)
  lines.push('')
  lines.push('## 自动检查')
  if (problems.length === 0) lines.push('  全部通过 ✅')
  else {
    for (const p of problems) lines.push(`  ${p.severity === 'error' ? '✗' : '⚠'} ${p.message}`)
    lines.push('')
    lines.push(`  ✗ 必须处理 ${errors} 项 · ⚠ 待核对 ${warns} 项`)
  }
  lines.push('')
  lines.push('## 隐私')
  lines.push(`  ${privacy.data.hits} 类接口命中 · ${privacy.data.silent} 处静默失败 · 声明 ${privacy.data.declared.length} 项`)
  lines.push('')
  lines.push('## 资源')
  lines.push(`  ${assets.data.count} 个 · ${fmtKB(assets.data.total)} · 未见引用 ${assets.data.unused} 个（${fmtKB(assets.data.unusedBytes)}）`)
  if (packages) {
    lines.push('')
    lines.push(`## 包体积（按 app.json 分包归属，上限 ${limitMB} MB）`)
    for (const b of packages) {
      const mark = b.bytes > limitMB * 1048576 ? '⚠ 超限' : '✅'
      lines.push(`  ${b.name.padEnd(16)} ${fmtKB(b.bytes).padStart(9)}  ${String(b.files).padStart(4)} 个文件  ${mark}`)
    }
  }
  lines.push('')
  lines.push('## 工具查不到的部分')
  lines.push('  · 后台「用户隐私保护指引」是否与服务内容一致')
  lines.push('  · 「接口设置」里对应接口是否已开通')
  lines.push('  · 真机授权弹窗的实际表现')
  lines.push('  · 类目、资质、版本号与提审备注')
  lines.push('')
  lines.push('前一节是自动检查，后一节必须人工过。上面两项详细报告用 miniapp_privacy_scan / miniapp_asset_audit 单独看。')

  return {
    text: lines.join('\n'),
    data: {
      problems,
      errors,
      warns,
      verdict: problems.length === 0 ? 'READY' : 'NEEDS-WORK',
      packages,
    },
  }
}

// ---------------------------------------------------------------- 路径处理

export function resolveMiniRoot(raw) {
  const text = String(raw ?? '').trim()
  if (!text) return { error: 'ERROR: path is required.' }
  let p = text
  if (p.startsWith('~')) p = path.join(process.env.USERPROFILE ?? process.env.HOME ?? '', p.slice(1))
  p = path.resolve(p)
  try {
    if (!fs.statSync(p).isDirectory()) return { error: `ERROR: not a directory: ${p}` }
  } catch {
    return { error: `ERROR: path does not exist: ${p}` }
  }
  return { root: p }
}
