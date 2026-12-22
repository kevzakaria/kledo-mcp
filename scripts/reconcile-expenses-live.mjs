import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { reconcileExpenses } from './reconcile-expenses.mjs'

async function run() {
  if (process.argv.length !== 3 || process.argv[2] !== '--live') {
    return { verdict: 'error', reason: 'live_opt_in_required' }
  }
  let snapshot
  try {
    snapshot = JSON.parse(readFileSync(0, 'utf8'))
  } catch {
    return { verdict: 'error', reason: 'invalid_snapshot' }
  }
  const client = new Client(
    { name: 'expense-reconciliation', version: '1.0.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } },
  )
  const env = {}
  for (const name of [
    'KLEDO_API_BASE_URL',
    'KLEDO_API_TOKEN',
    'KLEDO_EXPENSE_BASE_CURRENCY',
    'NODE_EXTRA_CA_CERTS',
  ]) {
    if (process.env[name]) env[name] = process.env[name]
  }
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(new URL('../dist/bin/stdio.js', import.meta.url))],
        env,
        stderr: 'ignore',
      }),
    )
    return await reconcileExpenses(client, snapshot)
  } finally {
    await client.close()
  }
}

const result = await run().catch(() => ({ verdict: 'error', reason: 'connection_failed' }))
console.log(JSON.stringify(result))
if (result.verdict !== 'match') process.exitCode = 1
