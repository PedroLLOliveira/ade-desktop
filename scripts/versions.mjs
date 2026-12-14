import { readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'

const read = (name) => readFileSync(name, 'utf8')
const json = (name) => JSON.parse(read(name))
const current = json('package.json').version
const task = process.argv[2] === '--task' ? readFileSync(0, 'utf8').trim().split('\n').at(-1) : 'conferir'
const match =
  /^preparar ((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:alpha|beta|rc)\.(?:0|[1-9]\d*))?)$/.exec(
    task,
  )
assert(
  task === 'conferir' || match,
  'Use conferir ou preparar X.Y.Z. Para pré-release, use um sufixo como -rc.1.',
)
const target = match?.[1] ?? current
const pending = new Map()
const verify = (value) => assert.equal(value, current, 'Os manifestos já estão divergentes')
for (const path of ['package.json', 'package-lock.json', 'src-tauri/tauri.conf.json']) {
  const data = json(path)
  verify(data.version)
  if (path === 'package-lock.json') verify(data.packages[''].version)
  let hits = 0
  const text = read(path).replace(/^(\s{2}"version": ")([^"]+)(")/m, (_, start, value, end) => {
    verify(value)
    hits++
    return start + target + end
  })
  assert.equal(hits, 1)
  if (path === 'package-lock.json') {
    const changed = text.replace(
      /("": \{\s+"name": "ade-desktop",\s+"version": ")([^"]+)(")/,
      (_, start, value, end) => {
        verify(value)
        return start + target + end
      },
    )
    assert.equal(JSON.parse(changed).packages[''].version, target)
    pending.set(path, changed)
  } else pending.set(path, text)
}
let count = 0
for (const path of ['Cargo.toml', 'Cargo.lock']) {
  const pattern =
    path === 'Cargo.toml'
      ? /(\[workspace\.package\]\s+version = ")([^"]+)(")/g
      : /(\[\[package\]\]\s+name = "ade-(?:core|desktop|cli)"\s+version = ")([^"]+)(")/g
  pending.set(
    path,
    read(path).replace(pattern, (_, start, value, end) => {
      verify(value)
      count++
      return start + target + end
    }),
  )
}
assert.equal(count, 4)
if (current !== target) for (const [name, content] of pending) writeFileSync(name, content)
console.log(
  'ADE ' + target + ' · 5 manifestos conferidos' + (target === current ? '' : ' · base ' + current),
)
