import { useState } from 'react'
import { CodeXml } from 'lucide-react'
import { replacement, replaceExcerpt } from '../lib/excerpts'
import { basename, editTab, get, keyOf, message, openFile } from '../lib/store'
import { describe } from '../lib/bridge'
import type { Details } from '../lib/types'
import { Button, Dialog, Field } from './common'

export function ExcerptReview({ details }: { details: Details }) {
  const excerpt = details.input!.request.excerpt!
  const [draft, change] = useState<string>()
  const [pending, wait] = useState(false)
  const [error, report] = useState('')
  const rows = Math.max(4, Math.min(14, (draft || excerpt.text).split('\n').length + 2))
  const { root, workspace } = details.run
  const { path, line } = excerpt
  const close = () => {
    report('')
    change(undefined)
  }
  async function apply() {
    if (pending || !draft || get().workspace?.id !== workspace) return
    const id = keyOf({ root, path })
    const tab = get().tabs.find((t) => t.id === id)
    if (!tab) throw Error('Reabra ' + path + ' antes de substituir o trecho.')
    wait(true)
    try {
      const result = await replaceExcerpt(tab.content, excerpt, draft)
      if (get().workspace?.id !== workspace || !get().tabs.includes(tab) || tab.external)
        throw Error('Arquivo alterado. Confira o conteúdo antes de editar.')
      editTab(id, { content: result })
      close()
      await openFile(tab, line)
      message('Trecho atualizado no editor. Use Ctrl S para salvar.')
    } finally {
      wait(false)
    }
  }
  return (
    <>
      <Button
        className="primary"
        icon={CodeXml}
        onClick={() => change(replacement(details.result, excerpt))}
      >
        Comparar trecho
      </Button>
      {draft !== undefined && (
        <Dialog
          wide
          title={'Proposta para ' + basename(path) + ' · L' + line}
          onClose={close}
          actions={
            <>
              <Button onClick={close}>Cancelar</Button>
              <Button
                className="primary"
                disabled={pending || !draft || draft === excerpt.text}
                onClick={() => void apply().catch((e) => report(describe(e)))}
              >
                Substituir no editor
              </Button>
            </>
          }
        >
          <p>Apenas a seleção será substituída. Revise o resultado antes de salvar o arquivo.</p>
          {error && (
            <p role="alert" className="error-block">
              {error}
            </p>
          )}
          <div className="excerpt-compare">
            <Field label="Seleção original">
              <textarea readOnly className="code-input" rows={rows} value={excerpt.text} />
            </Field>
            <Field label="Proposta editável">
              <textarea
                className="code-input"
                rows={rows}
                value={draft}
                onChange={(e) => change(e.target.value)}
              />
            </Field>
          </div>
        </Dialog>
      )}
    </>
  )
}
