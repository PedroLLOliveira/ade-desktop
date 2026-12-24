import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  baselineTask,
  describeDraft,
  hasTaskContent,
  hasTaskDraft,
  isComposerVisible,
  visibleAuxiliary,
  restoreWorkspaceDraft,
  serializeWorkspaceDraft,
  toSavedTaskDraft,
} from './drafts'
import type { Config, Layout, Restored, Run, Workspace } from './types'

const bridgeMock = vi.hoisted(() => ({
  call: vi.fn(),
  confirmAction: vi.fn(),
  describe: (error: unknown) => (error instanceof Error ? error.message : String(error)),
  pickFolders: vi.fn(),
}))

vi.mock('./bridge', () => bridgeMock)

if (typeof globalThis.window === 'undefined') {
  ;(globalThis as unknown as { window: unknown }).window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    dispatchEvent: () => true,
  }
  ;(globalThis as unknown as { innerWidth: number }).innerWidth = 1280
}

const makeLayout = (over: Partial<Layout> = {}): Layout => ({
  side: 'files',
  showSide: true,
  sideWidth: 235,
  assistant: true,
  assistantWidth: 340,
  bottom: 'terminal',
  showBottom: false,
  bottomHeight: 218,
  tabs: [],
  active: '',
  second: '',
  split: false,
  root: 0,
  environment: 'local',
  fontSize: 14,
  wrap: false,
  explorer: [],
  selection: '',
  defaults: {},
  ...over,
})

const makeConfig = (over: Partial<Config> = {}): Config => ({
  version: 1,
  agents: [
    {
      id: 'limites',
      name: 'Limites',
      role: 'Tester',
      runtime: 'builtin',
      model: 'mock',
      provider: 'local',
      prompt: '',
      output: '',
      tools: ['read'],
      sources: [],
      delegates: [],
      timeout: 60,
      interactionTimeout: 60,
      turns: 4,
      maxTokens: 1000,
      maxCost: null,
    },
  ],
  profiles: [{ id: 'contrato', name: 'Contrato', instructions: '', sources: [], checks: [], required: [] }],
  environments: [
    {
      id: 'local',
      name: 'Local',
      kind: 'local',
      image: '',
      target: '',
      path: '',
      network: true,
      command: [],
    },
  ],
  providers: [
    {
      id: 'local',
      name: 'Local',
      url: 'http://127.0.0.1:9',
      credential: '',
      models: ['mock'],
      inputPrice: null,
      outputPrice: null,
    },
  ],
  adapters: [],
  policy: {
    concurrency: 2,
    write: true,
    commands: true,
    requireSandbox: false,
    offline: false,
    retentionDays: 30,
  },
  ...over,
})

const wsA: Workspace = {
  id: 'ws-a',
  name: 'Alpha',
  roots: ['/tmp/alpha'],
  trusted: true,
  trustEpoch: 0,
  updated: 1,
}
const wsB: Workspace = {
  id: 'ws-b',
  name: 'Beta',
  roots: ['/tmp/beta'],
  trusted: true,
  trustEpoch: 0,
  updated: 2,
}

describe('drafts pure helpers', () => {
  it('detecta alterações em texto, anexos e seleções em relação à baseline', () => {
    const layout = makeLayout({
      defaults: { agent: 'limites', runtime: 'builtin', provider: 'local', model: 'mock' },
    })
    const clean = baselineTask(wsA.id, layout)
    expect(hasTaskContent(clean)).toBe(false)
    expect(hasTaskDraft(clean, layout)).toBe(false)

    expect(hasTaskDraft({ ...clean, mode: 'isolated' }, layout)).toBe(true)
    expect(hasTaskDraft({ ...clean, sources: [{ root: 0, path: 'src/a.ts' }] }, layout)).toBe(true)
    expect(hasTaskDraft({ ...clean, prompt: '   ' }, layout)).toBe(false)
    expect(hasTaskDraft({ ...clean, prompt: 'Teste' }, layout)).toBe(true)
  })

  it('nunca serializa trechos de buffers não salvos nem directApproved', () => {
    const layout = makeLayout()
    const task = {
      ...baselineTask(wsA.id, layout),
      prompt: 'Analisar limite',
      sources: [{ root: 0, path: 'src/orbita.mjs' }],
      directApproved: true,
      excerpt: {
        path: 'src/orbita.mjs',
        text: 'SEGREDO_BUFFER_NAO_SALVO',
        start: 10,
        line: 3,
        hash: 'abc123',
      },
    }
    const saved = toSavedTaskDraft(task)
    expect(JSON.stringify(saved)).not.toContain('SEGREDO_BUFFER_NAO_SALVO')
    expect(JSON.stringify(saved)).not.toContain('directApproved')
    expect((saved as unknown as Record<string, unknown>).excerpt).toBeUndefined()

    const payload = serializeWorkspaceDraft({
      task,
      recoverableDraft: task,
      replies: { 'run-1': '   ', 'run-2': 'Ajuste pendente' },
      layout,
      taskOpen: true,
    })
    expect(payload).not.toBeNull()
    expect(JSON.stringify(payload)).not.toContain('SEGREDO_BUFFER_NAO_SALVO')
    expect(payload!.replies).toEqual({ 'run-2': 'Ajuste pendente' })
    expect(payload!.open).toBe(true)
  })

  it('restaura a intenção do rascunho sem promover o acesso ou persistir aprovação', () => {
    const layout = makeLayout()
    const task = { ...baselineTask(wsA.id, layout), intent: 'plan' as const }
    const draft = serializeWorkspaceDraft({ task, layout, replies: {}, taskOpen: true })!
    expect(draft.task?.intent).toBe('plan')
    const restore = () => restoreWorkspaceDraft(draft, wsA, makeConfig(), layout).task
    expect(restore()).toMatchObject({ intent: 'plan', mode: 'read', directApproved: false })
    draft.task!.mode = 'direct'
    expect(restore()).toMatchObject({ intent: 'plan', mode: 'read', directApproved: false })
    delete draft.task!.intent
    expect(restore()).toMatchObject({ mode: 'direct', directApproved: false })
  })

  it('sanitiza referências inválidas ou de outro projeto ao restaurar rascunho', () => {
    const layout = makeLayout()
    const config = makeConfig()
    const restored = restoreWorkspaceDraft(
      {
        version: 1,
        task: {
          prompt: 'Manter texto',
          agent: 'removido',
          profile: 'inexistente',
          runtime: 'builtin',
          provider: 'ausente',
          model: 'm1',
          mode: 'isolated',
          environment: 'desativado',
          root: 9,
          previous: 'run-0',
          resume: true,
          handoff: 'answer',
          inputs: ['run-1', ''],
          required: ['history'],
          sources: [
            { root: 0, path: 'src/ok.ts' },
            { root: 4, path: 'fora.ts' },
            { root: 0, path: '   ' },
          ],
        },
        recoverable: null,
        replies: { 'run-a': 'Resposta', 'run-b': '' },
        open: true,
        updated: 10,
      },
      wsA,
      config,
      layout,
    )
    expect(restored.task.workspace).toBe(wsA.id)
    expect(restored.task.prompt).toBe('Manter texto')
    expect(restored.task.agent).toBe('')
    expect(restored.task.profile).toBe('')
    expect(restored.task.environment).toBe('local')
    expect(restored.task.root).toBe(0)
    expect(restored.task.sources).toEqual([{ root: 0, path: 'src/ok.ts' }])
    expect(restored.task.inputs).toEqual(['run-1'])
    expect(restored.task.excerpt).toBeUndefined()
    expect(restored.task.directApproved).toBe(false)
    expect(restored.replies).toEqual({ 'run-a': 'Resposta' })
    expect(restored.taskOpen).toBe(true)
  })

  it('identifica visibilidade do compositor e monta resumo do rascunho', () => {
    const layout = makeLayout({ selection: 'run-1' })
    const run = { id: 'run-1' } as Run
    expect(
      isComposerVisible({ page: 'editor', layout, runs: [run], taskOpen: false, assistantHistory: false }),
    ).toBe(false)
    expect(
      isComposerVisible({ page: 'editor', layout, runs: [run], taskOpen: true, assistantHistory: true }),
    ).toBe(false)
    expect(
      isComposerVisible({ page: 'editor', layout, runs: [run], taskOpen: true, assistantHistory: false }),
    ).toBe(true)
    expect(
      isComposerVisible({ page: 'runs', layout, runs: [run], taskOpen: false, assistantHistory: false }),
    ).toBe(false)

    const summary = describeDraft(
      {
        ...baselineTask(wsA.id, makeLayout()),
        prompt: 'Verificar altitude negativa',
        sources: [{ root: 0, path: 'src/orbita.mjs' }],
        mode: 'isolated',
        agent: 'limites',
      },
      makeLayout(),
      makeConfig(),
    )
    expect(summary.join(' | ')).toContain('Verificar altitude negativa')
    expect(summary.join(' | ')).toContain('1 anexo (src/orbita.mjs)')
    expect(summary.join(' | ')).toContain('Agente: Limites')
    expect(summary.join(' | ')).toContain('Acesso: Cópia isolada')
  })
})

describe('store draft protection, recovery and workspace isolation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    bridgeMock.call.mockResolvedValue(null)
    bridgeMock.confirmAction.mockResolvedValue(true)
  })

  it('atualiza abas e anexos ao mudar o estado salvo, sem copiar o texto das edições', async () => {
    const { tabHeaderSelector } = await import('./store')
    const select = tabHeaderSelector()
    const tab = {
      root: 0,
      path: 'a.txt',
      id: '0:a.txt',
      hash: 'x',
      content: 'novo',
      base: 'base',
      dirty: true,
    }
    const first = select({ tabs: [tab] })
    expect(first[0]).not.toHaveProperty('content')
    expect(first[0]).not.toHaveProperty('base')
    expect(select({ tabs: [{ ...tab, content: 'outro texto' }] })).toBe(first)
    const saved = select({ tabs: [{ ...tab, dirty: false }] })
    expect(saved).not.toBe(first)
    expect(saved[0].dirty).toBe(false)
    expect(select({ tabs: [{ ...tab, remoteError: 'offline' }] })[0].remoteError).toBe('offline')
    expect(select({ tabs: [] })).toHaveLength(0)
  })

  it('publica texto, posição e cursor juntos e ignora edições recebidas após fechar a aba', async () => {
    const store = await import('./store')
    const before = store.get()
    const tab = { root: 0, path: 'a.txt', id: '0:a.txt', hash: 'x', content: 'a', base: 'a', dirty: false }
    const key = 'active:0:a.txt'
    const position = { anchor: 2, head: 2, top: 0, left: 0 }
    const cursor = { line: 1, column: 3 }
    const edit = { cursor, viewport: { key, position } }
    store.set({ tabs: [tab], workspace: undefined, editorPositions: undefined })
    const changed = vi.fn()
    const stop = store.useApp.subscribe(changed)
    try {
      store.editTab(tab.id, { content: 'ab' }, edit)
      expect(changed).toHaveBeenCalledTimes(1)
      expect(store.get().tabs[0]).toMatchObject({ content: 'ab', dirty: true })
      expect(store.get().cursor).toEqual(cursor)
      expect(store.get().editorPositions?.[key]).toEqual(position)
      store.set({ tabs: [] })
      changed.mockClear()
      store.editTab(tab.id, { content: 'abc' }, edit)
      expect(changed).not.toHaveBeenCalled()
    } finally {
      stop()
      store.set(before, true)
    }
  })

  it('salva o cursor sem invalidar o layout e separa as posições entre projetos', async () => {
    const store = await import('./store')
    const before = store.get()
    const key = 'active:0:src/orbita.mjs'
    const position = { anchor: 43, head: 54, left: 7, top: 170 }
    const restored = { ...position, anchor: 0, head: 0 }
    const layout = makeLayout()
    bridgeMock.call.mockImplementation(async (action: string) => {
      if (action === 'workspace')
        return {
          workspace: wsB,
          config: makeConfig(),
          layout: { ...layout, editorPositions: { [key]: restored } },
          flows: [],
          lab: null,
          draft: null,
        } satisfies Restored
      if (action === 'runs') return []
      if (action === 'git') return { git: false, files: [] }
      if (action === 'bootstrap') return { active: wsB.id, recent: [wsB, wsA] }
      return null
    })
    try {
      store.set({
        workspace: wsA,
        loading: false,
        config: makeConfig(),
        layout,
        editorPositions: undefined,
      })
      store.recordEditorPosition(key, position)
      expect(store.get().layout).toBe(layout)
      const positions = store.get().editorPositions
      store.recordEditorPosition(key, { ...position })
      expect(store.get().editorPositions).toBe(positions)
      await store.activate(wsB.id)
      expect(bridgeMock.call).toHaveBeenCalledWith(
        'saveState',
        expect.objectContaining({
          workspace: wsA.id,
          key: 'layout',
          data: expect.objectContaining({ editorPositions: { [key]: position } }),
        }),
      )
      expect(store.get().editorPositions).toEqual({ [key]: restored })
      await store.closeWorkspace()
      expect(store.get().editorPositions).toBeUndefined()
    } finally {
      store.set(before, true)
    }
  })

  it('protege rascunho em Ctrl+L repetido, permite cancelar, descartar e recuperar integralmente', async () => {
    const store = await import('./store')
    const cfg = makeConfig()
    store.set({
      loading: false,
      workspace: wsA,
      config: cfg,
      layout: makeLayout(),
      page: 'editor',
      runs: [],
      replies: {},
      task: baselineTask(wsA.id, makeLayout()),
      recoverableDraft: undefined,
      draftPrompt: undefined,
      taskError: undefined,
      taskOpen: true,
      assistantHistory: false,
    })

    store.setTask({
      prompt: 'Implementar limite seguro',
      agent: 'limites',
      profile: 'contrato',
      mode: 'isolated',
      sources: [{ root: 0, path: 'src/orbita.mjs' }],
    })

    // 1o Ctrl+L com compositor visível -> abre confirmação sem apagar rascunho
    store.newTask()
    const firstPrompt = store.get().draftPrompt
    expect(firstPrompt).toBeDefined()
    expect(store.get().task.prompt).toBe('Implementar limite seguro')

    // 2o Ctrl+L repetido -> não apaga nem substitui a confirmação aberta
    store.newTask()
    expect(store.get().draftPrompt).toBe(firstPrompt)
    expect(store.get().task.prompt).toBe('Implementar limite seguro')

    // Cancelar mantém tudo intacto
    firstPrompt!.cancel()
    expect(store.get().draftPrompt).toBeUndefined()
    expect(store.get().task.prompt).toBe('Implementar limite seguro')
    expect(store.get().task.sources).toEqual([{ root: 0, path: 'src/orbita.mjs' }])
    expect(store.get().task.mode).toBe('isolated')

    // Confirmar descarte guarda em recoverableDraft e limpa compositor
    store.newTask()
    store.get().draftPrompt!.confirm()
    expect(store.get().task.prompt).toBe('')
    expect(store.get().task.sources).toEqual([])
    expect(store.get().recoverableDraft?.prompt).toBe('Implementar limite seguro')
    expect(store.get().recoverableDraft?.agent).toBe('limites')
    expect(store.get().recoverableDraft?.mode).toBe('isolated')

    // Novo Ctrl+L no compositor vazio NÃO apaga recoverableDraft
    store.newTask()
    expect(store.get().draftPrompt).toBeUndefined()
    expect(store.get().recoverableDraft?.prompt).toBe('Implementar limite seguro')

    // Recuperar restaura integralmente
    store.recoverDraft()
    expect(store.get().task.prompt).toBe('Implementar limite seguro')
    expect(store.get().task.sources).toEqual([{ root: 0, path: 'src/orbita.mjs' }])
    expect(store.get().task.agent).toBe('limites')
    expect(store.get().task.profile).toBe('contrato')
    expect(store.get().task.mode).toBe('isolated')
    expect(store.get().recoverableDraft).toBeUndefined()
  })

  it('preserva rascunho quando startTask falha por exceção ou status blocked e isola Thread', async () => {
    const store = await import('./store')
    const cfg = makeConfig()
    store.set({
      loading: false,
      workspace: wsA,
      config: cfg,
      layout: makeLayout(),
      page: 'editor',
      runs: [],
      replies: {},
      task: baselineTask(wsA.id, makeLayout()),
      recoverableDraft: undefined,
      draftPrompt: undefined,
      taskError: undefined,
      taskOpen: true,
      assistantHistory: false,
    })

    store.setTask({
      prompt: 'Tarefa protegida contra falha',
      sources: [{ root: 0, path: 'src/orbita.mjs' }],
      mode: 'isolated',
    })

    // Falha por exceção no IPC/núcleo
    bridgeMock.call.mockResolvedValueOnce(wsA).mockRejectedValueOnce(new Error('Arquivo ausente'))
    await expect(store.startTask(store.get().task, { fromComposer: true })).rejects.toThrow(
      'Arquivo ausente',
    )
    expect(store.get().task.prompt).toBe('Tarefa protegida contra falha')
    expect(store.get().task.sources).toEqual([{ root: 0, path: 'src/orbita.mjs' }])
    expect(store.get().taskError).toBe('Arquivo ausente')

    // Falha por run blocked
    bridgeMock.call.mockResolvedValueOnce(wsA).mockResolvedValueOnce({
      id: 'run-blocked',
      session: 'run-blocked',
      workspace: wsA.id,
      root: 0,
      prompt: 'Tarefa protegida contra falha',
      agent: 'limites',
      runtime: 'claude',
      model: '',
      environment: 'local',
      profile: '',
      mode: 'isolated',
      status: 'blocked',
      created: 10,
      started: null,
      finished: 11,
      attempt: 1,
      parent: null,
      previous: null,
      nativeId: null,
      base: null,
      error: 'Capacidade offline indisponível',
      exitCode: null,
      tokens: null,
      cost: null,
      toolCalls: 0,
      pid: null,
      flow: null,
      step: null,
      summary: '',
      fingerprint: null,
      revision: 1,
    } satisfies Run)

    await store.startTask(store.get().task, { fromComposer: true })
    expect(store.get().task.prompt).toBe('Tarefa protegida contra falha')
    expect(store.get().task.sources).toEqual([{ root: 0, path: 'src/orbita.mjs' }])
    expect(store.get().taskOpen).toBe(true)
    expect(store.get().taskError).toBe('Capacidade offline indisponível')

    // Envio pela Thread NÃO limpa o rascunho do compositor
    bridgeMock.call.mockResolvedValueOnce(wsA).mockResolvedValueOnce({
      id: 'run-thread',
      session: 'run-thread',
      workspace: wsA.id,
      root: 0,
      prompt: 'Continuar conversa',
      agent: 'limites',
      runtime: 'claude',
      model: '',
      environment: 'local',
      profile: '',
      mode: 'read',
      status: 'queued',
      created: 12,
      started: null,
      finished: null,
      attempt: 2,
      parent: null,
      previous: 'run-1',
      nativeId: null,
      base: null,
      error: null,
      exitCode: null,
      tokens: null,
      cost: null,
      toolCalls: 0,
      pid: null,
      flow: null,
      step: null,
      summary: '',
      fingerprint: null,
      revision: 1,
    } satisfies Run)

    await store.startTask(
      { ...baselineTask(wsA.id, makeLayout()), prompt: 'Continuar conversa', previous: 'run-1' },
      { fromComposer: false },
    )
    expect(store.get().task.prompt).toBe('Tarefa protegida contra falha')
    expect(store.get().task.sources).toEqual([{ root: 0, path: 'src/orbita.mjs' }])
  })

  it('solicita confirmação ao sair com trecho não salvo e separa rascunhos entre projetos', async () => {
    const store = await import('./store')
    const cfg = makeConfig()
    store.set({
      loading: false,
      workspace: wsA,
      config: cfg,
      layout: makeLayout(),
      page: 'editor',
      runs: [],
      replies: {},
      tabs: [],
      task: {
        ...baselineTask(wsA.id, makeLayout()),
        prompt: 'Rascunho de Alpha',
        sources: [{ root: 0, path: 'src/orbita.mjs' }],
        excerpt: { path: 'src/orbita.mjs', text: 'SEGREDO', start: 0, line: 1, hash: 'h1' },
      },
      recoverableDraft: undefined,
      draftPrompt: undefined,
      taskError: undefined,
      taskOpen: true,
      assistantHistory: false,
    })

    // canLeave pergunta sobre o trecho não salvo em memória
    bridgeMock.confirmAction.mockResolvedValueOnce(false)
    expect(await store.canLeave()).toBe(false)
    expect(bridgeMock.confirmAction).toHaveBeenCalledWith(
      expect.stringContaining('trecho selecionado do editor'),
      'Descartar trecho',
    )

    bridgeMock.confirmAction.mockResolvedValueOnce(true)
    expect(await store.canLeave()).toBe(true)

    // Trocar de Alpha para Beta salva Alpha em key='draft' de ws-a e inicia Beta limpo
    bridgeMock.call.mockImplementation(async (action: string, payload: Record<string, unknown>) => {
      if (action === 'workspace' && payload.workspace === wsB.id) {
        return {
          workspace: wsB,
          config: cfg,
          layout: null,
          lab: null,
          flows: null,
          draft: null,
        } satisfies Restored
      }
      if (action === 'runs') return []
      if (action === 'bootstrap') {
        return {
          recent: [wsB, wsA],
          active: wsB.id,
          tools: {},
          home: '/tmp',
          os: 'linux',
          version: '0.5.0',
        }
      }
      if (action === 'git') return { git: false, files: [] }
      return null
    })

    await store.activate(wsB.id)
    expect(bridgeMock.call).toHaveBeenCalledWith(
      'saveState',
      expect.objectContaining({
        workspace: wsA.id,
        key: 'draft',
        data: expect.objectContaining({
          task: expect.objectContaining({ prompt: 'Rascunho de Alpha' }),
        }),
      }),
    )
    expect(store.get().workspace?.id).toBe(wsB.id)
    expect(store.get().task.prompt).toBe('')
    expect(store.get().task.sources).toEqual([])
    expect(store.get().task.excerpt).toBeUndefined()
    expect(store.get().recoverableDraft).toBeUndefined()
  })

  it('preserva e sanitiza proposalFrom, proposalVersion e proposalConflict no rascunho e describeDraft', () => {
    const layout = makeLayout()
    const config = makeConfig()
    const task = {
      ...baselineTask(wsA.id, layout),
      proposalFrom: 'run-prop-1234',
      proposalVersion: 'v1-hash',
      proposalConflict: 'keepProposal' as const,
      mode: 'isolated' as const,
    }
    expect(hasTaskDraft(task, layout)).toBe(true)
    expect(describeDraft(task, layout, config).join(' | ')).toContain('Continuação da proposta run-prop')

    const serialized = serializeWorkspaceDraft({
      task,
      replies: {},
      layout,
      taskOpen: true,
    })
    expect(serialized?.task?.proposalFrom).toBe('run-prop-1234')
    expect(serialized?.task?.proposalVersion).toBe('v1-hash')
    expect(serialized?.task?.proposalConflict).toBe('keepProposal')

    const restored = restoreWorkspaceDraft(
      {
        version: 1,
        task: {
          ...serialized!.task!,
          proposalConflict: 'invalida' as unknown as 'fail',
        },
        recoverable: null,
        replies: {},
        open: true,
        updated: 20,
      },
      wsA,
      config,
      layout,
    )
    expect(restored.task.proposalFrom).toBe('run-prop-1234')
    expect(restored.task.proposalVersion).toBe('v1-hash')
    expect(restored.task.proposalConflict).toBeUndefined()
  })

  it('checkProposal envia dirtyPaths da raiz e continueFromProposal prepara pedido isolado', async () => {
    const store = await import('./store')
    const cfg = makeConfig()
    store.set({
      workspace: wsA,
      config: cfg,
      layout: makeLayout({ root: 0 }),
      tabs: [
        {
          id: '0:src/limite.mjs',
          root: 0,
          path: 'src/limite.mjs',
          hash: 'h1',
          base: 'a',
          content: 'b',
          dirty: true,
        },
        {
          id: '1:outro.ts',
          root: 1,
          path: 'outro.ts',
          hash: 'h2',
          base: 'c',
          content: 'd',
          dirty: true,
        },
      ],
      task: baselineTask(wsA.id, makeLayout()),
      draftPrompt: undefined,
    })

    const fakeRun: Run = {
      revision: 1,
      id: 'run-isolada-1',
      session: 'sess-1',
      taskId: 'task-1',
      workspace: wsA.id,
      root: 0,
      prompt: 'Proposta 1',
      agent: 'limites',
      runtime: 'builtin',
      model: 'gpt-sim',
      environment: 'local',
      profile: 'orbita',
      mode: 'isolated',
      status: 'completed',
      created: 1,
      started: 2,
      finished: 3,
      attempt: 1,
      parent: null,
      previous: null,
      nativeId: null,
      base: null,
      error: null,
      exitCode: 0,
      tokens: null,
      cost: null,
      toolCalls: 1,
      pid: null,
      flow: null,
      step: null,
      summary: 'ok',
      fingerprint: null,
    }

    bridgeMock.call.mockImplementation(async (action: string) => {
      if (action === 'proposalCheck') {
        return {
          runId: fakeRun.id,
          taskId: 'task-1',
          workspace: wsA.id,
          root: 0,
          available: true,
          expired: false,
          reason: null,
          version: 'ver-123',
          versionMismatch: false,
          baseHead: null,
          currentHead: null,
          changes: [],
          conflicts: [],
          autoMerged: [],
          alreadyApplied: [],
          dirtyConflicts: [],
          dirtyOther: ['src/limite.mjs'],
          requiresDecision: true,
        }
      }
      if (action === 'details') {
        return {
          run: fakeRun,
          input: { request: { ...baselineTask(wsA.id, makeLayout()), agent: 'limites', mode: 'isolated' } },
          result: 'ok',
          events: [],
          directory: '/tmp/r',
          artifacts: ['base.json'],
        }
      }
      return null
    })

    const checked = await store.checkProposal(fakeRun)
    expect(checked.requiresDecision).toBe(true)
    expect(bridgeMock.call).toHaveBeenCalledWith(
      'proposalCheck',
      expect.objectContaining({
        workspace: wsA.id,
        id: fakeRun.id,
        root: 0,
        mode: 'isolated',
        dirtyPaths: ['src/limite.mjs'],
      }),
    )

    await store.continueFromProposal(fakeRun, {
      version: 'ver-123',
      conflictPolicy: 'preferOriginal',
      prompt: 'Ajustar NaN',
    })
    expect(store.get().task.proposalFrom).toBe(fakeRun.id)
    expect(store.get().task.proposalVersion).toBe('ver-123')
    expect(store.get().task.proposalConflict).toBe('preferOriginal')
    expect(store.get().task.mode).toBe('isolated')
    expect(store.get().task.taskId).toBe('task-1')
    expect(store.get().task.prompt).toBe('Ajustar NaN')
    expect(store.get().task.reviewComments).toBeUndefined()

    const baseline = baselineTask(wsA.id, makeLayout())
    expect(baseline.reviewComments).toBeUndefined()
    const saved = toSavedTaskDraft({ ...baseline, reviewComments: ['c-1'] })
    expect((saved as unknown as Record<string, unknown>).reviewComments).toBeUndefined()
  })
})

it('keeps saved panels intact when a compact viewport shows only the selected auxiliary panel', () => {
  const options = makeLayout({ showSide: true, assistant: true, auxiliary: 'assistant' })
  expect(visibleAuxiliary(options, 1000)).toEqual({ sidebar: false, assistant: true })
  expect(visibleAuxiliary(options, 1280)).toEqual({ sidebar: true, assistant: true })
  expect(visibleAuxiliary({ ...options, assistant: false }, 1000).sidebar).toBe(true)
})

it('usa o perfil e runtime do harness na raiz selecionada, preservando agentes explícitos', () => {
  const layout = makeLayout({
    root: 1,
    defaults: { profile: 'harness-0-project', runtime: 'claude', model: 'modelo-anterior' },
    harnessBindings: {
      0: { profile: 'harness-0-project', runtime: 'claude', environment: 'local' },
      1: { profile: 'harness-1-project', runtime: 'codex', environment: 'local' },
    },
  })
  expect(baselineTask(wsA.id, layout)).toMatchObject({
    root: 1,
    profile: 'harness-1-project',
    runtime: 'codex',
    model: '',
  })
  expect(
    baselineTask(wsA.id, { ...layout, defaults: { ...layout.defaults, agent: 'manual' } }),
  ).toMatchObject({
    agent: 'manual',
    runtime: 'claude',
    model: 'modelo-anterior',
  })
})

it('restaura o vínculo do GitHub junto com o texto editável da tarefa', () => {
  const layout = makeLayout()
  const githubUrl = 'https://github.com/owner/repo/issues/49'
  const task = { ...baselineTask(wsA.id, layout), githubUrl, prompt: 'Revisar o importador' }
  const saved = serializeWorkspaceDraft({ task, replies: {}, layout, taskOpen: true })
  const restored = restoreWorkspaceDraft(saved, wsA, makeConfig(), layout)
  expect(restored.task).toMatchObject({ githubUrl, prompt: task.prompt })
})
