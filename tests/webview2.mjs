// Drive only the installed process with a disposable WebView2 profile on a Windows test runner.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const [, , folder, phase] = process.argv
const { ADE_APP, ADE_HOME } = process.env
assert(process.platform === 'win32' && ADE_APP && ADE_HOME && ['edit', 'resume'].includes(phase))
await readFile(join(ADE_HOME, '.native-test'))
const script = await readFile(new URL('./native-journey.js', import.meta.url), 'utf8')
const local = '127.0.0.1'
let port = 0

const app = spawn(ADE_APP, [], {
  stdio: ['ignore', 'ignore', 'inherit'],
  env: {
    ...process.env,
    WEBVIEW2_USER_DATA_FOLDER: folder,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=0',
  },
})
const closed = once(app, 'exit')

async function page() {
  const deadline = Date.now() + 25000
  const diagnostics = new Set()
  while (Date.now() < deadline) {
    assert.equal(app.exitCode, null, 'A janela encerrou antes de abrir o WebView2')
    if (!port) {
      for (const parent of [folder, join(folder, 'EBWebView')]) {
        const descriptor = await readFile(join(parent, 'DevToolsActivePort'), 'utf8').catch(() => '')
        if (!descriptor) continue
        port = Number(descriptor.split('\n')[0])
        assert(Number.isInteger(port) && port > 0 && port < 65536)
        break
      }
      if (!port) {
        await delay(150)
        continue
      }
    }
    const targets = await fetch('http://' + local + ':' + port + '/json/list', {
      signal: AbortSignal.timeout(2000),
      redirect: 'error',
    })
      .then((r) => {
        diagnostics.add('HTTP ' + r.status)
        return r.json()
      })
      .catch((error) => {
        diagnostics.add(error.cause?.code ?? error.name)
        return []
      })
    const target = targets.find((t) => {
      const url = URL.parse(t.url)
      const host = url?.hostname
      diagnostics.add(
        [t.type, url?.protocol, host === 'tauri.localhost' ? host : 'outro', !!t.webSocketDebuggerUrl].join(
          '/',
        ),
      )
      return (
        host === 'tauri.localhost' &&
        ['http:', 'https:'].includes(url.protocol) &&
        !url.port &&
        ['/', '/index.html'].includes(url.pathname)
      )
    })
    if (target?.webSocketDebuggerUrl) {
      const url = new URL(target.webSocketDebuggerUrl)
      assert.equal(url.protocol, 'ws:')
      assert.equal(url.hostname, local)
      assert.equal(Number(url.port), port)
      const ws = new WebSocket(url)
      await once(ws, 'open', { signal: AbortSignal.timeout(5000) })
      return ws
    }
    await delay(150)
  }
  const status = spawnSync(
    'powershell.exe',
    [
      '-NonInteractive',
      '-NoProfile',
      '-Command',
      `
    $app = Get-Process -Id ${app.pid}
    Write-Output ('App has window ' + ($app.MainWindowHandle -ne 0))
    Get-CimInstance -ClassName Win32_Process -Filter "Name='msedgewebview2.exe' AND ParentProcessId=${app.pid}" | ForEach-Object {
      Write-Output ('Runtime ' + (Get-Item -LiteralPath $_.ExecutablePath).VersionInfo.FileVersion)
      Write-Output ('Port configured ' + $_.CommandLine.Contains('--remote-debugging-port'))
      Write-Output ('Uses test dir ' + $_.CommandLine.Contains($env:ADE_EXTRA_PROFILE))
      Write-Output ('Developer tools enabled by process arguments ' + $_.CommandLine.Contains('--enable-automation'))
      Write-Output ('Loopback connected ' + ((Get-NetTCPConnection -State Listen -OwningProcess $_.ProcessId -ErrorAction SilentlyContinue | Where-Object LocalPort -eq ${port}).Count -gt 0))
    }
  `,
    ],
    { encoding: 'utf8', env: { ...process.env, ADE_EXTRA_PROFILE: folder }, timeout: 15000 },
  )
  console.error({
    diagnostics: [...diagnostics],
    profileFiles: (await readdir(folder)).length,
    status: status.stdout,
  })
  throw new Error('A janela local da ADE não apareceu no WebView2')
}

let socket
let id = 0
async function rpc(method, params = {}) {
  const message = { id: ++id, method, params }
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Tempo esgotado em ' + method)), 135000)
    socket.onmessage = ({ data }) => {
      const reply = JSON.parse(data)
      if (reply.id !== message.id) return
      clearTimeout(timeout)
      if (reply.error) reject(new Error(reply.error.message))
      else resolve(reply.result)
    }
    socket.send(JSON.stringify(message))
  })
}

try {
  socket = await page()
  const { product } = await rpc('Browser.getVersion')
  const resume = phase === 'resume'
  const metrics = resume
    ? { width: 1024, height: 680, deviceScaleFactor: 1.5 }
    : { width: 1280, height: 800, deviceScaleFactor: 1 }
  await rpc('Emulation.setDeviceMetricsOverride', { ...metrics, mobile: false })
  const { result, exceptionDetails } = await rpc('Runtime.evaluate', {
    expression: script + '\nnativeJourney(' + resume + ', false)',
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  })
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text)
  assert.equal(result.value.scale, metrics.deviceScaleFactor)
  assert.equal(result.value.width, metrics.width)
  await rpc('Runtime.evaluate', {
    expression: 'setTimeout(() => document.querySelector(\'button[title="Fechar janela"]\').click(), 100)',
  })
  const signal = AbortSignal.timeout(15000)
  const [code] = await Promise.race([
    closed,
    new Promise((_, reject) => {
      signal.onabort = () => reject(new Error('A janela continuou aberta'))
    }),
  ])
  assert.equal(code, 0)
  console.log(JSON.stringify({ value: { ...result.value, product } }))
} finally {
  socket?.close()
  if (app.exitCode === null && app.pid) {
    spawnSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' })
  }
}
