import { useState } from 'react'
import { History } from 'lucide-react'
import { call, confirmAction } from '../lib/bridge'
import { discardDraft, draftKey, loadDrafts, useDrafts, type Draft } from '../lib/editorDrafts'
import {
  editTab,
  fail,
  fileCall,
  get,
  keyOf,
  navigate,
  newTask,
  openFile,
  selectRun,
  setReply,
  timestamp,
  useApp,
} from '../lib/store'
import type { Details, Run, TextFile } from '../lib/types'
import { Button, Dialog, IconButton } from './common'
import { Versions } from './Versions'

function inWorkspace(draft: Draft) {
  const { boot, workspace } = get()
  return draft.home === boot?.home && draft.workspace === workspace?.id
}

function checkScope(draft: Draft) {
  if (!inWorkspace(draft) || draft.folder !== get().workspace?.roots[draft.root])
    throw Error('A raiz do rascunho mudou.')
}

function title(draft: Draft) {
  if (draft.kind === 'file') return draft.source.path
  return (
    (draft.kind === 'task' ? 'Tarefa' : 'Resposta') +
    (draft.attempt ? ' · ' + draft.attempt.slice(0, 8) : '')
  )
}

type Preview = { draft: Draft; disk?: TextFile | null; error?: string }

async function previewDraft(draft: Draft): Promise<Preview> {
  checkScope(draft)
  if (draft.kind !== 'file') return { draft }
  try {
    const disk = await fileCall<TextFile | null>(draft.workspace, draft.source, 'read', { missingOk: true })
    return { draft, disk }
  } catch {
    return { draft, error: 'Não foi possível ler o arquivo atual. Confira o destino e tente novamente.' }
  }
}

async function recover({ draft, disk }: Preview) {
  checkScope(draft)
  if (draft.kind === 'file') {
    if (!disk) throw Error('O arquivo precisa estar disponível para restaurar o buffer.')
    const current = await fileCall<TextFile>(draft.workspace, draft.source, 'read')
    if (current.hash !== disk.hash) throw Error('O arquivo mudou. Abra a prévia novamente para comparar.')
    await openFile(draft.source)
    checkScope(draft)
    const id = keyOf(draft.source)
    const tab = get().tabs.find((tab) => tab.id === id)
    if (!tab || tab.remoteUnloaded) throw Error('Não foi possível abrir o arquivo.')
    if (tab.dirty && tab.content !== draft.text)
      throw Error('Salve as alterações abertas antes de restaurar.')
    editTab(id, { base: current.content, hash: current.hash, content: draft.text, external: false })
    if (current.content === draft.text) discardDraft(draft)
  } else if (draft.kind === 'reply') {
    const run = await call<Run>('run', { id: draft.attempt })
    checkScope(draft)
    if (
      run.workspace !== draft.workspace ||
      run.root !== draft.root ||
      (run.environment || 'local') !== draft.destination
    )
      throw Error('A tentativa do rascunho mudou.')
    setReply(run, draft.text)
    selectRun(run.id, true)
  } else {
    const details = draft.attempt ? await call<Details>('details', { id: draft.attempt }) : undefined
    checkScope(draft)
    if (details && details.run.workspace !== draft.workspace)
      throw Error('A tentativa pertence a outro workspace.')
    if (!get().config?.environments.some((env) => env.id === draft.destination && !env.disabled))
      throw Error('O destino da tarefa está indisponível.')
    newTask({
      ...details?.input?.request,
      root: draft.root,
      environment: draft.destination,
      workspace: draft.workspace,
      previous: draft.attempt,
      prompt: draft.text,
      sources: [],
      inputs: [],
      excerpt: undefined,
      directApproved: false,
    })
    navigate('runs')
  }
}

export function DraftsButton() {
  const workspace = useApp((state) => state.workspace?.id)
  const home = useApp((state) => state.boot?.home)
  const [open, show] = useState(false)
  // While closed only the count is visible. A keystroke edits an existing draft.
  const local = (draft: Draft) => draft.workspace === workspace && draft.home === home
  const count = useDrafts((state) => state.entries.filter(local).length)
  const drafts = useDrafts((state) => (open ? state.entries : null))
  const entries = drafts?.filter(local).sort((a, b) => b.updated - a.updated) ?? []
  const [preview, inspect] = useState<Preview>()
  const [busy, working] = useState(false)
  const close = () => {
    inspect(undefined)
    show(false)
  }
  async function run(action: () => Promise<void> | void) {
    working(true)
    try {
      await action()
    } catch (error) {
      fail(error)
    } finally {
      working(false)
    }
  }
  return (
    <>
      <IconButton
        title={count ? `Rascunhos locais (${count})` : 'Rascunhos locais'}
        icon={History}
        className={count ? 'on' : ''}
        onClick={() =>
          void run(() => {
            loadDrafts()
            show(true)
          })
        }
      />
      {open && (
        <Dialog title={preview ? title(preview.draft) : 'Rascunhos locais'} wide onClose={close}>
          <p className="muted">
            Rascunhos ficam neste dispositivo por até 7 dias após a última edição. Podem conter texto
            sensível.
          </p>
          {preview ? (
            <>
              {preview.draft.kind === 'file' &&
              preview.disk?.hash !== preview.draft.hash &&
              !preview.error ? (
                <Versions
                  base={preview.draft.base}
                  current={preview.disk?.content ?? null}
                  proposed={preview.draft.text}
                />
              ) : (
                <pre className="scroll code-input">{preview.draft.text}</pre>
              )}
              {preview.error && <p role="alert">{preview.error}</p>}
              {preview.disk === null && (
                <p role="alert">O arquivo atual foi removido. Reponha o arquivo para restaurar o buffer.</p>
              )}
              <div className="row wrap">
                <Button disabled={busy} onClick={() => inspect(undefined)}>
                  Voltar
                </Button>
                <Button
                  disabled={busy}
                  onClick={() =>
                    void run(() => {
                      discardDraft(preview.draft)
                      inspect(undefined)
                    })
                  }
                >
                  Descartar cópia
                </Button>
                <Button
                  className="primary"
                  disabled={busy || (preview.draft.kind === 'file' && !preview.disk)}
                  onClick={() =>
                    void run(async () => {
                      await recover(preview)
                      close()
                    })
                  }
                >
                  {preview.draft.kind === 'file' ? 'Restaurar no editor' : 'Restaurar texto'}
                </Button>
              </div>
            </>
          ) : (
            <>
              {!entries.length && <p>Nenhum rascunho neste workspace.</p>}
              {entries.map((draft) => (
                <div key={draftKey(draft)} className="row wrap">
                  <span className="grow">
                    {title(draft)} · {draft.folder} · {draft.destination} · {timestamp(draft.updated)}
                  </span>
                  <Button
                    disabled={busy}
                    onClick={() => void run(async () => inspect(await previewDraft(draft)))}
                  >
                    Visualizar
                  </Button>
                </div>
              ))}
              {!!entries.length && (
                <Button
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      if (
                        await confirmAction(
                          'Apagar as cópias locais de rascunhos deste workspace?',
                          'Apagar cópias',
                        )
                      )
                        entries.forEach((draft) => discardDraft(draft))
                    })
                  }
                >
                  Limpar rascunhos do workspace
                </Button>
              )}
            </>
          )}
        </Dialog>
      )}
    </>
  )
}
