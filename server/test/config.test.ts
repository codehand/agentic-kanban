/**
 * config.test.ts — the checks settings of config.yml.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig } from '../src/config/index.js'

const dir = mkdtempSync(join(tmpdir(), 'config-test-'))
afterAll(() => rmSync(dir, { recursive: true }))

function load(yml: string) {
  const file = join(dir, 'config.yml')
  writeFileSync(file, yml)
  return loadConfig(file)
}

describe('loadConfig checks', () => {
  it.each([
    ['checks: required', 'checks must be a group, got "required"'],
    ['checks:\n  lint: required', 'checks.lint must be a group with a mode, got "required"'],
    ['checks:\n  coverage:', 'checks.coverage must be a group with a mode, got null'],
    ['checks:\n  lint: { mode: Required }', 'checks.lint.mode must be "optional" or "required", got "Required"'],
    ['checks:\n  coverage: { threshold: 80 }', 'checks.coverage.mode must be "optional" or "required", got null'],
    ['checks:\n  coverage: { mode: required, threshold: 80% }', 'checks.coverage.threshold must be a number from 0 to 100, got "80%"'],
    ['checks:\n  coverage: { mode: required, threshold: 101 }', 'got 101'],
    ['checks:\n  coverage: { mode: required, threshold: -1 }', 'got -1'],
    ['checks:\n  coverage: { mode: required, threshold: .nan }', 'got NaN'],
    ['checks:\n  coverage: { mode: required, threshold: }', 'got null'],
  ])('refuses %j', (yml, message) => {
    expect(() => load(yml)).toThrow(message)
  })

  it('reads valid settings', () => {
    expect(load('checks:\n  lint: { mode: required }\n  coverage: { mode: required, threshold: 0 }').checks).toEqual({
      lint: { mode: 'required' },
      coverage: { mode: 'required', threshold: 0 },
    })
  })

  it.each(['', 'checks:', 'lease_ttl_seconds: 60'])('leaves both checks optional for %j', (yml) => {
    expect(load(yml).checks).toEqual({ lint: { mode: 'optional' }, coverage: { mode: 'optional', threshold: 80 } })
  })

  it('loads the config file of this repository', () => {
    const config = loadConfig(fileURLToPath(new URL('../../.ai/config.yml', import.meta.url)))
    expect(config.checks.coverage.threshold).toBe(80)
  })
})
