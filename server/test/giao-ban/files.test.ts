/**
 * files.test.ts — which attached files can be opened from the board.
 *
 *  - only a file that really stands in '<attachments>/<upload>/<name>': not
 *    one beside it, above it, deeper, or reached through a link;
 *  - only an ordinary file, of a size, of a type on the short list;
 *  - what is text is masked; a picture is given as it is.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { attachmentsOf, createFiles, MAX_FILE_BYTES, type Files } from '../../src/giao-ban/files.js'
import { MASK } from '../../src/giao-ban/mask.js'
import { token } from './made-up-tokens.js'

const UP = '0a1b2c3d-0000-4000-8000-00000000000a'
let home: string
let root: string
let files: Files

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'giao-ban-files-'))
  root = attachmentsOf(home)
  mkdirSync(join(root, UP), { recursive: true })
  files = createFiles(root)
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

const put = (path: string, body: string | Buffer = 'x') => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, body)
  return path
}
const both = async (path: string) => [await files.opens(path), await files.read(path)]

describe('a file in its place', () => {
  it('is opened with the type of its name', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255, 254])
    expect(await both(put(join(root, UP, 'biểu đồ.PNG'), png))).toEqual([true, { type: 'image/png', body: png }])
    for (const [name, type] of [
      ['a.html', 'text/html; charset=utf-8'], ['a.svg', 'image/svg+xml; charset=utf-8'], ['a.md', 'text/plain; charset=utf-8'], ['a.jpeg', 'image/jpeg'],
    ]) expect((await files.read(put(join(root, UP, name!))))?.type).toBe(type)
  })

  it('is masked when it is text', async () => {
    const path = put(join(root, UP, 'a.html'), `<p>Khoá ${token('tep')} ở /Users/chu-may/kho</p>`)
    expect((await files.read(path))!.body.toString()).toBe(`<p>Khoá ${MASK} ở ~/kho</p>`)
  })
})

describe('nothing else is opened', () => {
  it('not a file elsewhere, however the path is written', async () => {
    const out = put(join(home, 'rieng.txt'))
    const beside = put(join(root, 'ngoai.txt'))
    const deep = put(join(root, UP, 'sau', 'a.txt'))
    const odd = put(join(root, 'khong-phai-ma', 'a.txt'))
    const like = put(join(`${root}-khac`, UP, 'a.txt'))
    for (const path of [out, beside, deep, odd, like, `${root}/${UP}/../../../../../../rieng.txt`, 'rieng.txt', '', root, join(root, UP), '/etc/hosts', `${out}\0.png`]) {
      expect([path, ...(await both(path))]).toEqual([path, false, null])
    }
  })

  it('not through a link to a place outside, at the file or at its folder', async () => {
    const out = put(join(home, 'kho', 'rieng.txt'))
    symlinkSync(out, join(root, UP, 'a.txt'))
    symlinkSync(join(home, 'kho'), join(root, '0a1b2c3d-0000-4000-8000-00000000000b'))
    for (const path of [join(root, UP, 'a.txt'), join(root, '0a1b2c3d-0000-4000-8000-00000000000b', 'rieng.txt')]) {
      expect([path, ...(await both(path))]).toEqual([path, false, null])
    }
  })

  it('not out of a folder that looks the same at another place', async () => {
    // As long a path as the real one, and '<upload>/<name>' in it as well.
    const twin = put(join(root.replace(/s$/, 'z'), UP, 'a.txt'))
    symlinkSync(twin, join(root, UP, 'a.txt'))
    for (const path of [twin, join(root, UP, 'a.txt')]) expect([path, ...(await both(path))]).toEqual([path, false, null])
  })

  it('not a folder, a pipe, a file that is gone, too large, or of a type that is not on the list', async () => {
    mkdirSync(join(root, UP, 'thu-muc.txt'))
    execFileSync('mkfifo', [join(root, UP, 'ong.txt')])
    truncateSync(put(join(root, UP, 'to.png')), MAX_FILE_BYTES + 1)
    for (const name of ['khong-co.txt', 'thu-muc.txt', 'ong.txt', 'to.png']) expect([name, ...(await both(join(root, UP, name)))]).toEqual([name, false, null])
    for (const name of ['a.pdf', 'a.js', 'a.xhtml', 'a.zip', 'a', 'a.html.exe', '.html']) {
      const path = put(join(root, UP, name))
      expect([name, ...(await both(path))]).toEqual([name, false, null])
    }
  })

  it('nothing at all when Orca keeps no files here', async () => {
    const path = put(join(home, 'a.txt'))
    expect(await createFiles(join(home, 'khong-co')).opens(path)).toBe(false)
    expect(await createFiles(join(home, 'khong-co')).read(path)).toBeNull()
  })
})
