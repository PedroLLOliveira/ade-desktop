import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const suite = JSON.parse(await readFile(new URL('./suite.json', import.meta.url), 'utf8'))
const task = suite.cases.find(({ id }) => id === process.argv[2])
assert.ok(task, 'Caso definido na suíte')
assert.deepEqual(JSON.parse(await readFile(task.path, 'utf8')), task.expected)
console.log('Conteúdo aprovado pelo teste versionado')
