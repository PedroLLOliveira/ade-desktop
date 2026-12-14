// Roteiro local para a primeira revisão. Não consulta um modelo ou a rede.
import { readFile, writeFile } from 'node:fs/promises'

process.stdin.setEncoding('utf8')
let request = ''
for await (const chunk of process.stdin) request += chunk
const target = 'tests/limites.test.mjs'
const contract = await readFile('docs/contrato.md', 'utf8')
if (!contract.includes('RangeError')) {
  throw new Error('O contrato não contém a regra de RangeError usada no exercício.')
}
if (!request.toLowerCase().includes('negativa')) {
  console.log('Este roteiro local tem uma tarefa fixa. Peça “Teste uma altitude negativa” em Cópia isolada.')
} else {
  const test = `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { periodoOrbital } from '../src/orbita.mjs'

test('rejeita uma altitude negativa', () => {
  assert.throws(() => periodoOrbital(-1), RangeError)
})

test('aceita altitude zero', () => {
  assert.ok(Number.isInteger(periodoOrbital(0)))
})
`
  try {
    await writeFile(target, test, { flag: 'wx' })
    console.log('Criei dois testes em ' + target + '. Verifique a proposta com node --test em Revisão.')
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    console.log('O arquivo ' + target + ' já existe. Mantive o conteúdo atual.')
  }
}
