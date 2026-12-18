import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

const ROOT = resolve(import.meta.dirname, '..')
const manifestVersion = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix))
}

function makeFakeExecutable(filePath, body) {
  mkdirSync(join(filePath, '..'), { recursive: true })
  writeFileSync(filePath, body)
  chmodSync(filePath, 0o755)
}

function setupStartSandbox() {
  const dir = makeTempDir('ade-start-test-')
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  copyFileSync(join(ROOT, 'scripts/start-linux.sh'), join(dir, 'scripts/start-linux.sh'))
  chmodSync(join(dir, 'scripts/start-linux.sh'), 0o755)
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'ade-desktop', version: '0.5.0' }, null, 2),
  )
  return dir
}

function runStart(cwd, args = [], extraEnv = {}) {
  return spawnSync('bash', ['scripts/start-linux.sh', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ADE_START_MODE: '', ...extraEnv },
  })
}

test('scripts/versions.mjs confere os cinco manifestos na raiz do projeto', () => {
  const res = spawnSync(process.execPath, ['scripts/versions.mjs'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(res.status, 0, res.stderr)
  assert.match(
    res.stdout.trim(),
    new RegExp(`^ADE ${manifestVersion.replaceAll('.', '\\.')} · 5 manifestos conferidos$`),
  )
})

test('scripts/versions.mjs falha explicitamente quando um manifesto diverge', () => {
  const dir = makeTempDir('ade-versions-test-')
  try {
    mkdirSync(join(dir, 'scripts'), { recursive: true })
    mkdirSync(join(dir, 'src-tauri'), { recursive: true })
    copyFileSync(join(ROOT, 'scripts/versions.mjs'), join(dir, 'scripts/versions.mjs'))
    for (const file of [
      'package.json',
      'package-lock.json',
      'src-tauri/tauri.conf.json',
      'Cargo.toml',
      'Cargo.lock',
    ]) {
      copyFileSync(join(ROOT, file), join(dir, file))
    }
    const tauriPath = join(dir, 'src-tauri/tauri.conf.json')
    const tauri = JSON.parse(readFileSync(tauriPath, 'utf8'))
    tauri.version = '0.4.3'
    writeFileSync(tauriPath, JSON.stringify(tauri, null, 2))

    const res = spawnSync(process.execPath, ['scripts/versions.mjs'], { cwd: dir, encoding: 'utf8' })
    assert.notEqual(res.status, 0)
    assert.match(res.stderr, /Os manifestos já estão divergentes/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('scripts/start-linux.sh seleciona modo dev quando não há binários locais', () => {
  const dir = setupStartSandbox()
  try {
    const res = runStart(dir, ['--dry-run'])
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /origem: código local em desenvolvimento \(npm run desktop\)/)
    assert.match(res.stdout, /caminho: npm run desktop/)
    assert.match(res.stdout, /versão nos manifestos: 0\.5\.0/)
    assert.equal(res.stderr, '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('scripts/start-linux.sh identifica binário target/release alinhado sem aviso', () => {
  const dir = setupStartSandbox()
  try {
    const bin = join(dir, 'target/release/ade-desktop')
    makeFakeExecutable(bin, '#!/usr/bin/env bash\n# ADE_DESKTOP_VERSION=0.5.0\nexit 0\n')
    const res = runStart(dir, ['--dry-run'])
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /origem: binário de release local \(target\/release\)/)
    assert.ok(res.stdout.includes(`caminho: ${bin}`))
    assert.match(res.stdout, /versão do binário: 0\.5\.0/)
    assert.match(res.stdout, /versão nos manifestos: 0\.5\.0/)
    assert.equal(res.stderr, '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('scripts/start-linux.sh alerta quando binário local diverge dos manifestos', () => {
  const dir = setupStartSandbox()
  try {
    const bin = join(dir, 'target/release/ade-desktop')
    makeFakeExecutable(bin, '#!/usr/bin/env bash\n# ADE_DESKTOP_VERSION=0.4.3\nexit 0\n')
    const res = runStart(dir, ['--dry-run'])
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /versão do binário: 0\.4\.3/)
    assert.match(
      res.stderr,
      /Aviso: o binário local \(0\.4\.3\) difere dos manifestos do código local \(0\.5\.0\)/,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('scripts/start-linux.sh usa CLI irmão quando binário não tem marcador de versão', () => {
  const dir = setupStartSandbox()
  try {
    makeFakeExecutable(join(dir, 'target/release/ade-desktop'), '#!/usr/bin/env bash\nexit 0\n')
    makeFakeExecutable(join(dir, 'target/release/ade'), '#!/usr/bin/env bash\necho "ADE 0.4.0"\n')
    const res = runStart(dir, ['--dry-run'])
    assert.equal(res.status, 0, res.stderr)
    assert.match(
      res.stdout,
      /versão do binário: desconhecida \(binário sem marcador; CLI ao lado: ADE 0\.4\.0\)/,
    )
    assert.match(res.stderr, /Aviso: o binário local/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('scripts/start-linux.sh prioriza artifacts mais recente que target/release e respeita --dev', () => {
  const dir = setupStartSandbox()
  try {
    const releaseBin = join(dir, 'target/release/ade-desktop')
    const artifactBin = join(dir, 'artifacts/ade-desktop')
    makeFakeExecutable(releaseBin, '#!/usr/bin/env bash\n# ADE_DESKTOP_VERSION=0.4.3\nexit 0\n')
    makeFakeExecutable(artifactBin, '#!/usr/bin/env bash\n# ADE_DESKTOP_VERSION=0.5.0\nexit 0\n')
    const oldTime = new Date(Date.now() - 60_000)
    utimesSync(releaseBin, oldTime, oldTime)

    const artifactRes = runStart(dir, ['--dry-run'])
    assert.equal(artifactRes.status, 0, artifactRes.stderr)
    assert.match(artifactRes.stdout, /origem: binário empacotado local \(artifacts\)/)
    assert.ok(artifactRes.stdout.includes(`caminho: ${artifactBin}`))

    const devRes = runStart(dir, ['--dev', '--dry-run'])
    assert.equal(devRes.status, 0, devRes.stderr)
    assert.match(devRes.stdout, /origem: código local em desenvolvimento \(npm run desktop\)/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('scripts/start-linux.sh rejeita opção ou ADE_START_MODE inválido com código 2', () => {
  const dir = setupStartSandbox()
  try {
    const badFlag = runStart(dir, ['--opcao-invalida'])
    assert.equal(badFlag.status, 2)
    assert.match(badFlag.stderr, /opção desconhecida/)

    const badEnv = runStart(dir, ['--dry-run'], { ADE_START_MODE: 'invalido' })
    assert.equal(badEnv.status, 2)
    assert.match(badEnv.stderr, /ADE_START_MODE inválido/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('README.md tem blocos balanceados, sem duplicação, shell válido e distingue publicação de local', () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')
  const fences = readme.match(/^```/gm) || []
  assert.equal(fences.length % 2, 0, 'Blocos cercados no README.md estão desbalanceados')
  assert.equal((readme.match(/^## Abrir no Linux$/gm) || []).length, 1)
  assert.equal((readme.match(/^## Compilar a partir do código-fonte$/gm) || []).length, 1)
  assert.match(readme, /Última publicação \(v0\.4\.3\)/)
  assert.match(readme, /0\.5\.0/)

  const shBlocks = [...readme.matchAll(/```sh\n([\s\S]*?)```/g)].map((m) => m[1])
  assert.ok(shBlocks.length >= 2)
  for (const block of shBlocks) {
    const check = spawnSync('bash', ['-n'], { input: block, encoding: 'utf8' })
    assert.equal(check.status, 0, `Erro de sintaxe shell no README.md:\n${block}\n${check.stderr}`)
  }

  const verifyMatch = readme.match(/^(grep [^\n]+SHA256SUMS \| sha256sum --check -)$/m)
  assert.ok(verifyMatch, 'Comando de verificação SHA256SUMS não encontrado no README.md')
  const verifyCmd = verifyMatch[1]

  const dir = makeTempDir('ade-readme-sha-')
  try {
    const debName = 'ADE_0.4.3_amd64.deb'
    const debPath = join(dir, debName)
    const content = Buffer.from('ade-deb-fixture-payload')
    writeFileSync(debPath, content)
    const digest = createHash('sha256').update(content).digest('hex')
    writeFileSync(
      join(dir, 'SHA256SUMS'),
      `${'0'.repeat(64)}  ADE_0.4.3_x64-setup.exe\n${digest}  ${debName}\n`,
    )

    const ok = spawnSync('bash', ['-euo', 'pipefail', '-c', verifyCmd], { cwd: dir, encoding: 'utf8' })
    assert.equal(ok.status, 0, ok.stderr)
    assert.match(ok.stdout, /ADE_0\.4\.3_amd64\.deb: (OK|SUCESSO)/)

    writeFileSync(debPath, Buffer.from('corrompido'))
    const fail = spawnSync('bash', ['-euo', 'pipefail', '-c', verifyCmd], { cwd: dir, encoding: 'utf8' })
    assert.notEqual(fail.status, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('binários locais compilados conferem com a versão dos manifestos quando presentes', (t) => {
  const desktop = join(ROOT, 'target/release/ade-desktop')
  const cli = join(ROOT, 'target/release/ade')
  if (!existsSync(desktop) || !existsSync(cli)) {
    t.skip('Binários de release ainda não compilados')
    return
  }

  const desktopVer = spawnSync(desktop, ['--version'], { encoding: 'utf8' })
  assert.equal(desktopVer.status, 0, desktopVer.stderr)
  assert.equal(desktopVer.stdout.trim(), `ADE ${manifestVersion}`)

  const cliHelp = spawnSync(cli, ['--help'], { encoding: 'utf8' })
  assert.equal(cliHelp.status, 0, cliHelp.stderr)
  assert.equal(cliHelp.stdout.split('\n')[0].trim(), `ADE ${manifestVersion}`)

  const startDry = runStart(ROOT, ['--dry-run'])
  assert.equal(startDry.status, 0, startDry.stderr)
  assert.ok(startDry.stdout.includes(`versão nos manifestos: ${manifestVersion}`))
  assert.equal(startDry.stderr, '')
})
