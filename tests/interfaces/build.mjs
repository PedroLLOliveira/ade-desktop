// Build separate, comparable frontends. Nothing is copied into the application's dist.
import { build } from 'esbuild'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { resolve } from 'node:path'

const out = resolve('.local/ui-frontends')
const dir = import.meta.dirname
await mkdir(out, { recursive: true })
const sizes = {}
for (const name of ['react', 'preact', 'yew']) {
  const rust = name === 'yew'
  const compiled = resolve('.local/ui-wasm/ade_ui_comparison').replaceAll('\\', '/')
  const variant = rust
    ? 'import {initSync, mount, update} from "' +
      compiled +
      '.js"; import bytes from "' +
      compiled +
      '_bg.wasm"; initSync({module:bytes})'
    : "import { mount, update } from './panel.jsx'"
  const config =
    name === 'preact' ? { 'react-dom/client': 'preact/compat/client', react: 'preact/compat' } : {}
  const output = resolve(out, name)
  await mkdir(output, { recursive: true })
  const bundle = await build({
    absWorkingDir: dir,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    jsx: 'automatic',
    alias: config,
    bundle: true,
    metafile: true,
    minify: true,
    define: { 'process.env.NODE_ENV': '"production"' },
    loader: { '.wasm': 'binary' },
    stdin: {
      contents:
        variant +
        "\nimport { exercise } from './exercise.mjs'; exercise(mount,update," +
        JSON.stringify(name) +
        ')',
      resolveDir: dir,
    },
    outfile: resolve(output, 'main.js'),
  })
  const inputs = Object.keys(bundle.metafile.inputs)
  const hasPackage = (pkg) => inputs.some((path) => path.includes('node_modules/' + pkg + '/'))
  if (
    hasPackage('react') !== (name === 'react') ||
    hasPackage('preact') !== (name === 'preact') ||
    inputs.some((file) => file.endsWith('.wasm')) !== rust
  ) {
    throw new Error('O pacote não corresponde à interface ' + name)
  }
  await writeFile(
    resolve(output, 'index.html'),
    '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Comparação ADE</title><link rel="stylesheet" href="/main.css"><script type="module" src="/main.js"></script></head><body></body></html>',
  )
  const files = await Promise.all(
    ['index.html', 'main.js', 'main.css'].map((file) => readFile(resolve(output, file))),
  )
  sizes[name] = {
    bytes: files.reduce((n, b) => n + b.length, 0),
    gzip: files.reduce((n, b) => n + gzipSync(b).length, 0),
  }
}
await writeFile(resolve(out, 'sizes.json'), JSON.stringify(sizes, null, 2) + '\n')
console.log(sizes)
