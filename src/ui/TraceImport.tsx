import { useRef, useState } from 'react'
import { ArrowRight, Bot, FileInput, Network, Wrench } from 'lucide-react'
import { readTrace, type TraceSpan } from '../lib/traces'
import { Button, Dialog } from './common'

function duration(ms?: number) {
  if (ms === undefined) return 'Duração desconhecida'
  return ms.toLocaleString('pt-BR', { maximumFractionDigits: 3 }) + ' ms'
}

export function TraceImport({ close, prepare }: { close: () => void; prepare: (span: TraceSpan) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [spans, setSpans] = useState<TraceSpan[]>([])
  const [selected, select] = useState<TraceSpan>()
  const [busy, reading] = useState(false)
  const [error, report] = useState('')
  const [errorsOnly, filter] = useState(false)

  async function load(file: File) {
    reading(true)
    setSpans([])
    select(undefined)
    filter(false)
    report('')
    try {
      const rows = await readTrace(file)
      setSpans(rows)
      select(rows.find((row) => row.status === 'Erro') || rows[0])
    } catch (e) {
      report(e instanceof Error ? e.message : 'Confira o arquivo OTLP JSON.')
    } finally {
      reading(false)
    }
  }
  const failures = spans.filter((span) => span.status === 'Erro')
  const traces = new Set(spans.map((span) => span.traceId)).size
  const parent = selected?.parentSpanId
    ? spans.find((s) => s.traceId === selected.traceId && s.spanId === selected.parentSpanId)
    : undefined

  return (
    <Dialog
      wide
      title="Importar trace"
      onClose={close}
      actions={
        <>
          <Button onClick={close}>Descartar</Button>
          <Button
            className="primary"
            icon={ArrowRight}
            disabled={!selected}
            onClick={() => selected && prepare(selected)}
          >
            Revisar caso
          </Button>
        </>
      }
    >
      <div className="stack trace-import">
        <div className="row wrap">
          <input
            type="file"
            hidden
            ref={input}
            accept=".json,application/json"
            aria-label="Arquivo OTLP JSON"
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) void load(file)
            }}
          />
          <Button icon={FileInput} data-dialog-focus busy={busy} onClick={() => input.current?.click()}>
            {spans.length ? 'Trocar arquivo' : 'Escolher arquivo'}
          </Button>
          <span className="muted" role="status">
            {busy
              ? 'Lendo…'
              : spans.length
                ? [
                    traces + (traces === 1 ? ' trace' : ' traces'),
                    spans.length + (spans.length === 1 ? ' operação' : ' operações'),
                    failures.length + ' com erro',
                  ].join(' · ')
                : 'OpenTelemetry · OTLP JSON · até 4 MiB'}
          </span>
          {!!failures.length && (
            <label className="row">
              <input
                type="checkbox"
                checked={errorsOnly}
                onChange={(e) => {
                  filter(e.target.checked)
                  if (e.target.checked && selected?.status !== 'Erro') select(failures[0])
                }}
              />
              Apenas erros
            </label>
          )}
        </div>
        <p className="muted">
          O arquivo fica somente nesta janela até sair da importação. Confira a operação e edite os dados
          antes de salvar um caso. A importação não executa ferramentas nem envia dados.
        </p>
        {error && (
          <p role="alert" className="error-block">
            {error}
          </p>
        )}
        {selected && (
          <div className="trace-panel">
            <div className="trace-list scroll" role="group" aria-label="Operações do trace">
              {(errorsOnly ? failures : spans).map((span) => {
                const Icon = span.kind === 'Ferramenta' ? Wrench : span.kind === 'Modelo' ? Bot : Network
                return (
                  <button
                    type="button"
                    key={span.traceId + span.spanId}
                    style={{ paddingInlineStart: 10 + Math.min(span.depth, 5) * 12 }}
                    aria-pressed={selected === span}
                    onClick={() => select(span)}
                  >
                    <Icon size={15} aria-hidden="true" />
                    <span>
                      <b>{span.name}</b>
                      <small className={span.status === 'Erro' ? 'negative' : 'muted'}>
                        {span.kind} · {span.status} · {duration(span.ms)}
                      </small>
                    </span>
                  </button>
                )
              })}
            </div>
            <div className="trace-detail scroll stack" aria-live="polite">
              <h3>{selected.tool || selected.model || selected.name}</h3>
              <dl>
                <dt>Trace</dt>
                <dd>{selected.traceId}</dd>
                <dt>Span</dt>
                <dd>{selected.spanId}</dd>
                {selected.parentSpanId && (
                  <>
                    <dt>Origem</dt>
                    <dd>
                      {parent ? (
                        <button
                          className="link"
                          onClick={() => {
                            filter(false)
                            select(parent)
                          }}
                        >
                          {parent.name} · {parent.spanId}
                        </button>
                      ) : (
                        selected.parentSpanId
                      )}
                    </dd>
                  </>
                )}
                <dt>Duração</dt>
                <dd>{duration(selected.ms)}</dd>
                <dt>Tokens</dt>
                <dd>
                  {selected.inputTokens ?? '—'} de entrada · {selected.outputTokens ?? '—'} de saída
                </dd>
              </dl>
              {selected.error && <p className="error-block">{selected.error}</p>}
              <h3>Entrada</h3>
              <pre className="text-preview">{selected.input || 'Não informada'}</pre>
              <h3>Saída observada</h3>
              <pre className="text-preview">{selected.output || 'Não informada'}</pre>
              {selected.warnings.length > 0 && (
                <small className="muted">{selected.warnings.join(' · ')}</small>
              )}
            </div>
          </div>
        )}
      </div>
    </Dialog>
  )
}
