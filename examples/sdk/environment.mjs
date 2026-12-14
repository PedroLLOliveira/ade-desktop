#!/usr/bin/env node
import { environment } from './sdk.mjs'

// Local process bridge for testing an independent working directory.
// It cannot enforce an offline policy or a read-only filesystem.
await environment(
  {
    name: 'Processo local',
    capabilities: ['exec', 'pty', 'helper'],
    access: ['host', 'workspace', 'environment'],
  },
  async ({ argv, cwd, env }) => ({ argv, cwd, env }),
)
