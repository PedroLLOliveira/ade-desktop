import type { Bootstrap, Details } from './types'

/** A first pass only. The user reviews every field before any file is written. */
export function scrub(value: string) {
  return value
    .replace(/-----BEGIN ((?:\w+ )*PRIVATE KEY)-----[\s\S]*?-----END \1-----/gi, '[CHAVE REMOVIDA]')
    .replace(/\b(?:sk-|gh[pousr]_|github_pat_|AIza)[\w.-]{6,}/gi, '[REMOVIDO]')
    .replace(/\b(?:Bearer|Basic)\s+[\w.~+/-]+=*/gi, '[REMOVIDO]')
    .replace(/(\b[a-z][\w+.-]*:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[REMOVIDO]@')
    .replace(/(^|[^\w.+-])[\w.+-]+@[\w.-]+\.\w+/g, '$1[EMAIL]')
    .replace(/([?&](?:api[_-]?key|apikey|token|key|access_token|secret)=)[^&\s]+/gi, '$1[REMOVIDO]')
    .replace(
      /(["']?(?:password|senha|(?:x[_-]?)?api[_-]?key|(?:(?:access|refresh)[_-]?)?token|(?:client[_-]?)?secret|authorization)["']?\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}]+)/gi,
      '$1[REMOVIDO]',
    )
}

// Run the replacer before serializing. A password stored under a dedicated JSON
// key may be an ordinary string with no recognizable prefix of its own.
export function scrubJsonField(key: string, value: unknown) {
  if (
    /^(?:password|senha|(?:x[_-]?)?api[_-]?key|(?:(?:access|refresh)[_-]?)?token|(?:client[_-]?)?secret|authorization)$/i.test(
      key,
    )
  )
    return '[REMOVIDO]'
  return typeof value === 'string' ? scrub(value) : value
}

export function exportDraft(
  { run, input, result, events }: Details,
  app?: Pick<Bootstrap, 'version' | 'os'>,
) {
  const {
    id,
    attempt,
    agent,
    runtime,
    model,
    environment,
    profile,
    created,
    started,
    finished,
    base,
    status,
    cost,
    tokens,
    toolCalls,
    mode,
    fingerprint,
  } = run
  const report = {
    format: 'ade.run/1',
    app: app && { version: app.version, os: app.os },
    run: {
      id,
      attempt,
      agent,
      runtime,
      model,
      environment,
      profile,
      created,
      started,
      finished,
      base,
      status,
      cost,
      tokens,
      toolCalls,
      mode,
      fingerprint,
    },
    prompt: input?.request.prompt || run.prompt,
    result,
    sources: input?.documents.map(({ source, revision, hash }) => ({ ...source, revision, hash })),
    capabilities: input?.capabilities,
    tools: input?.tools,
    events: events.map(({ kind, seq, ts, data }) => {
      if (kind === 'decision') return { kind, seq, ts, allow: data.allow }
      if (kind === 'check') return { kind, seq, ts, code: data.code, command: data.command }
      if (kind === 'applied') return { kind, seq, ts, path: data.path, version: data.version }
      if (kind === 'tool') return { kind, seq, ts, name: data.name }
      return { kind, seq, ts }
    }),
  }
  return JSON.stringify(report, scrubJsonField, 2)
}
