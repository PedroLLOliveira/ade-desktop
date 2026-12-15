// `claude -p` mínimo em stream-json, com pedidos de permissão por control_request.
// O cenário vem do prompt: pergunta (AskUserQuestion) ou, por padrão, Bash.
import { createInterface } from 'node:readline'
const send = (body) => console.log(JSON.stringify(body))
const session = 'claude-session'
const text = (value) =>
  send({ type: 'assistant', session_id: session, message: { content: [{ type: 'text', text: value }] } })
const done = (value) =>
  send({
    type: 'result',
    subtype: 'success',
    is_error: false,
    session_id: session,
    result: value,
    usage: { input_tokens: 1, output_tokens: 2 },
    total_cost_usd: 0.001,
  })
let pending
for await (const line of createInterface({ input: process.stdin })) {
  const row = JSON.parse(line)
  if (row.type === 'user') {
    send({ type: 'system', subtype: 'init', session_id: session })
    const prompt = row.message.content[0].text
    const multi = prompt.includes('multipla')
    const ask = multi || prompt.includes('pergunta')
    const input = ask
      ? {
          questions: [
            {
              question: 'Qual cor?',
              header: 'Cor',
              options: [
                { label: 'Azul', description: '' },
                { label: 'Verde', description: '' },
              ],
              multiSelect: multi,
            },
          ],
        }
      : { command: 'gh issue create' }
    pending = { ask, input }
    send({
      type: 'control_request',
      request_id: 'req-1',
      request: {
        subtype: 'can_use_tool',
        tool_name: ask ? 'AskUserQuestion' : 'Bash',
        input,
        description: 'teste',
        permission_suggestions: ask
          ? []
          : [
              {
                type: 'addRules',
                behavior: 'allow',
                destination: 'localSettings',
                rules: [{ toolName: 'Bash', ruleContent: 'gh issue create *' }],
              },
            ],
      },
    })
  } else if (row.type === 'control_response') {
    const reply = row.response.response
    if (reply.behavior === 'allow') {
      const scope = reply.updatedPermissions?.map((r) => r.destination).join(',')
      const answer = pending.ask
        ? reply.updatedInput.answers['Qual cor?']
        : `comando executado${scope ? ' sessao:' + scope : ''}`
      text(answer)
      done(pending.ask ? `resposta:${answer}` : answer)
    } else {
      text(reply.message)
      done(`negado:${reply.message}`)
    }
  }
}
