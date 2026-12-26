/**
 * mask.test.ts — strings in the common token shapes are hidden in free text.
 *
 * The tokens are made up (made-up-tokens.ts).
 */
import { describe, it, expect } from 'vitest'
import { mask, MASK } from '../../src/giao-ban/mask.js'
import { TOKENS, PRIVATE_KEY, letters } from './made-up-tokens.js'

describe('strings in a token shape', () => {
  for (const [what, secret] of TOKENS) {
    it(`hides ${what}, and keeps the text around it`, () => {
      for (const text of [secret, `khoá là ${secret}.`, `"${secret}"`, `dòng một\ntoken=${secret}\ndòng ba`]) {
        const out = mask(text)
        expect(out).not.toContain(secret)
        expect(out).not.toContain(secret.slice(-12))
        expect(out).toContain(MASK)
      }
      expect(mask(`khoá là ${secret}.`)).toBe(`khoá là ${MASK}.`)
    })
  }

  it("hides what follows 'Bearer', and keeps the word", () => {
    const secret = letters(32)
    expect(mask(`Authorization: Bearer ${secret}`)).toBe(`Authorization: Bearer ${MASK}`)
    expect(mask(`curl -H "authorization: bearer ${secret}" x`)).toBe(`curl -H "authorization: bearer ${MASK}" x`)
    expect(mask('Bearer abc12345')).toBe(`Bearer ${MASK}`)
  })

  it('hides a secret access key of AWS where it is named as one', () => {
    const secret = letters(40)
    expect(mask(`aws_secret_access_key = ${secret}`)).toBe(MASK)
    expect(mask(`AWS_SECRET_ACCESS_KEY=${secret} làm tiếp`)).toBe(`${MASK} làm tiếp`)
  })

  it('hides a private key block whole, also one that was cut before its end', () => {
    const { begin, end, body } = PRIVATE_KEY
    expect(mask(`trước\n${begin}\n${body}\n${end}\nsau`)).toBe(`trước\n${MASK}\nsau`)
    expect(mask(`trước\n${begin}\n${body}`)).toBe(`trước\n${MASK}`)
    for (const kind of ['OPENSSH ', 'EC ', '']) {
      const block = `${'-----BEGIN ' + kind + 'PRIVATE KEY-----'}\n${body}\n${'-----END ' + kind + 'PRIVATE KEY-----'}`
      expect(mask(block)).toBe(MASK)
    }
  })

  it('hides every one of several in a text', () => {
    const [first, second, third] = [TOKENS[0]![1], TOKENS[6]![1], TOKENS[11]![1]]
    const out = mask(`${first} rồi ${second}, và ${third}; lại ${first}`)
    expect(out).toBe(`${MASK} rồi ${MASK}, và ${MASK}; lại ${MASK}`)
  })
})

describe('the name of a home folder', () => {
  it('is taken out of a path', () => {
    expect(mask('Đã ghi vào /Users/mai/du-an/so-tay/ghi-chu.md')).toBe('Đã ghi vào ~/du-an/so-tay/ghi-chu.md')
    expect(mask('/home/mai/.config/app.json và "/Users/Lan Anh"')).toBe('~/.config/app.json và "~ Anh"')
    expect(mask('cd /Users/mai')).toBe('cd ~')
  })

  it('but not out of an address or a path that only looks alike', () => {
    for (const text of ['xem example.org/Users/mai/trang', 'thư mục du-an/Users/ghi-chu', 'tệp /usr/local/bin/node']) {
      expect(mask(text)).toBe(text)
    }
  })
})

describe('ordinary text', () => {
  it('is left as it is', () => {
    const texts = [
      'Đợi người dịch gửi lại bản sửa, rồi gộp pull request 12.',
      'Run the unit tests of the filter again, then check the page on a phone',
      'a risk-assessment-procedure-document and a task-management-system-design',
      'global-configuration-management and glossary-of-terms-for-the-handbook',
      'The bearer of this letter; bearer certificates; Bearer token',
      'commit 3f2a9c1d7e8b4a6f5c0d1e2f3a4b5c6d7e8f9a0b on branch sua-loi/don-vi-gam',
      'eyJ is how such a token starts; sk- and ghp_ are prefixes',
      'AKIA is a prefix too, and so is ASIA; skiing-in-the-alps-with-friends',
    ]
    for (const text of texts) expect(mask(text)).toBe(text)
  })

  it('that only starts like a key of Tailscale, Google, npm or the tool in use here is left as it is', () => {
    const texts = [
      // Words and sentences about such keys.
      'tskey- là đầu của khoá Tailscale: tskey-auth, tskey-api, tskey-client',
      'xem tskey-auth-key-rotation và tskey-auth-misconfiguration trong sổ tay',
      'AIza is how a Google key starts; AIzawl is a city; GOCSPX- and ya29. are prefixes too',
      'npm_ là đầu của token npm; hga_, hgp_ và hgs_ cũng là đầu của khoá',
      // File names.
      'tskey-rotation-procedure.md, tskey-auth-README.md và docs/tskey-auth-keys-of-the-tailnet.md',
      'AIzaKeyRotation.test.ts, GOCSPX-notes.md, ya29.md và maya29.5-release-notes.txt',
      'npm_package.json, npm_modules_cache.tar.gz và npm_debug_2026_12_26.log',
      'hgs_backup_of_the_database_tables.sql, hgp_notes_for_the_team.md, hga_export.csv',
      // The names npm gives to its own variables.
      'npm_config_registry, npm_package_version, npm_lifecycle_event, npm_config_user_agent, npm_execpath',
      'npm_package_dependencies_better_sqlite3 và npm_package_devDependencies_typescript_eslint_parser',
      // Commit ids, short and whole, next to such a start.
      'commit 3f2a9c1 và 3f2a9c1d7e8b4a6f5c0d1e2f3a4b5c6d7e8f9a0b',
      'npm: 3f2a9c1d7e8b4a6f5c0d1e2f3a4b5c6d7e8f9a0b, tskey: 3f2a9c1d7e8b4a6f5c0d1e2f3a4b5c6d7e8f9a0b',
      'hg log -r 3f2a9c1d7e8b4a6f5c0d1e2f3a4b5c6d7e8f9a0b; nhánh hgs_sua-loi/3f2a9c1d7e8b4a6f5c0d1e2f3a4b5c6d7e8f9a0b',
      'tskey-3f2a9c1d7e8b4a6f5c0d1e2f3a4b5c6d7e8f9a0b.patch',
      // Shorter than a key.
      'AIza' + 'x'.repeat(34) + ' ', 'npm_' + 'x'.repeat(29) + ' ', 'hgp_' + 'x'.repeat(19) + ' ', 'ya29.' + 'x'.repeat(19) + ' ',
    ]
    for (const text of texts) expect(mask(text)).toBe(text)
  })
})
