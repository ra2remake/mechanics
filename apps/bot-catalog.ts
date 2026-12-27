import type { BotType } from '@ra2remake/engine/apps/bridge.js'
import type { Fields } from '@ra2remake/engine/packages/contracts/data.js'
import { check, identifier, integer, record } from '@ra2remake/engine/packages/contracts/data.js'

// A lobby can list and validate strategies without importing their runtime.
// User content selects from a finite set of orders. It never names a module or receives the host.
export function programs(owner: string, table?: Fields): BotType[] {
  return Object.entries(table ?? {}).map(([key, raw]) => {
    check(record(raw), 'INVALID_CONTROLLER')
    const id = identifier(raw.id ?? key)
    check(
      !['human', 'manual', 'bot', 'open', 'closed'].includes(id) &&
        typeof raw.label === 'string' &&
        raw.label.trim() &&
        raw.label.length <= 80,
      'INVALID_CONTROLLER ' + id,
    )
    check(
      ['hold', 'attack', 'defend', 'scout', 'lanes'].includes(String(raw.mode ?? 'attack')),
      'INVALID_TACTIC',
    )
    if (raw.mode === 'lanes') {
      if (raw.engineer !== undefined) identifier(raw.engineer)
      if (raw.rotation !== undefined) {
        check(Array.isArray(raw.rotation) && raw.rotation.length <= 64, 'INVALID_BOT_ROTATION')
        for (const type of raw.rotation) identifier(type)
      }
    }
    for (const key of ['preferred', 'enabled', 'produce'])
      check(raw[key] === undefined || typeof raw[key] === 'boolean', 'INVALID_BOT_FLAG ' + key)
    const rules = raw.rules ?? []
    check(Array.isArray(rules) && rules.length <= 64, 'INVALID_BOT_RULES')
    for (const rule of rules) {
      check(
        record(rule) && ['attack', 'scout', 'hold', 'defend', 'retreat'].includes(String(rule.mode)),
        'INVALID_TACTIC',
      )
      for (const key of ['unit', 'tag', 'target']) if (rule[key]) identifier(rule[key])
      integer(rule.after ?? 0, 'after')
      integer(rule.minArmy ?? 0, 'minArmy', 0, 1000)
      integer(rule.minCredits ?? 0, 'minCredits')
      integer(rule.maxHealth ?? 100, 'maxHealth', 1, 100)
      integer(rule.threatRadius ?? 0, 'threatRadius', 0, 512)
    }
    integer(raw.cadence ?? 30, 'cadence', 5, 1800)
    integer(raw.threshold ?? 4, 'threshold', 1, 500)
    integer(raw.radius ?? 24, 'radius', 1, 512)
    integer(raw.after ?? 0, 'after')
    check(record(raw.targets ?? {}) && record(raw.orders ?? {}), 'INVALID_BOT_TABLE')
    for (const [type, count] of Object.entries(raw.targets ?? {})) {
      identifier(type)
      integer(count, 'target', 0, 500)
    }
    for (const [type, order] of Object.entries(raw.orders ?? {})) {
      identifier(type)
      check(['attack', 'hold', 'scout', 'defend'].includes(String(order)), 'INVALID_TACTIC')
    }
    return {
      owner,
      id,
      label: raw.label,
      folder: '',
      program: raw as Fields,
      preferred: raw.preferred === true,
    }
  })
}

export function activeBots(
  types: readonly BotType[],
  enabled: readonly string[],
  map?: Fields,
  disableBots = false,
) {
  const result = new Map<string, BotType>()
  if (!disableBots)
    for (const owner of enabled)
      for (const type of types)
        if (type.owner === owner && (!result.has(type.id) || type.program)) result.set(type.id, type)
  for (const type of programs('editor:map', map)) result.set(type.id, type)
  for (const type of result.values()) if (type.program?.enabled === false) result.delete(type.id)
  return [...result.values()].sort((a, b) => Number(b.preferred) - Number(a.preferred))
}

// Older saves recorded strategy IDs before the stock controller MOD
// appeared in launch.enabled. Restore only those specific recorded strategies.
export function matchBots(
  types: readonly BotType[],
  enabled: readonly string[],
  saved?: readonly string[],
  map?: Fields,
  disableBots = false,
) {
  const active = activeBots(types, enabled, map, disableBots)
  if (saved && !disableBots)
    for (const type of types)
      if (type.owner === 'lab:bots' && saved.includes(type.id) && !active.some((t) => t.id === type.id))
        active.push(type)
  return active
}
