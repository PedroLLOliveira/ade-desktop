import { scrub } from './privacy'

export const TRACE_BYTES = 4 * 1024 * 1024
const SPAN_LIMIT = 2000
const FIELD_LIMIT = 8192
const tooLarge = 'O trace excede 4 MiB. Exporte apenas as operações que deseja investigar.'

export interface TraceSpan {
  traceId: string
  spanId: string
  parentSpanId?: string
  name: string
  kind: 'Modelo' | 'Ferramenta' | 'Operação'
  model?: string
  tool?: string
  status: 'Erro' | 'Sucesso' | 'Sem estado'
  error?: string
  ms?: number
  inputTokens?: number
  outputTokens?: number
  input: string
  output: string
  warnings: string[]
  depth: number
}

type Row = Record<string, unknown>
function object(value: unknown): value is Row {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function group(value: unknown, name: string) {
  if (!Array.isArray(value) || !value.every(object))
    throw Error('Formato incompatível. Confira a lista ' + name + ' na exportação de traces OTLP JSON.')
  return value as Row[]
}

function identifier(value: unknown, length: number, index: number) {
  if (
    typeof value !== 'string' ||
    value.length !== length ||
    !/^[a-f0-9]+$/i.test(value) ||
    /^0+$/.test(value)
  )
    throw Error(
      'Operação ' +
        index +
        ' com ID inválido. Use 32 dígitos hexadecimais para traceId e 16 para cada span.',
    )
  return value.toLowerCase()
}

// Only decode the AnyValue types used by text messages and token counts.
function decode(value: unknown, level = 0): unknown {
  if (!object(value) || level > 8) return
  if (typeof value.stringValue === 'string') return value.stringValue
  if (typeof value.intValue === 'number' || typeof value.intValue === 'string') return value.intValue
  if (object(value.arrayValue) && Array.isArray(value.arrayValue.values))
    return value.arrayValue.values.map((v) => decode(v, level + 1))
  if (object(value.kvlistValue) && Array.isArray(value.kvlistValue.values)) {
    const result: Row = Object.create(null)
    for (const pair of value.kvlistValue.values) {
      if (object(pair) && typeof pair.key === 'string') result[pair.key] = decode(pair.value, level + 1)
    }
    return result
  }
}

function messageText(value: unknown, role: 'user' | 'assistant') {
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return
    }
  }
  if (!Array.isArray(value)) return
  const messages = value.filter((m) => object(m) && m.role === role)
  const parts: unknown = (role === 'user' ? messages.at(-1) : messages[0])?.parts
  if (!Array.isArray(parts)) return
  return parts
    .flatMap((p) => (object(p) && p.type === 'text' && typeof p.content === 'string' ? [p.content] : []))
    .join('\n')
}

function natural(value: unknown) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value)
  if (typeof value === 'string' && /^\d{1,20}$/.test(value)) {
    const n = BigInt(value)
    if (n <= 0xffffffffffffffffn) return n
  }
}

function parseSpan(row: Row, index: number): TraceSpan {
  const traceId = identifier(row.traceId, 32, index)
  const spanId = identifier(row.spanId, 16, index)
  const parentSpanId =
    row.parentSpanId === undefined || row.parentSpanId === ''
      ? undefined
      : identifier(row.parentSpanId, 16, index)
  const warnings = new Set<string>()
  const clean = (value: unknown) => {
    if (typeof value !== 'string' || !value.trim()) return
    // Never show a truncated credential or retain the original value in a warning.
    if (value.length > FIELD_LIMIT) {
      warnings.add('Campo acima de 8.192 caracteres omitido')
      return
    }
    return scrub(value)
  }
  const attrs = new Map<string, unknown>()
  const supported = new Set([
    'gen_ai.operation.name',
    'gen_ai.request.model',
    'gen_ai.response.model',
    'gen_ai.tool.name',
    'gen_ai.tool.call.arguments',
    'gen_ai.tool.call.result',
    'gen_ai.input.messages',
    'gen_ai.output.messages',
    'gen_ai.usage.input_tokens',
    'gen_ai.usage.output_tokens',
    'error.type',
  ])
  for (const entry of group(row.attributes ?? [], 'attributes')) {
    if (typeof entry.key !== 'string' || !supported.has(entry.key)) {
      warnings.add('Outros atributos ignorados')
      continue
    }
    const value = decode(entry.value)
    if (value === undefined) warnings.add('Tipo de atributo não reconhecido')
    attrs.set(entry.key, value)
  }
  const tokens = (key: string) => {
    const count = natural(attrs.get(key))
    if (count !== undefined && count <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(count)
    if (attrs.has(key)) warnings.add('Contagem de tokens inválida')
  }
  const start = natural(row.startTimeUnixNano)
  const end = natural(row.endTimeUnixNano)
  const ms = start && end && end >= start ? Number(end - start) / 1e6 : undefined
  if (ms === undefined) warnings.add('Horários ausentes ou inválidos')
  const status = object(row.status) ? row.status : {}
  if (
    status.code !== undefined &&
    ![0, 1, 2, 'STATUS_CODE_UNSET', 'STATUS_CODE_OK', 'STATUS_CODE_ERROR'].includes(
      status.code as string | number,
    )
  ) {
    warnings.add('Estado não reconhecido')
  }
  const error = clean(status.message) || clean(attrs.get('error.type'))
  const model = clean(attrs.get('gen_ai.response.model')) || clean(attrs.get('gen_ai.request.model'))
  const tool = clean(attrs.get('gen_ai.tool.name'))
  const op = clean(attrs.get('gen_ai.operation.name'))
  const isTool = !!tool || op === 'execute_tool'
  const isModel = !!model || op === 'chat' || op === 'text_completion' || attrs.has('gen_ai.input.messages')
  const input = clean(
    isTool
      ? attrs.get('gen_ai.tool.call.arguments')
      : messageText(attrs.get('gen_ai.input.messages'), 'user'),
  )
  const output = clean(
    isTool
      ? attrs.get('gen_ai.tool.call.result')
      : messageText(attrs.get('gen_ai.output.messages'), 'assistant'),
  )
  if (!input || !output) warnings.add('Entrada ou saída ausente ou não reconhecida')
  if (Array.isArray(row.events) && row.events.length) warnings.add('Eventos adicionais ignorados')
  return {
    traceId,
    spanId,
    parentSpanId,
    name: clean(row.name) || op || 'Operação sem nome',
    kind: isTool ? 'Ferramenta' : isModel ? 'Modelo' : 'Operação',
    tool,
    model,
    status:
      status.code === 2 || status.code === 'STATUS_CODE_ERROR'
        ? 'Erro'
        : status.code === 1 || status.code === 'STATUS_CODE_OK'
          ? 'Sucesso'
          : 'Sem estado',
    error,
    ms,
    inputTokens: tokens('gen_ai.usage.input_tokens'),
    outputTokens: tokens('gen_ai.usage.output_tokens'),
    input: input ?? '',
    output: output ?? '',
    warnings: [...warnings],
    depth: 0,
  }
}

export function parseTrace(content: string): TraceSpan[] {
  if (new TextEncoder().encode(content).length > TRACE_BYTES) throw Error(tooLarge)
  let data: unknown
  try {
    data = JSON.parse(content)
  } catch {
    throw Error('JSON inválido. Exporte novamente o trace como um único documento UTF-8.')
  }
  if (!object(data) || !Array.isArray(data.resourceSpans))
    throw Error('Esperado um trace OTLP JSON com resourceSpans. Logs e métricas não são aceitos.')
  const all = new Map<string, TraceSpan>()
  for (const resource of group(data.resourceSpans, 'resourceSpans')) {
    for (const scope of group(resource.scopeSpans, 'scopeSpans')) {
      for (const row of group(scope.spans, 'spans')) {
        if (all.size >= SPAN_LIMIT) throw Error('Selecione um recorte com até 2.000 operações.')
        const span = parseSpan(row, all.size + 1)
        const key = span.traceId + span.spanId
        if (all.has(key)) throw Error('Há IDs de span duplicados no mesmo trace. Revise a exportação.')
        all.set(key, span)
      }
    }
  }
  if (!all.size) throw Error('Nenhuma operação encontrada. Inclua spans na exportação OTLP.')
  const children = new Map<TraceSpan, TraceSpan[]>()
  const roots: TraceSpan[] = []
  for (const span of all.values()) {
    const parent = span.parentSpanId && all.get(span.traceId + span.parentSpanId)
    if (parent) {
      if (!children.has(parent)) children.set(parent, [])
      children.get(parent)!.push(span)
    } else {
      if (span.parentSpanId) span.warnings.push('Operação pai fora do arquivo')
      roots.push(span)
    }
  }
  const result: TraceSpan[] = []
  const pending = roots.reverse()
  while (pending.length) {
    const span = pending.pop()!
    result.push(span)
    for (const child of (children.get(span) || []).reverse()) {
      child.depth = span.depth + 1
      pending.push(child)
    }
  }
  if (result.length !== all.size) throw Error('Relação circular entre spans. Corrija os IDs de origem.')
  return result
}

export async function readTrace(file: Blob) {
  if (file.size > TRACE_BYTES) throw Error(tooLarge)
  let content: string
  try {
    content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
  } catch {
    throw Error('Não foi possível ler o arquivo. Confira o acesso e a codificação UTF-8.')
  }
  return parseTrace(content)
}
