import { describe, it, expect } from 'vitest'
import { excerptFrom, replaceExcerpt, replacement } from './excerpts'

describe('Trechos do editor', () => {
  it('preserva posições UTF-16, mudanças locais e CRLF', async () => {
    const current = '// 🪐\r\nx\r\ny'
    const start = current.indexOf('x')
    const excerpt = await excerptFrom('a.ts', current, start, start + 3)
    expect(excerpt.line).toBe(2)
    expect(excerpt.text).toBe('x\r\n')
    expect(JSON.stringify(excerpt)).not.toContain('🪐')
    const result = replacement('```ts\na\nb\n```', excerpt)
    expect(await replaceExcerpt(current, excerpt, result)).toBe('// 🪐\r\na\r\nb\r\ny')
    await expect(replaceExcerpt(current + '!', excerpt, result)).rejects.toThrow(/mudou/)
  })
  it('rejeita trechos vazios e limita o tamanho em bytes', async () => {
    await expect(excerptFrom('a.rs', '', 0, 0)).rejects.toThrow(/Selecione/)
    await expect(excerptFrom('a.rs', 'ã'.repeat(32769), 0, 32769)).rejects.toThrow(/64 KiB/)
  })
})
