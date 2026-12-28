/**
 * projects.ts — which project a card belongs to, for the view by project.
 *
 * Decided here, in this order; the first step that gives an answer wins:
 *
 *   1. the repositories the item's links name;
 *   2. the repositories its workers run in, as far as they are known;
 *   3. a repository name of the table that stands in the title;
 *   4. a key word of the table that stands in the title.
 *
 * The table is a JSON file of the owner's, outside the repository
 * (GIAO_BAN_PROJECTS_FILE): the projects in the order of their sections, each
 * with its repositories and its key words.
 *
 *   - In steps 1 and 2 a repository becomes a project with the table. One
 *     that is not in the table is a project of its own, under its name (or
 *     the project of the table that has that name). When one of these two
 *     steps finds several different projects, it gives no answer: the title
 *     is asked next (steps 3 and 4), and only when it has no answer either
 *     the first project that was found is taken.
 *   - Steps 3 and 4 read the title only, never a note or a description: a
 *     card does not move when its note changes. Compared without upper/lower
 *     case, in Unicode NFC, whole words only; accents count. Of several
 *     matches the one that starts first in the title wins, then the longest.
 *   - The file is looked at again when the board is asked for its data, so a
 *     changed table is in use within seconds, without a restart. A file that
 *     cannot be used changes nothing: the last good table stays. What is
 *     wrong is told once (never what stands in the file), and the page says
 *     that the table was not read.
 *   - Where a worker runs is asked of Orca once and kept for the life of the
 *     process: it does not change. A few workers are asked per round of the
 *     board, in the background; a card uses what is known so far. An answer
 *     without a workspace and a read that fails are tried again after
 *     RETRY_MS, for a worker that has ended ENDED_TRIES times at most.
 */
import { readFileSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { PlaceSource, SourceItem, SourceMachine } from './source.js'

/** The file of the table is read again this long after the last look, when the board is asked for its data. */
export const TABLE_CHECK_MS = 2_000

/** A table larger than this is not read. */
export const TABLE_MAX_BYTES = 128 * 1024

/** Workers asked per round of one machine. */
export const WORKERS_PER_ROUND = 8

/** A worker whose repository is not known is asked again this long after the last time. */
export const RETRY_MS = 5 * 60_000

/** A worker that has ended is asked this often at most. */
export const ENDED_TRIES = 3

/** Workers kept in mind; beyond that, the one that was not needed for the longest time is forgotten. */
const MAX_WORKERS = 2_000

/** Titles whose place in the table is kept in mind. */
const MAX_TITLES = 2_000

/** One project of the table. */
export interface TableProject {
  name: string
  repos: string[]
  words: string[]
}

/** What is wrong with the file of the table: said without a word of what stands in it. */
export class TableProblem extends Error {}

export interface Placed {
  /** The project of each item that was given, in their order; null for an item that has none. */
  of: (string | null)[]
  /** The projects that have an item, in the order of their sections: those of the table first, then the others by name. */
  names: string[]
  /** The table cannot be read: the last good one is in use ('last'), or there is none ('none'). null: it was read, or none is set. */
  unread: 'last' | 'none' | null
}

export interface Projects {
  /**
   * Ask where the workers of these items of one machine run: only for an item
   * whose links name no repository, a few per call, and in the background.
   * Nothing waits for the answers.
   */
  learn(machine: SourceMachine | null, items: SourceItem[]): void
  /** The project of each of these items, by what is known now. */
  place(items: { machine: SourceMachine | null; item: SourceItem }[]): Placed
}

type Json = Record<string, unknown>

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** How names are compared: without upper/lower case, in Unicode NFC. Accents stay. */
const fold = (text: string): string => text.normalize('NFC').toLowerCase()

const inOrder = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/**
 * The table out of the text of its file:
 *
 *   { "projects": [ { "name": "…", "repos": ["…"], "words": ["…"] } ] }
 *
 * `name` must be there; `repos` and `words` are lists of texts and may be
 * left out. Nothing else may stand in it, and no name, repository or key
 * word twice (compared as `fold` does): which project would it be? Throws a
 * TableProblem that names the place by its number, never by its text.
 */
export function parseTable(text: string): TableProject[] {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new TableProblem('it is not JSON')
  }
  if (!isObject(data) || !Array.isArray(data.projects) || Object.keys(data).length !== 1) {
    throw new TableProblem('it is not { "projects": [ … ] } and nothing else')
  }
  const seen = { name: new Map<string, number>(), repository: new Map<string, number>(), 'key word': new Map<string, number>() }
  /** One name, repository or key word of project `at`: a text that is not empty, and not in the table yet. */
  const one = (kind: keyof typeof seen, value: unknown, at: number): string => {
    if (typeof value !== 'string' || value.trim() === '') throw new TableProblem(`project ${at} has a ${kind} that is not a text`)
    const before = seen[kind].get(fold(value.trim()))
    if (before !== undefined) throw new TableProblem(`a ${kind} of project ${at} stands in project ${before} already`)
    seen[kind].set(fold(value.trim()), at)
    return value.trim()
  }
  return data.projects.map((entry: unknown, index): TableProject => {
    const at = index + 1
    if (!isObject(entry)) throw new TableProblem(`project ${at} is not { "name": … }`)
    if (Object.keys(entry).some((key) => key !== 'name' && key !== 'repos' && key !== 'words')) {
      throw new TableProblem(`project ${at} has a key that is not "name", "repos" or "words"`)
    }
    const list = (kind: 'repository' | 'key word', value: unknown): string[] => {
      if (value === undefined) return []
      if (!Array.isArray(value)) throw new TableProblem(`project ${at} has a ${kind} that is not a text`)
      return value.map((entry: unknown) => one(kind, entry, at))
    }
    return { name: one('name', entry.name, at), repos: list('repository', entry.repos), words: list('key word', entry.words) }
  })
}

/** A project as a card is placed in it: `key` tells projects apart, `name` is shown. */
interface Project {
  key: string
  name: string
}

/**
 * One pattern for all of `texts`: the first place in a title where one of
 * them stands as whole words, and there the longest. A letter, a digit or a
 * mark of a letter right beside it, of any language, means it is a piece of
 * another word.
 */
function wholeWords(texts: string[]): RegExp | null {
  if (texts.length === 0) return null
  const longestFirst = [...texts].sort((a, b) => b.length - a.length).map((one) => one.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&'))
  return new RegExp(`(?<![\\p{L}\\p{N}\\p{M}])(?:${longestFirst.join('|')})(?![\\p{L}\\p{N}\\p{M}])`, 'u')
}

/** A table as it is used: every name, repository and key word under what `fold` makes of it. */
interface Table {
  /** In the order of the file. */
  projects: Project[]
  byName: Map<string, Project>
  byRepo: Map<string, Project>
  /** Step 3 and step 4: what is looked for in a title, and whose it is. */
  inTitle: { pattern: RegExp | null; owner: Map<string, Project> }[]
}

function tableOf(entries: TableProject[]): Table {
  const projects = entries.map((entry) => ({ key: fold(entry.name), name: entry.name }))
  const owners = (pick: (entry: TableProject) => string[]) =>
    new Map(entries.flatMap((entry, index) => pick(entry).map((text): [string, Project] => [fold(text), projects[index]!])))
  const [byRepo, byWord] = [owners((entry) => entry.repos), owners((entry) => entry.words)]
  return {
    projects,
    byName: new Map(projects.map((project) => [project.key, project])),
    byRepo,
    inTitle: [byRepo, byWord].map((owner) => ({ pattern: wholeWords([...owner.keys()]), owner })),
  }
}

/** What is kept in mind of one worker. */
interface Asked {
  /** Where it runs, once Orca has said so: the repository, or null for none. */
  place?: { repo: string | null }
  askedAt: number
  /** How often it was asked after it had ended. */
  endedTries: number
  asking: boolean
}

export function createProjects(opts: {
  source: PlaceSource
  /** The file of the table (GIAO_BAN_PROJECTS_FILE): an absolute path. Without it there is no table. */
  file?: string
  /** Called when the table stops or starts being read: what is wrong with the file, or null. */
  onChange?: (problem: string | null) => void
  checkMs?: number
  maxBytes?: number
  perRound?: number
  retryMs?: number
  endedTries?: number
  maxWorkers?: number
  now?: () => number
}): Projects {
  const { source, file } = opts
  const checkMs = opts.checkMs ?? TABLE_CHECK_MS
  const maxBytes = opts.maxBytes ?? TABLE_MAX_BYTES
  const perRound = opts.perRound ?? WORKERS_PER_ROUND
  const retryMs = opts.retryMs ?? RETRY_MS
  const endedTries = opts.endedTries ?? ENDED_TRIES
  const maxWorkers = opts.maxWorkers ?? MAX_WORKERS
  const now = opts.now ?? Date.now

  let table = tableOf([])
  /** A table was read from the file at least once. */
  let read = false
  /** The text of the file as it was last looked through, good or not; null when the file itself could not be read. */
  let seen: string | null = null
  let problem: string | null = null
  let checkedAt = -Infinity
  const titles = new Map<string, Project | null>() // title → what steps 3 and 4 make of it, with the table of now
  const workers = new Map<string, Asked>() // machine + handle → the worker; the one needed longest ago first

  /** The whole text of the file. */
  function fileText(path: string): string {
    if (!isAbsolute(path)) throw new TableProblem('GIAO_BAN_PROJECTS_FILE is not an absolute path')
    try {
      const stat = statSync(path)
      if (!stat.isFile()) throw new TableProblem('it is not a file')
      if (stat.size > maxBytes) throw new TableProblem(`it is larger than ${maxBytes} bytes`)
      return readFileSync(path, 'utf8')
    } catch (err) {
      if (err instanceof TableProblem) throw err
      throw new TableProblem((err as NodeJS.ErrnoException).code === 'ENOENT' ? 'there is no such file' : 'it cannot be read')
    }
  }

  /** Look at the file again, when the last look is long enough ago. */
  function check(): void {
    if (file === undefined || now() < checkedAt + checkMs) return
    checkedAt = now()
    let wrong: string | null = null
    try {
      let text: string
      try {
        text = fileText(file)
      } catch (err) {
        seen = null // when the file is back, it is new whatever stands in it
        throw err
      }
      if (text === seen) return // as it was: the table of it, or what is wrong with it
      seen = text
      table = tableOf(parseTable(text))
      read = true
      titles.clear()
    } catch (err) {
      if (!(err instanceof TableProblem)) throw err
      wrong = err.message
    }
    if (wrong !== problem) opts.onChange?.(wrong)
    problem = wrong
  }

  /** The project of a repository: with the table, else its own. */
  function ofRepo(repo: string): Project {
    const key = fold(repo)
    return table.byRepo.get(key) ?? table.byName.get(key) ?? { key, name: repo }
  }

  /** The different projects of some repositories, in their order. */
  function projectsOf(repos: string[]): Project[] {
    const found = new Map(repos.map((repo) => ofRepo(repo)).map((project) => [project.key, project]))
    return [...found.values()]
  }

  /** Steps 3 and 4: the project whose repository, else whose key word, stands in the title. */
  function ofTitle(title: string): Project | null {
    let found = titles.get(title)
    if (found === undefined) {
      const text = fold(title)
      found = null
      for (const { pattern, owner } of table.inTitle) {
        const match = pattern?.exec(text)
        if (match) {
          found = owner.get(match[0])!
          break
        }
      }
      if (titles.size >= MAX_TITLES) titles.clear()
      titles.set(title, found)
    }
    return found
  }

  const workerKey = (machine: SourceMachine | null, ctx: string) => `${machine?.on ?? ''}\n${ctx}`

  /** The repositories the workers of an item run in, as far as they are known. */
  function workerRepos(machine: SourceMachine | null, item: SourceItem): string[] {
    return item.workers.flatMap((worker) => workers.get(workerKey(machine, worker.ctx))?.place?.repo ?? [])
  }

  function projectOf(machine: SourceMachine | null, item: SourceItem): Project | null {
    let first: Project | null = null
    for (const repos of [item.repos, workerRepos(machine, item)]) {
      const found = projectsOf(repos)
      if (found.length === 1) return found[0]!
      if (found.length > 1) {
        first = found[0]! // several: no answer, and on to the title
        break
      }
    }
    return ofTitle(item.title) ?? first
  }

  check() // a table that cannot be used is told when the board starts, not when the first page asks

  return {
    learn(machine, items) {
      check()
      // Step 2 is only taken when step 1 finds nothing: no worker is asked for an item whose links name a repository.
      const wanted = items
        .filter((item) => item.repos.length === 0)
        .flatMap((item) => item.workers.map((worker) => ({ worker, key: workerKey(machine, worker.ctx) })))
      // Those in mind are needed still: they are the last to be forgotten.
      for (const { key } of wanted) {
        const asked = workers.get(key)
        if (asked && workers.delete(key)) workers.set(key, asked)
      }
      let room = perRound
      for (const { worker, key } of wanted) {
        if (room === 0) return
        let asked = workers.get(key)
        if (asked && (asked.place || asked.asking || now() < asked.askedAt + retryMs)) continue
        if (asked && worker.ended && asked.endedTries >= endedTries) continue
        if (!asked) {
          if (workers.size >= maxWorkers) workers.delete(workers.keys().next().value!)
          workers.set(key, (asked = { askedAt: 0, endedTries: 0, asking: false }))
        }
        const mine = asked
        room--
        mine.asking = true
        mine.askedAt = now()
        if (worker.ended) mine.endedTries++
        source
          .workerPlace(machine, worker.ctx)
          .then(
            (place) => {
              if (place !== null) mine.place = place
            },
            () => {}, // not read: asked again later
          )
          .finally(() => {
            mine.asking = false
          })
      }
    },

    place(items) {
      check()
      const found = items.map(({ machine, item }) => projectOf(machine, item))
      // A repository that is a project of its own may be written in more than one way ('Kho', 'kho'):
      // one section, under the spelling that comes first.
      const names = new Map<string, string>()
      for (const project of found) {
        if (project === null) continue
        const name = names.get(project.key)
        if (name === undefined || project.name < name) names.set(project.key, project.name)
      }
      const ofTable = table.projects.filter((project) => names.has(project.key)).map((project) => project.key)
      const others = [...names.keys()].filter((key) => !table.byName.has(key)).sort(inOrder)
      return {
        of: found.map((project) => (project === null ? null : names.get(project.key)!)),
        names: [...ofTable, ...others].map((key) => names.get(key)!),
        unread: problem === null ? null : read ? 'last' : 'none',
      }
    },
  }
}
