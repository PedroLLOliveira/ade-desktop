import { spawn } from 'node:child_process'

const send = (payload) => process.stdout.write(JSON.stringify({ version: 1, ...payload }) + '\n')

function describe(kind, manifest) {
  if (process.argv[2] !== '--ade-describe') return false
  send({ ...manifest, kind })
  return true
}

export async function provider(manifest, complete) {
  if (describe('provider', manifest)) return
  try {
    let raw = ''
    process.stdin.setEncoding('utf8')
    for await (const chunk of process.stdin) {
      raw += chunk
      if (raw.length > 8 * 1024 * 1024) throw Error('Pedido grande demais')
    }
    const request = JSON.parse(raw)
    if (request.version !== 1 || request.method !== 'complete' || typeof request.prompt !== 'string')
      throw Error('Protocolo incompatível')
    const answer = await complete(request, (text) => send({ type: 'delta', text }))
    send({ ...answer, type: 'result' })
  } catch (e) {
    send({ type: 'error', message: e.message })
    process.exitCode = 1
  }
}

export async function environment(manifest, resolve) {
  if (describe('environment', manifest)) return
  if (process.argv[2] !== 'exec') throw Error('Método de ambiente inválido')
  const request = JSON.parse(process.argv[3])
  if (request.version !== 1 || !Array.isArray(request.argv) || !request.argv[0])
    throw Error('Protocolo incompatível')
  const { argv, cwd, env } = await resolve(request)
  const child = spawn(argv[0], argv.slice(1), {
    cwd,
    env: { ...process.env, ...env },
    stdio: 'inherit',
    shell: false,
  })
  child.once('error', (error) => {
    console.error(error.message)
    process.exitCode = 1
  })
  child.once('exit', (code) => {
    process.exitCode = code ?? 1
  })
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal))
}
