import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  dataDirFor,
  ensureGlobalNotes,
  readSnapshot,
  scanEnvironment,
  writeSnapshot,
} from '../lib/scan.js'

test('dataDirFor follows DSH_HOME and falls back to ~/.dsh', () => {
  assert.equal(dataDirFor({ DSH_HOME: '/tmp/custom-home' }), path.resolve('/tmp/custom-home/env-context'))
  assert.equal(dataDirFor({}), path.join(os.homedir(), '.dsh', 'env-context'))
})

test('snapshot round-trips and rejects unknown versions', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'env-context-snapshot-'))
  try {
    const snapshot = {
      version: 1,
      generatedAt: '2026-12-18T12:00:00.000Z',
      stale: false,
      host: { os: { name: 'Example Linux' } },
      tools: {},
      system: {},
    }
    await writeSnapshot(dataDir, snapshot)
    assert.deepEqual(await readSnapshot(dataDir), snapshot)
    await writeSnapshot(dataDir, { ...snapshot, version: 99 })
    assert.equal(await readSnapshot(dataDir), null)
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
  assert.equal(await readSnapshot(dataDir), null)
})

test('live scan returns base facts and does not misidentify node as the login shell', {
  skip: process.env.ENV_CONTEXT_SKIP_LIVE === '1',
}, async () => {
  const snapshot = await scanEnvironment({ timeoutMs: 15000 })
  assert.ok(snapshot.host.os.name)
  assert.equal(typeof snapshot.tools.node.available, 'boolean')
  assert.notEqual(snapshot.host.shell?.name, 'node')
  assert.ok(Array.isArray(snapshot.failures))
})

test('ensureGlobalNotes can initialize a profile data directory', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'env-context-notesdir-'))
  try {
    await ensureGlobalNotes(dataDir)
    const snapshot = await readSnapshot(dataDir)
    assert.equal(snapshot, null)
  } finally {
    await rm(dataDir, { recursive: true, force: true })
  }
})
