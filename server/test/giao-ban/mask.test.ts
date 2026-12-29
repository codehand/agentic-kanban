/**
 * mask.test.ts — strings in the common token shapes are hidden in free text.
 *
 * The tokens are made up (made-up-tokens.ts).
 */
import { describe, it, expect } from 'vitest'
import { mask, MASK, RULES } from '../../src/giao-ban/mask.js'
import { TOKENS, PRIVATE_KEY, letters } from './made-up-tokens.js'

describe('strings in a token shape', () => {
  it('hides a private key that stands right after a JSON Web Token', () => {
    const jwt = TOKENS.find(([what]) => what === 'a JSON Web Token')![1]
    expect(mask(`${jwt}${PRIVATE_KEY.begin}\n${PRIVATE_KEY.body}\n${PRIVATE_KEY.end}`)).toBe(MASK + MASK)
  })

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
      // A name as long as a key and longer, in small letters.
      'hgs_backup_of_the_database_tables_before_the_move.sql và hgp_notes-for-the-team-about-the-new-release-plan.md',
      // The names npm gives to its own variables.
      'npm_config_registry, npm_package_version, npm_lifecycle_event, npm_config_user_agent, npm_execpath',
      'npm_package_dependencies_better_sqlite3 và npm_package_devDependencies_typescript_eslint_parser',
      // Commit ids, short and whole, next to such a start.
      'commit 3f2a9c1 và 3f2a9c1d7e8b4a6f5c0d1e2f3a4b5c6d7e8f9a0b',
      'npm: 3f2a9c1d7e8b4a6f5c0d1e2f3a4b5c6d7e8f9a0b, tskey: 3f2a9c1d7e8b4a6f5c0d1e2f3a4b5c6d7e8f9a0b',
      'hg log -r 3f2a9c1d7e8b4a6f5c0d1e2f3a4b5c6d7e8f9a0b; nhánh hgs_sua-loi/3f2a9c1d7e8b4a6f5c0d1e2f3a4b5c6d7e8f9a0b',
      'tskey-3f2a9c1d7e8b4a6f5c0d1e2f3a4b5c6d7e8f9a0b.patch và hgs_3f2a9c1d7e8b4a6f5c0d1e2f3a4b5c6d7e8f9a0b.patch',
      // Shorter than a key.
      'AIza' + 'x'.repeat(34) + ' ', 'npm_' + 'x'.repeat(29) + ' ', 'hgp_' + 'X1-_'.repeat(10) + 'X1 ', 'ya29.' + 'x'.repeat(19) + ' ',
    ]
    for (const text of texts) expect(mask(text)).toBe(text)
  })

  it('that is 2 MB of the beginning of any of the shapes is read once, and not once for each of them', () => {
    const examples = [
      ...TOKENS.map(([, secret]) => secret), PRIVATE_KEY.begin, `aws_secret_access_key = ${letters(40)}`, `Bearer ${letters(32)}`, 'Bearer abc12345', '/Users/ten/kho',
    ]
    for (const rule of RULES) {
      const mine = examples.filter((one) => new RegExp(rule.source, rule.flags.replace('g', '')).test(one))
      expect([rule.source, mine.length > 0]).toEqual([rule.source, true]) // a new rule needs an example here
      for (const start of new Set([6, 12].map((length) => mine[0]!.slice(0, length)))) {
        for (const between of ['-', '.', ' ', '']) {
          const text = (start + between).repeat(Math.ceil(2_000_000 / (start + between).length))
          // The best of three: another program may take the processor for a moment.
          let took = Infinity
          for (let n = 0; n < 3 && took >= 500; n += 1) {
            const started = performance.now()
            text.replace(rule, MASK)
            took = Math.min(took, performance.now() - started)
          }
          expect([rule.source, start + between, took < 500]).toEqual([rule.source, start + between, true])
        }
      }
    }
  }, 60_000)

  it('that is 2 MB of beginnings of a JSON Web Token does not hold the board, and the token after them is found', () => {
    const jwt = TOKENS.find(([what]) => what === 'a JSON Web Token')![1]
    const long = '-eyJaaaaa'.repeat(222_223)
    let took = Infinity
    for (let n = 0; n < 3 && took >= 2000; n += 1) {
      const started = performance.now()
      expect(mask(`${long} ${jwt}`) === `${long} ${MASK}`).toBe(true)
      took = Math.min(took, performance.now() - started)
    }
    expect(took).toBeLessThan(2000) // all the rules together; it took minutes
  }, 60_000)

  it('that is very long and made to be slow is read in the time a short one takes, many times over', () => {
    // 200,000 characters each. A shape that looks through the rest of the text from every
    // start would need minutes for one of these; one that does not needs a few milliseconds.
    const long = (piece: string) => piece.repeat(Math.ceil(200_000 / piece.length))
    const starts = [
      long('tskey-'), long('tskey-a-'), long('tskey-auth-k1-'), `tskey-${long('a-')}`, long('tskey-a-b-c-d-e '),
      long('hgp_'), long('hgp_-'), long('hgs_a-'), long('npm_'), long('AIza '), long('GOCSPX- '), long('ya29.'),
    ]
    const started = performance.now()
    for (const text of starts) expect(mask(text)).toBe(text) // and none of it is a key
    // The same starts with a key at the very end: found, after all that came before it.
    const key = TOKENS.find(([what]) => what === 'a Tailscale auth key')![1]
    expect(mask(`${long('tskey-a-')} ${key}`).endsWith(` ${MASK}`)).toBe(true)
    expect(performance.now() - started).toBeLessThan(5000)
  })
})
