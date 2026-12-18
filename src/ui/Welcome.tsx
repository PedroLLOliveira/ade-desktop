import { useState } from 'react'
import { binding } from '../lib/shortcuts'
import {
  ArrowUpRight,
  Blocks,
  Box,
  ChevronRight,
  CodeXml,
  Files,
  Folder,
  FolderOpen,
  FolderPlus,
  GitBranch,
  History,
  Layers3,
  Orbit,
  Plus,
  Settings2,
  SquareTerminal,
  Workflow,
} from 'lucide-react'
import {
  activate,
  canLeave,
  createWorkspace,
  fail,
  get,
  openWorkspace,
  sample,
  set,
  settings,
  timestamp,
  useApp,
} from '../lib/store'
import { Button } from './common'

const actions = [
  { label: 'Abrir projeto existente', icon: FolderOpen, shortcut: 'Ctrl O', run: () => openWorkspace() },
  { label: 'Criar projeto', icon: FolderPlus, shortcut: '', run: createWorkspace },
  { label: 'Abrir várias pastas', icon: Files, shortcut: '', run: () => openWorkspace(undefined, true) },
]
export function Welcome() {
  const boot = useApp((s) => s.boot)
  const [skipped, skip] = useState(() => localStorage.getItem('ade:skip-intro') === 'true')
  const configure = async () => {
    await openWorkspace()
    if (get().workspace) settings('providers')
  }
  return (
    <main className="welcome scroll" id="conteudo-principal" tabIndex={-1} aria-label="Início">
      <div className="welcome-inner">
        {!skipped && (
          <div className="welcome-hero">
            <div className="hero-copy">
              <div className="eyebrow">
                <span className="tiny-mark" />
                ADE <span className="muted">/</span> DESKTOP
              </div>
              <h1>Seu espaço de trabalho</h1>
              <p>Edite código, coordene agentes e revise mudanças.</p>
            </div>
            <div className="hero-graphic" aria-hidden>
              <svg viewBox="0 0 260 140" fill="none">
                <path
                  d="M0 72H60L92 40H168L198 70H260M36 112H89L126 75H220M85 0V26L132 73L189 130"
                  stroke="currentColor"
                  strokeWidth="1.2"
                />
                <circle cx="60" cy="72" r="3" />
                <circle cx="168" cy="40" r="3" />
                <circle cx="88" cy="112" r="3" />
              </svg>
              <div className="graph-node left">
                <CodeXml size={19} />
              </div>
              <div className="graph-node center">
                <Layers3 size={28} />
              </div>
              <div className="graph-node right">
                <Workflow size={18} />
              </div>
            </div>
          </div>
        )}
        <div className="welcome-main">
          <section>
            <h2>Começar</h2>
            {actions.map(({ icon: Icon, label, shortcut, run }) => (
              <button key={label} className="welcome-action" onClick={() => void run().catch(fail)}>
                <Icon size={18} />
                <span>{label}</span>
                {shortcut ? <kbd>{shortcut}</kbd> : <ChevronRight size={15} />}
              </button>
            ))}
            <button className="example-link" onClick={() => void sample().catch(fail)}>
              <Orbit size={20} />
              <span>
                <strong>Experimentar o ADE sem chave</strong>
                <small>Órbita · roteiro local com Node.js</small>
              </span>
              <ArrowUpRight size={15} />
            </button>
            {!skipped && (
              <>
                <button className="welcome-action" onClick={() => void configure().catch(fail)}>
                  <Settings2 size={18} />
                  <span>
                    Configurar minha IA <small>Escolha o projeto dos provedores</small>
                  </span>
                  <ChevronRight size={15} />
                </button>
                <Button
                  className="flat"
                  onClick={() => {
                    localStorage.setItem('ade:skip-intro', 'true')
                    skip(true)
                  }}
                >
                  Pular introdução
                </Button>
              </>
            )}
          </section>
          <section>
            <h2>Recentes</h2>
            {boot?.recent.length ? (
              <div className="recent-list">
                {boot.recent.slice(0, 4).map((w) => (
                  <button
                    key={w.id}
                    title={w.roots.join('\n')}
                    onClick={() =>
                      void canLeave()
                        .then((ok) => (ok ? activate(w.id) : undefined))
                        .catch(fail)
                    }
                  >
                    <Folder size={18} />
                    <span>
                      <strong>{w.name}</strong>
                      <small>{w.roots[0]}</small>
                    </span>
                    <time>{timestamp(w.updated).split(',')[0]}</time>
                  </button>
                ))}
                {boot.recent.length > 4 && (
                  <Button className="flat" onClick={() => set({ palette: 'workspace' })}>
                    Ver todos
                  </Button>
                )}
              </div>
            ) : (
              <div className="recent-blank">
                <History size={25} strokeWidth={1.4} />
                <b>Nenhum projeto recente</b>
                <span>As pastas que você abrir aparecerão aqui.</span>
              </div>
            )}
          </section>
        </div>
        <section className="welcome-tools">
          <h2>Ferramentas locais</h2>
          <div>
            {[
              { icon: GitBranch, id: 'git', name: 'Git' },
              { icon: Box, id: 'docker', name: 'Docker' },
              { icon: Blocks, id: 'claude', name: 'Claude Code' },
              { icon: SquareTerminal, id: 'opencode', name: 'OpenCode' },
              { icon: CodeXml, id: 'codex', name: 'Codex' },
            ].map(({ id, name, icon: Icon }) => (
              <span title={boot?.tools[id] || 'Executável ausente no PATH'} key={id}>
                <Icon size={15} />
                {name}
                <i className={boot?.tools[id] ? 'available' : ''} />
              </span>
            ))}
          </div>
        </section>
      </div>
    </main>
  )
}
export function EditorHome() {
  const options = useApp((s) => s.layout)
  return (
    <div className="editor-home">
      <div className="home-logo">
        <span className="tiny-mark" />
      </div>
      <h2>{get().workspace?.name}</h2>
      <button onClick={() => set({ palette: 'files' })}>
        <Files size={15} />
        Buscar arquivo <kbd>{binding('Ctrl P', options)}</kbd>
      </button>
      <button onClick={() => set({ palette: 'commands' })}>
        <Plus size={15} />
        Paleta de comandos <kbd>{binding('Ctrl K', options)}</kbd>
      </button>
      <button onClick={() => void openWorkspace(undefined, true, true).catch(fail)}>
        <FolderPlus size={15} />
        Adicionar pasta
      </button>
    </div>
  )
}
