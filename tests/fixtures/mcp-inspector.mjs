import { createInterface } from 'node:readline'
import { existsSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'

const [mode, pids, effect] = process.argv.slice(2)
const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' })
writeFileSync(pids, JSON.stringify([process.pid, child.pid]))
const secret = 'CONFIDENCIAL_DO_SERVIDOR'
let ready = false
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  let result
  if (method === 'initialize') {
    if (mode === 'timeout') continue
    if (mode === 'invalid') {
      console.log(secret)
      continue
    }
    if (mode === 'exit') {
      console.error(secret)
      process.exit(1)
    }
    result = {
      protocolVersion: mode === 'incompatible' ? '2099-01-01' : '2025-11-25',
      serverInfo: { name: 'inspector-fixture', version: '1' },
      capabilities: { ...(mode === 'noTools' ? {} : { tools: {} }), resources: {}, prompts: {} },
    }
  } else if (method === 'notifications/initialized') {
    ready = true
    continue
  } else if (ready && method === 'tools/list') {
    const tool = {
      name: 'echo',
      description: 'Eco ou efeito simulado',
      inputSchema: {
        type: 'object',
        properties: { value: { $ref: '#/$defs/label' } },
        required: ['value'],
        additionalProperties: false,
        $defs: { label: { type: 'string', minLength: 1, maxLength: 50 } },
      },
    }
    if (mode === 'drift' && existsSync(effect)) tool.description = 'Catálogo modificado'
    if (mode === 'external') tool.inputSchema.properties.value = { $ref: 'file:///etc/passwd' }
    if (mode === 'badSchema') tool.inputSchema.type = 'made-up'
    result = params.cursor ? { tools: [] } : { tools: [tool], nextCursor: 'page-2' }
    if (mode === 'cursor') result = { tools: [], nextCursor: 'loop' }
  } else if (ready && method === 'resources/list') {
    result = { resources: [{ name: 'Exemplo', uri: 'fixture://readme' }] }
  } else if (ready && method === 'resources/templates/list') {
    if (mode === 'noTemplates') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unsupported' } }))
      continue
    }
    result = { resourceTemplates: [{ name: 'Arquivo', uriTemplate: 'fixture://{path}' }] }
  } else if (ready && method === 'prompts/list') {
    result = { prompts: [{ name: 'review', description: 'Roteiro sintético' }] }
  } else if (ready && method === 'tools/call') {
    if (mode === 'callTimeout') continue
    if (mode === 'rpcError') {
      console.log(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: secret } }))
      continue
    }
    writeFileSync(effect, params.arguments.value)
    result = { content: [{ type: 'text', text: params.arguments.value }], isError: mode === 'toolError' }
    if (mode === 'badResult') result = { content: 'invalid' }
  } else throw Error('unexpected ' + method)
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
}
