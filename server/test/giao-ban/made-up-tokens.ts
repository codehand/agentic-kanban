/**
 * made-up-tokens.ts — strings in the shapes of real tokens, for the tests.
 *
 * All made up, and put together from pieces so that no string in a token
 * shape stands in this public repository.
 */
const letters = (n: number, seed = 'Ab3dEf9hIj') => seed.repeat(Math.ceil(n / seed.length)).slice(0, n)

/** [what it is, the made-up secret] */
export const TOKENS: [string, string][] = [
  ['a GitHub personal token', 'gh' + 'p_' + letters(36)],
  ['a GitHub OAuth token', 'gh' + 'o_' + letters(36)],
  ['a GitHub server token', 'gh' + 's_' + letters(36)],
  ['a GitHub fine-grained token', 'github' + '_pat_' + letters(22) + '_' + letters(59)],
  ['a GitLab personal token', 'gl' + 'pat-' + letters(20)],
  ['a GitLab runner token', 'gl' + 'rt-' + letters(20)],
  ['a Slack bot token', 'xo' + 'xb-' + '1234567890-1234567890123-' + letters(24)],
  ['a Slack app token', 'xa' + 'pp-' + '1-A0123456789-1234567890123-' + letters(32).toLowerCase()],
  ['a Slack webhook', 'hooks.' + 'slack.com/services/' + 'T00000000/B00000000/' + letters(24)],
  ['an AWS access key id', 'AK' + 'IA' + 'IOSFODNN7EXAMPLE'],
  ['an AWS temporary key id', 'AS' + 'IA' + 'IOSFODNN7EXAMPLE'],
  ['an Anthropic key', 'sk-' + 'ant-' + 'api03-' + letters(80)],
  ['an OpenAI key', 'sk-' + letters(48)],
  ['an OpenAI project key', 'sk-' + 'proj-' + letters(60)],
  ['a JSON Web Token', 'ey' + 'JhbGciOiJIUzI1NiJ9' + '.' + 'ey' + 'JzdWIiOiIxMjM0NTY3ODkwIn0' + '.' + letters(43)],
]

/** A made-up GitHub token that no other test uses: `mark` makes it one of a kind. */
export function token(mark: string): string {
  return 'gh' + 'p_' + letters(36, `${mark}Zq7`)
}

export const PRIVATE_KEY = {
  begin: '-----BEGIN ' + 'RSA PRIVATE KEY-----',
  end: '-----END ' + 'RSA PRIVATE KEY-----',
  body: `${letters(64)}\n${letters(64)}\n${letters(20)}`,
}

export { letters }
