import { useEffect, useRef, useState } from 'react'
import { call, describe, pickFolders } from '../lib/bridge'
import { scrub, scrubJsonField } from '../lib/privacy'
import { get, message, requestText, trust, useApp } from '../lib/store'
import type { Adapter } from '../lib/types'
import { Button, Dialog, Field, Select } from './common'

type Tool = { name: string; description?: string; inputSchema: Record<string, unknown> }
type Catalog = {
  server: { name: string; version: string }
  protocol: string
  capabilities: Record<string, unknown>
  tools: Tool[]
  resources: unknown[]
  prompts: unknown[]
  resourceTemplates: unknown[]
}
type Inspection = {
  ok: boolean
  stage: string
  message?: string
  catalog?: Catalog
  key?: string
  target?: string
  at?: number
  result?: unknown
}
const phases: Record<string, string> = {
  initialization: 'Inicialização',
  transport: 'Transporte',
  negotiation: 'Negociação',
  schema: 'Schema e parâmetros',
  execution: 'Execução',
  timeout: 'Tempo esgotado',
  cancelled: 'Cancelada',
  catalog: 'Catálogo consultado',
  validated: 'Parâmetros válidos',
}
const pretty = (value: unknown) => JSON.stringify(value, null, 2)

export function McpInspector({ adapter, close }: { adapter: Adapter; close: () => void }) {
  const ws = useApp((s) => s.workspace!.id)
  const root = useApp((s) => s.layout.root)
  const folder = useApp((s) => s.workspace!.roots[root])
  const environments = useApp((s) => s.config!.environments).filter((env) => !env.disabled)
  const [environment, setEnvironment] = useState(get().layout.environment)
  const [catalog, setCatalog] = useState<Inspection>()
  const [outcome, setOutcome] = useState<Inspection>()
  const [tool, setTool] = useState('')
  const [raw, setRaw] = useState('{}')
  const [confirmed, confirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [lastInput, setLastInput] = useState<unknown>()
  const active = useRef('')
  const alive = useRef(true)
  const selected = catalog?.catalog?.tools.find((item) => item.name === tool)

  function cancel() {
    if (active.current)
      void call('mcpInspectCancel', { workspace: ws, request: active.current }).catch(() => {})
  }
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      cancel()
    }
  }, [ws, root, adapter.id])

  function reset() {
    setCatalog(undefined)
    setOutcome(undefined)
    setLastInput(undefined)
    setTool('')
    setRaw('{}')
    setError('')
    confirm(false)
  }
  async function inspect(op: 'catalog' | 'validate' | 'call') {
    if (active.current) return
    setError('')
    setOutcome(undefined)
    setBusy(true)
    try {
      const args = op === 'catalog' ? undefined : JSON.parse(raw)
      if (op !== 'catalog' && (!args || typeof args !== 'object' || Array.isArray(args)))
        throw Error('Informe um objeto JSON nos parâmetros.')
      if (!(await trust()) || get().workspace?.id !== ws || !alive.current) return
      const request = crypto.randomUUID()
      active.current = request
      const input = {
        workspace: ws,
        root,
        environment,
        id: adapter.id,
        expectedDestination: {
          command: adapter.command,
          root: folder,
          environment: environments.find((env) => env.id === environment),
        },
        request,
        op,
        key: catalog?.key,
        target: catalog?.target,
        tool,
        arguments: args,
        confirmed: op === 'call' && confirmed,
      }
      if (op === 'catalog') reset()
      setLastInput(op === 'catalog' ? { op } : { op, tool, arguments: args })
      confirm(false)
      const result = await call<Inspection>('mcpInspect', input)
      if (!alive.current) return
      setOutcome(result)
      if (op === 'catalog' && result.ok) {
        setCatalog(result)
        setTool(result.catalog?.tools[0]?.name || '')
      }
      if (result.stage === 'negotiation') setCatalog(undefined)
    } catch (e) {
      if (alive.current) setError(describe(e))
    } finally {
      active.current = ''
      if (alive.current) setBusy(false)
    }
  }
  async function exportReport() {
    try {
      const initial = JSON.stringify(
        {
          format: 'ade.mcp-inspection/1',
          adapter: adapter.id,
          root,
          environment,
          catalog: catalog?.catalog,
          input: lastInput,
          outcome,
        },
        scrubJsonField,
        2,
      )
      const content = await requestText(
        'Revisar exportação MCP',
        'Revise entradas, saídas e catálogo. Remova os dados privados restantes antes de salvar.',
        initial,
        true,
      )
      if (!content || !alive.current) return
      if (JSON.parse(content)?.format !== 'ade.mcp-inspection/1')
        throw Error('Mantenha o formato do relatório.')
      const [folder] = await pickFolders(false, 'Salvar relatório MCP nesta pasta')
      if (!folder || !alive.current) return
      const path = await call<string>('mcpInspectExport', {
        workspace: ws,
        folder,
        content,
        reviewed: true,
      })
      message('Relatório salvo em ' + path)
    } catch (e) {
      if (alive.current) setError(describe(e))
    }
  }

  return (
    <Dialog wide title={'Inspetor MCP · ' + adapter.name} onClose={close}>
      <div className="stack mcp-inspector">
        <Field label="Ambiente da inspeção">
          <Select
            label="Ambiente da inspeção"
            options={environments}
            value={environment}
            disabled={busy}
            onChange={(id) => {
              setEnvironment(id)
              reset()
            }}
          />
        </Field>
        <div>
          <b>Comando salvo e raiz</b>
          <pre className="text-preview">
            {scrub(JSON.stringify(adapter.command))}
            {'\n'}
            {folder}
          </pre>
        </div>
        <p>
          Ao consultar, você autoriza iniciar o comando salvo na raiz e no ambiente selecionados. O servidor
          pode acessar arquivos e rede conforme esse ambiente. Cada operação abre um processo temporário,
          limitado a 10 segundos. Nenhum modelo é consultado.
        </p>
        <div className="row wrap">
          <Button data-dialog-focus disabled={busy} onClick={() => void inspect('catalog')}>
            Consultar catálogos
          </Button>
          {busy && <Button onClick={cancel}>Cancelar inspeção</Button>}
          <span role="status">{busy ? 'Consultando servidor…' : outcome && phases[outcome.stage]}</span>
        </div>
        {error && (
          <p className="error-block" role="alert">
            {error}
          </p>
        )}
        {outcome?.message && (
          <p className={outcome.ok ? '' : 'error-block'} role="status">
            {outcome.message}
          </p>
        )}
        {catalog?.catalog && (
          <>
            <dl>
              <dt>Servidor</dt>
              <dd>
                {catalog.catalog.server.name} · {catalog.catalog.server.version}
              </dd>
              <dt>Protocolo negociado</dt>
              <dd>{catalog.catalog.protocol}</dd>
              <dt>Destino</dt>
              <dd>
                Raiz {root + 1} · {environments.find((env) => env.id === environment)?.name}
              </dd>
            </dl>
            <details>
              <summary>Capacidades e catálogos</summary>
              <pre className="text-preview">{pretty(catalog.catalog)}</pre>
            </details>
            {catalog.catalog.tools.length ? (
              <>
                <Field label="Ferramenta">
                  <Select
                    label="Ferramenta MCP"
                    options={catalog.catalog.tools.map((item) => ({ id: item.name, name: item.name }))}
                    value={tool}
                    disabled={busy}
                    onChange={(name) => {
                      setTool(name)
                      setRaw('{}')
                      confirm(false)
                      setOutcome(undefined)
                    }}
                  />
                </Field>
                <p>{selected?.description || 'Sem descrição.'}</p>
                <details>
                  <summary>Schema de entrada</summary>
                  <pre className="text-preview">{pretty(selected?.inputSchema)}</pre>
                </details>
                <Field label="Parâmetros JSON">
                  <textarea
                    className="code-input"
                    spellCheck={false}
                    value={raw}
                    disabled={busy}
                    onChange={(e) => {
                      setRaw(e.target.value)
                      confirm(false)
                      setOutcome(undefined)
                    }}
                  />
                </Field>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    disabled={busy}
                    onChange={(e) => confirm(e.target.checked)}
                  />
                  Autorizo uma chamada desta ferramenta com estes parâmetros. Ela pode alterar dados.
                </label>
                <div className="row wrap">
                  <Button disabled={busy} onClick={() => void inspect('validate')}>
                    Validar parâmetros
                  </Button>
                  <Button disabled={busy || !confirmed} onClick={() => void inspect('call')}>
                    Executar chamada de teste
                  </Button>
                </div>
              </>
            ) : (
              <p>Nenhuma ferramenta anunciada.</p>
            )}
          </>
        )}
        {outcome?.result !== undefined && (
          <>
            <h3>Resultado da chamada</h3>
            <pre className="text-preview">{pretty(outcome.result)}</pre>
          </>
        )}
        <p className="muted">
          Entradas e saídas ficam nesta janela até o fechamento. Revise dados sensíveis antes de exportar.
          Cancelar não desfaz efeitos de uma chamada já enviada.
        </p>
        <Button disabled={busy || !outcome} onClick={() => void exportReport()}>
          Revisar e exportar relatório
        </Button>
      </div>
    </Dialog>
  )
}
