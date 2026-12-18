import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const execFileAsync = promisify(execFile)

export const DATA_SUBDIR = 'env-context'
const SNAPSHOT_FILE = 'snapshot.json'
const NOTES_FILE = 'known-issues.md'
const VERSION = 1
const PROBE_TIMEOUT_MS = 1500

const TOOL_SPECS = [
  { id: 'node', bins: ['node'], args: ['-v'], group: 'node' },
  { id: 'npm', bins: ['npm'], args: ['--version'], group: 'node' },
  { id: 'pnpm', bins: ['pnpm'], args: ['--version'], group: 'node' },
  { id: 'yarn', bins: ['yarn'], args: ['--version'], group: 'node' },
  { id: 'bun', bins: ['bun'], args: ['--version'], group: 'node' },
  { id: 'python', bins: ['python3', 'python'], args: ['--version'], group: 'python' },
  { id: 'pip', bins: ['pip', 'pip3'], args: ['--version'], group: 'python' },
  { id: 'uv', bins: ['uv'], args: ['--version'], group: 'python' },
  { id: 'pytest', bins: ['pytest'], args: ['--version'], group: 'python' },
  { id: 'poetry', bins: ['poetry'], args: ['--version'], group: 'python' },
  { id: 'rustc', bins: ['rustc'], args: ['--version'], group: 'rust' },
  { id: 'cargo', bins: ['cargo'], args: ['--version'], group: 'rust' },
  { id: 'rustup', bins: ['rustup'], args: ['--version'], group: 'rust' },
  { id: 'go', bins: ['go'], args: ['version'], group: 'go' },
  { id: 'gcc', bins: ['gcc'], args: ['--version'], group: 'cpp' },
  { id: 'clang', bins: ['clang'], args: ['--version'], group: 'cpp' },
  { id: 'cmake', bins: ['cmake'], args: ['--version'], group: 'cpp' },
  { id: 'make', bins: ['make'], args: ['--version'], group: 'cpp' },
  { id: 'ninja', bins: ['ninja'], args: ['--version'], group: 'cpp' },
  { id: 'java', bins: ['java'], args: ['--version'], group: 'java' },
  { id: 'javac', bins: ['javac'], args: ['--version'], group: 'java' },
  { id: 'mvn', bins: ['mvn'], args: ['-v'], group: 'java' },
  { id: 'gradle', bins: ['gradle'], args: ['--version'], group: 'java' },
]

const DEV_UTILITIES = ['git', 'rg', 'fd', 'jq', 'fastfetch']
const SYSTEM_UTILITIES = ['systemctl', 'journalctl', 'wpctl', 'nmcli', 'networkctl', 'dmesg']
const PACKAGE_MANAGERS = ['pacman', 'apt', 'dnf', 'zypper', 'apk', 'brew', 'pkg']
const SYSTEMD_STATES = new Set([
  'running',
  'degraded',
  'starting',
  'initializing',
  'maintenance',
  'stopping',
  'offline',
  'unknown',
])
const ACTIVE_STATES = new Set(['active', 'inactive', 'activating', 'deactivating', 'failed', 'unknown'])

export function dataDirFor(env = process.env) {
  const dshHome = env.DSH_HOME?.trim()
  return dshHome
    ? path.resolve(dshHome, DATA_SUBDIR)
    : path.join(os.homedir(), '.dsh', DATA_SUBDIR)
}

async function findExecutable(bin, env = process.env) {
  if (bin.includes('/')) {
    try {
      await access(bin, constants.X_OK)
      return bin
    } catch {
      return null
    }
  }
  const dirs = (env.PATH ?? '').split(path.delimiter).filter(Boolean)
  for (const dir of dirs) {
    const candidate = path.join(dir, bin)
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch {
      // continue
    }
  }
  return null
}

async function firstExecutable(bins, env) {
  for (const bin of bins) {
    const found = await findExecutable(bin, env)
    if (found) return found
  }
  return null
}

async function run(file, args, { signal, env, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(file, args, {
      env,
      encoding: 'utf8',
      maxBuffer: 2 * 1024 * 1024,
      timeout: timeoutMs,
      windowsHide: true,
      signal,
    })
    return {
      ok: true,
      stdout: String(stdout),
      stderr: String(stderr),
      code: 0,
    }
  } catch (error) {
    return {
      ok: false,
      stdout: String(error.stdout ?? ''),
      stderr: String(error.stderr ?? ''),
      code: typeof error.code === 'number' ? error.code : null,
      error: error.code === 'ENOENT'
        ? 'not-installed'
        : error.killed
          ? 'timeout'
          : error.code === 'ABORT_ERR'
            ? 'aborted'
            : error.message,
    }
  }
}

function firstVersion(text) {
  const match = String(text ?? '').match(/\d+\.\d+(?:\.\d+)?/)
  return match ? match[0] : null
}

function addFailure(failures, probe, reason) {
  if (!failures.some((entry) => entry.probe === probe)) {
    failures.push({ probe, reason: String(reason ?? 'unknown error') })
  }
}

function unquote(value) {
  const trimmed = String(value ?? '').trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

async function readOsRelease() {
  try {
    const text = await readFile('/etc/os-release', 'utf8')
    const fields = {}
    for (const line of text.split('\n')) {
      const index = line.indexOf('=')
      if (index > 0) fields[line.slice(0, index)] = unquote(line.slice(index + 1))
    }
    return fields
  } catch {
    return {}
  }
}

async function collectBase(env, signal, failures) {
  const release = await readOsRelease()
  let loginShell = env.SHELL?.trim() || null
  if (!loginShell) {
    try {
      loginShell = os.userInfo().shell || null
    } catch {
      loginShell = null
    }
  }
  const [packageManager, utilityPaths, niriPath, shellPath] = await Promise.all([
    (async () => {
      for (const manager of PACKAGE_MANAGERS) {
        if (await findExecutable(manager, env)) return manager
      }
      return null
    })(),
    Promise.all(DEV_UTILITIES.map(async (name) => (await findExecutable(name, env)) ? name : null)),
    findExecutable('niri', env),
    loginShell ? findExecutable(loginShell, env) : Promise.resolve(null),
  ])

  let wm = env.XDG_CURRENT_DESKTOP?.trim() || env.DESKTOP_SESSION?.trim() || null
  let wmVersion = null
  if (wm && /niri/i.test(wm) && niriPath) {
    const versionResult = await run(niriPath, ['--version'], { signal, env })
    if (versionResult.ok) wmVersion = firstVersion(versionResult.stdout)
  }

  const osName = release.NAME || release.PRETTY_NAME || 'Linux'
  const osVersion = release.VERSION || release.BUILD_ID || null
  const shellName = path.basename(loginShell || (shellPath ?? 'sh'))
  let shellVersion = null
  if (shellPath) {
    const shellResult = await run(shellPath, ['--version'], { signal, env })
    if (shellResult.ok) {
      shellVersion = firstVersion(`${shellResult.stdout}\n${shellResult.stderr}`)
    }
  }
  return {
    host: {
      os: {
        id: release.ID || null,
        name: osName,
        version: osVersion,
        kernel: os.release(),
        arch: os.arch(),
      },
      desktop: {
        wm,
        version: wmVersion,
        sessionType: env.XDG_SESSION_TYPE?.trim() || null,
      },
      shell: {
        name: shellName,
        version: shellVersion,
      },
      packageManager,
      utilities: utilityPaths.filter(Boolean),
    },
  }
}

async function collectTools(env, signal, failures) {
  const entries = await Promise.all(TOOL_SPECS.map(async (spec) => {
    const executable = await firstExecutable(spec.bins, env)
    if (!executable) return [spec.id, { available: false, version: null }]
    const result = await run(executable, spec.args, { signal, env })
    if (!result.ok) {
      addFailure(failures, `tool:${spec.id}`, result.error)
      return [spec.id, { available: true, version: null }]
    }
    const version = firstVersion(`${result.stdout}\n${result.stderr}`)
    if (!version) addFailure(failures, `tool:${spec.id}`, 'version not found')
    return [spec.id, { available: true, version }]
  }))
  return Object.fromEntries(entries)
}

async function collectFastfetch(env, signal, failures) {
  const executable = await findExecutable('fastfetch', env)
  if (!executable) return { host: null, source: 'fallback' }
  const result = await run(executable, ['--json'], { signal, env })
  if (!result.ok) {
    addFailure(failures, 'fastfetch', result.error)
    return { host: null, source: 'fallback' }
  }
  try {
    const data = JSON.parse(result.stdout)
    if (!Array.isArray(data)) throw new Error('fastfetch JSON is not an array')
    const byType = new Map()
    for (const item of data) {
      if (item && typeof item === 'object' && typeof item.type === 'string') {
        byType.set(item.type, item.result)
      }
    }
    const get = (type) => byType.get(type)
    const osResult = get('OS') ?? {}
    const hostResult = get('Host') ?? {}
    const kernelResult = get('Kernel') ?? {}
    const shellResult = get('Shell') ?? {}
    const wmResult = get('WM') ?? {}
    const packagesResult = get('Packages') ?? {}
    const displays = Array.isArray(get('Display')) ? get('Display') : []
    const display = displays.find((item) => item?.primary === true) ?? displays[0] ?? null
    const gpus = Array.isArray(get('GPU')) ? get('GPU') : []
    const cpuResult = get('CPU') ?? {}

    return {
      source: 'fastfetch',
      host: {
        os: {
          id: osResult.id || null,
          name: osResult.name || osResult.prettyName || 'Linux',
          version: osResult.buildID || osResult.version || null,
          kernel: kernelResult.release || os.release(),
          arch: kernelResult.architecture || os.arch(),
        },
        desktop: {
          wm: wmResult.prettyName || wmResult.processName || null,
          version: wmResult.version || null,
          sessionType: wmResult.protocolName || env.XDG_SESSION_TYPE?.trim() || null,
        },
        shell: {
          name: shellResult.prettyName || shellResult.exeName || shellResult.exe || null,
          version: shellResult.version || null,
        },
        hardware: hostResult.version || hostResult.family || hostResult.name || null,
        gpu: gpus
          .map((gpu) => {
            if (!gpu?.name) return null
            return gpu.driver ? `${gpu.name} (${gpu.driver})` : gpu.name
          })
          .filter(Boolean)
          .slice(0, 2),
        display: display
          ? {
              width: display.output?.width ?? null,
              height: display.output?.height ?? null,
              refreshRate: display.output?.refreshRate ?? null,
              scaledWidth: display.scaled?.width ?? null,
              scaledHeight: display.scaled?.height ?? null,
            }
          : null,
        cpu: cpuResult.cpu || null,
        packages: typeof packagesResult.all === 'number' ? { total: packagesResult.all } : null,
      },
    }
  } catch (error) {
    addFailure(failures, 'fastfetch', `parse: ${error.message}`)
    return { host: null, source: 'fallback' }
  }
}

function parseState(result, allowed) {
  const state = result?.stdout?.trim().split(/\s+/)[0] || null
  return state && allowed.has(state) ? state : null
}

async function collectSystem(env, signal, failures) {
  const utilityPaths = await Promise.all(
    SYSTEM_UTILITIES.map(async (name) => (await findExecutable(name, env)) ? name : null),
  )
  const utilities = utilityPaths.filter(Boolean)

  const systemctl = await findExecutable('systemctl', env)
  const wpctl = await findExecutable('wpctl', env)
  const nmcli = await findExecutable('nmcli', env)

  const [stateResult, failedResult, pipewireResult, wireplumberResult, sinkResult, nmcliResult, managerResult] = await Promise.all([
    systemctl
      ? run(systemctl, ['--user', 'is-system-running'], { signal, env })
      : Promise.resolve(null),
    systemctl
      ? run(systemctl, ['--user', '--failed', '--no-legend', '--plain'], { signal, env })
      : Promise.resolve(null),
    systemctl
      ? run(systemctl, ['--user', 'is-active', 'pipewire'], { signal, env })
      : Promise.resolve(null),
    systemctl
      ? run(systemctl, ['--user', 'is-active', 'wireplumber'], { signal, env })
      : Promise.resolve(null),
    wpctl
      ? run(wpctl, ['get-volume', '@DEFAULT_AUDIO_SINK@'], { signal, env })
      : Promise.resolve(null),
    nmcli
      ? run(nmcli, ['-t', '-f', 'STATE', 'general'], { signal, env })
      : Promise.resolve(null),
    systemctl
      ? run(systemctl, ['is-active', 'NetworkManager'], { signal, env })
      : Promise.resolve(null),
  ])

  const systemd = { available: false, state: null, failedUnits: [] }
  if (systemctl) {
    const state = parseState(stateResult, SYSTEMD_STATES)
    if (state) {
      systemd.available = true
      systemd.state = state
    } else {
      addFailure(failures, 'systemd', stateResult?.error || 'unknown state')
    }
    if (failedResult?.ok) {
      systemd.failedUnits = failedResult.stdout
        .split('\n')
        .map((line) => line.replace(/^[●\s]+/, '').trim().split(/\s+/)[0])
        .filter((unit) => unit && !unit.startsWith('●'))
        .slice(0, 5)
    } else if (failedResult) {
      addFailure(failures, 'systemd-failed-units', failedResult.error || 'probe failed')
    }
  }

  const audio = {
    pipewire: parseState(pipewireResult, ACTIVE_STATES),
    wireplumber: parseState(wireplumberResult, ACTIVE_STATES),
    sink: null,
  }
  if (sinkResult) {
    if (sinkResult.ok && /volume/i.test(sinkResult.stdout)) {
      audio.sink = true
    } else if (/no default|not found|no such/i.test(`${sinkResult.stderr}\n${sinkResult.stdout}`)) {
      audio.sink = false
    } else {
      audio.sink = false
      addFailure(failures, 'wpctl', sinkResult.error || 'default sink probe failed')
    }
  }

  const network = {
    manager: null,
    managerState: parseState(managerResult, ACTIVE_STATES),
    state: null,
  }
  if (nmcli) {
    network.manager = 'NetworkManager'
    if (nmcliResult?.ok) {
      const state = nmcliResult.stdout.trim().split(/\s+/)[0] || null
      if (state) network.state = state
      else addFailure(failures, 'nmcli', 'state not found')
    } else {
      addFailure(failures, 'nmcli', nmcliResult?.error || 'probe failed')
    }
  } else if (network.managerState) {
    network.manager = 'NetworkManager'
  }

  return {
    system: { systemd, audio, network, utilities },
  }
}

export async function scanEnvironment({ signal, timeoutMs = 5000, env = process.env } = {}) {
  const startedAt = Date.now()
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), Math.max(100, timeoutMs))
  const combinedSignal = signal
    ? AbortSignal.any([signal, controller.signal])
    : controller.signal
  const failures = []

  try {
    const [base, tools, fastfetch, systemResult] = await Promise.all([
      collectBase(env, combinedSignal, failures),
      collectTools(env, combinedSignal, failures),
      collectFastfetch(env, combinedSignal, failures),
      collectSystem(env, combinedSignal, failures),
    ])
    if (combinedSignal.aborted) {
      throw new Error(signal?.aborted ? 'environment scan aborted' : 'environment scan timed out')
    }

    const ff = fastfetch.host
    const host = {
      os: ff?.os?.name ? { ...base.host.os, ...ff.os } : base.host.os,
      desktop: ff?.desktop?.wm ? { ...base.host.desktop, ...ff.desktop } : base.host.desktop,
      shell: base.host.shell,
      packageManager: base.host.packageManager,
      utilities: base.host.utilities,
      hardware: ff?.hardware ?? null,
      gpu: ff?.gpu ?? [],
      display: ff?.display ?? null,
      cpu: ff?.cpu ?? null,
      packages: ff?.packages ?? null,
    }

    return {
      version: VERSION,
      generatedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      stale: false,
      partial: failures.length > 0,
      source: fastfetch.source,
      host,
      tools,
      system: systemResult.system,
      failures,
    }
  } finally {
    clearTimeout(timeout)
  }
}

export async function writeSnapshot(dataDir, snapshot) {
  await mkdir(dataDir, { recursive: true })
  const target = path.join(dataDir, SNAPSHOT_FILE)
  const temporary = `${target}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600 })
  await rename(temporary, target)
}

export async function readSnapshot(dataDir) {
  try {
    const snapshot = JSON.parse(await readFile(path.join(dataDir, SNAPSHOT_FILE), 'utf8'))
    if (!snapshot || snapshot.version !== VERSION || typeof snapshot !== 'object') return null
    return snapshot
  } catch {
    return null
  }
}

export async function ensureGlobalNotes(dataDir) {
  await mkdir(dataDir, { recursive: true })
  const template = [
    '# Known environment issues',
    '# Lines beginning with # are ignored.',
    '# Add one concise, verified fact per line.',
    '# Example: NVIDIA Wayland: HDR disabled because of flicker.',
    '',
  ].join('\n')
  try {
    await writeFile(path.join(dataDir, NOTES_FILE), template, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
}
