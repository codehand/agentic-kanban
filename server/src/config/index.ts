import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parse as parseYaml } from 'yaml'

export interface CheckConfig {
  mode: 'optional' | 'required'
  threshold?: number
}

export interface AppConfig {
  port: number
  adminToken: string
  dbPath: string
  checks: {
    lint: CheckConfig
    coverage: CheckConfig
  }
  leaseTtlSeconds: number
  heartbeatIntervalSeconds: number
}

function loadYamlConfig(configPath: string): Record<string, unknown> {
  try {
    const raw = readFileSync(configPath, 'utf-8')
    return (parseYaml(raw) as Record<string, unknown>) ?? {}
  } catch (err) {
    // Missing config.yml is not fatal — use defaults
    const e = err as NodeJS.ErrnoException
    if (e.code !== 'ENOENT') {
      throw new Error(`Failed to read config.yml at ${configPath}: ${e.message}`)
    }
    return {}
  }
}

function isGroup(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function invalid(key: string, expected: string, value: unknown): never {
  const shown = typeof value === 'number' ? String(value) : JSON.stringify(value)
  throw new Error(`Invalid config.yml: ${key} must be ${expected}, got ${shown}`)
}

/** An absent check is optional. A present one that cannot be read stops the start. */
function readCheck(checks: Record<string, unknown>, name: 'lint' | 'coverage'): Record<string, unknown> {
  const check = checks[name]
  if (check === undefined) return { mode: 'optional' }
  if (!isGroup(check)) invalid(`checks.${name}`, 'a group with a mode', check)
  if (check['mode'] !== 'optional' && check['mode'] !== 'required') {
    invalid(`checks.${name}.mode`, '"optional" or "required"', check['mode'] ?? null)
  }
  return check
}

export function loadConfig(configYmlPath?: string): AppConfig {
  // Env vars
  const PORT = parseInt(process.env['PORT'] ?? '3000', 10)
  const ADMIN_TOKEN = process.env['ADMIN_TOKEN'] ?? ''
  const DB_PATH = process.env['DB_PATH'] ?? 'tasks.db'

  if (!ADMIN_TOKEN) {
    // Warn but don't crash — allows boot in test environments
    process.stderr.write('[config] WARN: ADMIN_TOKEN is not set; admin bootstrap will be skipped\n')
  }

  // File config (config.yml)
  const ymlPath = configYmlPath ?? resolve(process.cwd(), 'config.yml')
  const yml = loadYamlConfig(ymlPath)

  const checks = yml['checks'] ?? {}
  if (!isGroup(checks)) invalid('checks', 'a group', checks)
  const lintCfg = readCheck(checks, 'lint')
  const covCfg = readCheck(checks, 'coverage')
  const threshold = covCfg['threshold'] === undefined ? 80 : covCfg['threshold']
  if (typeof threshold !== 'number' || !(threshold >= 0 && threshold <= 100)) {
    invalid('checks.coverage.threshold', 'a number from 0 to 100', threshold)
  }

  return {
    port: PORT,
    adminToken: ADMIN_TOKEN,
    dbPath: DB_PATH,
    checks: {
      lint: {
        mode: lintCfg['mode'] as CheckConfig['mode'],
      },
      coverage: {
        mode: covCfg['mode'] as CheckConfig['mode'],
        threshold,
      },
    },
    leaseTtlSeconds: (yml['lease_ttl_seconds'] as number | undefined) ?? 900,
    heartbeatIntervalSeconds: (yml['heartbeat_interval_seconds'] as number | undefined) ?? 300,
  }
}
