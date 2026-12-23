#!/usr/bin/env node
// Runs evaluation cases through one real AI client.
//   node test/eval/run.mjs --client codex --out .scratch/eval/run-1
//   [--variant A|B] [--cases 01,03] [--langs id,en] [--probes] [--model name]
// Existing results are never overwritten: a repeated case becomes a new attempt.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { clients } from './clients.mjs'
import { FIXTURE_VERSION } from './fixture.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..')
const suite = JSON.parse(readFileSync(join(here, 'cases.json'), 'utf8'))
const { values: options } = parseArgs({
  options: {
    client: { type: 'string' },
    out: { type: 'string' },
    variant: { type: 'string', default: 'A' },
    cases: { type: 'string' },
    langs: { type: 'string', default: 'id,en' },
    model: { type: 'string' },
    probes: { type: 'boolean', default: false },
  },
})
const client = clients[options.client]
if (!client || !options.out) throw new Error(`--client (${Object.keys(clients).join(', ')}) and --out are required`)

function digest(paths) {
  const hash = createHash('sha256')
  for (const path of paths.toSorted()) hash.update(`${relative(root, path)}\0`).update(readFileSync(path)).update('\0')
  return hash.digest('hex')
}
const filesIn = (directory) =>
  readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' }).stdout.trim()

/** Identifies the exact local build, including untracked source. */
export function buildIdentity() {
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  return {
    packageVersion: manifest.version,
    published: false,
    commit: git('rev-parse', 'HEAD'),
    dirty: git('status', '--porcelain') !== '',
    sourceSha256: digest([...filesIn(join(root, 'src')), join(root, 'package-lock.json')]),
    distSha256: digest(filesIn(join(root, 'dist')).filter((path) => path.endsWith('.js'))),
    fixtureVersion: FIXTURE_VERSION,
    fixtureSha256: digest(['fixture.mjs', 'server.mjs', 'cases.json'].map((name) => join(here, name))),
  }
}

/** Protocol facts and tool calls as the server saw them. */
export function readTraffic(path) {
  if (!existsSync(path)) return { started: false, calls: [], upstream: [], methods: [] }
  const entries = readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  const messages = (kind) =>
    entries
      .filter((entry) => entry.kind === kind)
      .map((entry) => entry.value)
      .join('')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  const requests = messages('in')
  const responses = new Map(messages('out').filter((m) => m.id !== undefined).map((m) => [m.id, m]))
  const initialize = requests.find((m) => m.method === 'initialize')
  const modern = requests.find((m) => m.params?._meta?.['io.modelcontextprotocol/protocolVersion'])
  return {
    started: true,
    protocol:
      responses.get(initialize?.id)?.result?.protocolVersion ??
      modern?.params._meta['io.modelcontextprotocol/protocolVersion'],
    clientInfo: initialize?.params?.clientInfo,
    methods: [...new Set(requests.map((m) => m.method).filter(Boolean))],
    discovered: requests
      .filter((m) => m.method === 'tools/list')
      .flatMap((m) => responses.get(m.id)?.result?.tools?.map((tool) => tool.name) ?? []),
    calls: requests
      .filter((m) => m.method === 'tools/call')
      .map((m) => {
        const response = responses.get(m.id)
        const result = response?.result
        return {
          name: m.params.name,
          args: m.params.arguments,
          isError: Boolean(response?.error || result?.isError || !response),
          structured: result?.structuredContent,
          text: result?.structuredContent ? undefined : (result?.content?.[0]?.text ?? response?.error?.message),
          textMatchesStructured:
            result?.structuredContent && result.content?.[0]?.text === JSON.stringify(result.structuredContent),
        }
      }),
    upstream: entries.filter((entry) => entry.kind === 'upstream').map((entry) => entry.value),
    transportErrors: entries.filter((entry) => entry.kind === 'transport_error').map((entry) => entry.value),
  }
}

function execute(command, args, settings, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { ...settings, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
    }, timeoutMs)
    child.stdout.on('data', (chunk) => (stdout += chunk))
    child.stderr.on('data', (chunk) => (stderr += chunk))
    child.on('error', (error) => (stderr += String(error)))
    child.on('close', (code) => {
      clearTimeout(timer)
      resolve({ code, stdout, stderr, timedOut })
    })
  })
}

async function runCase(item, language, build, clientVersion) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'mcp-eval-')))
  const [home, work] = ['home', 'work'].map((name) => join(directory, name))
  mkdirSync(home)
  mkdirSync(work)
  const logPath = join(directory, 'traffic.jsonl')
  const prompt = [suite.preamble[language], item.context?.[language], item.prompt[language]].filter(Boolean).join('\n\n')
  const model = options.model ?? client.model
  const launch = client.prepare({
    home,
    work,
    prompt,
    model,
    server: {
      command: process.execPath,
      args: [join(here, 'server.mjs'), options.variant, logPath, String(item.faults ?? 0)],
    },
  })
  const startedAt = new Date()
  const output = await execute(client.command, launch.args, { cwd: work, env: launch.env }, 240_000)
  const latencyMs = Date.now() - startedAt.getTime()
  const parsed = client.parse(output.stdout)
  const traffic = readTraffic(logPath)
  const failureStage = !traffic.started
    ? 'setup'
    : traffic.transportErrors.length || output.timedOut
      ? 'transport'
      : parsed.error || output.code !== 0
        ? 'client'
        : traffic.discovered.length === 0
          ? 'discovery'
          : null

  const stem = [options.variant, item.id, language].join('-')
  let attempt = 1
  while (existsSync(join(options.out, options.client, `${stem}-${attempt}.json`))) attempt += 1
  const record = {
    client: options.client,
    clientVersion,
    model: parsed.model ?? model,
    requestedModel: model,
    variant: options.variant,
    caseId: item.id,
    language,
    attempt,
    prompt,
    startedAt: startedAt.toISOString(),
    latencyMs,
    exitCode: output.code,
    failureStage,
    error: parsed.error ?? (output.code === 0 ? undefined : output.stderr.slice(-1000)),
    answer: parsed.answer,
    toolsUsed: parsed.toolsUsed,
    schemaReads: parsed.schemaReads,
    otherTools: parsed.otherTools,
    usage: parsed.usage,
    schemaErrors: traffic.calls.filter((c) => c.isError && /INVALID_ARGUMENT|validation|Invalid/i.test(c.text ?? '')).length,
    ...traffic,
    build,
  }
  // Drop machine-specific paths from anything the client echoed.
  writeFileSync(
    join(options.out, options.client, `${stem}-${attempt}.json`),
    JSON.stringify(record, null, 1).replaceAll(directory, '<run>'),
  )
  rmSync(directory, { recursive: true, force: true })
  console.log(`${options.client} ${stem}-${attempt} ${failureStage ?? 'ok'} ${traffic.calls.length} calls ${latencyMs}ms`)
  return failureStage
}

mkdirSync(join(options.out, options.client), { recursive: true })
const build = buildIdentity()
const clientVersion = spawnSync(client.command, ['--version'], {
  encoding: 'utf8',
  env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: '1' },
}).stdout.trim()
const wanted = options.cases?.split(',')
const items = (options.probes ? suite.probes : suite.cases).filter((item) => !wanted || wanted.includes(item.id))
let consecutiveFailures = 0
for (const item of items) {
  for (const language of options.langs.split(',').filter((name) => item.prompt[name])) {
    if (buildIdentity().distSha256 !== build.distSha256) throw new Error('dist/ changed during the evaluation')
    const stage = await runCase(item, language, build, clientVersion)
    consecutiveFailures = stage ? consecutiveFailures + 1 : 0
    if (consecutiveFailures === 3) throw new Error('three consecutive client failures: check sign-in, quota or setup')
  }
}
