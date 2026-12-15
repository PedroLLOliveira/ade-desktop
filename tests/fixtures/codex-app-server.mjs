// Servidor `codex app-server` mínimo para testar pedidos que dependem do usuário.
// O cenário é escolhido por uma palavra no prompt: comando, pergunta, conector,
// autorizar, dinamica.
import { createInterface } from 'node:readline'
const send = (body) => console.log(JSON.stringify(body))
const note = (method, params) => send({ method, params })
const thread = 'thread-one'
const turn = 'turn-one'
let scenario = ''
let steer = ''
const pending = new Map()
const message = (text) =>
  note('item/completed', {
    threadId: thread,
    turnId: turn,
    completedAtMs: 1,
    item: { type: 'agentMessage', id: 'msg', text },
  })
const finish = (text) => {
  message(text)
  note('thread/tokenUsage/updated', {
    threadId: thread,
    turnId: turn,
    tokenUsage: { total: { totalTokens: 42 }, last: {} },
  })
  note('turn/completed', { threadId: thread, turn: { id: turn, items: [], status: 'completed' } })
}
const ask = (id, method, params, then) => {
  pending.set(id, then)
  send({ id, method, params })
}
for await (const line of createInterface({ input: process.stdin })) {
  const { method, id, params, result, error } = JSON.parse(line)
  if (method === undefined) {
    pending.get(id)?.(result, error)
    pending.delete(id)
    continue
  }
  switch (method) {
    case 'initialize':
      send({
        id,
        result: { userAgent: 'fake', codexHome: '/tmp', platformFamily: 'unix', platformOs: 'linux' },
      })
      break
    case 'thread/start':
      send({ id, result: { thread: { id: thread }, approvalPolicy: params.approvalPolicy } })
      break
    case 'turn/steer':
      steer = params.input[0].text
      send({ id, result: { turnId: turn } })
      break
    case 'turn/start': {
      scenario = ['comando', 'pergunta', 'conector', 'autorizar', 'dinamica'].find((s) =>
        params.input[0].text.includes(s),
      )
      send({ id, result: { turn: { id: turn, items: [], status: 'inProgress' } } })
      note('turn/started', { threadId: thread, turn: { id: turn, items: [], status: 'inProgress' } })
      const base = { threadId: thread, turnId: turn }
      if (scenario === 'comando') {
        note('item/started', {
          ...base,
          item: { type: 'commandExecution', id: 'c1', command: 'gh issue create', status: 'inProgress' },
        })
        ask(
          'r1',
          'item/commandExecution/requestApproval',
          {
            ...base,
            itemId: 'c1',
            command: 'gh issue create',
            cwd: '/tmp',
            reason: 'rede',
            availableDecisions: ['accept', 'acceptForSession', 'cancel'],
          },
          (reply) => finish(`decisao:${reply.decision} sandbox:${params.sandboxPolicy ?? ''}${steer}`),
        )
      } else if (scenario === 'pergunta') {
        ask(
          'r2',
          'item/tool/requestUserInput',
          {
            ...base,
            itemId: 'q',
            isBlocking: true,
            questions: [
              {
                id: 'q1',
                header: 'Repo',
                question: 'Qual repositório?',
                isOther: true,
                isSecret: false,
                options: [{ label: 'a', description: 'A' }],
              },
            ],
          },
          (reply) => finish(`resposta:${reply.answers?.q1?.answers?.[0] ?? 'nenhuma'}${steer}`),
        )
      } else if (scenario === 'conector') {
        ask(
          'r3',
          'mcpServer/elicitation/request',
          {
            threadId: thread,
            turnId: turn,
            serverName: 'github',
            mode: 'form',
            message: 'Criar issue?',
            requestedSchema: { type: 'object', properties: {} },
          },
          (reply) => finish(`acao:${reply.action} conteudo:${JSON.stringify(reply.content)}${steer}`),
        )
      } else if (scenario === 'autorizar') {
        ask(
          'r4',
          'mcpServer/elicitation/request',
          {
            threadId: thread,
            turnId: turn,
            serverName: 'github',
            mode: 'url',
            elicitationId: 'e',
            message: 'Entre no GitHub',
            url: 'https://example.invalid/auth',
          },
          (reply) => finish(`acao:${reply.action}${steer}`),
        )
      } else if (scenario === 'dinamica') {
        ask('r5', 'item/tool/call', { ...base, callId: 'x', tool: 'ferramenta', arguments: {} }, (_, err) =>
          finish(`erro:${err?.message ?? 'nenhum'}`),
        )
      } else {
        finish('sem cenário')
      }
      break
    }
  }
}
