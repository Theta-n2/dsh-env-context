import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { classifyTask, detectWorkspace } from '../lib/classify.js'

async function withWorkspace(files, callback) {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'env-context-test-'))
  try {
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(workspace, name)
      if (content === null) {
        await mkdir(file, { recursive: true })
        continue
      }
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, content)
    }
    return await callback(workspace)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
}

test('detects Node manifests, package manager, and relevant scripts', async () => {
  await withWorkspace({
    'package.json': JSON.stringify({
      packageManager: 'pnpm@9.0.0',
      scripts: { test: 'node --test', build: 'vite build', other: 'echo hi' },
    }),
  }, async (workspace) => {
    const info = await detectWorkspace(workspace)
    assert.deepEqual(info.languages, ['node'])
    assert.equal(info.hints.node, 'pnpm')
    assert.deepEqual(info.scripts, ['test', 'build'])
    assert.ok(info.manifests.includes('package.json (pnpm)'))
  })
})

test('detects Python, Rust, Go, C/C++, and Java workspace markers', async () => {
  await withWorkspace({
    'pyproject.toml': '[project]\nname="demo"',
    'uv.lock': '',
    '.venv': null,
    'Cargo.toml': '',
    'go.mod': '',
    'CMakeLists.txt': '',
    'pom.xml': '',
  }, async (workspace) => {
    const info = await detectWorkspace(workspace)
    assert.deepEqual(info.languages, ['python', 'rust', 'go', 'cpp', 'java'])
    assert.equal(info.hints.python, 'uv')
    assert.equal(info.venv, '.venv')
    assert.ok(info.manifests.length <= 4)
  })
})

test('returns empty metadata for missing workspaces', async () => {
  const info = await detectWorkspace('/path/that/does/not/exist/env-context')
  assert.deepEqual(info.languages, [])
  assert.deepEqual(info.manifests, [])
  assert.equal(info.path, '/path/that/does/not/exist/env-context')
})

test('classifies system repair tasks separately from language tasks', () => {
  const system = classifyTask('修复 niri 音频和网络配置问题', { languages: ['node'] })
  assert.deepEqual(system.buckets, ['system'])

  const node = classifyTask('fix the pnpm test failure in this node project', { languages: [] })
  assert.deepEqual(node.buckets, ['node'])
})

test('falls back to workspace languages and caps the number of buckets', () => {
  const result = classifyTask('帮我优化一下这个项目', {
    languages: ['node', 'python', 'rust'],
  })
  assert.deepEqual(result.buckets, ['node', 'python'])

  const all = classifyTask('node python rust go build c++ java', { languages: [] }, { maxLanguageBuckets: 6 })
  assert.deepEqual(all.buckets, ['node', 'python', 'rust', 'go', 'cpp', 'java'])
})
