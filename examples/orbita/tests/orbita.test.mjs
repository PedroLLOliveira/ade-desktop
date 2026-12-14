import { test } from 'node:test'
import assert from 'node:assert/strict'
import { listarOrbitas, periodoOrbital } from '../src/orbita.mjs'

test('calcula uma órbita baixa', () => {
  assert.equal(periodoOrbital(408), 93)
})

test('ordena as órbitas por duração crescente', () => {
  const periodos = listarOrbitas().map(item => item.minutos)
  assert.deepEqual(periodos, [...periodos].sort((a, b) => a - b))
})
