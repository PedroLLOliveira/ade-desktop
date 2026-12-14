import { spawnSync } from 'node:child_process'
import { env } from './toolchain.mjs'
const result = spawnSync(
  process.execPath,
  ['node_modules/@tauri-apps/cli/tauri.js', ...process.argv.slice(2)],
  { stdio: 'inherit', env },
)
if (result.error) throw result.error
process.exit(result.status ?? 1)
