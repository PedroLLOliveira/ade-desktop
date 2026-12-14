import { spawnSync } from 'node:child_process'
import { env } from './toolchain.mjs'

const result = spawnSync('cargo', process.argv.slice(2), { stdio: 'inherit', env })
if (result.error) throw result.error
process.exit(result.status ?? 1)
