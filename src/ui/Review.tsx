import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  Check,
  ChevronRight,
  FileDiff,
  FlaskConical,
  GitMerge,
  MessageSquare,
  PenLine,
  RefreshCw,
  TerminalSquare,
  TriangleAlert,
} from 'lucide-react'
import { call, describe } from '../lib/bridge'
import {
  activeRun,
  basename,
  editTab,
  fail,
  get,
  keyOf,
  layout,
  message,
  navigate,
  openFile,
  refreshGit,
  requestText,
  selectRun,
  set,
  short,
  timestamp,
  updateRun,
  useApp,
} from '../lib/store'
import type {
  ChangedFile,
  CheckResult,
  FileDiff as Diff,
  HunkLine,
  Review as Preview,
  Run,
  Tab,
} from '../lib/types'
import { Button, Dialog, Empty, Field, FileIcon, IconButton, PageTitle, Select, Spinner } from './common'
import { WebPreview } from './WebPreview'
import { SavedEvidence } from './WebEvidence'

const hasMarkers = (text: string) => /^(?:<<<<<<<|>>>>>>>|\|\|\|\|\|\|\||=======)(?: |$)/m.test(text)

export function SaveConflict() {
  const data = useApp((s) => s.draftConflict)!
  const [text, change] = useState(data.merged)
  const close = () => set({ draftConflict: undefined })
  return (
    <Dialog
      title={'Conciliar ' + basename(data.tab.path)}
      wide
      onClose={close}
      actions={
        <>
          <Button onClick={close}>Cancelar</Button>
          <Button
            className="primary"
            onClick={() => {
              if (data.conflict && hasMarkers(text)) {
                fail('Resolva os marcadores de conflito primeiro.')
                return
              }
              editTab(data.tab.id, {
                base: data.disk.content,
                hash: data.disk.hash,
                content: text,
                external: false,
              })
              close()
              message('Resultado enviado ao editor. Revise e salve quando estiver pronto.')
            }}
          >
            Voltar ao editor com o resultado
          </Button>
        </>
      }
    >
      {data.conflict && (
        <div className="notice">
          <TriangleAlert size={15} />
          Há alterações concorrentes no mesmo trecho. Resolva os marcadores antes de salvar.
        </div>
      )}
      <Versions base={data.tab.base} current={data.disk.content} proposed={data.tab.content} />
      <Field label="Resultado editável">
        <textarea className="code-input" rows={13} value={text} onChange={(e) => change(e.target.value)} />
      </Field>
    </Dialog>
  )
}
export function Versions({
  base,
  current,
  proposed,
}: {
  base: string | null
  current: string | null
  proposed: string
}) {
  const element = useRef<HTMLDivElement>(null)
  const { line, columns } = useMemo(() => {
    const versions = [base, current, proposed].map((v) => (v ?? 'Arquivo ausente').split('\n'))
    const max = Math.max(...versions.map((v) => v.length))
    let line = 0
    while (line < max && versions.every((v) => v[line] === versions[0][line])) line++
    line = Math.min(line, max - 1)
    return {
      line,
      columns: versions.map((lines) => {
        const index = Math.min(line, lines.length - 1)
        return {
          start: lines.slice(0, index).join('\n'),
          mark: lines[index],
          end: lines.slice(index + 1).join('\n'),
        }
      }),
    }
  }, [base, current, proposed])
  useLayoutEffect(() => {
    let timer = 0
    const center = () => {
      if (!element.current?.closest('dialog')?.open) {
        timer = requestAnimationFrame(center)
        return
      }
      element.current?.querySelectorAll('pre').forEach((p) => {
        const mark = p.querySelector('mark')
        if (mark)
          p.scrollTop =
            mark.getBoundingClientRect().top -
            p.getBoundingClientRect().top +
            p.scrollTop -
            p.clientHeight * 0.35
      })
      const area = element.current?.parentElement?.querySelector('textarea')
      if (area)
        area.scrollTop = line * parseFloat(getComputedStyle(area).lineHeight) - area.clientHeight * 0.35
    }
    timer = requestAnimationFrame(center)
    return () => cancelAnimationFrame(timer)
  }, [line])
  return (
    <div className="versions" ref={element}>
      {columns.map(({ start, mark, end }, i) => (
        <div key={i}>
          <h3>
            {['Base', 'Atual', 'Proposta'][i]} <small>· L{line + 1}</small>
          </h3>
          <pre className="scroll">
            {start && start + '\n'}
            <mark>{mark || ' '}</mark>
            {end && '\n' + end}
          </pre>
        </div>
      ))}
    </div>
  )
}
type Selection = {
  id: string
  path: string
  version: string
  hunks: number[]
  buffer?: string
  bufferHash?: string
  resolution?: string
}
function DiffRows({
  diff,
  chosen,
  choose,
  comment,
}: {
  diff: Diff
  chosen: number[]
  choose: (h: number[]) => void
  comment: (line: number) => void
}) {
  const scroll = useRef<HTMLDivElement>(null)
  const rows = useMemo(
    () =>
      diff.hunks.flatMap((h) => [
        { id: h.id, line: null as HunkLine | null, start: h.start },
        ...h.lines.map((line) => ({ id: h.id, line, start: h.start })),
      ]),
    [diff.hunks],
  )
  const virtual = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => 25,
    overscan: 15,
  })
  return (
    <div className="diff-scroll scroll" ref={scroll}>
      <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
        {virtual.getVirtualItems().map((item) => {
          const { line, id, start } = rows[item.index]
          const style = { transform: 'translateY(' + item.start + 'px)' }
          if (!line)
            return (
              <label key={item.index} className="hunk-head" style={style}>
                <input
                  type="checkbox"
                  checked={chosen.includes(id)}
                  onChange={(e) =>
                    choose(e.target.checked ? [...chosen, id] : chosen.filter((n) => n !== id))
                  }
                />
                Trecho {id + 1} · linha {start}
              </label>
            )
          return (
            <div
              key={item.index}
              className={'diff-row ' + (line.kind === '+' ? 'plus' : line.kind === '-' ? 'minus' : '')}
              style={style}
            >
              <span>{line.old}</span>
              <span>{line.new}</span>
              <b>{line.kind}</b>
              <code>{line.text || ' '}</code>
              <IconButton
                title="Comentar linha"
                size={14}
                icon={MessageSquare}
                onClick={() => comment(line.new ?? line.old ?? 0)}
              />
            </div>
          )
        })}
        {!rows.length && <small>Arquivo vazio</small>}
      </div>
    </div>
  )
}
function Apply({
  selection,
  initial,
  tab,
  run,
  close,
  complete,
}: {
  selection: Selection
  initial: Preview
  tab?: Tab
  run: Run
  close: () => void
  complete: () => void
}) {
  const [edited, edit] = useState(initial.merged)
  const [result, update] = useState(initial)
  const [proposal, change] = useState(selection)
  const [busy, working] = useState(false)
  const changed = edited !== result.merged || result.conflict
  async function apply() {
    working(true)
    try {
      const current = get().tabs.find((t) => t.id === keyOf({ root: run.root, path: selection.path }))
      if (current?.content !== tab?.content || current?.hash !== tab?.hash)
        throw Error('O editor mudou. Reabra a revisão.')
      if (changed) {
        if (hasMarkers(edited)) throw Error('Resolva os marcadores de conflito primeiro.')
        const next = { ...proposal, resolution: edited }
        update(await call<Preview>('review', next))
        change(next)
        return
      }
      const saved = await call<Preview>('apply', { ...proposal, token: result.token })
      if (tab) {
        if (saved.delete) set({ tabs: get().tabs.filter((t) => t.id !== tab.id) })
        else
          editTab(
            tab.id,
            saved.bufferOnly
              ? { content: saved.merged }
              : { content: saved.merged, base: saved.merged, hash: saved.hash!, external: false },
          )
      }
      message(
        saved.bufferOnly
          ? 'Alteração incorporada ao buffer. Revise e salve no editor.'
          : 'Alteração aplicada ao projeto.',
      )
      if (saved.bufferOnly && tab) await openFile(tab)
      complete()
    } catch (e) {
      fail(e)
    } finally {
      working(false)
    }
  }
  return (
    <Dialog
      title={'Aplicar em ' + selection.path}
      wide
      onClose={close}
      actions={
        <>
          <Button onClick={close}>Cancelar</Button>
          <Button
            icon={Check}
            className={result.delete ? 'danger' : 'primary'}
            disabled={busy}
            onClick={() => void apply()}
          >
            {changed
              ? 'Conferir resolução'
              : result.delete
                ? 'Confirmar exclusão'
                : result.bufferOnly
                  ? 'Incorporar ao editor'
                  : 'Aprovar e gravar'}
          </Button>
        </>
      }
    >
      {result.conflict && (
        <div className="notice">
          <TriangleAlert size={16} />
          Conflito entre a versão atual e a proposta. Edite o resultado e confira a resolução.
        </div>
      )}
      {result.bufferOnly && (
        <div className="notice">
          Há alterações sem salvar. O resultado será enviado ao buffer do editor.
        </div>
      )}
      <Versions base={result.base} current={result.current} proposed={result.proposed} />
      <Field
        label={
          result.delete
            ? 'O arquivo será excluído'
            : run.deliveryManaged
              ? 'Resultado verificado'
              : 'Resultado editável'
        }
      >
        <textarea
          className="code-input"
          rows={11}
          value={edited}
          readOnly={run.deliveryManaged}
          onChange={(e) => edit(e.target.value)}
        />
      </Field>
      <small>Versão da aprovação · {short(result.token)}</small>
    </Dialog>
  )
}
export function Verification({ run }: { run: Run }) {
  const [command, change] = useState('')
  const [busy, working] = useState(false)
  const [offset, selectCheck] = useState(0)
  const [revision, reload] = useState(0)
  const [page, show] = useState<{ count: number; check: CheckResult | null }>()
  const last = page?.check
  const local = useApp(
    (s) => s.config?.environments.find((env) => env.id === run.environment)?.kind === 'local',
  )
  const remote = useApp((s) =>
    ['ssh', 'wsl', 'devcontainer', 'extension'].includes(
      s.config?.environments.find((env) => env.id === run.environment)?.kind || '',
    ),
  )
  useEffect(() => {
    let mounted = true
    void call<{ count: number; check: CheckResult | null }>('checks', { id: run.id, offset })
      .then((value) => {
        if (mounted) show(value)
      })
      .catch(fail)
    return () => {
      mounted = false
    }
  }, [run.id, offset, revision])
  const refresh = () => {
    selectCheck(0)
    reload((n) => n + 1)
  }
  async function verify() {
    if (busy || !command.trim()) return
    working(true)
    try {
      await call<CheckResult>('verify', { id: run.id, command })
      refresh()
    } catch (e) {
      fail(e)
    } finally {
      working(false)
    }
  }
  return (
    <div className="checks">
      <div className="row">
        <TerminalSquare size={16} />
        <input
          value={command}
          placeholder="Comando de teste na cópia, ex. npm test"
          onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && command && !busy) void verify()
          }}
        />
        <Button icon={FlaskConical} disabled={busy || !command.trim()} onClick={() => void verify()}>
          {busy ? 'Executando…' : 'Verificar'}
        </Button>
      </div>
      {local && ['completed', 'failed'].includes(run.status) && (
        <WebPreview run={run} onVerified={refresh} />
      )}
      {last && (
        <details open>
          <summary className={last.code === 0 ? 'positive' : 'negative'} title={last.command}>
            {last.uncertain ? 'Resultado incerto' : 'Saída ' + last.code} · {last.duration} ms ·{' '}
            {timestamp(last.started)} · {last.command}
          </summary>
          {page.count > 1 && (
            <div className="row">
              <Button
                className="small flat"
                disabled={busy || offset + 1 >= page.count}
                onClick={() => selectCheck(offset + 1)}
              >
                Anterior
              </Button>
              <small>
                Verificação {page.count - offset} de {page.count}
              </small>
              <Button
                className="small flat"
                disabled={busy || !offset}
                onClick={() => selectCheck(offset - 1)}
              >
                Próxima
              </Button>
            </div>
          )}
          {last.web && (
            <p className="text-preview">
              {last.web.url} · HTTP {last.web.status ?? 'indisponível'} · pasta {last.web.folder} · raiz{' '}
              {last.web.root + 1} · tentativa {short(last.web.attempt)}
              {last.web.base && ' · base ' + short(last.web.base)}
            </p>
          )}
          {(last.uncertain || (remote && last.code !== 0)) && (
            <p className="notice">
              Se houve uma desconexão, confira os efeitos no destino antes de executar novamente. A ADE não
              repete verificações automaticamente.
            </p>
          )}
          <pre className="scroll">{last.stdout + last.stderr}</pre>
          {last.web?.capture && (
            <details>
              <summary>Ver evidência capturada</summary>
              <SavedEvidence
                key={last.web.capture}
                workspace={run.workspace}
                selection={{ run: run.id, capture: last.web.capture, items: [] }}
                run={run}
              />
            </details>
          )}
        </details>
      )}
    </div>
  )
}
type DeliveryStatus = {
  error: string | null
  checks: { command: string; attempt: string | null; state: string; result: CheckResult | null }[]
}

function DeliveryVerification({ status, run }: { status?: DeliveryStatus; run: Run }) {
  return (
    <section className="stack">
      <h3>Verificação da entrega · {short(run.deliveryVersion)}</h3>
      <small className={status?.error ? 'negative' : undefined}>
        {status?.error || (status ? 'Verificações obrigatórias concluídas' : 'Consultando verificações…')}
      </small>
      {status?.checks.map(({ command, attempt, result }, index) => (
        <details key={attempt || index}>
          <summary>
            {command} ·{' '}
            {result?.delivery?.state === 'passed'
              ? 'Passou'
              : result?.delivery?.state === 'cancelled'
                ? 'Cancelada'
                : result
                  ? 'Falhou'
                  : 'Sem resultado'}
          </summary>
          {attempt && (
            <Button className="flat small" onClick={() => selectRun(attempt, true)}>
              Tentativa de verificação {short(attempt)}
            </Button>
          )}
          {result && (
            <>
              <small>
                Saída {result.code} · {timestamp(result.started)} · Evidência {short(result.operation)}
              </small>
              <pre className="scroll">{result.stdout + result.stderr}</pre>
            </>
          )}
        </details>
      ))}
    </section>
  )
}

export function FilesReview({ run }: { run: Run }) {
  const [changes, load] = useState<ChangedFile[]>()
  const [path, select] = useState('')
  const [diff, show] = useState<Diff>()
  const [diffError, warn] = useState('')
  const [chosen, choose] = useState<number[]>([])
  const [rev, refresh] = useState(0)
  const [loading, busy] = useState(false)
  const [delivery, showDelivery] = useState<DeliveryStatus>()
  const runList = useApp((s) => s.runs)
  useEffect(() => {
    if (!run.deliveryManaged) return
    let current = true
    void call<DeliveryStatus>('deliveryStatus', { id: run.id })
      .then((value) => {
        if (current) showDelivery(value)
      })
      .catch((error) => {
        if (current) showDelivery({ error: describe(error), checks: [] })
      })
    return () => {
      current = false
    }
  }, [run.id, run.deliveryManaged, runList, rev])
  const [preview, review] = useState<{ selection: Selection; initial: Preview; tab?: Tab }>()
  const ws = useApp((s) => s.workspace!)
  useEffect(() => {
    let live = true
    void call<ChangedFile[]>('changes', { id: run.id })
      .then((rows) => {
        if (!live) return
        load(rows)
        select((old) => (rows.some((row) => row.path === old) ? old : rows[0]?.path || ''))
      })
      .catch((e) => {
        load([])
        fail(e)
      })
    return () => {
      live = false
    }
  }, [run.id, rev])
  useEffect(() => {
    show(undefined)
    warn('')
    if (!path) return
    let live = true
    void call<Diff>('diff', { id: run.id, path })
      .then((diff) => {
        if (live) {
          show(diff)
          choose(diff.hunks.map((h) => h.id))
        }
      })
      .catch((e) => {
        if (live) warn(describe(e))
      })
    return () => {
      live = false
    }
  }, [path, run.id, rev])
  async function comment(line: number) {
    const text = await requestText(
      'Comentar alteração',
      path + ' · linha ' + line + ' · ' + short(diff?.version),
      '',
      true,
    )
    if (!text?.trim() || !diff) return
    const comments = await call<Diff['comments']>('comment', {
      id: run.id,
      path,
      version: diff.version,
      line,
      text,
    })
    show({ ...diff, comments })
  }
  async function inspect() {
    if (!diff) return
    const tab = get().tabs.find((t) => t.id === keyOf({ root: run.root, path }))
    const selection: Selection = {
      id: run.id,
      path,
      version: diff.version,
      hunks: chosen,
      ...(tab?.dirty ? { buffer: tab.content, bufferHash: tab.hash } : {}),
    }
    busy(true)
    try {
      const initial = await call<Preview>('review', selection)
      review({ selection, initial, tab })
    } catch (e) {
      fail(e)
    } finally {
      busy(false)
    }
  }
  if (!changes) return <Spinner />
  return (
    <div className="page-columns">
      <div className="change-list scroll">
        <div className="side-head">
          <b>Arquivos · {changes.length}</b>
          <div className="grow" />
          <IconButton icon={RefreshCw} title="Atualizar revisão" onClick={() => refresh(rev + 1)} />
        </div>
        <small>
          {basename(ws.roots[run.root])} · {short(run.base) || 'Snapshot'}
        </small>
        {changes.map((c) => (
          <button
            key={c.path}
            title={c.path}
            className={path === c.path ? 'selected' : ''}
            onClick={() => select(c.path)}
          >
            <FileIcon path={c.path} />
            <span>{c.path}</span>
            <b className={c.kind}>{c.kind[0].toUpperCase()}</b>
          </button>
        ))}
      </div>
      <div className="diff-view">
        {!changes.length ? (
          <Empty icon={Check} title="Sem alterações de arquivo">
            Você ainda pode executar verificações nesta cópia.
          </Empty>
        ) : diffError ? (
          <Empty icon={TriangleAlert} title="Comparação indisponível">
            {diffError}
          </Empty>
        ) : !diff ? (
          <Spinner />
        ) : (
          <>
            <div className="diff-tools row">
              <b title={path}>{path}</b>
              <div className="grow" />
              <IconButton
                icon={PenLine}
                title="Abrir arquivo original"
                onClick={() => void openFile({ path, root: run.root })}
              />
              <Button icon={MessageSquare} onClick={() => void comment(0).catch(fail)}>
                Comentar
              </Button>
              <Button
                className="primary"
                icon={Check}
                disabled={
                  loading ||
                  (run.deliveryManaged &&
                    (!delivery || !!delivery.error || chosen.length !== diff.hunks.length)) ||
                  (!chosen.length && !!diff.hunks.length) ||
                  (run.runtime === 'integrate' && run.status !== 'completed')
                }
                onClick={() => void inspect()}
              >
                Revisar aplicação {chosen.length ? '(' + chosen.length + ')' : ''}
              </Button>
            </div>
            <DiffRows
              diff={diff}
              chosen={chosen}
              choose={choose}
              comment={(n) => void comment(n).catch(fail)}
            />
            {!!diff.comments.length && (
              <div className="comments scroll">
                {diff.comments.map((c, i) => (
                  <div key={i}>
                    <span>
                      L{c.line} · {short(c.version)} {c.version !== diff.version ? ' (anterior)' : ''}
                    </span>
                    {c.text}
                  </div>
                ))}
              </div>
            )}
          </>
        )}
        {run.deliveryManaged && <DeliveryVerification status={delivery} run={run} />}
        <Verification run={run} />
      </div>
      {preview && (
        <Apply
          {...preview}
          run={run}
          close={() => review(undefined)}
          complete={() => {
            review(undefined)
            set({ refresh: get().refresh + 1 })
            void refreshGit().catch(fail)
          }}
        />
      )}
    </div>
  )
}
export function Combine({
  runs,
  close,
  initial = [],
}: {
  runs: Run[]
  close: () => void
  initial?: string[]
}) {
  const [chosen, choose] = useState(() =>
    initial.filter((id) => runs.some((run) => run.id === id && !run.deliveryManaged)),
  )
  const [command, change] = useState('')
  const [busy, working] = useState(false)
  const [result, show] = useState<{ runs: Run[]; check?: CheckResult }>()
  async function combine() {
    working(true)
    try {
      const data = await call<{ runs: Run[]; check?: CheckResult }>('combine', {
        workspace: get().workspace!.id,
        ids: chosen,
        command,
      })
      show(data)
    } catch (e) {
      fail(e)
    } finally {
      working(false)
    }
  }
  return (
    <Dialog
      title="Revisão integrada"
      onClose={close}
      actions={
        <>
          <Button onClick={close}>Fechar</Button>
          <Button disabled={chosen.length < 2 || busy} className="primary" onClick={() => void combine()}>
            {busy ? 'Integrando…' : 'Combinar cópias'}
          </Button>
        </>
      }
    >
      <p>Selecione as tentativas para mesclar em novas cópias. O checkout atual será preservado.</p>
      <div className="integration-list">
        {runs
          .filter((r) => !r.deliveryManaged)
          .map((r) => (
            <label className="check" key={r.id}>
              <input
                type="checkbox"
                checked={chosen.includes(r.id)}
                onChange={(e) =>
                  choose(e.target.checked ? [...chosen, r.id] : chosen.filter((i) => i !== r.id))
                }
              />
              {short(r.id)} · {r.prompt}
            </label>
          ))}
      </div>
      <Field
        label="Verificação local opcional"
        hint="Para várias raízes, execute na pasta que contém root-0, root-1 etc."
      >
        <input placeholder="node --test" value={command} onChange={(e) => change(e.target.value)} />
      </Field>
      {result && (
        <>
          {result.check && (
            <pre className="text-preview">
              Saída {result.check.code}
              {'\n'}
              {result.check.stdout}
              {result.check.stderr}
            </pre>
          )}
          {result.runs.map((r) =>
            r.status === 'completed' ? (
              <Button
                key={r.id}
                icon={ChevronRight}
                onClick={() => {
                  updateRun(r)
                  selectRun(r.id)
                  navigate('review')
                  close()
                }}
              >
                Revisar raiz {r.root + 1} · {short(r.id)}
              </Button>
            ) : (
              <div key={r.id} className="error-block">
                Raiz {r.root + 1} · {r.error || 'Integração interrompida'}
              </div>
            ),
          )}
        </>
      )}
    </Dialog>
  )
}
export default function ReviewPage() {
  const all = useApp((s) => s.runs)
  const selected = useApp((s) => s.layout.selection)
  const runs = all.filter(
    (r) => r.mode === 'isolated' && !activeRun(r) && r.status !== 'blocked' && r.started,
  )
  const run = runs.find((r) => r.id === selected) || runs[0]
  const [combine, open] = useState(false)
  return (
    <section className="page">
      <PageTitle
        title="Revisão"
        icon={FileDiff}
        actions={
          <>
            {run && (
              <Select
                label="Execução para revisar"
                options={runs.map((r) => ({ id: r.id, name: short(r.id) + ' · ' + r.prompt.slice(0, 50) }))}
                value={run.id}
                onChange={(selection) => layout({ selection })}
              />
            )}
            <Button
              icon={GitMerge}
              disabled={runs.filter((r) => !r.deliveryManaged).length < 2}
              onClick={() => open(true)}
            >
              Integrar
            </Button>
          </>
        }
      />
      {run ? (
        <>
          <div className="review-caption">
            {run.agent} · {timestamp(run.created)} · {run.environment}
          </div>
          <FilesReview key={run.id} run={run} />
        </>
      ) : (
        <Empty
          icon={FileDiff}
          title="Nenhuma cópia para revisar"
          action={<Button onClick={() => navigate('runs')}>Ver execuções</Button>}
        >
          Execute uma tarefa com acesso em cópia isolada para comparar as mudanças.
        </Empty>
      )}
      {combine && <Combine runs={runs} close={() => open(false)} />}
    </section>
  )
}
