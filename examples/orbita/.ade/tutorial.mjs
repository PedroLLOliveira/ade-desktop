// Roteiro fixo do Órbita. A entrada só escolhe um dos casos previstos.
import { readFile, writeFile } from 'node:fs/promises'

process.stdin.setEncoding('utf8')
let request = ''
for await (const chunk of process.stdin) request += chunk
const task = request.split('\nTarefa:\n').at(-1).toLowerCase()
const comments = request.match(/^<comentarios_revisao\b[^>]*>[\s\S]*?<\/comentarios_revisao>/m)?.[0] ?? ''
const target = 'tests/limites.test.mjs'
const contract = await readFile('docs/contrato.md', 'utf8')
if (!contract.includes('RangeError'))
  throw new Error('O exercício requer a regra de RangeError do contrato.')

const first = `import { test } from 'node:test'
import assert from 'node:assert/strict'
import { periodoOrbital } from '../src/orbita.mjs'

test('rejeita uma altitude negativa', () => {
  assert.throws(() => periodoOrbital(-1), RangeError)
})

test('aceita altitude zero', () => {
  assert.ok(Number.isInteger(periodoOrbital(0)))
})
`
const adjustment =
  first +
  `
test('rejeita altitude infinita', () => {
  assert.throws(() => periodoOrbital(Infinity), RangeError)
})
`
const corrected =
  adjustment +
  `
test('rejeita altitude NaN', () => {
  assert.throws(() => periodoOrbital(NaN), RangeError)
})
`

if (/cubra altitude nan/i.test(comments)) {
  await advance(adjustment, corrected, 'Incluí o caso de altitude NaN pedido na revisão.')
} else if (task.includes('altitude infinita')) {
  await advance(first, adjustment, 'Incluí o caso de altitude infinita na proposta.')
} else if (task.includes('altitude negativa')) {
  try {
    await writeFile(target, first, { flag: 'wx' })
    console.log('Criei testes para altitude negativa e zero. Confira o comando node --test.')
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    console.log('O arquivo de teste já existe. Mantive o conteúdo atual.')
  }
} else {
  console.log('Este roteiro atende aos pedidos apresentados em Roteiro do Órbita.')
}

async function advance(expected, next, message) {
  const current = await readFile(target, 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (current !== expected) {
    throw new Error('Use a proposta anterior do roteiro. O arquivo de teste foi preservado.')
  }
  await writeFile(target, next)
  console.log(message)
}
