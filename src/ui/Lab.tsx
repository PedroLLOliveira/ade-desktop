import { useMemo, useRef, useState } from 'react'
import {
  Check,
  ChevronRight,
  FlaskConical,
  FileInput,
  History,
  Info,
  Play,
  Plus,
  Save,
  Square,
  Trash2,
  X,
} from 'lucide-react'
import { TraceImport } from './TraceImport'
import { comparisonKey, previousResults, runMetrics } from '../lib/lab'
import { call, confirmAction, describe } from '../lib/bridge'
import {
  activeRun,
  elapsed,
  fail,
  get,
  message,
  navigate,
  saveLab,
  selectRun,
  short,
  timestamp,
  trust,
  useApp,
} from '../lib/store'
import type { Evaluation, Run, TestCase } from '../lib/types'
import { Button, CheckList, Dialog, Empty, Field, IconButton, PageTitle, Select } from './common'
type Criterion = 'contains' | 'command' | 'model'
const uuid = () => crypto.randomUUID()
export default function Lab() {
  const lab = useApp((s) => s.lab)
  const runs = useApp((s) => s.runs)
  const config = useApp((s) => s.config!)
  const [version, choose] = useState(lab.versions[0]?.id || '')
  const [prompt, type] = useState(lab.versions[0]?.prompt || '')
  const [agents, pick] = useState<string[]>([])
  const [kind, mode] = useState<Criterion>('contains')
  const [command, change] = useState('')
  const [judge, select] = useState('')
  const [test, edit] = useState<TestCase>()
  const [importing, showTrace] = useState(false)
  const [keepOrigin, includeOrigin] = useState(false)
  const [progress, update] = useState('')
  const [filter, setFilter] = useState('')
  const [details, inspect] = useState<Evaluation>()
  const history = useMemo(() => previousResults(lab.evaluations), [lab.evaluations])
  const stop = useRef(false)
  const current = useRef('')
  const ws = useApp((s) => s.workspace!)
  const selected = lab.versions.find((v) => v.id === version)
  const dirty = !selected || selected.prompt !== prompt
  async function persist() {
    const item = { id: uuid(), prompt, ts: Date.now() }
    await saveLab({ ...lab, versions: [item, ...lab.versions] })
    choose(item.id)
    message('Versão de prompt salva.')
    return item.id
  }
  async function saveCase() {
    if (!test?.input.trim() || !test.name.trim()) return
    if (get().workspace?.id !== ws.id) return
    const latest = get().lab
    const cases = [...latest.cases]
    const old = cases.findIndex((i) => i.id === test.id)
    const reviewed = { ...test, origin: keepOrigin ? test.origin : undefined }
    if (old < 0) cases.push(reviewed)
    else cases[old] = reviewed
    await saveLab({ ...latest, cases })
    edit(undefined)
  }
  async function run() {
    if (!(await trust())) return
    if (
      kind === 'command' &&
      !(await confirmAction(
        'Executar o avaliador em cada cópia com a resposta em stdin?\n' + command,
        'Avaliar',
      ))
    )
      return
    const id = dirty ? await persist() : version
    const cases = [...lab.cases]
    const options = get().layout
    const criterion =
      kind === 'model'
        ? 'Agente · ' + judge
        : kind === 'command'
          ? 'Comando · ' + command
          : 'Contém o trecho esperado'
    let n = 0
    stop.current = false
    try {
      for (const c of cases) {
        const comparison = await comparisonKey(c, criterion)
        for (const agent of agents) {
          if (stop.current || get().workspace?.id !== ws.id) return
          update('Avaliando ' + ++n + ' de ' + cases.length * agents.length)
          const start = await call<Run>('start', {
            workspace: ws.id,
            root: options.root,
            agent,
            environment: options.environment,
            prompt: prompt.includes('{{entrada}}')
              ? prompt.replaceAll('{{entrada}}', () => c.input)
              : prompt + '\n\n' + c.input,
            mode: 'read',
          })
          current.current = start.id
          if (stop.current && activeRun(start)) await call('cancel', { id: start.id })
          let end = start
          while (activeRun(end)) {
            await new Promise((r) => setTimeout(r, 250))
            end = await call<Run>('run', { id: start.id })
          }
          current.current = ''
          if (stop.current || get().workspace?.id !== ws.id) return
          const result = await call<Pick<Evaluation, 'reason' | 'passed' | 'judge'>>('evaluate', {
            id: end.id,
            input: c.input,
            expected: c.expected,
            kind,
            command,
            judge,
          }).catch((e) => ({ passed: null, reason: describe(e) }))
          if (get().workspace?.id !== ws.id) return
          const evaluation: Evaluation = {
            id: uuid(),
            ts: Date.now(),
            version: id,
            agent,
            caseId: c.id,
            caseName: c.name,
            comparison,
            criterion,
            metrics: runMetrics(end),
            run: end.id,
            ...result,
          }
          const next = get().lab
          await saveLab({ ...next, evaluations: [evaluation, ...next.evaluations] })
        }
      }
    } finally {
      current.current = ''
      update('')
    }
  }
  async function cancel() {
    stop.current = true
    if (current.current) await call('cancel', { id: current.current })
  }
  const visible = lab.evaluations.filter((e) => !filter || e.version === filter)
  const disabled =
    !!progress ||
    !agents.length ||
    !lab.cases.length ||
    !prompt.trim() ||
    (kind === 'model' && !judge) ||
    (kind === 'command' && !command.trim())
  return (
    <section className="page">
      <PageTitle
        icon={FlaskConical}
        title="Laboratório de IA"
        actions={
          <>
            {!!progress && <small>{progress}</small>}
            {progress ? (
              <Button icon={Square} className="danger" onClick={() => void cancel().catch(fail)}>
                Cancelar
              </Button>
            ) : (
              <Button
                className="primary"
                icon={Play}
                disabled={disabled}
                onClick={() => void run().catch(fail)}
              >
                Avaliar conjunto
              </Button>
            )}
          </>
        }
      />
      <div className="lab-scroll scroll">
        <div className="lab-config">
          <section className="stack">
            <div className="row">
              <h2>Prompt</h2>
              <div className="grow" />
              <Select
                label="Versão do prompt"
                value={version}
                empty="Nova versão"
                options={lab.versions.map((v, i) => ({
                  id: v.id,
                  name: 'v' + (lab.versions.length - i) + ' · ' + timestamp(v.ts),
                }))}
                onChange={(id) => {
                  choose(id)
                  type(lab.versions.find((v) => v.id === id)?.prompt || '')
                }}
              />
              <IconButton
                icon={Save}
                title="Salvar nova versão"
                disabled={!dirty || !prompt.trim()}
                onClick={() => void persist().catch(fail)}
              />
            </div>
            <textarea
              value={prompt}
              onChange={(e) => type(e.target.value)}
              rows={4}
              placeholder="Instruções de teste. Use {{entrada}} para inserir cada caso."
            />
            <h3>Executores</h3>
            {config.agents.length ? (
              <CheckList options={config.agents} values={agents} onChange={pick} />
            ) : (
              <Button icon={Plus} onClick={() => navigate('agents')}>
                Criar agentes
              </Button>
            )}
            <Field label="Avaliador">
              <Select
                label="Critério"
                value={kind}
                options={[
                  { id: 'contains', name: 'Contém o trecho esperado' },
                  { id: 'command', name: 'Comando' },
                  { id: 'model', name: 'Outro agente' },
                ]}
                onChange={(v) => mode(v as Criterion)}
              />
            </Field>
            {kind === 'command' && (
              <Field
                label="Comando"
                hint="Recebe JSON com input, expected e response em stdin. Saída 0 aprova."
              >
                <input
                  placeholder="node avaliar.mjs"
                  value={command}
                  onChange={(e) => change(e.target.value)}
                />
              </Field>
            )}
            {kind === 'model' && (
              <Select
                label="Avaliador"
                options={config.agents}
                value={judge}
                empty="Escolha o avaliador"
                onChange={select}
              />
            )}
          </section>
          <section className="stack">
            <div className="row wrap">
              <h2>Casos de teste</h2>
              <div className="grow" />
              <Button icon={FileInput} disabled={!!progress} onClick={() => showTrace(true)}>
                Importar trace
              </Button>
              <Button
                icon={Plus}
                onClick={() =>
                  edit({ id: uuid(), name: 'Caso ' + (lab.cases.length + 1), input: '', expected: '' })
                }
              >
                Adicionar
              </Button>
            </div>
            {lab.cases.map((c) => (
              <div className="lab-case" key={c.id}>
                <button
                  onClick={() => {
                    includeOrigin(!!c.origin)
                    edit(c)
                  }}
                >
                  <b>{c.name}</b>
                  <span>{c.input}</span>
                </button>
                <IconButton
                  title="Remover caso"
                  icon={Trash2}
                  onClick={() =>
                    void confirmAction('Remover este caso do conjunto?', 'Remover')
                      .then(async (ok) => {
                        if (ok) await saveLab({ ...lab, cases: lab.cases.filter((i) => i.id !== c.id) })
                      })
                      .catch(fail)
                  }
                />
              </div>
            ))}
            {!lab.cases.length && (
              <Empty icon={FlaskConical} title="Monte um conjunto de casos">
                Crie uma entrada ou revise uma sessão em Execuções e use “Criar caso”.
              </Empty>
            )}
          </section>
        </div>
        <div className="row lab-results-head">
          <History size={17} />
          <h2>Resultados</h2>
          <div className="grow" />
          <Select
            label="Filtrar por versão"
            options={lab.versions.map((v, i) => ({
              id: v.id,
              name: 'Versão ' + (lab.versions.length - i),
            }))}
            empty="Todas as versões"
            value={filter}
            onChange={setFilter}
          />
        </div>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                {[
                  'Caso',
                  'Agente / modelo',
                  'Prompt',
                  'Resultado',
                  'Latência',
                  'Ferram.',
                  'Tokens',
                  'US$',
                  'Execução',
                ].map((v) => (
                  <th key={v}>{v}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((e) => {
                const run = e.metrics ?? runs.find((r) => r.id === e.run)
                const previous = history.get(e.id)
                const regressed = e.passed === false && previous?.passed === true
                return (
                  <tr key={e.id} title={e.reason}>
                    <td>
                      {e.caseName || lab.cases.find((c) => c.id === e.caseId)?.name || short(e.caseId)}
                    </td>
                    <td>
                      {run?.agent || e.agent}
                      <small>{run?.model || run?.runtime}</small>
                    </td>
                    <td>v{lab.versions.length - lab.versions.findIndex((v) => v.id === e.version)}</td>
                    <td className={e.passed ? 'positive' : e.passed === null ? 'warning' : 'negative'}>
                      {regressed
                        ? 'Regressão'
                        : e.passed
                          ? 'Passou'
                          : e.passed === null
                            ? 'Indefinido'
                            : 'Falhou'}
                    </td>
                    <td>{run?.finished && run.started ? elapsed(run.finished - run.started) : '—'}</td>
                    <td>{run?.toolCalls ?? '—'}</td>
                    <td>{run?.tokens ?? '—'}</td>
                    <td>{run?.cost?.toFixed(5) ?? '—'}</td>
                    <td>
                      <div className="row">
                        <button onClick={() => selectRun(e.run, true)}>
                          {short(e.run)}
                          <ChevronRight size={13} />
                        </button>
                        <IconButton icon={Info} title="Detalhes da avaliação" onClick={() => inspect(e)} />
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        {!visible.length && (
          <div className="empty-results">A comparação aparecerá aqui após a primeira avaliação.</div>
        )}
      </div>
      {details && (
        <Dialog
          title="Detalhes da avaliação"
          onClose={() => inspect(undefined)}
          actions={
            <>
              {history.has(details.id) && (
                <Button
                  onClick={() => {
                    selectRun(history.get(details.id)!.run, true)
                    inspect(undefined)
                  }}
                >
                  Execução anterior
                </Button>
              )}
              {details.judge && (
                <Button
                  onClick={() => {
                    selectRun(details.judge!, true)
                    inspect(undefined)
                  }}
                >
                  Ver avaliador
                </Button>
              )}
              <Button
                className="primary"
                onClick={() => {
                  selectRun(details.run, true)
                  inspect(undefined)
                }}
              >
                Ver execução
              </Button>
            </>
          }
        >
          <div className="stack">
            <h3>
              {details.caseName || details.caseId} · {timestamp(details.ts)}
            </h3>
            <p>{details.criterion}</p>
            <pre className="evaluation-reason scroll">
              {details.reason || 'Sem justificativa registrada.'}
            </pre>
            {history.has(details.id) && (
              <p className="muted">
                Resultado anterior para a mesma entrada, resposta esperada e critério ·{' '}
                {history.get(details.id)!.passed ? 'Passou' : 'Falhou'}
              </p>
            )}
          </div>
        </Dialog>
      )}
      {importing && (
        <TraceImport
          close={() => showTrace(false)}
          prepare={(span) => {
            showTrace(false)
            includeOrigin(false)
            edit({
              id: uuid(),
              name: 'Caso de trace ' + (lab.cases.length + 1),
              input: span.input,
              expected: span.status === 'Erro' ? '' : span.output,
              origin: { traceId: span.traceId, spanId: span.spanId },
            })
          }}
        />
      )}
      {test && (
        <Dialog
          title="Caso de teste"
          onClose={() => edit(undefined)}
          actions={
            <>
              <Button icon={X} onClick={() => edit(undefined)}>
                Cancelar
              </Button>
              <Button
                icon={Check}
                className="primary"
                disabled={!test.name.trim() || !test.input.trim()}
                onClick={() => void saveCase().catch(fail)}
              >
                Salvar
              </Button>
            </>
          }
        >
          <div className="stack">
            {test.origin && (
              <>
                <p className="notice">
                  Revise o nome, a entrada e o resultado esperado. Remova dados confidenciais antes de
                  salvar. Ao avaliar, a entrada será enviada aos executores escolhidos.
                </p>
                <label className="row wrap trace-ids">
                  <input
                    type="checkbox"
                    checked={keepOrigin}
                    onChange={(e) => includeOrigin(e.target.checked)}
                  />
                  Guardar IDs de origem neste projeto
                  <small>
                    {test.origin.traceId} · {test.origin.spanId}
                  </small>
                </label>
              </>
            )}
            <Field label="Nome">
              <input
                data-dialog-focus
                value={test.name}
                onChange={(e) => edit({ ...test, name: e.target.value })}
              />
            </Field>
            <Field label="Entrada">
              <textarea
                rows={5}
                value={test.input}
                onChange={(e) => edit({ ...test, input: e.target.value })}
              />
            </Field>
            <Field label="Esperado">
              <textarea
                rows={4}
                value={test.expected}
                onChange={(e) => edit({ ...test, expected: e.target.value })}
              />
            </Field>
          </div>
        </Dialog>
      )}
    </section>
  )
}
