// The production server and gateway from dist/ over stdio, backed only by the
// synthetic fixture. Records protocol traffic outside the evaluated client.
import { appendFileSync } from 'node:fs'
import { serveStdio } from '@modelcontextprotocol/server/stdio'

import { createKledoHttpGateway } from '../../dist/kledo/http-gateway.js'
import { createKledoMcpServer } from '../../dist/server/create-server.js'
import { createKledoStdioTransport } from '../../dist/server/stdio-transport.js'
import { FIXTURE_CURRENCY, FIXTURE_NOW, FIXTURE_TENANT, startFixture } from './fixture.mjs'

const [variant = 'A', logPath = '', faults = '0'] = process.argv.slice(2)
const log = (kind, value) => {
  if (logPath) appendFileSync(logPath, `${JSON.stringify({ at: Date.now(), kind, value })}\n`)
}
const fixture = await startFixture(variant, {
  onRequest: (request) => log('upstream', request),
  faults: Number(faults),
})
const gateway = createKledoHttpGateway({
  baseUrl: fixture.baseUrl,
  token: 'synthetic-evaluation-token',
  tenant: FIXTURE_TENANT,
  invoiceBaseCurrency: FIXTURE_CURRENCY,
  allowInsecureLoopback: true,
  now: () => new Date(FIXTURE_NOW),
})

process.stdin.on('data', (chunk) => log('in', chunk.toString('utf8')))
const write = process.stdout.write.bind(process.stdout)
process.stdout.write = (chunk, ...rest) => {
  log('out', chunk.toString())
  return write(chunk, ...rest)
}

const handle = serveStdio(() => createKledoMcpServer({ gateway }), {
  legacy: 'serve',
  transport: createKledoStdioTransport(),
  onerror: (error) => log('transport_error', String(error?.message ?? error)),
})
const close = () => void handle.close().finally(() => fixture.close().finally(() => process.exit(0)))
process.once('SIGINT', close)
process.once('SIGTERM', close)
process.stdin.once('end', close)
