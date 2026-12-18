import { readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'

export const LANGUAGE_ORDER = ['node', 'python', 'rust', 'go', 'cpp', 'java']

const SYSTEM_KEYWORDS = [
  'systemd', 'systemctl', 'journalctl', 'journal', '日志', 'niri', 'wayland', '桌面', '显示',
  '显卡', 'gpu', '音频', '声音', 'pipewire', 'wireplumber', 'wpctl', '网络', 'networkmanager',
  'nmcli', 'networkctl', 'pacman', '内核', 'kernel', '启动', 'boot', 'grub', 'systemd-boot',
  '服务', '蓝牙', 'bluetooth', '电池', '电源', '磁盘', '分区', '挂载', '文件系统', '权限',
  '驱动', 'dmesg', '崩溃', '黑屏', '休眠', '挂起', '输入法', '键盘', '触摸板', '触摸屏',
  '系统', '环境诊断', '系统环境', '系统配置', '系统修复', '配置问题', '启动失败', '无法启动',
  '登录失败', '更新系统', '系统更新', '显示管理器', 'pipewire-pulse', '音频服务', '网络服务',
  'arch linux', 'archlinux', 'flatpak', 'nix', 'ssh', '防火墙', 'nftables', 'iptables',
]

const LANGUAGE_KEYWORDS = {
  node: [
    'node.js', 'nodejs', 'node', 'npm', 'pnpm', 'yarn', 'bun', 'javascript', 'typescript',
    'js', 'ts', '前端', 'react', 'vue', 'vite', 'next.js', 'astro', 'eslint', 'jest', 'vitest',
  ],
  python: [
    'python', 'python3', 'pip', 'uv', 'pytest', 'django', 'flask', 'fastapi', 'pyproject',
    'venv', 'conda', 'poetry', 'ruff', 'mypy', 'jupyter',
  ],
  rust: ['rust', 'rustc', 'cargo', 'rustup', 'crate', 'tokio'],
  go: ['golang', 'go.mod', 'go test', 'go build', 'gorilla', 'gin'],
  cpp: ['c++', 'cpp', 'c语言', 'cmake', 'gcc', 'clang', 'makefile', 'meson', 'ninja', 'c/c++'],
  java: ['java', 'maven', 'gradle', 'spring', 'jar', 'javac', 'kotlin', 'spring boot'],
}

const NODE_LOCKS = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['package-lock.json', 'npm'],
  ['npm-shrinkwrap.json', 'npm'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
]

const SCRIPT_NAMES = ['test', 'build', 'lint', 'typecheck', 'dev', 'format', 'check', 'start']

function matchesKeyword(text, keyword) {
  const lower = keyword.toLowerCase()
  if (/^[\x00-\x7f]+$/.test(lower)) {
    const escaped = lower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`(^|[^a-z0-9])${escaped}($|[^a-z0-9])`).test(text)
  }
  return text.includes(lower)
}

async function readJson(file) {
  try {
    const info = await stat(file)
    if (!info.isFile() || info.size > 256 * 1024) return null
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return null
  }
}

export async function detectWorkspace(workspace) {
  const empty = {
    path: workspace ? path.resolve(workspace) : null,
    languages: [],
    manifests: [],
    scripts: [],
    hints: {},
    venv: null,
  }
  if (!workspace) return empty

  let entries
  try {
    entries = await readdir(workspace, { withFileTypes: true })
  } catch {
    return empty
  }

  const names = new Set(entries.map((entry) => entry.name))
  const languages = new Set()
  const manifests = []
  const hints = {}
  let scripts = []
  let venv = null

  if (names.has('package.json')) {
    languages.add('node')
    const pkg = await readJson(path.join(workspace, 'package.json'))
    let manager = null
    if (typeof pkg?.packageManager === 'string') {
      manager = pkg.packageManager.split('@')[0] || null
    }
    if (!manager) {
      for (const [file, name] of NODE_LOCKS) {
        if (names.has(file)) {
          manager = name
          break
        }
      }
    }
    if (manager) hints.node = manager
    manifests.push(manager ? `package.json (${manager})` : 'package.json')
    if (pkg?.scripts && typeof pkg.scripts === 'object') {
      scripts = SCRIPT_NAMES.filter((name) => typeof pkg.scripts[name] === 'string')
    }
  } else {
    for (const [file, name] of NODE_LOCKS) {
      if (names.has(file)) {
        languages.add('node')
        hints.node = name
        manifests.push(`${file} (${name})`)
        break
      }
    }
  }

  const pythonFiles = ['pyproject.toml', 'requirements.txt', 'setup.py', 'Pipfile']
  const hasPython = pythonFiles.some((file) => names.has(file))
    || names.has('uv.lock')
    || names.has('poetry.lock')
    || names.has('.python-version')
  if (hasPython) {
    languages.add('python')
    let manager = null
    if (names.has('uv.lock')) manager = 'uv'
    else if (names.has('poetry.lock')) manager = 'poetry'
    else if (names.has('Pipfile')) manager = 'pipenv'
    else if (names.has('requirements.txt')) manager = 'pip'
    if (manager) hints.python = manager
    const primary = pythonFiles.find((file) => names.has(file))
      ?? (names.has('uv.lock') ? 'uv.lock' : names.has('poetry.lock') ? 'poetry.lock' : '.python-version')
    manifests.push(manager ? `${primary} (${manager})` : primary)
    if (entries.some((entry) => entry.isDirectory() && entry.name === '.venv')) venv = '.venv'
    else if (entries.some((entry) => entry.isDirectory() && entry.name === 'venv')) venv = 'venv'
  }

  if (names.has('Cargo.toml')) {
    languages.add('rust')
    manifests.push('Cargo.toml')
  }

  if (names.has('go.mod')) {
    languages.add('go')
    manifests.push('go.mod')
  }

  const cFiles = [
    ['CMakeLists.txt', 'cmake'],
    ['meson.build', 'meson'],
    ['Makefile', 'make'],
    ['compile_commands.json', 'compile_commands'],
  ]
  const cPrimary = cFiles.find(([file]) => names.has(file))
  if (cPrimary) {
    languages.add('cpp')
    hints.cpp = cPrimary[1]
    manifests.push(cPrimary[1] === 'compile_commands' ? cPrimary[0] : `${cPrimary[0]} (${cPrimary[1]})`)
  }

  if (names.has('pom.xml')) {
    languages.add('java')
    hints.java = 'maven'
    manifests.push('pom.xml (maven)')
  } else if (names.has('build.gradle') || names.has('build.gradle.kts')) {
    languages.add('java')
    hints.java = 'gradle'
    manifests.push(`${names.has('build.gradle') ? 'build.gradle' : 'build.gradle.kts'} (gradle)`)
  }

  return {
    path: path.resolve(workspace),
    languages: LANGUAGE_ORDER.filter((language) => languages.has(language)),
    manifests: manifests.slice(0, 4),
    scripts,
    hints,
    venv,
  }
}

export function classifyTask(text, workspaceInfo, options = {}) {
  const lower = String(text ?? '').toLowerCase()
  const system = SYSTEM_KEYWORDS.some((keyword) => matchesKeyword(lower, keyword))
  const hitLanguages = LANGUAGE_ORDER.filter((language) =>
    LANGUAGE_KEYWORDS[language].some((keyword) => matchesKeyword(lower, keyword)),
  )
  const maxLanguageBuckets = Math.min(
    6,
    Math.max(1, Number.isInteger(options.maxLanguageBuckets) ? options.maxLanguageBuckets : 2),
  )

  let languages = hitLanguages
  if (languages.length === 0 && !system) {
    languages = workspaceInfo?.languages ?? []
  }
  languages = languages.slice(0, maxLanguageBuckets)

  return {
    system,
    languages,
    buckets: [...(system ? ['system'] : []), ...languages],
  }
}

export const SYSTEM_WORDS = SYSTEM_KEYWORDS
export const LANGUAGE_WORDS = LANGUAGE_KEYWORDS
