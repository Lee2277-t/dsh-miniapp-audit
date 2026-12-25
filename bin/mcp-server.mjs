#!/usr/bin/env node
// Universal zero-dependency stdio MCP server for miniapp-audit (dsh-miniapp-audit).
// Works with Antigravity, Claude Code, Codex, Cursor, OpenCode, Windsurf, Cline, DSH, etc.

import { createAssetTool, createPrivacyTool, createReleaseTool } from '../lib/tools.js'

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05']
const SERVER_INFO = { name: 'miniapp-audit', version: '1.2.0' }
const MAX_FRAME_BYTES = 8 * 1024 * 1024

const TOOLS = [createPrivacyTool({}), createAssetTool({}), createReleaseTool({})]
const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t]))

const TOOL_LIST = TOOLS.map((t) => {
  const properties = {}
  const required = []
  for (const [k, v] of Object.entries(t.parameters)) {
    properties[k] = { type: v.type, description: v.description }
    if (v.required) required.push(k)
  }
  return { name: t.name, description: t.description, inputSchema: { type: 'object', properties, required } }
})

async function handle(msg) {
  if (!msg || typeof msg !== 'object') return null
  const { id, method, params } = msg
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return null
  if (method === 'initialize') {
    const pv = PROTOCOL_VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : PROTOCOL_VERSIONS[0]
    return { jsonrpc: '2.0', id, result: { protocolVersion: pv, capabilities: { tools: {} }, serverInfo: SERVER_INFO } }
  }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} }
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: TOOL_LIST } }
  if (method === 'tools/call') {
    const tool = TOOL_MAP.get(params?.name)
    if (!tool) return { jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${String(params?.name ?? '')}` } }
    try {
      const value = await tool.execute(params?.arguments ?? {})
      return { jsonrpc: '2.0', id, result: { content: tool.output.render(params?.arguments ?? {}, value), isError: false } }
    } catch (err) {
      return { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: String(err?.message ?? err) }], isError: true } }
    }
  }
  if (id === undefined) return null
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${String(method ?? '')}` } }
}

function writeFrame(obj, mode) {
  const payload = Buffer.from(JSON.stringify(obj), 'utf8')
  if (mode === 'content-length') {
    process.stdout.write(`Content-Length: ${payload.length}\r\n\r\n`)
    process.stdout.write(payload)
  } else {
    process.stdout.write(payload)
    process.stdout.write('\n')
  }
}

let buf = Buffer.alloc(0)
let mode = null
let queue = Promise.resolve()
const enqueue = (raw, m) => {
  queue = queue.then(async () => {
    let msg
    try { msg = JSON.parse(raw) } catch { writeFrame({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, m); return }
    const resp = await handle(msg)
    if (resp) writeFrame(resp, m)
  }).catch(() => {})
}
function drain() {
  while (buf.length > 0) {
    if (buf.length > MAX_FRAME_BYTES) { buf = Buffer.alloc(0); return }
    if (/^Content-Length:/i.test(buf.subarray(0, Math.min(32, buf.length)).toString('ascii'))) {
      const sep = buf.indexOf('\r\n\r\n')
      const lf = sep < 0 ? buf.indexOf('\n\n') : -1
      const end = sep >= 0 ? sep : lf
      const dl = sep >= 0 ? 4 : 2
      if (end < 0) return
      const m = /Content-Length:\s*(\d+)/i.exec(buf.subarray(0, end).toString('ascii'))
      if (!m) { buf = buf.subarray(end + dl); continue }
      const len = Number(m[1])
      if (buf.length < end + dl + len) return
      const body = buf.subarray(end + dl, end + dl + len).toString('utf8')
      buf = buf.subarray(end + dl + len)
      mode = 'content-length'
      enqueue(body, mode)
      continue
    }
    const nl = buf.indexOf('\n')
    if (nl < 0) return
    const line = buf.subarray(0, nl).toString('utf8').trim()
    buf = buf.subarray(nl + 1)
    if (!line) continue
    mode = mode ?? 'ndjson'
    enqueue(line, mode)
  }
}
process.stdin.on('data', (c) => { buf = Buffer.concat([buf, c]); drain() })
process.stdin.on('end', () => { const rest = buf.toString('utf8').trim(); if (rest && !/^Content-Length:/i.test(rest)) enqueue(rest, mode ?? 'ndjson') })
