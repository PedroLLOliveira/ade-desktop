// The same DOM and IPC assertions run on WebKitGTK, WebView2 and WKWebView.
// This file is loaded by the test runners only. Use an isolated Órbita profile.
async function nativeJourney(reopen, mac) {
  const $ = (selector) => document.querySelector(selector)
  const call = (action, payload = {}) => window.__TAURI_INTERNALS__.invoke('dispatch', { action, payload })
  const check = (ok, step) => {
    if (!ok) throw new Error(step)
  }
  async function wait(step, probe) {
    const end = performance.now() + 30000
    do {
      const value = await probe()
      if (value) return value
      await new Promise((resolve) => setTimeout(resolve, 70))
    } while (performance.now() < end)
    throw new Error('Tempo esgotado em ' + step)
  }
  async function click(selector) {
    const target = await wait(selector, () => $(selector + ':not(:disabled)'))
    target.click()
  }
  async function button(label) {
    const target = await wait(label, () =>
      [...document.querySelectorAll('button:not(:disabled)')].find(
        (b) => b.offsetWidth && b.textContent.trim() === label,
      ),
    )
    target.click()
  }
  const has = (selector, text) => $(selector)?.innerText.includes(text)
  await wait('janela', () => $('nav [title="Execuções"]'))
  const { active: workspace, version } = await call('bootstrap')
  const profile = await call('workspace', { workspace })
  check(profile.workspace.name === 'Órbita', 'projeto de teste')
  const read = async (path) => (await call('read', { workspace, path, missingOk: true }))?.content
  const file = 'src/orbita.mjs'
  const target = 'tests/limites.test.mjs'
  const accent = '/* Órbita · Ação e composição */ '
  const result = { version, scale: devicePixelRatio, width: innerWidth, height: innerHeight }
  if (navigator.userAgent.includes('Edg/')) {
    result.webview2 = navigator.userAgent.match(/Edg\/([0-9.]+)/)?.[1]
    const status = await wait('zoom', () => $('button[title="Restaurar zoom da interface"] [role=status]'))
    result.zoom = status.textContent
  }
  if (reopen) {
    await click('nav [title="Execuções"]')
    await click('.session-results .session-item > .run-row')
    await wait('histórico', () => has('.conversation', 'Criei testes para altitude negativa e zero'))
    const runs = await call('runs', { workspace })
    check(runs.length === 1 && runs[0].status === 'completed', 'tentativa repetida ou incompleta')
    check((await call('checks', { id: runs[0].id })).check?.code === 0, 'verificação salva')
    check(
      (await read(file)).startsWith(accent) && (await read(target)).includes('RangeError'),
      'persistência',
    )
    return { ...result, history: true }
  }

  check(!profile.workspace.trusted && !(await read(target)), 'perfil limpo')
  await wait('código', () => has('.cm-content', 'periodoOrbital'))
  const editor = $('.cm-content')
  editor.focus()
  const line = $('.cm-line')
  window.getSelection().collapse(line.firstChild, 0)
  const modifier = mac ? { metaKey: true } : { ctrlKey: true }
  editor.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
  editor.dispatchEvent(
    new KeyboardEvent('keydown', {
      ...modifier,
      key: 'k',
      isComposing: true,
      bubbles: true,
      cancelable: true,
    }),
  )
  check(!$('.palette'), 'atalho acionado durante a composição')
  check(document.execCommand('insertText', false, accent), 'entrada no editor')
  editor.dispatchEvent(new CompositionEvent('compositionend', { data: accent, bubbles: true }))
  await wait('arquivo modificado', () => $('.tab-x.dirty'))
  editor.dispatchEvent(
    new KeyboardEvent('keydown', { ...modifier, key: 's', code: 'KeyS', bubbles: true, cancelable: true }),
  )
  await wait('salvar', () => !$('.tab-x.dirty'))
  check((await read(file)).startsWith(accent + 'const raioTerra'), 'conteúdo após salvar')
  await button('Preparar tarefa local')
  await wait('tarefa', () =>
    $('.assistant textarea[aria-label="Tarefa"]')?.value.includes('altitude negativa'),
  )
  await button('Ver contexto')
  await wait('prévia', () => has('.context-preview', 'docs/contrato.md'))
  await button('Revisar confiança do projeto')
  await button('Autorizar projeto')
  // Authorizing the project recomputes the preview asynchronously.
  await wait(
    'prévia autorizada',
    () =>
      has('dialog[open] .context-preview', 'docs/contrato.md') &&
      $('dialog[open] footer button.primary:enabled'),
  )
  await button('Executar tarefa')
  await wait('fechar prévia', () => !$('dialog[open] .context-preview'))
  const approval = await wait('aprovação', () => {
    const card = $('.approval[data-kind="approval"]')
    return card?.querySelector('.approval-code')?.textContent.trim() === 'node --test' && card
  }).catch(async (error) => {
    const [attempt] = await call('runs', { workspace })
    const detail = $('.composer-error, [role="alert"]')?.innerText.slice(0, 250)
    throw new Error([error.message, attempt?.status || 'sem execução', detail].filter(Boolean).join(' · '))
  })
  const permit = [...approval.querySelectorAll('button:enabled')].find(
    (b) => b.offsetWidth && b.textContent.trim() === 'Permitir uma vez',
  )
  check(permit, 'ação de aprovação visível')
  permit.click()
  const run = await wait('tarefa isolada', async () => {
    const [attempt] = await call('runs', { workspace })
    check(!['failed', 'blocked', 'cancelled'].includes(attempt?.status), 'falha na tarefa local')
    return attempt?.status === 'completed' && attempt
  })
  check(run.mode === 'isolated' && run.runtime === 'roteiro' && !(await read(target)), 'isolamento')
  for (const title of ['Acompanhar o agente', 'Pedir ajuste', 'Revisar alterações']) {
    await button('Avançar no roteiro')
    await wait(title, () => has('.orbita-guide [role=status]', title))
  }
  await button('Abrir proposta')
  await wait('diff da proposta', () => has('.diff-scroll', 'altitude negativa'))
  await wait('testes isolados', () => has('.checks summary.positive', 'node --test'))
  await click('.diff-tools .primary')
  await button('Aprovar e gravar')
  await wait('arquivo aprovado', async () => (await read(target))?.includes('RangeError'))
  const status = await call('git', { workspace, op: 'status' })
  check(status.git && [file, target].every((path) => status.files.some((f) => f.path === path)), 'Git')
  for (const title of ['Comentar uma linha', 'Aprovar a implementação', 'Executar os testes']) {
    await button('Avançar no roteiro')
    await wait(title, () => has('.orbita-guide [role=status]', title))
  }
  await button('Abrir terminal do Órbita')
  // A long prompt can wrap a command onto a second row. xterm also
  // represents spaces with non-breaking spaces in some renderers.
  const terminal = () => $('.xterm-rows')?.textContent.replace(/\u00a0/g, ' ') || ''
  const textarea = await wait('prompt e foco do terminal', () => {
    const input = $('.xterm-helper-textarea')
    return input && document.activeElement === input && terminal().trim() && input
  })
  const data = new DataTransfer()
  data.setData('text/plain', 'node --test')
  textarea.dispatchEvent(
    new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
  )
  await wait('entrada do terminal', () => terminal().includes('node --test'))
  textarea.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      bubbles: true,
      cancelable: true,
    }),
  )
  await wait('testes no projeto', () => /\bpass\s+4(?!\d)/.test(terminal()))
  return { ...result, save: mac ? 'Cmd+S' : 'Ctrl+S', tests: 4, isolated: true, git: true }
}
