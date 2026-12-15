// Executores controlados do Canteiro de Obras no exemplo Órbita.
import { readFile, writeFile } from 'node:fs/promises'

process.stdin.setEncoding('utf8')
let request = ''
for await (const chunk of process.stdin) request += chunk
const role = process.argv[2]
const target = 'tests/canteiro-altitude.test.mjs'
const contract = await readFile('docs/contrato.md', 'utf8')
if (!contract.includes('RangeError')) {
  throw new Error('O contrato não contém a regra de RangeError usada no exercício.')
}
if (role === 'engenheiro') {
  console.log('Plano: rejeitar altitude negativa com RangeError e aceitar altitude zero sem alterar a API.')
} else if (role === 'servente') {
  const entries = JSON.parse(request.trimEnd().split('\n').at(-1))
  const patch = entries.find(({ item }) => item.kind === 'patch')?.content || ''
  const checks = JSON.parse(entries.find(({ item }) => item.kind === 'checks')?.content || '[]')
  if (!patch.includes('tests/canteiro-altitude.test.mjs') || !checks.some(({ code }) => code === 0)) {
    throw new Error('A revisão exige o patch dos testes e uma verificação bem-sucedida.')
  }
  console.log('Patch e verificação conferidos. Abra a entrega do Pedreiro em Revisão antes de aplicar.')
} else if (role === 'pedreiro') {
  if (!request.includes('Plano: rejeitar altitude negativa')) throw new Error('O plano é obrigatório.')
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
} else {
  throw new Error('Papel desconhecido no exemplo Canteiro.')
}
