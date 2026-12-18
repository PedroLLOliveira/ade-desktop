import { useEffect, useState } from 'react'
import {
  Archive,
  ArchiveRestore,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Pencil,
  Pin,
  PinOff,
  ShieldQuestion,
} from 'lucide-react'
import { call } from '../lib/bridge'
import { taskIdOf } from '../lib/runs'
import {
  elapsed,
  fail,
  get,
  requestText,
  selectRun,
  selectTask,
  timestamp,
  updateRun,
  useApp,
} from '../lib/store'
import type { Run, SessionItem } from '../lib/types'
import { Button, Empty, IconButton, Select, StatusBadge } from './common'

interface HistoryPage {
  count: number
  sessions: SessionItem[]
}

const scopes = [
  { id: 'inbox', name: 'Conversas' },
  { id: 'waiting', name: 'Aguardando autorização' },
  { id: 'active', name: 'Em andamento' },
  { id: 'pinned', name: 'Fixadas' },
  { id: 'failed', name: 'Com falhas' },
  { id: 'archived', name: 'Arquivadas' },
]
const pageSize = 30

function chooseRun(run: Run, taskId: string) {
  if (run.workspace !== get().workspace?.id) return
  updateRun(run)
  selectRun(run.id, false, { taskId, pushHistory: true })
}

function SessionHistory({ row, selected }: { row: SessionItem; selected: string }) {
  const [items, setItems] = useState<Run[]>([])
  const [page, go] = useState(0)
  const { workspace } = row.run
  const taskId = row.taskId || taskIdOf(row.run)
  useEffect(() => {
    let live = true
    call<Run[]>('runs', { workspace, taskId, limit: 12, offset: page * 12 })
      .then((list) => {
        if (live) setItems(list)
      })
      .catch(fail)
    return () => {
      live = false
    }
  }, [workspace, taskId, page, row.run.status, row.total])
  return (
    <div className="attempt-list">
      {items.map((item) => (
        <button
          key={item.id}
          className={'run-row ' + (item.id === selected ? 'selected' : '')}
          onClick={() => chooseRun(item, taskId)}
        >
          <StatusBadge run={item} compact />
          <span>
            #{item.attempt} · {item.runtime} · {item.prompt}
          </span>
        </button>
      ))}
      {row.total > 12 && (
        <div className="row">
          <IconButton
            title="Mensagens recentes"
            disabled={!page}
            icon={ChevronLeft}
            onClick={() => go(page - 1)}
          />
          <small>
            {page + 1} / {Math.ceil(row.total / 12)}
          </small>
          <IconButton
            title="Mensagens anteriores"
            icon={ChevronRight}
            disabled={(page + 1) * 12 >= row.total}
            onClick={() => go(page + 1)}
          />
        </div>
      )}
    </div>
  )
}

function SessionRow({
  row,
  hasQuery,
  refresh,
}: {
  row: SessionItem
  hasQuery: boolean
  refresh: () => void
}) {
  const { run, title, pinned, archived, total } = row
  const taskId = row.taskId || taskIdOf(run)
  const [expanded, toggle] = useState(false)
  const selected = useApp((s) => s.layout.selection)
  const activeTask = useApp((s) => s.layout.activeTask)
  const currentRun = useApp((s) => s.runs.find((r) => r.id === s.layout.selection))
  const currentTask = taskIdOf(currentRun) || activeTask || ''
  const [pending, busy] = useState(false)
  async function edit(patch: Partial<Pick<SessionItem, 'pinned' | 'archived' | 'title'>>) {
    if (pending) return
    busy(true)
    try {
      await call('sessionEdit', { workspace: run.workspace, id: run.id, patch })
      refresh()
    } finally {
      busy(false)
    }
  }
  async function rename() {
    const value = await requestText(
      'Renomear conversa',
      'Nome da conversa · deixe em branco para usar o pedido original',
      title || run.prompt.replace(/\s+/g, ' ').slice(0, 100),
    )
    if (value !== null) await edit({ title: value.trim() })
  }
  function openRow() {
    if (run.workspace !== get().workspace?.id) return
    updateRun(run)
    if (hasQuery || currentTask === taskId) {
      selectRun(run.id, false, { taskId, pushHistory: true })
    } else {
      selectTask(taskId, undefined, false)
    }
  }
  return (
    <div
      className={'session-item ' + (currentTask === taskId ? 'current' : '')}
      data-session={run.session}
      data-task={taskId}
    >
      <button
        className={'run-row ' + (currentTask === taskId ? 'selected' : '')}
        onClick={openRow}
        title={run.prompt}
      >
        <div className="row">
          <StatusBadge run={run} compact />
          <b>{title || run.prompt}</b>
          {pinned && <Pin size={12} className="positive" />}
        </div>
        <small>
          {run.agent} · {run.runtime}
          {row.hasFlow ? ' · Fluxo' : ''}
          {row.hasIsolated ? ' · Isolada' : ''}
        </small>
        <small>
          {timestamp(run.created)}
          {run.parent ? ' · Delegada' : ''}
          {row.durationMs != null ? ' · ' + elapsed(row.durationMs) : ''}
          {row.cost != null ? ' · US$ ' + row.cost.toFixed(4) : ''}
        </small>
      </button>
      <div className="session-tools row">
        {total > 1 ? (
          <button
            className="attempt-toggle"
            title="Mostrar tentativas"
            aria-expanded={expanded}
            onClick={() => toggle(!expanded)}
          >
            <ChevronDown size={13} />
            {total} tentativas
          </button>
        ) : (
          <small>1 tentativa</small>
        )}
        <div className="grow" />
        <IconButton
          title="Renomear conversa"
          icon={Pencil}
          size={13}
          disabled={pending}
          onClick={() => void rename().catch(fail)}
        />
        <IconButton
          title={pinned ? 'Desafixar conversa' : 'Fixar conversa'}
          icon={pinned ? PinOff : Pin}
          size={13}
          disabled={pending}
          onClick={() => void edit({ pinned: !pinned }).catch(fail)}
        />
        <IconButton
          title={
            archived ? 'Restaurar conversa' : row.active ? 'Aguarde o fim da conversa' : 'Arquivar conversa'
          }
          icon={archived ? ArchiveRestore : Archive}
          size={13}
          disabled={pending || row.active}
          onClick={() => void edit({ archived: !archived }).catch(fail)}
        />
      </div>
      {expanded && total > 1 && <SessionHistory row={row} selected={selected} />}
    </div>
  )
}

export function SessionList() {
  const workspace = useApp((s) => s.workspace?.id)
  const updates = useApp((s) => s.runs.map((r) => r.id + r.status).join(','))
  const [scope, filter] = useState('inbox')
  const [query, search] = useState('')
  const [offset, page] = useState(0)
  const [stamp, refresh] = useState(0)
  const [data, load] = useState<HistoryPage>()
  const [loading, busy] = useState(false)
  useEffect(() => {
    if (!workspace) return
    let live = true
    const handle = setTimeout(
      () => {
        busy(true)
        call<HistoryPage>('sessions', { workspace, scope, query, offset, limit: pageSize })
          .then((list) => {
            if (!live) return
            if (!list.sessions.length && offset) {
              page(0)
              return
            }
            load(list)
          })
          .catch((err) => {
            if (live) fail(err)
          })
          .finally(() => {
            if (live) busy(false)
          })
      },
      query ? 125 : 0,
    )
    return () => {
      live = false
      clearTimeout(handle)
    }
  }, [workspace, scope, query, offset, stamp, updates])
  return (
    <div className="run-list">
      <input
        placeholder="Buscar conversa, agente, resumo…"
        aria-label="Buscar conversas"
        maxLength={120}
        value={query}
        onChange={(e) => {
          search(e.target.value)
          page(0)
        }}
      />
      <div className="row session-filter">
        <Select
          label="Filtrar conversas"
          value={scope}
          options={scopes}
          onChange={(s) => {
            filter(s)
            page(0)
          }}
        />
        <span>{data?.count ?? '…'}</span>
      </div>
      <div className="scroll grow session-results" aria-busy={loading} key={workspace + scope + offset}>
        {data?.sessions.map((row) => (
          <SessionRow
            key={row.taskId || row.run.session}
            row={row}
            hasQuery={!!query.trim()}
            refresh={() => refresh((x) => x + 1)}
          />
        ))}
        {data && !data.sessions.length && !loading && (
          <Empty
            icon={scope === 'waiting' ? Check : ClipboardList}
            title={scope === 'waiting' ? 'Nenhuma aprovação pendente' : 'Nenhuma conversa'}
          >
            {query || scope !== 'inbox' ? 'Experimente outro filtro.' : 'Suas tarefas aparecerão aqui.'}
          </Empty>
        )}
      </div>
      {data && data.count > pageSize && (
        <div className="row">
          <IconButton
            title="Página anterior"
            icon={ChevronLeft}
            disabled={!offset}
            onClick={() => page(offset - pageSize)}
          />
          <small>
            {offset + 1}–{Math.min(offset + pageSize, data.count)} de {data.count}
          </small>
          <IconButton
            title="Próxima página"
            icon={ChevronRight}
            disabled={offset + pageSize >= data.count}
            onClick={() => page(offset + pageSize)}
          />
        </div>
      )}
    </div>
  )
}

export function ApprovalQueue() {
  const waiting = useApp((s) => s.runs)
    .filter((r) => r.status === 'waiting')
    .reverse()
  const chosen = useApp((s) => s.layout.selection)
  if (!waiting.length) return null
  const next = waiting[(waiting.findIndex((r) => r.id === chosen) + 1) % waiting.length]
  return (
    <Button
      icon={ShieldQuestion}
      className="pending-button"
      title="Ir para a próxima autorização"
      onClick={() => selectRun(next.id, true)}
    >
      {waiting.length === 1 ? '1 autorização' : waiting.length + ' autorizações'}
    </Button>
  )
}
