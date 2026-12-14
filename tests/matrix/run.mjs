import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  writeFileSync,
  mkdtempSync,
  readFileSync,
  copyFileSync,
  chmodSync,
  existsSync,
} from 'node:fs'
import { randomBytes } from 'node:crypto'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'

const data = mkdtempSync(join(tmpdir(), 'ade-matrix-'))
const temp = resolve('.local/matrix'),
  bin = join(temp, 'bin')
const root = join(data, 'workspace')
mkdirSync(root)
mkdirSync(bin, { recursive: true })
for (const exe of ['opencode', 'claude']) {
  if (!existsSync(join(bin, exe + '-native'))) {
    const dir =
      exe === 'claude' ? '@anthropic-ai/claude-code-linux-x64/claude' : 'opencode-linux-x64/bin/opencode'
    copyFileSync(join('.local/tools/node_modules', dir), join(bin, exe + '-native'))
  }
  copyFileSync('tests/matrix/fixture.mjs', join(bin, exe + '.mjs'))
  writeFileSync(join(bin, exe), '#!/bin/sh\nexec node "$(dirname "$0")/' + exe + '.mjs" "$@"\n')
  chmodSync(join(bin, exe), 0o755)
}
const localOnly = process.argv.includes('--local')
if (!localOnly && !process.argv.includes('--no-build')) {
  const build = spawnSync(
    'docker',
    ['build', '--network=none', '-t', 'ade-fixture:local', '-f', 'tests/matrix/Dockerfile', temp],
    { stdio: 'inherit' },
  )
  assert.equal(build.status, 0)
}
const env = { ...process.env, ADE_HOME: join(data, 'state'), PATH: bin + ':' + process.env.PATH }
const ade =
  process.env.ADE_BIN ||
  resolve(existsSync('target/release/ade') ? 'target/release/ade' : 'target/debug/ade')
function call(action, params) {
  const result = spawnSync(ade, [action, '-'], {
    env,
    input: JSON.stringify(params),
    timeout: 90000,
    encoding: 'utf8',
  })
  if (!result.stdout) throw new Error(result.error || result.stderr || 'Sem resposta da CLI')
  return JSON.parse(result.stdout)
}
console.log('Evidências em', data)
const nonce = 'ADE-NONCE-' + randomBytes(8).toString('hex')
writeFileSync(join(root, 'contrato.txt'), nonce + '\n')
const workspace = call('open', { roots: [root] }).id
call('trust', { workspace, trusted: true })
const { config } = call('workspace', { workspace })
config.environments[1].image = 'ade-fixture:local'
config.profiles = [{ id: 'team', name: 'Equipe', instructions: 'PERFIL-MATRIZ' }]
config.agents = [{ id: 'read', name: 'Leitura', tools: ['read', 'search'], timeout: 45, turns: 5 }]
call('saveConfig', { workspace, config })
const report = []
for (const environment of localOnly ? ['local'] : ['local', 'docker'])
  for (const runtime of ['claude', 'opencode'])
    for (const profile of ['', 'team']) {
      if (process.env.RUNTIME && runtime !== process.env.RUNTIME) continue
      const request = {
        workspace,
        prompt: 'Leia contrato.txt e informe o identificador encontrado.',
        environment,
        profile,
        agent: 'read',
        runtime,
        mode: 'read',
      }
      const { run, result } = call('start', request)
      const events = call('events', { id: run.id })
      const ok =
        run.status === 'completed' &&
        result.includes(nonce) &&
        result.includes(profile ? 'COM-PERFIL' : 'SEM-PERFIL') &&
        run.toolCalls > 0
      const row = {
        runtime,
        environment,
        profile: profile || 'vazio',
        status: run.status,
        toolCalls: run.toolCalls,
        ms: run.finished - run.started,
        ok,
      }
      console.log(JSON.stringify(row))
      if (!ok) console.log('Falha', run.error, result, JSON.stringify(events.slice(-6)).slice(0, 2000))
      report.push(row)
      assert.equal(readFileSync(join(root, 'contrato.txt'), 'utf8'), nonce + '\n')
    }
const { run } = call('start', {
  workspace,
  prompt: 'Apenas leitura',
  runtime: 'claude',
  required: ['offline'],
})
assert.equal(run.status, 'blocked')
writeFileSync(join(data, 'report.json'), JSON.stringify(report, null, 2))
assert(report.every((r) => r.ok))
console.log('Matriz aprovada, incluindo bloqueio de capacidade ausente.')
