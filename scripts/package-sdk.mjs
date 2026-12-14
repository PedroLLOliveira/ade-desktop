import { mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

mkdirSync('artifacts', { recursive: true })
const result = spawnSync(
  process.execPath,
  [
    process.env.npm_execpath,
    'pack',
    './examples/sdk',
    '--pack-destination',
    'artifacts',
    '--ignore-scripts',
  ],
  { stdio: 'inherit' },
)
if (result.error) throw result.error
process.exitCode = result.status ?? 1
