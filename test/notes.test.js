import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { cleanNoteLines, readNotes } from '../lib/notes.js'
import { ensureGlobalNotes } from '../lib/scan.js'

async function tempDirs() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'env-context-notes-'))
  const dataDir = path.join(root, 'data')
  const workspace = path.join(root, 'workspace')
  await mkdir(dataDir, { recursive: true })
  await mkdir(workspace, { recursive: true })
  return { root, dataDir, workspace }
}

test('cleans comments, bullets, numbering, whitespace, and caps lines', () => {
  assert.deepEqual(cleanNoteLines('# comment\n- first  issue\n2. second\n\n* third\nfourth', { maxLines: 2 }), [
    'first issue',
    'second',
  ])
  assert.equal(cleanNoteLines('- 1234567890', { maxLineChars: 20 })[0], '1234567890')
})

test('reads global and project notes and fingerprints changes', async () => {
  const { root, dataDir, workspace } = await tempDirs()
  try {
    await writeFile(path.join(dataDir, 'known-issues.md'), '# header\nNVIDIA HDR disabled\n')
    await mkdir(path.join(workspace, '.dsh'), { recursive: true })
    await writeFile(path.join(workspace, '.dsh', 'env-context.md'), '# notes\n- Use pnpm, not npm\n')

    const first = await readNotes(workspace, dataDir)
    assert.deepEqual(first.globalLines, ['NVIDIA HDR disabled'])
    assert.deepEqual(first.projectLines, ['Use pnpm, not npm'])
    assert.equal(first.fingerprint.length, 12)

    await writeFile(path.join(workspace, '.dsh', 'env-context.md'), 'Use pnpm, not npm\nNew fact\n')
    const second = await readNotes(workspace, dataDir)
    assert.notEqual(first.fingerprint, second.fingerprint)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('ignores absolute project note paths', async () => {
  const { root, dataDir, workspace } = await tempDirs()
  try {
    await writeFile(path.join(root, 'outside.md'), 'must not load\n')
    const notes = await readNotes(workspace, dataDir, { notesFile: path.join(root, 'outside.md') })
    assert.deepEqual(notes.projectLines, [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('refuses project note symlinks that escape the workspace', async () => {
  const { root, dataDir, workspace } = await tempDirs()
  try {
    const secret = path.join(root, 'secret.md')
    await writeFile(secret, 'do not read\n')
    await mkdir(path.join(workspace, '.dsh'), { recursive: true })
    await symlink(secret, path.join(workspace, '.dsh', 'env-context.md'))
    const notes = await readNotes(workspace, dataDir)
    assert.deepEqual(notes.projectLines, [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('ensureGlobalNotes creates an idempotent template', async () => {
  const { root, dataDir } = await tempDirs()
  try {
    await ensureGlobalNotes(dataDir)
    const notes = await readNotes(path.join(root, 'missing'), dataDir)
    assert.deepEqual(notes.globalLines, [])
    await ensureGlobalNotes(dataDir)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
