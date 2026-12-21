import { expect, it } from 'vitest'
import fixture from '../../tests/fixtures/trace-otlp.json'
import { parseTrace, readTrace, TRACE_BYTES } from './traces'

const traceId = 'f'.repeat(32)
const one = { traceId, spanId: 'A'.repeat(16) }
const two = { traceId, spanId: 'B'.repeat(16) }
const input = (spans: unknown[]) => JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans }] }] })

it('reconstrói pai e filho fora de ordem, duração precisa, zeros reportados e campos privados', () => {
  const rows = parseTrace(JSON.stringify(fixture))
  expect(rows).toHaveLength(2)
  expect(rows[0]).toMatchObject({
    depth: 0,
    kind: 'Modelo',
    model: 'atlas',
    ms: 99.000123,
    inputTokens: 25,
    outputTokens: 0,
    input: 'Qual é o quarto planeta?',
    output: 'Consulta indisponível',
    status: 'Sem estado',
  })
  expect(rows[1]).toMatchObject({
    depth: 1,
    parentSpanId: rows[0].spanId,
    kind: 'Ferramenta',
    tool: 'buscar_planeta',
    ms: 23.5,
    status: 'Erro',
    error: 'Tempo esgotado. [REMOVIDO]',
  })
  expect(rows[1].input).toContain('quarto planeta')
  expect(rows[1].inputTokens).toBeUndefined()
  expect(JSON.stringify(rows)).not.toContain('SYNTHETIC_PRIVATE')
})

it('aceita mensagens AnyValue com texto estruturado e ignora partes não textuais', () => {
  const array = (...values: unknown[]) => ({ arrayValue: { values } })
  const dict = (row: Record<string, unknown>) => ({
    kvlistValue: { values: Object.entries(row).map(([key, value]) => ({ key, value })) },
  })
  const text = (stringValue: string) => ({ stringValue })
  const value = array(
    dict({
      role: text('user'),
      parts: array(
        dict({ type: text('image'), content: text('DADO_PRIVADO') }),
        dict({ type: text('text'), content: text('Olá') }),
      ),
    }),
  )
  const [row] = parseTrace(input([{ ...one, attributes: [{ key: 'gen_ai.input.messages', value }] }]))
  expect(row.input).toBe('Olá')
  expect(row.output).toBe('')
  expect(row.warnings.length).toBeGreaterThan(0)
})

it('não mistura IDs entre traces, nem inventa uma duração ou uma origem', () => {
  const rows = parseTrace(
    input([
      one,
      {
        ...two,
        parentSpanId: one.spanId,
        traceId: 'e'.repeat(32),
        startTimeUnixNano: '2',
        endTimeUnixNano: '1',
      },
      { ...one, traceId: 'c'.repeat(32) },
    ]),
  )
  expect(rows[1].depth).toBe(0)
  expect(rows[1].ms).toBeUndefined()
  expect(rows[1].warnings.join(' ')).toContain('fora do arquivo')
})
it('valida tamanho antes de ler e sinaliza falhas de UTF-8', async () => {
  const fake = {
    size: TRACE_BYTES + 1,
    arrayBuffer: () => {
      throw Error('leu o arquivo')
    },
  } as unknown as Blob
  await expect(readTrace(fake)).rejects.toThrow(/4 MiB/)
  await expect(readTrace(new Blob([new Uint8Array([255])]))).rejects.toThrow(/UTF-8/)
  expect(() => parseTrace('á'.repeat(TRACE_BYTES / 2 + 1))).toThrow(/4 MiB/)
})
it('recusa ciclos, repetições e identificadores inválidos', () => {
  expect(() =>
    parseTrace(
      input([
        { ...one, parentSpanId: two.spanId },
        { ...two, parentSpanId: one.spanId },
      ]),
    ),
  ).toThrow(/circular/)
  expect(() => parseTrace(input([one, { ...one, spanId: one.spanId.toLowerCase() }]))).toThrow(/duplicados/)
  for (const spanId of ['', '0'.repeat(16), 'Z'.repeat(16), null])
    expect(() => parseTrace(input([{ ...one, spanId }]))).toThrow(/ID inválido/)
})
it('recusa outros formatos e dados incompletos sem ecoar os valores do arquivo', () => {
  expect(() => parseTrace('{"password":"PRIVATE"')).toThrow(
    /^JSON inválido\. Exporte novamente o trace como um único documento UTF-8\.$/,
  )
  expect(() => parseTrace('{"resourceLogs":[]}')).toThrow(/OTLP JSON/)
  expect(() => parseTrace(input([]))).toThrow(/Nenhuma operação/)
  expect(() => parseTrace(input([{ ...one, attributes: [null] }]))).toThrow(/attributes/)
  expect(() =>
    parseTrace(
      input(
        Array.from({ length: 2001 }, (_, i) => ({
          ...one,
          spanId: (i + 1).toString(16).padStart(16, '0'),
        })),
      ),
    ),
  ).toThrow(/2\.000/)
})
it('omite valores extensos e sinaliza o uso inválido sem expor fragmentos', () => {
  const [row] = parseTrace(
    input([
      {
        ...one,
        name: 'SENSITIVE'.repeat(1100),
        attributes: [
          { key: 'gen_ai.usage.input_tokens', value: { intValue: '18446744073709551616' } },
          { key: 'gen_ai.usage.output_tokens', value: { intValue: -1 } },
        ],
      },
    ]),
  )
  expect(row.name).not.toContain('SENSITIVE')
  expect(row.inputTokens).toBeUndefined()
  expect(row.outputTokens).toBeUndefined()
  expect(row.warnings.join(' ')).toContain('omitido')
})

it('mostra tipos e estados desconhecidos sem exibir o valor bruto', () => {
  const [row] = parseTrace(
    input([
      {
        ...one,
        status: { code: 'SENSITIVE' },
        attributes: [
          { key: 'gen_ai.usage.input_tokens', value: { boolValue: true } },
          { key: 'gen_ai.usage.output_tokens', value: { intValue: { stringValue: 'SENSITIVE' } } },
        ],
      },
    ]),
  )
  expect(row.status).toBe('Sem estado')
  expect(row.warnings).toContain('Estado não reconhecido')
  expect(row.warnings).toContain('Tipo de atributo não reconhecido')
  expect(JSON.stringify(row)).not.toContain('SENSITIVE')
})
