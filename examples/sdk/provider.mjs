#!/usr/bin/env node
import { provider } from './sdk.mjs'

// Deterministic provider to exercise the protocol without any network dependencies.
await provider(
  {
    name: 'Contador local',
    capabilities: ['model', 'stream'],
    access: ['prompt'],
  },
  async ({ model, prompt }, delta) => {
    const count = prompt.trim().split(/\s+/u).length
    const text = (model || 'local') + ' · ' + count + ' palavras'
    delta(text)
    return { text, cost: 0 }
  },
)
