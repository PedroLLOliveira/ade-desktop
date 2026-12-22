import { expect, test } from 'vitest'
import { outputDelay } from './liveOutput'

test('agrupa texto de uma resposta sem atrasar a leitura quando o editor está ocioso', () => {
  expect(outputDelay(10, 10, -Infinity)).toBe(80)
  expect(outputDelay(10, 90, -Infinity)).toBe(0)
})

test('deixa a edição aparecer e limita a espera com digitação contínua', () => {
  expect(outputDelay(10, 90, 75)).toBe(65)
  expect(outputDelay(10, 155, 135)).toBe(60)
  expect(outputDelay(10, 215, 210)).toBe(45)
  expect(outputDelay(10, 260, 260)).toBe(0)
  expect(outputDelay(10, 390, 385)).toBe(0)
})
