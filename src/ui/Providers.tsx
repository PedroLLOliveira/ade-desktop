import { useEffect, useState } from 'react'
import { CircleAlert, CircleCheck, CircleDashed, KeyRound, Plug, Trash2 } from 'lucide-react'
import { create } from 'zustand'
import { call, confirmAction } from '../lib/bridge'
import { scrub } from '../lib/privacy'
import { fail, message, useApp } from '../lib/store'
import type { Config, Provider } from '../lib/types'
import { Button, Field, IconButton, Select } from './common'
import { Lines } from './Forms'
import { SettingMeta } from './SettingsSearch'

type Outcome = { ok: boolean; kind: string; status: number | null; message: string; ms: number }
type Test = Outcome & { model: string }
const useProviders = create<{ tests: Record<string, Test>; keys: Record<string, boolean | 'unavailable'> }>(
  () => ({
    tests: {},
    keys: {},
  }),
)
const slot = (workspace: string, p: Provider) => JSON.stringify([workspace, p.id, p.url, p.credential])

const target = (workspace: string, p: Provider) => ({
  workspace,
  id: p.id,
  expectedUrl: p.url,
  expectedCredential: p.credential,
})

/** Whether each provider that references a key has it in the system vault. Never reads the key itself. */
export async function refreshKeys(workspace: string, providers: Provider[]) {
  const entries = await Promise.all(
    providers
      .filter((p) => p.credential)
      .map(
        async (p) =>
          [
            slot(workspace, p),
            await call<boolean>('credential', { ...target(workspace, p), check: true }).catch(
              () => 'unavailable' as const,
            ),
          ] as const,
      ),
  )
  useProviders.setState((s) => ({ keys: { ...s.keys, ...Object.fromEntries(entries) } }))
}

export function providerState(
  p: Provider,
  workspace: string,
  { tests, keys }: ReturnType<typeof useProviders.getState>,
) {
  const ref = slot(workspace, p)
  const test = tests[ref]
  if (p.credential && keys[ref] === 'unavailable') return { label: 'Cofre indisponível', tone: 'warn' }
  if (p.credential && keys[ref] === false) return { label: 'Sem chave', tone: 'warn' }
  if (test && (!p.models.length || p.models.includes(test.model)))
    return test.ok ? { label: 'Conectado', tone: 'ok' } : { label: 'Falhou', tone: 'bad' }
  return { label: 'Não testado', tone: 'idle' }
}
const icons = { ok: CircleCheck, bad: CircleAlert, warn: KeyRound, idle: CircleDashed }

export function ProviderBadge({ item }: { item: Provider }) {
  const workspace = useApp((s) => s.workspace!.id)
  const state = providerState(item, workspace, useProviders())
  const Icon = icons[state.tone as keyof typeof icons]
  return (
    <small className={'state-badge ' + state.tone}>
      <Icon size={12} aria-hidden="true" /> {state.label}
    </small>
  )
}

export function ProviderFields({
  item: p,
  change,
  config,
}: {
  item: Provider
  change: (next: Provider) => void
  config: Config
}) {
  const workspace = useApp((s) => s.workspace!.id)
  const ref = slot(workspace, p)
  const lastTest = useProviders((s) => s.tests[ref])
  const stored = useProviders((s) => s.keys[ref])
  const saved = config.providers.find((v) => v.id === p.id)
  const unsaved = !saved || JSON.stringify(saved) !== JSON.stringify(p)
  const [draft, setDraft] = useState({ ref, value: '' })
  const secret = draft.ref === ref ? draft.value : ''
  useEffect(() => setDraft({ ref, value: '' }), [ref])
  const [model, pick] = useState(p.models[0] || '')
  const [busy, working] = useState(false)
  const test = lastTest?.model === model.trim() ? lastTest : undefined
  const models = p.models.join('\n')
  useEffect(() => {
    if (!p.models.includes(model)) pick(p.models[0] || '')
  }, [models])
  useEffect(() => {
    if (p.credential && saved) void refreshKeys(workspace, [saved])
  }, [workspace, saved?.id, saved?.credential, saved?.url])
  const state = providerState(p, workspace, useProviders())
  const Icon = icons[state.tone as keyof typeof icons]
  const clearTest = () =>
    useProviders.setState((s) => {
      const tests = { ...s.tests }
      delete tests[ref]
      return { tests }
    })
  const key = async (remove = false) => {
    if (remove && !(await confirmAction('Remover a chave deste endereço do cofre do sistema?', 'Remover')))
      return
    await call('credential', {
      ...target(workspace, p),
      value: remove ? undefined : secret,
      delete: remove,
    })
    setDraft({ ref, value: '' })
    clearTest()
    await refreshKeys(workspace, [p])
    message(remove ? 'Chave removida do cofre.' : 'Chave salva no cofre do sistema.')
  }
  const run = async () => {
    working(true)
    try {
      const result = await call<Outcome>('testProvider', { ...target(workspace, p), model, value: secret })
      useProviders.setState((s) => ({ tests: { ...s.tests, [ref]: { ...result, model: model.trim() } } }))
    } catch (e) {
      fail(e)
    } finally {
      working(false)
    }
  }
  const price = (field: 'inputPrice' | 'outputPrice', label: string) => (
    <Field label={label}>
      <input
        type="number"
        min="0"
        step="any"
        placeholder="Desconhecido"
        value={p[field] ?? ''}
        onChange={(e) => change({ ...p, [field]: e.target.value ? Number(e.target.value) : null })}
      />
    </Field>
  )
  return (
    <>
      <p className={'state-badge large ' + state.tone}>
        <Icon size={15} aria-hidden="true" /> Estado: <b>{state.label}</b>
      </p>
      <Field
        label="Endereço do provedor (compatível com OpenAI)"
        hint="O runtime ADE usa /chat/completions com streaming. Use HTTPS para endereços remotos."
      >
        <input value={p.url} onChange={(e) => change({ ...p, url: e.target.value })} />
      </Field>
      <Field label="Modelos" hint="Um identificador por linha.">
        <Lines values={p.models} change={(models) => change({ ...p, models })} />
      </Field>
      <section aria-labelledby="provider-key">
        <h3 id="provider-key">Chave de API</h3>
        <label className="check">
          <input
            type="checkbox"
            checked={!!p.credential}
            onChange={(e) => change({ ...p, credential: e.target.checked ? p.id : '' })}
          />
          Este endereço exige chave de API
        </label>
        {p.credential && (
          <>
            <div className="row">
              <input
                type="password"
                autoComplete="off"
                aria-label="Chave de API"
                placeholder={
                  stored === true ? 'Chave salva. Digite outra para substituir.' : 'Cole a chave de API'
                }
                value={secret}
                disabled={busy}
                onChange={(e) => {
                  setDraft({ ref, value: e.target.value })
                  clearTest()
                }}
              />
              <Button
                icon={KeyRound}
                disabled={!secret || unsaved || busy}
                onClick={() => void key().catch(fail)}
              >
                Salvar chave
              </Button>
              <IconButton
                title="Remover chave"
                icon={Trash2}
                disabled={stored !== true || unsaved || busy}
                onClick={() => void key(true).catch(fail)}
              />
            </div>
            <small>
              {unsaved
                ? 'Salve o provedor antes de gravar a chave. '
                : stored === 'unavailable'
                  ? 'Desbloqueie o cofre ou verifique o serviço de credenciais e reabra o provedor. '
                  : stored === undefined
                    ? 'Consultando o cofre. '
                    : stored
                      ? 'Há uma chave no cofre do sistema. '
                      : 'Nenhuma chave salva. '}
              Ela nunca volta para a tela.
            </small>
            <SettingMeta id="credential" />
            <details>
              <summary>Referência da chave</summary>
              <Field label="Referência" hint="Identifica a chave no cofre junto com a URL.">
                <input
                  value={p.credential}
                  onChange={(e) => change({ ...p, credential: e.target.value })}
                />
              </Field>
            </details>
          </>
        )}
      </section>
      <section aria-labelledby="provider-test">
        <h3 id="provider-test">Testar conexão</h3>
        <div className="row">
          {p.models.length ? (
            <Select
              label="Modelo do teste"
              value={model}
              options={p.models.map((m) => ({ id: m, name: m }))}
              onChange={pick}
              disabled={busy}
            />
          ) : (
            <input
              aria-label="Modelo do teste"
              placeholder="Nome do modelo"
              value={model}
              disabled={busy}
              onChange={(e) => pick(e.target.value)}
            />
          )}
          <Button icon={Plug} busy={busy} disabled={unsaved || !model.trim()} onClick={() => void run()}>
            Testar conexão
          </Button>
        </div>
        <small>
          {unsaved
            ? 'Salve o provedor para testar. '
            : 'Envia uma mensagem mínima ao endereço salvo e pode consumir poucos tokens. '}
          {secret && 'O teste usa a chave digitada, sem gravá-la.'}
        </small>
        <div role="status" aria-live="polite" className="provider-result">
          {test && (
            <p className={'state-badge ' + (test.ok ? 'ok' : 'bad')}>
              {test.ok ? (
                <CircleCheck size={14} aria-hidden="true" />
              ) : (
                <CircleAlert size={14} aria-hidden="true" />
              )}{' '}
              {scrub(test.message)} {test.status ? 'HTTP ' + test.status + ' · ' : ''}
              {test.ms} ms · {test.model}
            </p>
          )}
        </div>
      </section>
      <details>
        <summary>Custos (opcional)</summary>
        <div className="form-grid">
          {price('inputPrice', 'US$ por milhão de tokens de entrada')}
          {price('outputPrice', 'US$ por milhão de tokens de saída')}
        </div>
      </details>
    </>
  )
}
