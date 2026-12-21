import type { Layout } from './types'

export function binding(base: string, options: Layout) {
  return options.shortcuts?.[base] || base
}

// Some WebViews report 229 for an IME keystroke even when isComposing is false.
export function composingText(event: KeyboardEvent) {
  return event.isComposing || event.keyCode === 229 || event.key === 'Dead' || event.key === 'Process'
}

export function keyChord(event: KeyboardEvent) {
  const key =
    event.code === 'Backquote'
      ? '`'
      : event.code === 'Equal'
        ? '='
        : event.code === 'Minus'
          ? '-'
          : event.key.length === 1
            ? event.key.toUpperCase()
            : event.key
  return `${event.ctrlKey || event.metaKey ? 'Ctrl ' : ''}${event.altKey ? 'Alt ' : ''}${event.shiftKey ? 'Shift ' : ''}${key}`
}

const reserved = new Set([
  'Ctrl A',
  'Ctrl C',
  'Ctrl V',
  'Ctrl X',
  'Ctrl Z',
  'Ctrl Shift Z',
  'Ctrl Y',
  'Ctrl F',
  'Ctrl H',
  'Ctrl R',
  'Ctrl Shift R',
  'Ctrl Tab',
  'Ctrl Shift Tab',
  'Ctrl Shift P',
  'Alt F4',
  'Ctrl Q',
])

export function shortcutError(chord: string, used: string[]) {
  if (
    !/^(?:(?:Ctrl|Alt|Shift) )*(?:[A-Z0-9`.,;=\-+/\\]|Arrow(?:Left|Right|Up|Down)|F(?:[1-9]|1[0-2]))$/.test(
      chord,
    ) ||
    !(/^(?:Ctrl|Alt) /.test(chord) || /^F\d+$/.test(chord))
  ) {
    return 'Use Ctrl ou Alt com uma tecla, ou uma tecla de função.'
  }
  if (reserved.has(chord)) return 'Combinação reservada para edição, janela ou navegação.'
  if (used.includes(chord)) return 'Esta combinação já está atribuída a outro comando.'
}
