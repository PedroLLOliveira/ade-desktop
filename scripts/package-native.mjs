import { spawnSync } from 'node:child_process'
import { env } from './toolchain.mjs'

const platforms = {
  win32: { bundle: 'nsis', cli: 'ade.exe' },
  darwin: { bundle: 'app,dmg', cli: 'ade' },
}
const platform = platforms[process.platform]
if (!platform)
  throw Error('Execute a distribuição nativa em Windows ou macOS. No Linux use npm run package:linux.')
function run(exe, args) {
  const result = spawnSync(exe, args, { stdio: 'inherit', env })
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}
run('cargo', ['build', '--locked', '--release', '-p', 'ade-cli'])
const config = { bundle: { resources: { ['../target/release/' + platform.cli]: 'bin/' + platform.cli } } }
run(process.execPath, [
  'scripts/tauri.mjs',
  'build',
  '--bundles',
  process.argv[2] ?? platform.bundle,
  '--config',
  JSON.stringify(config),
  '--',
  '--locked',
])
