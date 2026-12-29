/**
 * mask.ts — hide what looks like a secret in free text before it leaves the server.
 *
 * The board has no login. What it sends is built field by field from an
 * allow-list (orca-source.ts), so command text, tool results and the like are
 * never sent at all. This is the second line of defence, for the free text
 * that is sent: a note, a description, what a worker said. A string in one of
 * the common token shapes is replaced, and the name of a home folder with it.
 *
 * It is a net for accidents, not a proof: a secret in no known shape passes.
 */

/** What stands in the text where something was hidden (Vietnamese: "hidden"). */
export const MASK = '[đã che]'

/** A private key block; without its end line (a text that was cut), everything after the first line. */
const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g

const SHAPES: RegExp[] = [
  // GitHub: personal, OAuth, user, server and refresh tokens; fine-grained tokens.
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  // GitLab: personal, deploy, runner, trigger… tokens.
  /\bgl(pat|dt|rt|ptt|soat|cbt|imt|ft|agent|oas|ffct)-[A-Za-z0-9_-]{20,}/g,
  // Slack: bot, user, app… tokens, and incoming webhooks.
  /\bxox[a-z]-[A-Za-z0-9-]{10,}/g,
  /\bxapp-[A-Za-z0-9-]{10,}/g,
  /\bhooks\.slack\.com\/services\/[A-Za-z0-9/_-]{10,}/g,
  // AWS: an access key id; a secret access key where it is named as one.
  /\b(AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/g,
  /\baws_secret_access_key\b\s*[=:]\s*\S+/gi,
  // Anthropic and OpenAI keys ('sk-ant-…', 'sk-proj-…', 'sk-…').
  /\bsk-[A-Za-z0-9_-]{20,}/g,
  // Tailscale: auth, API, OAuth client… keys ('tskey-auth-<id>-<secret>'). The last part is
  // random, so it has a capital or a digit in it: 'tskey-auth-misconfiguration' is not a key.
  // A key has one or two parts before that; more than four are not looked through, so that a
  // long text of such parts is read once and not once for each of them.
  /\btskey-(?:[A-Za-z0-9]+-){1,4}(?=[a-z]*[A-Z0-9])[A-Za-z0-9]{16,}/g,
  // Google: an API key, an OAuth client secret, an OAuth access token.
  /\bAIza[A-Za-z0-9_-]{35}/g,
  /\bGOCSPX-[A-Za-z0-9_-]{20,}/g,
  /\bya29\.[A-Za-z0-9_-]{20,}/g,
  // npm: an access token. The names npm gives to its variables ('npm_config_…') have no such run.
  /\bnpm_[A-Za-z0-9]{30,}/g,
  // Keys of a tool in use here: 'hga_', 'hgp_' or 'hgs_' and 43 random characters, which may
  // be '_' and '-' at any place. Random, so a capital or a digit is among them: a long name
  // in small letters ('hgs_backup_of_…') is not a key.
  /\bhg[aps]_(?=[A-Za-z0-9_-]{0,42}[A-Z0-9])[A-Za-z0-9_-]{43}/g,
]

/**
 * 'Bearer <token>' keeps its first word, so the text still says what was
 * there. A token has a digit in it or is long: 'bearer certificates' is not one.
 */
const BEARER = /\b(Bearer)\s+(?:[A-Za-z0-9._~+/=-]{20,}|(?=[A-Za-z._~+/=-]*\d)[A-Za-z0-9._~+/=-]{8,})/gi

/** '/Users/<name>' and '/home/<name>': the name of the account is not for the page. */
const HOME = /(^|[^A-Za-z0-9_.-])\/(Users|home)\/[^/\s"'`<>()]+/g

/**
 * A JSON Web Token: three base64url parts, the first two being JSON objects. A run of letters
 * that begins like one and does not go on like one is passed over whole: a long text of such
 * beginnings is read once, and not once for each of them.
 */
const JWT = /\beyJ[A-Za-z0-9_-]{5,}(\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*)?/g

/** Every rule, for the test that none of them reads a long text again and again. */
export const RULES = [PRIVATE_KEY, JWT, ...SHAPES, BEARER, HOME]

export function mask(text: string): string {
  // The key block first: a token right before it would take the dashes it begins with.
  let out = text.replace(PRIVATE_KEY, MASK).replace(JWT, (run: string, rest?: string) => (rest === undefined ? run : MASK))
  for (const shape of SHAPES) out = out.replace(shape, MASK)
  return out.replace(BEARER, `$1 ${MASK}`).replace(HOME, '$1~')
}
