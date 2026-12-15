import { spawn } from 'node:child_process'

let input = ''
process.stdin.setEncoding('utf8')
for await (const part of process.stdin) input += part
const { url, selector, screenshot, consoleErrors } = JSON.parse(input)
const destination = new URL(url)
const chrome = spawn(
  process.argv[1],
  [
    '--headless',
    '--remote-debugging-pipe',
    '--disable-dev-shm-usage',
    '--disable-background-networking',
    '--disable-extensions',
    '--no-first-run',
    '--no-default-browser-check',
    '--no-proxy-server',
    '--user-data-dir=' + process.argv[2],
    'about:blank',
  ],
  { stdio: ['ignore', 'ignore', 'inherit', 'pipe', 'pipe'] },
)

let id = 0
let buffer = ''
const pending = new Map()
const logs = []
let loaded
let status
let sessionId
let mainFrame
const failPending = (error) => {
  for (const { reject } of pending.values()) reject(error)
  pending.clear()
}
chrome.once('error', failPending)
chrome.once('exit', () => failPending(Error('Chromium foi encerrado')))
chrome.stdio[3].on('error', failPending)
chrome.stdio[4].setEncoding('utf8')
function send(method, params = {}, session) {
  return new Promise((resolve, reject) => {
    const next = ++id
    pending.set(next, { resolve, reject })
    chrome.stdio[3].write(JSON.stringify({ id: next, method, params, sessionId: session }) + '\0')
  })
}
function addLog(raw) {
  if (logs.length < 30) logs.push(String(raw).slice(0, 500))
}
chrome.stdio[4].on('data', (chunk) => {
  buffer += chunk
  for (let end = buffer.indexOf('\0'); end >= 0; end = buffer.indexOf('\0')) {
    const reply = JSON.parse(buffer.slice(0, end))
    buffer = buffer.slice(end + 1)
    const done = pending.get(reply.id)
    if (done) {
      pending.delete(reply.id)
      if (reply.error) done.reject(Error(reply.error.message))
      else done.resolve(reply.result)
      continue
    }
    const { method, params } = reply
    if (reply.sessionId !== sessionId) continue
    if (method === 'Fetch.requestPaused') {
      const allowed = new URL(params.request.url).origin === destination.origin
      void send(
        allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest',
        { requestId: params.requestId, ...(allowed ? {} : { errorReason: 'BlockedByClient' }) },
        sessionId,
      ).catch(failPending)
    } else if (method === 'Page.loadEventFired') {
      loaded?.()
    } else if (
      method === 'Network.responseReceived' &&
      params.type === 'Document' &&
      params.frameId === mainFrame
    ) {
      status = params.response.status
    } else if (
      consoleErrors &&
      method === 'Runtime.consoleAPICalled' &&
      ['error', 'warning'].includes(params.type)
    ) {
      addLog(params.args.map((arg) => arg.value ?? arg.description ?? arg.type).join(' '))
    } else if (consoleErrors && method === 'Runtime.exceptionThrown') {
      addLog(params.exceptionDetails.exception?.description || params.exceptionDetails.text)
    }
  }
})
try {
  const { product } = await send('Browser.getVersion')
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
  ;({ sessionId } = await send('Target.attachToTarget', { targetId, flatten: true }))
  const command = (method, params) => send(method, params, sessionId)
  await command('Page.enable')
  await command('Network.enable')
  const { frameTree } = await command('Page.getFrameTree')
  mainFrame = frameTree.frame.id
  await command('Network.setExtraHTTPHeaders', { headers: { 'X-ADE-Capture': '1' } })
  await command('Fetch.enable')
  if (consoleErrors) await command('Runtime.enable')
  await command('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 720,
    deviceScaleFactor: 1,
    mobile: false,
  })
  const ready = new Promise((resolve) => {
    loaded = resolve
  })
  const opened = await command('Page.navigate', { url })
  if (opened.errorText) throw Error(opened.errorText)
  await ready
  const actual = await command('Page.getFrameTree')
  const page = new URL(actual.frameTree.frame.url)
  if (page.origin !== destination.origin || !status)
    throw Error('O preview mudou de origem ou não respondeu')

  let element = null
  if (selector) {
    const { root } = await command('DOM.getDocument', { depth: 0 })
    const { nodeId } = await command('DOM.querySelector', { nodeId: root.nodeId, selector })
    if (!nodeId) throw Error('Nenhum elemento corresponde ao seletor')
    const { outerHTML } = await command('DOM.getOuterHTML', { nodeId })
    element = outerHTML.slice(0, 6000)
  }
  const image = screenshot ? (await command('Page.captureScreenshot', { format: 'png' })).data : null
  console.log(JSON.stringify({ url: page.href, status, browser: product, image, element, logs }))
} finally {
  chrome.kill()
}
