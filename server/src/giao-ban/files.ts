/**
 * files.ts — the files a bot attached to a card, opened from the board.
 *
 * Only a file Orca keeps for a comment can be opened: Orca puts each into a
 * folder of its own in one place, '<attachments>/<upload>/<name>'. The path
 * comes from Orca's answer about the card, never from a request, and is not
 * trusted all the same: a bot writes the text of a comment, so
 *   - the real path, after every link, must be a file in exactly that place;
 *   - it must be an ordinary file, not larger than MAX_FILE_BYTES;
 *   - its type must be in TYPES. Any other file is named, and not opened.
 *
 * What is text goes through mask.ts, like every other text the board sends.
 * How a file is sent so that it can do nothing: http.ts.
 */
import { constants } from 'node:fs'
import { open, realpath, stat, type FileHandle } from 'node:fs/promises'
import { extname, join, sep } from 'node:path'
import { mask } from './mask.js'

export const MAX_FILE_BYTES = 20 * 1024 * 1024

/** What can be opened, by the end of its name. */
const TYPES = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.svg', 'image/svg+xml; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.htm', 'text/html; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.md', 'text/plain; charset=utf-8'],
  ['.csv', 'text/plain; charset=utf-8'],
  ['.log', 'text/plain; charset=utf-8'],
])

const UPLOAD = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

/** Where Orca keeps the files of comments on this Mac. */
export function attachmentsOf(home: string): string {
  return join(home, 'Library', 'Application Support', 'orca', 'agent-session-attachments')
}

export interface OpenedFile {
  type: string
  body: Buffer
}

export interface Files {
  /** Whether `path` can be opened now. */
  opens(path: string): Promise<boolean>
  /** The file, or null when it must not or cannot be opened. */
  read(path: string): Promise<OpenedFile | null>
}

export function createFiles(root: string): Files {
  /** The real path and the type of a file in its place; null for everything else. */
  async function locate(path: string): Promise<{ real: string; type: string } | null> {
    const [real, place] = await Promise.all([realpath(path), realpath(root)])
    if (!real.startsWith(place + sep)) return null
    const parts = real.slice(place.length + 1).split(sep)
    const type = TYPES.get(extname(real).toLowerCase())
    return parts.length === 2 && UPLOAD.test(parts[0]!) && type ? { real, type } : null
  }

  return {
    async opens(path) {
      try {
        const found = await locate(path)
        if (!found) return false
        const facts = await stat(found.real)
        return facts.isFile() && facts.size <= MAX_FILE_BYTES
      } catch {
        return false
      }
    },

    async read(path) {
      let file: FileHandle | undefined
      try {
        const found = await locate(path)
        if (!found) return null
        // Not through a link that took the place of the file meanwhile, and without waiting on a pipe.
        file = await open(found.real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        const facts = await file.stat()
        if (!facts.isFile() || facts.size > MAX_FILE_BYTES) return null
        // The folder above it may have been changed as well: what is open must be what stands in the place now.
        const now = await locate(path)
        const there = now && (await stat(now.real))
        if (!there || there.ino !== facts.ino || there.dev !== facts.dev) return null
        const body = Buffer.alloc(facts.size)
        const { bytesRead } = await file.read(body, 0, facts.size, 0)
        if (bytesRead !== facts.size) return null
        return { type: found.type, body: found.type.includes('charset') ? Buffer.from(mask(body.toString('utf8'))) : body }
      } catch {
        return null
      } finally {
        await file?.close()
      }
    },
  }
}
