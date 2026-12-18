import { createHash } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'

const MAX_FILE_BYTES = 64 * 1024
const GLOBAL_NOTES_FILE = 'known-issues.md'

async function readSafe(root, file) {
  try {
    const rootReal = await realpath(root)
    const fileReal = await realpath(file)
    if (fileReal !== rootReal && !fileReal.startsWith(`${rootReal}${path.sep}`)) return null
    const info = await stat(fileReal)
    if (!info.isFile() || info.size > MAX_FILE_BYTES) return null
    return await readFile(fileReal, 'utf8')
  } catch {
    return null
  }
}

export function cleanNoteLines(raw, options = {}) {
  const maxLines = Math.max(1, options.maxLines ?? 4)
  const maxLineChars = Math.max(20, options.maxLineChars ?? 180)
  if (!raw) return []
  return String(raw)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => line
      .replace(/^[-*•]\s+/, '')
      .replace(/^\d+[.)]\s+/, '')
      .replace(/\s+/g, ' '))
    .filter(Boolean)
    .slice(0, maxLines)
    .map((line) => (line.length > maxLineChars ? `${line.slice(0, maxLineChars - 1)}…` : line))
}

export async function readNotes(workspace, dataDir, options = {}) {
  const notesFile = options.notesFile ?? '.dsh/env-context.md'
  const globalPath = path.join(dataDir, GLOBAL_NOTES_FILE)
  const projectPath = workspace && !path.isAbsolute(notesFile)
    ? path.join(workspace, notesFile)
    : null

  const [globalRaw, projectRaw] = await Promise.all([
    readSafe(dataDir, globalPath),
    projectPath ? readSafe(workspace, projectPath) : Promise.resolve(null),
  ])
  const maxLines = options.maxNoteLines ?? 4
  const globalLines = cleanNoteLines(globalRaw, { maxLines })
  const projectLines = cleanNoteLines(projectRaw, { maxLines })
  const fingerprint = createHash('sha1')
    .update(globalLines.join('\n'))
    .update('\0')
    .update(projectLines.join('\n'))
    .digest('hex')
    .slice(0, 12)

  return { globalLines, projectLines, fingerprint }
}
