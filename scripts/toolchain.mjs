import { existsSync } from 'node:fs'
import { resolve, delimiter } from 'node:path'

export const env = { ...process.env }
const root = resolve('.local/sysroot/usr')
if (process.platform === 'linux' && existsSync(root)) {
  const lib = root + '/lib/x86_64-linux-gnu'
  for (const [key, dirs] of Object.entries({
    PKG_CONFIG_PATH: [lib + '/pkgconfig', root + '/share/pkgconfig'],
    LIBRARY_PATH: [lib],
    LD_LIBRARY_PATH: [lib],
    PATH: [root + '/bin'],
  }))
    env[key] = [...new Set([...dirs, ...(env[key] || '').split(delimiter)].filter(Boolean))].join(delimiter)
}
env.CARGO_BUILD_JOBS ??= '4'
