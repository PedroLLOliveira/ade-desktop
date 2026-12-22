#!/usr/bin/env node
// Each invocation creates its own loopback-only model endpoint and disposable CLI home.
// The fixture never reads the target file. It only returns a nonce found in a tool result.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, basename, resolve } from 'node:path'

const kind = basename(process.argv[1]).split('.')[0]
const home = mkdtempSync(join(tmpdir(), 'ade-matrix-'))
let nativePid
const server = createServer(async (req, res) => {
  let body = ''
  for await (const chunk of req) body += chunk
  const sendJSON = (data) => {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(data))
  }
  if (req.url.includes('count_tokens')) return sendJSON({ input_tokens: 10 })
  if (!body || !req.url.match(/(messages|completions)/)) return sendJSON({ data: [] })
  const q = JSON.parse(body)
  const messages = JSON.stringify(q.messages || [])
  if (messages.includes('ADE-FIXTURE-CANCEL-LOCAL')) {
    // Leave this request open until ADE interrupts the whole process group.
    const pending = join(dirname(process.argv[1]), kind + '.pending')
    writeFileSync(pending + '.tmp', JSON.stringify([process.pid, nativePid]))
    renameSync(pending + '.tmp', pending)
    return
  }
  const nonce = messages.match(/ADE-NONCE-[a-f0-9]{16}/)?.[0]
  const profiled = messages.includes('PERFIL-MATRIZ')
  const goal = messages.includes('contrato.txt')
  const useTool = goal && !nonce && q.tools?.length
  const result = goal
    ? (nonce || 'FALHA-LEITURA') + (profiled ? ' COM-PERFIL' : ' SEM-PERFIL')
    : 'Título de teste'
  const destination = resolve('contrato.txt')
  const evt = (data, event = '') =>
    res.write((event ? 'event: ' + event + '\n' : '') + 'data: ' + JSON.stringify(data) + '\n\n')
  if (q.stream) res.setHeader('Content-Type', 'text/event-stream')
  if (kind === 'claude') {
    const content = useTool
      ? { type: 'tool_use', id: 'toolu_test', name: 'Read', input: { file_path: destination } }
      : { type: 'text', text: result }
    const msg = {
      id: 'msg_fixture',
      type: 'message',
      role: 'assistant',
      model: q.model,
      content: [content],
      stop_reason: useTool ? 'tool_use' : 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 12, output_tokens: 7 },
    }
    if (!q.stream) return sendJSON(msg)
    const emit = (type, fields) => evt({ type, ...fields }, type)
    emit('message_start', { message: { ...msg, stop_reason: null, content: [] } })
    emit('content_block_start', {
      index: 0,
      content_block: useTool ? { ...content, input: {} } : { type: 'text', text: '' },
    })
    emit('content_block_delta', {
      index: 0,
      delta: useTool
        ? { type: 'input_json_delta', partial_json: JSON.stringify(content.input) }
        : { type: 'text_delta', text: result },
    })
    emit('content_block_stop', { index: 0 })
    emit('message_delta', {
      delta: { stop_reason: msg.stop_reason, stop_sequence: null },
      usage: msg.usage,
    })
    emit('message_stop', {})
    res.end()
  } else {
    const base = { id: 'chatcmpl-fixture', object: 'chat.completion.chunk', created: 1, model: q.model }
    const call = {
      index: 0,
      id: 'call_fixture',
      type: 'function',
      function: { name: 'read', arguments: JSON.stringify({ filePath: destination }) },
    }
    const answer = { role: 'assistant', ...(useTool ? { tool_calls: [call] } : { content: result }) }
    const reason = useTool ? 'tool_calls' : 'stop'
    const usage = { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 }
    if (!q.stream)
      return sendJSON({
        ...base,
        object: 'chat.completion',
        choices: [{ index: 0, message: answer, finish_reason: reason }],
        usage,
      })
    evt({ ...base, choices: [{ index: 0, delta: answer, finish_reason: null }] })
    evt({ ...base, choices: [{ index: 0, delta: {}, finish_reason: reason }], usage })
    res.end('data: [DONE]\n\n')
  }
})
server.listen(0, '127.0.0.1', () => {
  const base = 'http://127.0.0.1:' + server.address().port
  const config = join(home, 'opencode.json')
  writeFileSync(
    config,
    JSON.stringify({
      enabled_providers: ['fixture'],
      model: 'fixture/local',
      small_model: 'fixture/local',
      provider: {
        fixture: {
          npm: '@ai-sdk/openai-compatible',
          name: 'Fixture',
          options: { baseURL: base + '/v1', apiKey: 'fixture' },
          models: { local: { name: 'Local', tool_call: true, limit: { context: 64000, output: 1024 } } },
        },
      },
    }),
  )
  mkdirSync(join(home, '.claude'), { recursive: true })
  const env = {
    HOME: home,
    PATH: process.env.PATH,
    LANG: 'C.UTF-8',
    CI: 'true',
    USER: 'ade',
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    ANTHROPIC_BASE_URL: base,
    ANTHROPIC_API_KEY: 'sk-ant-test-fixture',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_TELEMETRY: '1',
    DISABLE_AUTOUPDATER: '1',
    OPENCODE_CONFIG: config,
    OPENCODE_CONFIG_CONTENT: process.env.OPENCODE_CONFIG_CONTENT || '{}',
    OPENCODE_DISABLE_AUTOUPDATE: 'true',
    OPENCODE_DISABLE_MODELS_FETCH: 'true',
    OPENCODE_DISABLE_PROJECT_CONFIG: 'true',
    OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true',
    OPENCODE_DISABLE_LSP_DOWNLOAD: 'true',
    HTTP_PROXY: 'http://127.0.0.1:1',
    HTTPS_PROXY: 'http://127.0.0.1:1',
    NO_PROXY: '127.0.0.1,localhost',
  }
  const child = spawn(join(dirname(process.argv[1]), kind + '-native'), process.argv.slice(2), {
    env,
    stdio: 'inherit',
  })
  nativePid = child.pid
  child.on('exit', (code) => {
    server.close()
    rmSync(home, { recursive: true, force: true })
    process.exit(code ?? 1)
  })
})
