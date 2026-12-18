import { createRequire } from 'node:module'
import { realpathSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { classifyTask, detectWorkspace } from './classify.js'
import { readNotes } from './notes.js'
import { renderEnvironmentCard } from './render.js'
import {
  dataDirFor,
  ensureGlobalNotes,
  readSnapshot,
  scanEnvironment,
  writeSnapshot,
} from './scan.js'

function resolveDshModule(name) {
  const candidates = []
  if (process.env.DSH_INSTALL_DIR) {
    candidates.push(path.join(process.env.DSH_INSTALL_DIR, 'package.json'))
  }
  if (process.argv[1]) {
    const executable = path.resolve(process.argv[1])
    candidates.push(executable)
    try {
      candidates.push(realpathSync(executable))
    } catch {
      // The original path is still worth trying.
    }
  }
  for (const candidate of candidates) {
    try {
      return pathToFileURL(createRequire(candidate).resolve(name)).href
    } catch {
      // Try the next installation hint.
    }
  }
  throw new Error(`env-context: cannot resolve ${name} from the DSH installation`)
}

const Schema = (await import(resolveDshModule('@deepseek-ai/schemastery'))).default
const { createUserMessage } = await import(resolveDshModule('@deepseek-ai/dsh-llm'))

export const name = 'env-context'
export const inject = ['workingDirectory']

export const Config = Schema.object({
  inject: Schema.boolean().default(true),
  refreshOnStart: Schema.boolean().default(true),
  refreshTimeoutMs: Schema.natural().min(1000).max(60000).default(8000),
  maxCardTokens: Schema.natural().min(150).default(450),
  maxLanguageBuckets: Schema.natural().min(1).max(6).default(2),
  maxNotesChars: Schema.natural().min(20).default(300),
  maxNoteLines: Schema.natural().min(1).max(20).default(4),
  notesFile: Schema.string().default('.dsh/env-context.md'),
  showPromptHint: Schema.boolean().default(true),
  promptHint: Schema.string(),
})

const DEFAULTS = {
  inject: true,
  refreshOnStart: true,
  refreshTimeoutMs: 8000,
  maxCardTokens: 450,
  maxLanguageBuckets: 2,
  maxNotesChars: 300,
  maxNoteLines: 4,
  notesFile: '.dsh/env-context.md',
  showPromptHint: true,
}

function messageText(messages) {
  const userMessages = messages.filter((message) => message?.source?.kind === 'user')
  const selected = userMessages.length > 0 ? userMessages : messages
  const parts = []
  for (const message of selected) {
    const content = message?.content
    if (typeof content === 'string') {
      parts.push(content)
      continue
    }
    if (!Array.isArray(content)) continue
    for (const part of content) {
      if (typeof part === 'string') parts.push(part)
      else if (part?.type === 'text' && typeof part.text === 'string') parts.push(part.text)
    }
  }
  return parts.join('\n')
}

function sameInjection(previous, next) {
  if (!previous) return false
  return previous.workspace === next.workspace
    && previous.buckets === next.buckets
    && previous.notesFingerprint === next.notesFingerprint
    && previous.snapshot === next.snapshot
}

export async function apply(ctx, rawConfig) {
  const config = { ...DEFAULTS, ...(rawConfig ?? {}) }
  const dataDir = dataDirFor(process.env)
  let latestSnapshot = await readSnapshot(dataDir).catch(() => null)
  let refreshFailed = false
  let refreshInFlight = null

  const refresh = () => {
    if (refreshInFlight) return refreshInFlight
    refreshInFlight = (async () => {
      try {
        const snapshot = await scanEnvironment({ timeoutMs: config.refreshTimeoutMs })
        await writeSnapshot(dataDir, snapshot)
        latestSnapshot = snapshot
        refreshFailed = false
        ctx.logger.info('env-context: snapshot refreshed in %sms', snapshot.durationMs ?? 0)
        return snapshot
      } catch (error) {
        refreshFailed = true
        ctx.logger.warn('env-context: refresh failed, keeping previous snapshot: %s', error instanceof Error ? error.message : String(error))
        return null
      } finally {
        refreshInFlight = null
      }
    })()
    return refreshInFlight
  }

  ensureGlobalNotes(dataDir).catch((error) => {
    ctx.logger.warn('env-context: cannot prepare known-issues note: %s', error instanceof Error ? error.message : String(error))
  })

  if (config.refreshOnStart) void refresh()

  if (config.inject) {
    const injected = new Map()
    ctx.on('agent/pre-step', async ({ agent, step, signal }, next) => {
      const decision = await next()
      if (decision.kind === 'reject' || signal?.aborted || step !== 1) return decision

      let workspace
      try {
        workspace = ctx.workingDirectory.get(agent.session)
      } catch {
        workspace = undefined
      }
      const projectPath = workspace || process.cwd()
      const info = await detectWorkspace(projectPath)
      const text = messageText(decision.messages)
      const { buckets } = classifyTask(text, info, {
        maxLanguageBuckets: config.maxLanguageBuckets,
      })
      const notes = await readNotes(projectPath, dataDir, {
        notesFile: config.notesFile,
        maxNoteLines: config.maxNoteLines,
      })

      let snapshot = latestSnapshot
      if (!snapshot) snapshot = await refresh()
      snapshot = snapshot
        ? { ...snapshot, stale: snapshot.stale === true || refreshFailed }
        : null

      const state = {
        workspace: projectPath,
        buckets: buckets.join(','),
        notesFingerprint: notes.fingerprint,
        snapshot: snapshot?.generatedAt ?? '',
      }
      if (sameInjection(injected.get(agent.session.id), state)) return decision

      const rendered = renderEnvironmentCard({
        snapshot,
        workspace: projectPath,
        info,
        buckets,
        notes,
        config,
      })
      ctx.fiber?.assertActive?.()

      const message = createUserMessage({
        content: [{ type: 'text', text: rendered.text }],
        source: {
          kind: name,
          form: 'snapshot',
          sections: [{ name, text: rendered.body }],
        },
      })
      injected.set(agent.session.id, state)
      ctx.logger.info(
        'env-context: injected %s tokens for buckets %s',
        rendered.tokens,
        buckets.length > 0 ? buckets.join(',') : 'base',
      )
      return { ...decision, messages: [...decision.messages, message] }
    }, { prepend: true })
  }
}
