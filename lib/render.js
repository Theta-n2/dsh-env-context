import os from 'node:os'
import path from 'node:path'

const DEFAULT_MAX_CARD_TOKENS = 450
const DEFAULT_MAX_NOTES_CHARS = 300
const DEFAULT_NOTES_FILE = '.dsh/env-context.md'
const DEFAULT_HINT = (notesFile) => `如有误或新配置问题，结束前用 write/edit 更新 ${notesFile}。`

export function estimateTokens(text) {
  let wide = 0
  let ascii = 0
  for (const character of String(text)) {
    if (character.codePointAt(0) > 0x7f) wide += 1
    else ascii += 1
  }
  return Math.ceil(wide + ascii / 4)
}

export function formatTime(value) {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return '未知时间'
  const pad = (number) => String(number).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function displayPath(value) {
  if (!value) return null
  const resolved = path.resolve(value)
  const home = os.homedir()
  let text = resolved === home
    ? '~'
    : resolved.startsWith(`${home}${path.sep}`)
      ? `~${resolved.slice(home.length)}`
      : resolved
  if (text.length > 180) text = `…${text.slice(-179)}`
  return text
}

function makeHelpers(snapshot) {
  const tools = snapshot?.tools ?? {}
  const has = (id) => tools[id]?.available === true
  const label = (id, text) => {
    const entry = tools[id]
    if (!entry?.available) return `${text} 未安装`
    return entry.version ? `${text} ${entry.version}` : text
  }
  const installed = (id) => (has(id) ? label(id, id) : null)
  return { tools, has, label, installed }
}

function headerLine(snapshot) {
  const parts = []
  if (!snapshot) {
    parts.push('未刷新')
  } else {
    const host = snapshot.host ?? {}
    const osName = host.os?.name || 'Linux'
    const osVersion = host.os?.version
    parts.push(osVersion && !osName.includes(osVersion) ? `${osName} ${osVersion}` : osName)
    if (host.os?.kernel) parts.push(`内核 ${host.os.kernel}`)
    let desktop = host.desktop?.wm
      ? `${host.desktop.wm}${host.desktop.version ? ` ${host.desktop.version}` : ''}`
      : null
    if (host.desktop?.sessionType) {
      desktop = desktop ? `${desktop}/${host.desktop.sessionType}` : host.desktop.sessionType
    }
    if (desktop) parts.push(desktop)
    const time = formatTime(snapshot.generatedAt)
    if (snapshot.stale) parts.push(`旧快照 ${time}（刷新失败）`)
    else parts.push(`刷新 ${time}${snapshot.partial ? '（部分探测失败）' : ''}`)
  }
  return `环境卡（${parts.join(' · ')}）`
}

function environmentLine(snapshot, helpers) {
  if (!snapshot) return null
  const host = snapshot.host ?? {}
  const parts = []
  if (host.shell?.name) {
    parts.push(`shell ${host.shell.name}${host.shell.version ? ` ${host.shell.version}` : ''}`)
  }
  if (host.packageManager) parts.push(`pkg ${host.packageManager}`)
  if (host.utilities?.length) parts.push(`工具 ${host.utilities.join(',')}`)
  const chains = []
  if (helpers.has('node')) chains.push('node')
  if (helpers.has('python')) chains.push('python')
  if (helpers.has('rustc')) chains.push('rust')
  if (helpers.has('go')) chains.push('go')
  if (helpers.has('gcc') || helpers.has('clang')) chains.push('c/c++')
  if (helpers.has('java')) chains.push('java')
  if (chains.length) parts.push(`工具链 ${chains.join(',')}`)
  return parts.length ? parts.join('；') : null
}

function projectLine(workspace, info) {
  const shown = displayPath(workspace)
  if (!shown) return null
  let text = `项目 ${shown}`
  if (info?.manifests?.length) text += `；清单 ${info.manifests.join(', ')}`
  return text
}

function systemLines(snapshot) {
  if (!snapshot) return []
  const host = snapshot.host ?? {}
  const system = snapshot.system ?? {}
  const lines = []

  if (system.systemd) {
    if (system.systemd.available) {
      const failed = system.systemd.failedUnits?.length
        ? `；失败单元: ${system.systemd.failedUnits.join(', ')}`
        : '；失败单元: 无'
      lines.push(`systemd-user: ${system.systemd.state ?? '未知'}${failed}`)
    } else {
      lines.push('systemd-user: 不可用')
    }
  }

  if (system.audio) {
    const parts = []
    if (system.audio.pipewire) parts.push(`pipewire ${system.audio.pipewire}`)
    if (system.audio.wireplumber) parts.push(`wireplumber ${system.audio.wireplumber}`)
    if (system.audio.sink === true) parts.push('默认 sink 正常')
    else if (system.audio.sink === false) parts.push('无默认 sink')
    if (parts.length) lines.push(`音频: ${parts.join(', ')}`)
  }

  if (system.network?.manager || system.network?.state) {
    const parts = []
    if (system.network.manager) {
      parts.push(`${system.network.manager}${system.network.managerState ? ` ${system.network.managerState}` : ''}`)
    }
    if (system.network.state) parts.push(`nmcli ${system.network.state}`)
    if (parts.length) lines.push(`网络: ${parts.join('，')}`)
  }

  const deviceParts = []
  if (host.hardware) deviceParts.push(host.hardware)
  if (host.gpu?.length) deviceParts.push(`GPU ${host.gpu.join(' + ')}`)
  if (host.display?.width && host.display?.height) {
    deviceParts.push(`显示 ${host.display.width}x${host.display.height}${host.display.refreshRate ? `@${host.display.refreshRate}` : ''}`)
  }
  if (deviceParts.length) lines.push(`设备: ${deviceParts.join('；')}`)

  if (system.utilities?.length) lines.push(`系统工具: ${system.utilities.join(' ')}`)
  return lines
}

function nodeLines(helpers, info) {
  const parts = [helpers.label('node', 'node')]
  for (const id of ['pnpm', 'npm', 'yarn', 'bun']) {
    if (helpers.has(id)) parts.push(helpers.label(id, id))
  }
  const lines = [`Node: ${parts.join(', ')}`]
  if (info?.scripts?.length) lines.push(`scripts: ${info.scripts.join(',')}`)
  return lines
}

function pythonLines(helpers, info) {
  const parts = [helpers.label('python', 'python')]
  for (const id of ['uv', 'pip', 'pytest', 'poetry']) {
    if (helpers.has(id)) parts.push(helpers.label(id, id))
  }
  const lines = [`Python: ${parts.join(', ')}`]
  if (info?.venv) lines.push(`venv: ${info.venv}`)
  return lines
}

function groupedToolLines(prefix, ids, helpers, fallback) {
  const parts = ids.map((id) => helpers.installed(id)).filter(Boolean)
  return [parts.length ? `${prefix}: ${parts.join(', ')}` : fallback]
}

function languageLines(bucket, helpers, info) {
  if (bucket === 'node') return nodeLines(helpers, info)
  if (bucket === 'python') return pythonLines(helpers, info)
  if (bucket === 'rust') {
    return groupedToolLines('Rust', ['rustc', 'cargo', 'rustup'], helpers, 'Rust: rustc/cargo 未安装')
  }
  if (bucket === 'go') {
    return [helpers.has('go') ? `Go: ${helpers.label('go', 'go')}` : 'Go: go 未安装']
  }
  if (bucket === 'cpp') {
    return groupedToolLines(
      'C/C++',
      ['gcc', 'clang', 'cmake', 'make', 'ninja'],
      helpers,
      'C/C++: gcc/clang/cmake 未安装',
    )
  }
  if (bucket === 'java') {
    return groupedToolLines(
      'Java',
      ['java', 'javac', 'mvn', 'gradle'],
      helpers,
      'Java: 未安装 java/javac/mvn/gradle',
    )
  }
  return []
}

function noteLines(notes, maxChars) {
  const groups = []
  if (notes?.globalLines?.length) groups.push(['已知问题', notes.globalLines.join('；')])
  if (notes?.projectLines?.length) groups.push(['项目备注', notes.projectLines.join('；')])
  if (groups.length === 0) return ['已知问题: 无']

  const lines = []
  let remaining = Math.max(20, maxChars)
  for (const [label, text] of groups) {
    if (remaining <= 0) break
    let value = text
    if (value.length > remaining) {
      value = `${value.slice(0, Math.max(0, remaining - 1))}…`
    }
    if (value) lines.push(`${label}: ${value}`)
    remaining -= value.length
  }
  return lines
}

function assemble(lines) {
  return lines.map((line) => line.text).join('\n')
}

function wrap(body) {
  return `<system-reminder>\n${body}\n</system-reminder>`
}

export function renderEnvironmentCard(input) {
  const { snapshot, workspace, info, buckets = [], notes, config = {} } = input
  const helpers = makeHelpers(snapshot)
  const maxCardTokens = Math.max(150, Math.floor(Number(config.maxCardTokens) || DEFAULT_MAX_CARD_TOKENS))
  const maxNotesChars = Math.max(20, Math.floor(Number(config.maxNotesChars) || DEFAULT_MAX_NOTES_CHARS))
  const notesFile = config.notesFile || DEFAULT_NOTES_FILE
  const hint = config.showPromptHint === false
    ? null
    : (config.promptHint || DEFAULT_HINT(notesFile))

  const lines = [{ text: headerLine(snapshot), priority: 0 }]
  const envLine = environmentLine(snapshot, helpers)
  if (envLine) lines.push({ text: envLine, priority: 1 })
  const projLine = projectLine(workspace, info)
  if (projLine) lines.push({ text: projLine, priority: 1 })

  for (const bucket of buckets) {
    const bucketLines = bucket === 'system'
      ? systemLines(snapshot)
      : languageLines(bucket, helpers, info)
    for (const text of bucketLines) lines.push({ text, priority: 2 })
  }
  for (const text of noteLines(notes, maxNotesChars)) {
    lines.push({ text, priority: 3 })
  }
  if (hint) lines.push({ text: hint, priority: 0 })

  const selected = lines.slice()
  let body = assemble(selected)
  let text = wrap(body)
  while (estimateTokens(text) > maxCardTokens && selected.some((line) => line.priority > 0)) {
    let index = -1
    let maxPriority = -1
    for (let cursor = 0; cursor < selected.length; cursor += 1) {
      if (selected[cursor].priority > 0 && selected[cursor].priority >= maxPriority) {
        index = cursor
        maxPriority = selected[cursor].priority
      }
    }
    if (index === -1) break
    selected.splice(index, 1)
    body = assemble(selected)
    text = wrap(body)
  }

  return {
    body,
    text,
    tokens: estimateTokens(text),
    maxCardTokens,
    overBudget: estimateTokens(text) > maxCardTokens,
    buckets,
  }
}
