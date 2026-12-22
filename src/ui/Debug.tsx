import { useState } from 'react'
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Braces,
  Bug,
  CornerDownRight,
  Pause,
  Play,
  Settings2,
  Square,
} from 'lucide-react'
import { dap, debugStart, debugStop, useDebug } from '../lib/protocol'
import { fail, get, openFile, set, settings, useApp } from '../lib/store'
import { Button, Empty, Field, IconButton, Select, TrustNotice } from './common'

export default function Debug() {
  const config = useApp((s) => s.config!)
  const options = config.adapters.filter((a) => a.kind === 'dap' && !a.disabled)
  const [id, choose] = useState(options[0]?.id || '')
  const [program, setProgram] = useState('')
  const d = useDebug()
  const step = (method: string) => void dap(method).catch(fail)
  function go(file: string | undefined, line: number) {
    if (!file) return
    const s = get()
    const env = config.environments.find((e) => e.id === d.environment)
    if (!env) return
    const root =
      (env.kind === 'docker' ? '/workspace' : env.path || s.workspace!.roots[d.root]).replaceAll(
        '\\',
        '/',
      ) + '/'
    if (file.replaceAll('\\', '/').startsWith(root))
      void openFile({ root: d.root, path: file.slice(root.length) }, line)
  }
  return (
    <>
      <div className="side-head">
        <b>Depuração</b>
        <div className="grow" />
        <IconButton icon={Settings2} title="Configurar adaptadores" onClick={() => settings('adapters')} />
      </div>
      <div className="debug scroll">
        <TrustNotice />
        {options.length ? (
          <>
            <Field label="Adaptador DAP">
              <Select
                label="Depurador"
                value={id}
                options={options}
                onChange={choose}
                disabled={!!d.active}
              />
            </Field>
            <Field label="Programa" hint="Caminho do executável ou script na raiz.">
              <input
                value={program}
                onChange={(e) => setProgram(e.target.value)}
                disabled={!!d.active}
                placeholder="Arquivo aberto"
              />
            </Field>
            <Field label="Pontos de parada" hint="Linhas do arquivo aberto, separadas por vírgula.">
              <input
                placeholder="8, 16"
                value={d.breakpoints}
                onChange={(e) => useDebug.setState({ breakpoints: e.target.value })}
                disabled={!!d.active}
              />
            </Field>
            {!d.active ? (
              <Button
                className="primary"
                icon={Play}
                disabled={d.busy}
                onClick={() => void debugStart(id, program).catch(fail)}
              >
                {d.busy ? 'Iniciando…' : 'Depurar arquivo'}
              </Button>
            ) : (
              <div className="row">
                <IconButton
                  title={d.stopped ? 'Continuar' : 'Pausar'}
                  icon={d.stopped ? Play : Pause}
                  onClick={() => step(d.stopped ? 'continue' : 'pause')}
                />
                <IconButton
                  title="Próxima linha"
                  icon={CornerDownRight}
                  onClick={() => step('next')}
                  disabled={!d.stopped}
                />
                <IconButton
                  title="Entrar"
                  icon={ArrowDownToLine}
                  onClick={() => step('stepIn')}
                  disabled={!d.stopped}
                />
                <IconButton
                  title="Sair"
                  icon={ArrowUpFromLine}
                  onClick={() => step('stepOut')}
                  disabled={!d.stopped}
                />
                <IconButton title="Parar" icon={Square} onClick={() => void debugStop().catch(fail)} />
              </div>
            )}
            {d.frames.length > 0 && <h3>Pilha de chamadas</h3>}
            {d.frames.map((f) => (
              <button key={f.id} className="stack-frame" onClick={() => go(f.source?.path, f.line)}>
                {f.name} · {f.line}
              </button>
            ))}
            {d.output && <pre>{d.output}</pre>}
          </>
        ) : (
          <Empty
            icon={Bug}
            title="Depurar código"
            action={<Button onClick={() => settings('adapters')}>Adicionar adaptador</Button>}
          >
            Configure um servidor DAP para iniciar o arquivo aberto.
          </Empty>
        )}
        <h3>Servidor de linguagem</h3>
        <Button icon={Braces} onClick={() => set({ palette: 'symbols' })}>
          Símbolos do arquivo
        </Button>
      </div>
    </>
  )
}
