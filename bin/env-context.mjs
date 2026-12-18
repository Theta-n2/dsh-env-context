#!/usr/bin/env node
import process from 'node:process'

import { classifyTask, detectWorkspace } from '../lib/classify.js'
import { readNotes } from '../lib/notes.js'
import { renderEnvironmentCard } from '../lib/render.js'
import { dataDirFor, readSnapshot, scanEnvironment, writeSnapshot } from '../lib/scan.js'

const HELP = `Usage: env-context <command> [options]

Commands:
  refresh  Scan the system with fastfetch/system tools and replace the snapshot.
  show     Render the environment card for a workspace and task description.

Options:
  --workspace <path>   Workspace used by "show" (default: current directory).
  --prompt <text>      Task text used to select buckets (default: none).
  --bucket <list>      Comma-separated buckets, overriding classification
                       (system,node,python,rust,go,cpp,java).
  --timeout <ms>       Scanner timeout for "refresh" (default: 8000).
  --max-tokens <n>     Card token budget for "show" (default: 450).
  --json               Print machine-readable JSON.
  --help               Show this help.
`

function parseArgs(argv) {
  const args = { _: [] }
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index]
    if (!item.startsWith('--')) {
      args._.push(item)
      continue
    }
    const [key, inline] = item.slice(2).split('=', 2)
    if (key === 'help' || key === 'json') {
      args[key] = true
      continue
    }
    const value = inline ?? argv[index + 1]
    if (value === undefined) throw new Error(`missing value for --${key}`)
    if (inline === undefined) index += 1
    args[key] = value
  }
  return args
}

function numberOption(value, fallback) {
  if (value === undefined) return fallback
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(`invalid number: ${value}`)
  return parsed
}

const args = parseArgs(process.argv.slice(2))
const command = args._[0]

if (!command || args.help || command === 'help') {
  process.stdout.write(HELP)
  process.exit(0)
}

const dataDir = dataDirFor(process.env)

if (command === 'refresh') {
  const timeoutMs = numberOption(args.timeout, 8000)
  const started = Date.now()
  const snapshot = await scanEnvironment({ timeoutMs })
  await writeSnapshot(dataDir, snapshot)
  const result = {
    ok: true,
    dataDir,
    durationMs: Date.now() - started,
    partial: snapshot.partial,
    failures: snapshot.failures,
    snapshot,
  }
  if (args.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  else {
    const toolCount = Object.values(snapshot.tools).filter((tool) => tool.available).length
    process.stdout.write(`refreshed in ${result.durationMs}ms; ${toolCount} tools; partial=${snapshot.partial}\n`)
    process.stdout.write(`snapshot: ${dataDir}/snapshot.json\n`)
    if (snapshot.failures.length > 0) process.stdout.write(`failures: ${snapshot.failures.join('; ')}\n`)
  }
  process.exit(snapshot.partial ? 2 : 0)
}

if (command === 'show') {
  const workspace = args.workspace ? String(args.workspace) : process.cwd()
  const info = await detectWorkspace(workspace)
  const prompt = args.prompt ?? ''
  let buckets
  if (args.bucket) {
    buckets = String(args.bucket).split(',').map((item) => item.trim()).filter(Boolean)
  } else {
    buckets = classifyTask(prompt, info, { maxLanguageBuckets: 2 }).buckets
  }
  const snapshot = await readSnapshot(dataDir)
  const notes = await readNotes(workspace, dataDir, { notesFile: '.dsh/env-context.md' })
  const rendered = renderEnvironmentCard({
    snapshot,
    workspace,
    info,
    buckets,
    notes,
    config: { maxCardTokens: numberOption(args['max-tokens'], 450) },
  })
  if (args.json) {
    process.stdout.write(`${JSON.stringify({ ...rendered, dataDir, notes }, null, 2)}\n`)
  } else {
    process.stderr.write(
      `~${rendered.tokens} tokens (budget ${rendered.maxCardTokens}); buckets: ${buckets.length ? buckets.join(',') : 'base'}\n`,
    )
    process.stdout.write(`${rendered.text}\n`)
  }
  process.exit(rendered.overBudget ? 2 : 0)
}

throw new Error(`unknown command: ${command} (use --help)`)
