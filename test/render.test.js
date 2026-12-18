import assert from 'node:assert/strict'
import test from 'node:test'

import { estimateTokens, formatTime, renderEnvironmentCard } from '../lib/render.js'

function fixture(overrides = {}) {
  return {
    generatedAt: '2026-12-18T12:00:00.000Z',
    stale: false,
    partial: false,
    host: {
      os: { name: 'Example Linux', version: 'rolling', kernel: '6.8.0-generic' },
      desktop: { wm: 'niri', version: '25.05', sessionType: 'Wayland' },
      shell: { name: 'bash', version: '5.2.15' },
      packageManager: 'pacman',
      utilities: ['git', 'rg', 'jq'],
      hardware: 'Example Laptop',
      gpu: ['Example GPU (i915)'],
      display: { width: 1920, height: 1080, refreshRate: 60 },
    },
    tools: {
      node: { available: true, version: '22.0.0' },
      npm: { available: true, version: '10.0.0' },
      pnpm: { available: true, version: '9.0.0' },
      python: { available: true, version: '3.12.0' },
      uv: { available: true, version: '0.5.0' },
      rustc: { available: true, version: '1.80.0' },
    },
    system: {
      systemd: { available: true, state: 'running', failedUnits: [] },
      audio: { pipewire: 'active', wireplumber: 'active', sink: true },
      network: { manager: 'NetworkManager', managerState: 'active', state: 'connected' },
      utilities: ['systemctl', 'journalctl', 'wpctl', 'nmcli'],
    },
    ...overrides,
  }
}

test('estimateTokens treats CJK as one token and ASCII as four characters', () => {
  assert.equal(estimateTokens('你好'), 2)
  assert.equal(estimateTokens('abcd'), 1)
  assert.equal(estimateTokens('你好abcd'), 3)
})

test('formatTime returns a compact local time and handles invalid input', () => {
  const value = new Date(2026, 11, 18, 20, 5, 9)
  assert.equal(formatTime(value), '12-18 20:05')
  assert.equal(formatTime('not-a-date'), '未知时间')
})

test('renders only the selected language bucket', () => {
  const rendered = renderEnvironmentCard({
    snapshot: fixture(),
    workspace: '/tmp/project',
    info: { manifests: ['package.json (pnpm)'], scripts: ['test', 'build'], venv: null },
    buckets: ['node'],
    notes: { globalLines: ['NVIDIA HDR disabled'], projectLines: [] },
    config: {},
  })

  assert.match(rendered.text, /^<system-reminder>\n/)
  assert.match(rendered.text, /环境卡（Example Linux rolling · 内核 6\.8\.0-generic · niri 25\.05\/Wayland/)
  assert.match(rendered.text, /shell bash 5\.2\.15；pkg pacman/)
  assert.match(rendered.text, /项目 \/tmp\/project；清单 package\.json \(pnpm\)/)
  assert.match(rendered.text, /Node: node 22\.0\.0, pnpm 9\.0\.0, npm 10\.0\.0/)
  assert.match(rendered.text, /scripts: test,build/)
  assert.match(rendered.text, /已知问题: NVIDIA HDR disabled/)
  assert.match(rendered.text, /结束前用 write\/edit 更新 \.dsh\/env-context\.md/)
  assert.doesNotMatch(rendered.text, /systemd-user|Python:|Rust:/)
  assert.ok(rendered.tokens <= rendered.maxCardTokens)
  assert.equal(rendered.overBudget, false)
})

test('system bucket includes diagnostics without language buckets', () => {
  const rendered = renderEnvironmentCard({
    snapshot: fixture(),
    workspace: '/tmp/project',
    info: { manifests: [], scripts: [], venv: null },
    buckets: ['system'],
    notes: { globalLines: [], projectLines: [] },
    config: {},
  })

  assert.match(rendered.text, /systemd-user: running；失败单元: 无/)
  assert.match(rendered.text, /音频: pipewire active, wireplumber active, 默认 sink 正常/)
  assert.match(rendered.text, /网络: NetworkManager active，nmcli connected/)
  assert.match(rendered.text, /设备: Example Laptop；GPU Example GPU \(i915\)；显示 1920x1080@60/)
  assert.match(rendered.text, /系统工具: systemctl journalctl wpctl nmcli/)
  assert.match(rendered.text, /已知问题: 无/)
  assert.doesNotMatch(rendered.text, /Node:|Python:/)
})

test('enforces the card token budget by dropping lower-value lines', () => {
  const rendered = renderEnvironmentCard({
    snapshot: fixture(),
    workspace: '/tmp/project',
    info: { manifests: [], scripts: [], venv: null },
    buckets: ['system', 'python'],
    notes: { globalLines: ['很长的问题记录'.repeat(40)], projectLines: [] },
    config: { maxCardTokens: 180 },
  })

  assert.ok(rendered.tokens <= 180, `expected <= 180, got ${rendered.tokens}`)
  assert.equal(rendered.overBudget, false)
  assert.match(rendered.text, /环境卡（/)
  assert.match(rendered.text, /结束前用 write\/edit/)
})

test('limits notes to maxNotesChars even when the card budget is generous', () => {
  const rendered = renderEnvironmentCard({
    snapshot: fixture(),
    workspace: '/tmp/project',
    info: { manifests: [], scripts: [], venv: null },
    buckets: [],
    notes: { globalLines: ['x'.repeat(400)], projectLines: [] },
    config: { maxCardTokens: 2000, maxNotesChars: 30 },
  })
  const noteLine = rendered.text.split('\n').find((line) => line.startsWith('已知问题: '))
  assert.ok(noteLine)
  assert.ok(noteLine.length <= '已知问题: '.length + 30)
  assert.match(noteLine, /…$/)
})

test('shows stale and unrefreshed states', () => {
  const stale = renderEnvironmentCard({
    snapshot: fixture({ stale: true }),
    workspace: '/tmp/project',
    info: { manifests: [], scripts: [], venv: null },
    buckets: [],
    notes: { globalLines: [], projectLines: [] },
  })
  assert.match(stale.text, /旧快照 \d\d-\d\d \d\d:\d\d（刷新失败）/)

  const missing = renderEnvironmentCard({
    snapshot: null,
    workspace: '/tmp/project',
    info: { manifests: [], scripts: [], venv: null },
    buckets: ['node'],
    notes: { globalLines: [], projectLines: [] },
  })
  assert.match(missing.text, /^<system-reminder>\n环境卡（未刷新）\n/)
  assert.match(missing.text, /Node: node 未安装/)
  assert.doesNotMatch(missing.text, /shell |pkg |工具链 /)
})
