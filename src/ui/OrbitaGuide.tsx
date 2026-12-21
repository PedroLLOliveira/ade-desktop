import { useState } from 'react'
import { Orbit } from 'lucide-react'
import { call, describe } from '../lib/bridge'
import {
  fail,
  get,
  layout,
  navigate,
  newTask,
  openFile,
  openTaskReview,
  openTaskRuns,
  openTerminal,
  reload,
  useApp,
} from '../lib/store'
import type { Config, Named, TextFile } from '../lib/types'
import { Button } from './common'
import { ConfigImport } from './ConfigImport'
import { AdjustmentButton } from './RunAdjustment'

const steps = [
  ['Conhecer o editor', 'Abra src/orbita.mjs. As abas alternam entre o código e o README.'],
  [
    'Executar uma tarefa local',
    'Prepare a tarefa local. Se o guia pedir uma importação, revise o roteiro antes de prosseguir. Em Ver contexto, autorize o projeto se concordar. Depois escolha Executar tarefa.',
  ],
  [
    'Acompanhar o agente',
    'Abra a execução e acompanhe a saída. Quando o agente pedir node --test, confira o comando e escolha Permitir uma vez.',
  ],
  [
    'Pedir ajuste',
    'Após a execução, abra Pedir ajuste e escreva “Inclua um teste para altitude infinita”. Prepare uma nova tentativa, volte ao editor e execute pela prévia. Autorize a verificação para concluir.',
  ],
  [
    'Revisar alterações',
    'Abra a proposta e confira tests/limites.test.mjs e os testes. Em Comparar com, escolha a tentativa anterior. Volte à base original para comentar.',
  ],
  [
    'Comentar uma linha e pedir correção',
    'Selecione uma linha adicionada, clique em Comentar e escreva “Cubra altitude NaN”. Marque o comentário para correção e use Solicitar ajustes à IA. Confira a prévia, envie e autorize a verificação na conversa.',
  ],
  [
    'Aprovar a implementação',
    'Abra a proposta corrigida, revise os trechos e use Aprovar e gravar. É nessa confirmação que o arquivo chega à pasta do Órbita.',
  ],
  [
    'Executar os testes',
    'Abra o terminal do projeto, digite node --test e confira o resultado com o arquivo já gravado.',
  ],
]

export function OrbitaGuide() {
  const step = useApp((s) => s.layout.orbitaStep)
  const node = useApp((s) => s.boot?.tools.node)
  const workspace = useApp((s) => s.workspace?.id)
  const config = useApp((s) => s.config)
  const run = useApp((s) => s.runs.find((r) => r.runtime === 'roteiro' && r.profile === 'contrato'))
  const [collapsed, collapse] = useState(false)
  const [incoming, show] = useState<string>()
  const [error, setError] = useState('')
  const [busy, working] = useState(false)
  if (step === undefined || !workspace || !config) return null
  const done = step >= steps.length
  const current = Math.min(steps.length - 1, Math.max(0, step))
  const [title, instruction] = steps[current]
  const configured =
    config.agents.some((a) => a.id === 'limites' && a.runtime === 'roteiro') &&
    config.profiles.some((p) => p.id === 'contrato') &&
    config.adapters.some(
      (a) => a.id === 'roteiro' && !a.disabled && a.command.join(' ') === 'node .ade/tutorial.mjs',
    )
  const move = (orbitaStep: number) => {
    setError('')
    layout({ orbitaStep })
  }
  const load = async () => {
    working(true)
    setError('')
    try {
      const file = await call<TextFile>('read', { workspace, root: 0, path: '.ade/tutorial.json' })
      const source = await call<Config>('validateConfig', { workspace, config: JSON.parse(file.content) })
      const current = get().config
      if (get().workspace?.id !== workspace || !current) return
      const merge = <T extends Named>(saved: T[], additions: T[]) => [
        ...saved.filter((item) => !additions.some((addition) => addition.id === item.id)),
        ...additions,
      ]
      show(
        JSON.stringify(
          {
            ...current,
            agents: merge(current.agents, source.agents),
            profiles: merge(current.profiles, source.profiles),
            adapters: merge(current.adapters, source.adapters),
          },
          null,
          2,
        ),
      )
    } catch (e) {
      setError(describe(e))
    } finally {
      working(false)
    }
  }
  const prepare = () =>
    newTask(
      {
        root: 0,
        intent: 'implement',
        mode: 'isolated',
        environment: 'local',
        agent: 'limites',
        profile: 'contrato',
        runtime: 'roteiro',
        provider: '',
        model: '',
        prompt: 'Teste uma altitude negativa',
      },
      { navigateTo: 'editor' },
    )
  return (
    <section className="orbita-guide" aria-label="Roteiro do Órbita">
      <div className="row wrap">
        <Button
          className="flat"
          icon={Orbit}
          aria-expanded={!collapsed}
          aria-controls="orbita-step"
          onClick={() => collapse(!collapsed)}
        >
          Roteiro do Órbita
        </Button>
        <span role="status">
          {done ? 'Roteiro concluído' : `${current + 1} de ${steps.length} · ${title}`}
        </span>
      </div>
      <div id="orbita-step" hidden={collapsed}>
        {!done && <p>{instruction}</p>}
        {!done && current <= 1 && (
          <p>
            O exemplo usa Node.js e um roteiro fixo, sem modelo ou chave. Abrir a pasta apenas mostra os
            arquivos.
          </p>
        )}
        {!done && current === 1 && !node && (
          <p role="alert">
            Node.js não foi encontrado. Instale-o, deixe o executável node no PATH e reabra o ADE se
            necessário.
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="row wrap">
          {!done && current === 0 && (
            <Button onClick={() => void openFile({ root: 0, path: 'src/orbita.mjs' }).catch(fail)}>
              Abrir código
            </Button>
          )}
          {!done && current === 1 && (
            <>
              {!node && (
                <Button onClick={() => void reload().catch(fail)}>Verificar Node.js novamente</Button>
              )}
              {!configured && (
                <Button busy={busy} onClick={() => void load()}>
                  Importar e revisar roteiro
                </Button>
              )}
              {configured && (
                <Button disabled={!node} onClick={prepare}>
                  Preparar tarefa local
                </Button>
              )}
            </>
          )}
          {!done && current === 2 && run && (
            <Button onClick={() => openTaskRuns(undefined, run.id, 'conversation')}>Abrir execução</Button>
          )}
          {!done && current === 3 && run && (
            <>
              <AdjustmentButton target={{ id: run.id, workspace, taskId: run.taskId || undefined }} />
              <Button onClick={() => navigate('editor')}>Voltar ao editor</Button>
            </>
          )}
          {!done && current >= 4 && current <= 6 && run && (
            <Button onClick={() => openTaskReview(run.id)}>Abrir proposta</Button>
          )}
          {!done && current === 7 && (
            <Button onClick={() => void openTerminal(true).catch(fail)}>Abrir terminal do Órbita</Button>
          )}
          {step > 0 && (
            <Button className="flat" onClick={() => move(step - 1)}>
              Voltar no roteiro
            </Button>
          )}
          {!done && (
            <Button className="flat" disabled={current === 1 && !run} onClick={() => move(step + 1)}>
              {current === steps.length - 1 ? 'Concluir roteiro' : 'Avançar no roteiro'}
            </Button>
          )}
        </div>
      </div>
      {incoming !== undefined && (
        <ConfigImport initial={incoming} onClose={() => show(undefined)} onDone={() => show(undefined)} />
      )}
    </section>
  )
}
