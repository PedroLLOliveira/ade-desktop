import { expect, it } from 'vitest'
import { guardTerminalComposition } from './terminalInput'

it('ignora apenas o fim duplicado de uma tecla morta já tratada pelo terminal', () => {
  const textarea = new EventTarget() as HTMLTextAreaElement
  const dispose = guardTerminalComposition(textarea)
  let ends = 0
  textarea.addEventListener('compositionend', () => ends++)
  const commit = (keyCode: number, inputType = 'insertFromComposition') => {
    textarea.dispatchEvent(Object.assign(new Event('keydown'), { keyCode }))
    textarea.dispatchEvent(Object.assign(new Event('input'), { inputType }))
    textarea.dispatchEvent(new Event('compositionend'))
  }
  commit(229)
  expect(ends).toBe(0)
  textarea.dispatchEvent(new Event('compositionstart'))
  commit(229)
  commit(0)
  commit(229, 'insertText')
  expect(ends).toBe(3)
  dispose()
  commit(229)
  expect(ends).toBe(4)
})
