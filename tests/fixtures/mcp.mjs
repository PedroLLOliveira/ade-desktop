import { createInterface } from 'node:readline'
let ready = false
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  let result
  if (method === 'initialize') {
    result = {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'fixture', version: '1.0.0' },
    }
  } else if (method === 'notifications/initialized') {
    ready = true
    continue
  } else if (ready && method === 'tools/list') {
    result = {
      tools: [
        {
          name: 'echo',
          description: 'Echo a short label',
          inputSchema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] },
        },
      ],
    }
  } else if (ready && method === 'tools/call' && params.name === 'echo') {
    result = { content: [{ type: 'text', text: 'Eco MCP ' + params.arguments.value }] }
  } else throw Error('unexpected ' + method)
  console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
}
