import type { LanguageSupport } from '@codemirror/language'

const map: Record<string, string> = {
  ts: 'TypeScript',
  tsx: 'TypeScript React',
  js: 'JavaScript',
  mjs: 'JavaScript',
  cjs: 'JavaScript',
  jsx: 'JavaScript React',
  rs: 'Rust',
  php: 'PHP',
  py: 'Python',
  md: 'Markdown',
  json: 'JSON',
  html: 'HTML',
  vue: 'HTML',
  xml: 'XML',
  css: 'CSS',
  scss: 'CSS',
  sql: 'SQL',
  yml: 'YAML',
  yaml: 'YAML',
  java: 'Java',
  cpp: 'C++',
  h: 'C++',
  c: 'C++',
  cc: 'C++',
  toml: 'TOML',
  sh: 'Shell',
}
export const languageName = (name: string) => map[name.split('.').at(-1)?.toLowerCase() || ''] || 'Texto'
export async function language(name: string): Promise<LanguageSupport | null> {
  const lang = languageName(name)
  switch (lang) {
    case 'JavaScript':
    case 'TypeScript':
    case 'JavaScript React':
    case 'TypeScript React':
      return (await import('@codemirror/lang-javascript')).javascript({
        typescript: lang.startsWith('Type'),
        jsx: lang.endsWith('React'),
      })
    case 'JSON':
      return (await import('@codemirror/lang-json')).json()
    case 'HTML':
      return (await import('@codemirror/lang-html')).html()
    case 'XML':
      return (await import('@codemirror/lang-xml')).xml()
    case 'Java':
      return (await import('@codemirror/lang-java')).java()
    case 'CSS':
      return (await import('@codemirror/lang-css')).css()
    case 'Python':
      return (await import('@codemirror/lang-python')).python()
    case 'PHP':
      return (await import('@codemirror/lang-php')).php()
    case 'Rust':
      return (await import('@codemirror/lang-rust')).rust()
    case 'Markdown':
      return (await import('@codemirror/lang-markdown')).markdown()
    case 'YAML':
      return (await import('@codemirror/lang-yaml')).yaml()
    case 'SQL':
      return (await import('@codemirror/lang-sql')).sql()
    case 'C++':
      return (await import('@codemirror/lang-cpp')).cpp()
    default:
      return null
  }
}
