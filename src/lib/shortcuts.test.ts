import { expect, it } from 'vitest'
import { keyChord, shortcutError } from './shortcuts'

it('normalizes modifiers, letters and the layout-independent terminal key', () => {
  expect(keyChord({ ctrlKey: true, altKey: true, key: 'j' } as KeyboardEvent)).toBe('Ctrl Alt J')
  expect(keyChord({ metaKey: true, shiftKey: true, code: 'Backquote', key: '~' } as KeyboardEvent)).toBe(
    'Ctrl Shift `',
  )
})

it('rejects duplicates and preserves native editing and window shortcuts', () => {
  expect(shortcutError('Ctrl S', ['Ctrl S'])).toMatch(/atribuída/)
  expect(shortcutError('Ctrl C', [])).toMatch(/reservada/)
  expect(shortcutError('Tab', [])).toBeTruthy()
  expect(shortcutError('Ctrl Alt J', ['Ctrl S'])).toBeUndefined()
})
