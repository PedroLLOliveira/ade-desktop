import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
const send = (body) => console.log(JSON.stringify({ jsonrpc: '2.0', ...body }))
const update = (sessionId, update) => send({ method: 'session/update', params: { sessionId, update } })
let promptId
let resumed = false
const sessionId = 'session-one'
const noModel = process.argv.includes('--no-model')
for await (const line of createInterface({ input: process.stdin })) {
  const { method, id, params, result } = JSON.parse(line)
  const reply = (result) => send({ id, result })
  switch (method) {
    case 'initialize':
      assert.equal(params.protocolVersion, 1)
      reply({ protocolVersion: 1, agentCapabilities: { loadSession: true } })
      break
    case 'session/new':
      reply({ sessionId, configOptions: noModel ? [] : [{ id: 'model', category: 'model' }] })
      break
    case 'session/set_config_option':
      assert.equal(params.value, 'example')
      reply({})
      break
    case 'session/load':
      assert.equal(params.sessionId, sessionId)
      resumed = true
      reply({})
      break
    case 'session/prompt':
      assert.equal(noModel, false, 'O prompt não deve sair quando não for possível selecionar o modelo')
      promptId = id
      if (resumed) {
        update(sessionId, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'retomada' },
        })
        reply({ stopReason: 'end_turn' })
      } else {
        update(sessionId, { sessionUpdate: 'subagent_update', sessionId: 'child', title: 'Conferência' })
        update('child', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'filho' } })
        send({
          id: 'ask',
          method: 'session/request_permission',
          params: {
            sessionId,
            toolCall: { kind: 'read' },
            options: [
              { kind: 'allow_once', optionId: 'yes' },
              { kind: 'reject_once', optionId: 'no' },
            ],
          },
        })
      }
      break
    default:
      assert.equal(result.outcome.optionId, 'yes')
      update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } })
      send({ id: promptId, result: { stopReason: 'end_turn' } })
  }
}
