import type { EditorExcerpt } from './types'

export async function bufferHash(text: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function excerptFrom(
  path: string,
  content: string,
  start: number,
  end: number,
): Promise<EditorExcerpt> {
  if (start < 0 || end <= start || end > content.length)
    throw Error('Selecione um trecho do código para enviar ao agente.')
  const text = content.slice(start, end)
  if (new TextEncoder().encode(text).length > 65536) throw Error('Selecione um trecho de até 64 KiB.')
  const line = content.slice(0, start).split('\n').length
  return { path, text, start, line, hash: await bufferHash(content) }
}

export function replacement(answer: string, excerpt: EditorExcerpt) {
  const fenced = answer.match(/^\s*```[^\r\n]*\r?\n([\s\S]*?)\r?\n```\s*$/)
  let content = fenced?.[1] ?? answer
  if (excerpt.text.endsWith('\n') && !content.endsWith('\n')) content += '\n'
  return content
}

export async function replaceExcerpt(content: string, excerpt: EditorExcerpt, proposal: string) {
  const { start, text, hash } = excerpt
  const end = start + text.length
  if (content.slice(start, end) !== text || (await bufferHash(content)) !== hash)
    throw Error('O código mudou desde a seleção. Selecione o trecho novamente para preservar suas edições.')
  const ending = content.includes('\r\n') ? '\r\n' : '\n'
  const next = content.slice(0, start) + proposal.replace(/\r?\n/g, ending) + content.slice(end)
  if (next.includes('\0') || new TextEncoder().encode(next).length > 4 * 1024 * 1024)
    throw Error('A alteração precisa ser um texto de até 4 MiB.')
  return next
}
