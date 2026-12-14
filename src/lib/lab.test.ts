import { expect, it } from 'vitest'
import { comparisonKey, previousResults } from './lab'
import type { Evaluation } from './types'

const sample = { id: 'planet', name: 'Planet', input: 'number 4', expected: 'Mars' }
const result: Evaluation = {
  id: 'a',
  ts: 1,
  run: 'one',
  caseId: sample.id,
  passed: true,
  version: 'p1',
  agent: 'nova',
  reason: 'ok',
  comparison: 'set1',
}

it('identifies changed inputs, expected answers and criteria independently of the display name', async () => {
  const key = await comparisonKey(sample, 'matches')
  expect(await comparisonKey({ ...sample, name: 'Planet 4' }, 'matches')).toEqual(key)
  expect(await comparisonKey({ ...sample, input: 'number 5' }, 'matches')).not.toEqual(key)
  expect(await comparisonKey({ ...sample, expected: 'Jupiter' }, 'matches')).not.toEqual(key)
  expect(await comparisonKey(sample, 'judge')).not.toEqual(key)
})
it('only compares equivalent, conclusive results across prompt versions', () => {
  const rows = [
    { ...result, id: 'b', version: 'p2', passed: false },
    { ...result, id: 'c', agent: 'other' },
    { ...result, id: 'd', comparison: 'set2' },
    { ...result, id: 'e', passed: null },
    { ...result, id: 'f', comparison: undefined },
    result,
  ]
  const history = previousResults(rows)
  expect(history.get('b')).toBe(result)
  expect(history.get('c')).toBeUndefined()
  expect(history.get('d')).toBeUndefined()
  expect(history.get('f')).toBeUndefined()
})
