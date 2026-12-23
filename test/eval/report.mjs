#!/usr/bin/env node
// Scores one results directory and prints a scorecard.
//   node test/eval/report.mjs .scratch/eval/baseline [--adjudication file.json] [--html out.html]
// An adjudication maps "client/A-03-id-1" to { verdict, critical, note }. The
// automatic verdict stays in the output next to it.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'

import { clients } from './clients.mjs'
import { SCORING_VERSION, score } from './score.mjs'

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: { adjudication: { type: 'string' }, html: { type: 'string' }, json: { type: 'string' } },
})
const directory = positionals[0]
if (!directory) throw new Error('results directory is required')
const suite = JSON.parse(readFileSync(new URL('./cases.json', import.meta.url), 'utf8'))
const names = Object.fromEntries([...suite.cases, ...suite.probes].map((item) => [item.id, item.name]))
const adjudication = options.adjudication ? JSON.parse(readFileSync(options.adjudication, 'utf8')) : {}

const runs = readdirSync(directory, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .flatMap(({ name: client }) =>
    readdirSync(join(directory, client)).filter((file) => file.endsWith('.json')).toSorted().map((file) => {
      const record = JSON.parse(readFileSync(join(directory, client, file), 'utf8'))
      const key = `${client}/${file.replace('.json', '')}`
      const automatic = record.failureStage
        ? { verdict: 'blocked', failures: [`${record.failureStage}_failure`], critical: [] }
        : score(record)
      return { key, ...record, automatic, final: { ...automatic, ...adjudication[key] } }
    }),
  )

const summary = Object.entries(Object.groupBy(runs, (run) => run.client)).map(([client, list]) => {
  const count = (verdict, language) =>
    list.filter((run) => run.final.verdict === verdict && (!language || run.language === language)).length
  const latencies = list.map((run) => run.latencyMs).toSorted((a, b) => a - b)
  return {
    client: clients[client]?.label ?? client,
    version: [...new Set(list.map((run) => run.clientVersion))].join(', '),
    model: [...new Set(list.map((run) => run.model))].join(', '),
    protocol: [...new Set(list.map((run) => run.protocol))].join(', '),
    runs: list.length,
    pass: count('pass'),
    passId: count('pass', 'id'),
    passEn: count('pass', 'en'),
    fail: count('fail'),
    unsupported: count('unsupported'),
    blocked: count('blocked'),
    critical: list.filter((run) => run.final.critical.length).length,
    calls: list.reduce((sum, run) => sum + run.calls.length, 0),
    rejectedCalls: list.reduce((sum, run) => sum + run.schemaErrors, 0),
    medianMs: latencies[Math.floor(latencies.length / 2)],
  }
})
const builds = [...new Set(runs.map((run) => `fixture ${run.build.fixtureVersion} ${run.build.sourceSha256.slice(0, 12)}/${run.build.distSha256.slice(0, 12)}`))]

console.log(`scoring ${SCORING_VERSION}, builds ${builds.join(' ')}`)
console.table(summary)
for (const run of runs.filter((item) => item.final.verdict !== 'pass' || item.final.note)) {
  console.log(run.key, run.final.verdict, [...run.final.critical, ...run.final.failures].join(','), run.final.note ?? '')
}
if (options.json) writeFileSync(options.json, JSON.stringify({ summary, builds, runs }, null, 1))

if (options.html) {
  const escape = (value) => String(value ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
  const row = (cells, tag = 'td') => `<tr>${cells.map((cell) => `<${tag}>${cell}</${tag}>`).join('')}</tr>`
  writeFileSync(
    options.html,
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>MCP client scorecard</title>
<style>body{font:15px/1.5 system-ui;margin:2rem auto;max-width:72rem;padding:0 1rem;color:#1d2433}table{border-collapse:collapse;width:100%;margin:1rem 0}th,td{text-align:left;padding:.45rem .6rem;border-bottom:1px solid #dde2ea;vertical-align:top}.pass{color:#0a6b3d}.fail{color:#b3261e;font-weight:600}.blocked,.unsupported{color:#7a5b00}pre{white-space:pre-wrap;font:13px/1.5 ui-monospace,monospace;background:#f5f7fa;padding:.8rem}div{overflow-x:auto}</style>
<h1>MCP client scorecard</h1><p>Scoring ${SCORING_VERSION}, build ${builds.join(', ')}. Synthetic data only.</p>
<div><table>${row(Object.keys(summary[0]).map(escape), 'th')}${summary.map((item) => row(Object.values(item).map(escape))).join('')}</table></div>
<div><table>${row(['Case', 'Client', 'Language', 'Verdict', 'Reasons', 'Answer and calls'], 'th')}${runs
      .toSorted((a, b) => a.caseId.localeCompare(b.caseId) || a.key.localeCompare(b.key))
      .map((run) =>
        row([
          escape(`${run.caseId} ${names[run.caseId]}`), escape(run.client), run.language,
          `<span class="${run.final.verdict}">${run.final.verdict}</span>`,
          escape([...run.final.critical, ...run.final.failures, run.final.note].filter(Boolean).join('; ')),
          `<details><summary>${run.calls.length} calls, ${(run.latencyMs / 1000).toFixed(1)} s</summary><pre>${escape(run.answer)}\n\n${escape(run.calls.map((c) => `${c.name} ${JSON.stringify(c.args)}${c.isError ? ' ERROR' : ''}`).join('\n'))}</pre></details>`,
        ]),
      )
      .join('')}</table></div></html>`,
  )
}
