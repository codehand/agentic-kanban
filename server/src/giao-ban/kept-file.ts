/**
 * kept-file.ts — a small file of the board's own: the reports the owner has
 * seen (seen.ts), and what they have answered (answers.ts). One per port, for
 * the user alone.
 *
 *   - The file is the truth. It is read again before every change, written
 *     whole under another name and then put in place. Nothing counts before
 *     it is on the disk.
 *   - A file that is there and cannot be used is never written over. The board
 *     goes on with what it knew, says so, and saves nothing until the file is
 *     usable again (or gone): it looks at every round.
 *
 * Reading and writing are synchronous: the file is small, and two presses can
 * never come between each other.
 */
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** unreadable — the file is there and cannot be used; unwritable — a change could not be put on the disk. */
export type FileProblem = 'unreadable' | 'unwritable'

export interface KeptFile<T> {
  /** What the file held when it was last read or written. */
  value(): T
  problem(): FileProblem | null
  /** Take what the file holds, change it, and put it back when that is something else. False: nothing was saved. */
  change(edit?: (value: T) => void): boolean
}

/** The folder of the board's own files, beside its numbers of runs (runs.ts). */
export function keptIn(home: string, name: string): string {
  return join(home, 'Library', 'Application Support', 'giao-ban', name)
}

export function createKeptFile<T>(opts: {
  file: string
  /** What there is without a file. */
  empty: () => T
  /** What a file says. Throws when it is not exactly in its shape. */
  parse: (text: string) => T
  textOf: (value: T) => string
  /** Called when the file stops or starts being usable. */
  onChange?: (problem: FileProblem | null) => void
}): KeptFile<T> {
  const { file } = opts
  let value = opts.empty()
  let problem: FileProblem | null = null

  function load(): T {
    let text: string
    try {
      text = readFileSync(file, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return opts.empty()
      throw err
    }
    return opts.parse(text)
  }

  function write(text: string): void {
    const half = `${file}.${process.pid}.tmp`
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    rmSync(half, { force: true })
    try {
      const fd = openSync(half, 'wx', 0o600)
      try {
        writeFileSync(fd, text)
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      renameSync(half, file)
    } catch (err) {
      rmSync(half, { force: true })
      throw err
    }
  }

  function setProblem(next: FileProblem | null): void {
    if (next !== problem) opts.onChange?.(next)
    problem = next
  }

  function change(edit: (value: T) => void = () => {}): boolean {
    let next: T
    try {
      next = load()
    } catch {
      setProblem('unreadable')
      return false
    }
    const before = opts.textOf(next)
    edit(next)
    const after = opts.textOf(next)
    try {
      if (after !== before) write(after)
    } catch {
      setProblem('unwritable')
      return false
    }
    value = next
    setProblem(null)
    return true
  }

  change()
  return { value: () => value, problem: () => problem, change }
}
