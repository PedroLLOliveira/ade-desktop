import { lazy, Suspense, useEffect, useState } from 'react'
import { ChevronUp, ChevronDown, Plus, Trash2, X } from 'lucide-react'
import { call } from '../lib/bridge'
import { basename, fail, get, layout, openFile, openTerminal, set, useApp } from '../lib/store'
import type { Bottom as Panel, RunEvent } from '../lib/types'
import { IconButton, Spinner } from './common'
const Terminal = lazy(() => import('./Terminal'))

function Logs() {
  const id = useApp((s) => s.layout.selection)
  const tick = useApp((s) => s.events)
  const [events, update] = useState<RunEvent[]>([])
  useEffect(() => {
    let live = true
    if (id)
      void call<RunEvent[]>('events', { id, limit: 200 })
        .then((v) => {
          if (live) update(v)
        })
        .catch(fail)
    else update([])
    return () => {
      live = false
    }
  }, [id, tick])
  return (
    <div className="logs scroll">
      {!events.length
        ? 'Selecione uma execução para ver os eventos.'
        : events.map((e) => (
            <details key={e.seq}>
              <summary>
                <time>{new Date(e.ts).toLocaleTimeString('pt-BR')}</time> {e.kind}
              </summary>
              <pre>{JSON.stringify(e.data, null, 2)}</pre>
            </details>
          ))}
    </div>
  )
}
function Problems() {
  const rows = useApp((s) => s.diagnostics)
  return (
    <div className="logs scroll">
      {rows.length
        ? rows.map((row, i) => (
            <button className="log-line" key={i} onClick={() => void openFile(row, row.line, row.column)}>
              {row.path}:{row.line} · {row.message}
            </button>
          ))
        : 'Nenhum diagnóstico recebido nesta sessão.'}
    </div>
  )
}
export default function Bottom() {
  const options = useApp((s) => s.layout)
  const terminals = useApp((s) => s.terminals)
  const terminalId = useApp((s) => s.terminalId)
  const roots = useApp((s) => s.workspace!.roots)
  const output = useApp((s) => s.output)
  const panel = options.bottom
  const items: { id: Panel; name: string }[] = [
    { id: 'terminal', name: 'Terminal' },
    { id: 'problems', name: 'Problemas' },
    { id: 'events', name: 'Eventos' },
    { id: 'output', name: 'Saída' },
  ]
  const close = () => {
    const next = terminals.filter((t) => t.id !== terminalId)
    set({ terminals: next, terminalId: next.at(-1)?.id || '' })
  }
  const maximize = options.bottomHeight >= innerHeight * 0.55
  return (
    <section
      className="bottom"
      hidden={!options.showBottom}
      style={{ height: Math.min(options.bottomHeight, innerHeight * 0.7) }}
    >
      <div className="bottom-tabs">
        {items.map((item) => (
          <button
            key={item.id}
            className={panel === item.id ? 'selected' : ''}
            onClick={() => {
              layout({ bottom: item.id })
              if (item.id === 'terminal' && !terminals.length) void openTerminal().catch(fail)
            }}
          >
            {item.name}
          </button>
        ))}
        <div className="grow" />
        {panel === 'terminal' && (
          <>
            {terminals.length > 0 && (
              <select
                value={terminalId}
                title="Terminais abertos"
                onChange={(e) => set({ terminalId: e.target.value })}
              >
                {terminals.map((t, i) => (
                  <option key={t.id} value={t.id}>
                    {i + 1} · {basename(roots[t.root])} / {t.environment}
                  </option>
                ))}
              </select>
            )}
            <IconButton
              size={15}
              title="Novo terminal"
              icon={Plus}
              onClick={() => void openTerminal(true).catch(fail)}
            />
            <IconButton
              size={14}
              title="Encerrar terminal"
              icon={Trash2}
              disabled={!terminals.length}
              onClick={close}
            />
          </>
        )}
        <IconButton
          title={maximize ? 'Restaurar painel' : 'Ampliar painel'}
          icon={maximize ? ChevronDown : ChevronUp}
          onClick={() => layout({ bottomHeight: maximize ? 218 : Math.floor(innerHeight * 0.64) })}
        />
        <IconButton icon={X} title="Ocultar painel" onClick={() => layout({ showBottom: false })} />
      </div>
      <Suspense fallback={<Spinner />}>
        {terminals.map((t) => (
          <Terminal
            key={t.id}
            session={t}
            active={panel === 'terminal' && t.id === terminalId && options.showBottom}
          />
        ))}
      </Suspense>
      {panel === 'terminal' && !terminals.length && (
        <button className="terminal-launch" onClick={() => void openTerminal(true).catch(fail)}>
          <Plus size={15} />
          Abrir terminal em {get().config?.environments.find((e) => e.id === options.environment)?.name}
        </button>
      )}
      {panel === 'events' && options.showBottom && <Logs />}
      {panel === 'problems' && <Problems />}
      {panel === 'output' && (
        <pre className="logs scroll">{output || 'Nenhum comando de verificação executado.'}</pre>
      )}
    </section>
  )
}
