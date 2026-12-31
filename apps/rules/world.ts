import { lockedSeat, resolveSeats, seatLimit } from '@ra2remake/engine/apps/lobby.js'
import { powerups } from '@ra2remake/engine/modules/tactics/strategy.js'
import { travelSpeed } from '@ra2remake/engine/modules/tactics/timing.js'
import { ballisticSpeed } from '@ra2remake/engine/modules/tactics/trajectory.js'
import { compose, splitLayers } from '@ra2remake/engine/packages/content/index.js'
import type { Pack, Patch } from '@ra2remake/engine/packages/content/index.js'
import { check, record, identifier, integer } from '@ra2remake/engine/packages/contracts/data.js'
import type { Fields } from '@ra2remake/engine/packages/contracts/data.js'
import { assemble } from '@ra2remake/engine/apps/mods.js'
import type { Catalog, Plan } from '@ra2remake/engine/apps/mods.js'
import type { Entry } from '@ra2remake/engine/apps/bridge.js'
import { modeList, supported, bans } from './modes.js'
import { prepare, mapDefenses } from './placement.js'
import type { Settings } from './placement.js'
import type { Battlefield, MapRule } from './field.js'

// Recover the northern edge of LocalSize from the original, unedited
// playfield. A raised bridge was applied after clipping the terrain, so
// use the underlying ground elevation. This also works on cached maps.
export function flightEdge(field: Battlefield, width: number, height: number) {
  const { tiles, levels } = field
  if (tiles.length !== width + height + 1 || tiles.some((row) => row.length !== tiles.length)) return
  let left = Infinity,
    right = -Infinity,
    top = Infinity
  for (const [y, row] of tiles.entries())
    for (let x = 0; x < row.length; x++) {
      if (row[x] === 'x') continue
      const col = Math.floor((x - y + width - 1) / 2)
      const elevation =
        Number.parseInt(field.underDeck?.[y * tiles.length + x]?.[1] ?? levels[y]?.[x] ?? '0', 32) || 0
      left = Math.min(left, col)
      right = Math.max(right, col)
      top = Math.min(top, Math.floor((x + y - width - 1 - elevation) / 2))
    }
  if (right < left) return
  return { x: left + Math.ceil(top / 2), y: width - left + Math.floor(top / 2), length: right - left + 1 }
}

export interface Recipe {
  field: Omit<Battlefield, 'variants'> & { variants: [string, Record<string, string>][] }
  layers: Pack[]
  warnings: string[]
}
export type Selection = { list: Catalog; plan: Plan }
type Tables = Record<string, Fields>
const ruleTables = ['units', 'products', 'weapons', 'settings', 'sides'] as const
// Write the same leaf changes to the placement preview and the final content
// compiler. Never mutate the edition, map cache, or another player's settings.
function editor(tables: Tables, patches: Patch[]) {
  return (table: string, key: string, edits: Fields) => {
    const entry = tables[table]?.[key]
    if (!record(entry) || !Object.hasOwn(tables[table]!, key)) return
    const row: Fields = { ...entry }
    tables[table]![key] = row
    for (const [prop, value] of Object.entries(edits)) {
      check(!Object.hasOwn(Object.prototype, prop) && prop !== 'prototype', 'BAD_MAP_FIELD')
      const path = [table, key, prop]
      patches.push({ op: Object.hasOwn(row, prop) ? 'replace' : 'add', path, value, replaces: '*' })
      row[prop] = value
    }
  }
}
function effects(value: Fields, original: Fields) {
  const data = { ...value }
  // Runway capacity comes from physical pads. Passengers on a transport
  // or reactor is independent of that layout.
  if (Array.isArray(original.pads) && original.pads.length) delete data.occupants
  for (const token of ['hospital', 'workshop', 'discount', 'cloner']) {
    if (!Object.hasOwn(data, token)) continue
    const provides = new Set((data.provides ?? original.provides ?? []) as string[])
    if (data[token]) provides.add(token)
    else provides.delete(token)
    data.provides = [...provides]
    delete data[token]
  }
  return data
}
function unitChanges(value: Fields, original: Fields) {
  const data = { ...value }
  for (const [key, field] of [
    ['stageOverrides', 'thresholds'],
    ['eliteStageOverrides', 'eliteThresholds'],
  ] as const) {
    const overrides = data[key]
    if (!record(overrides)) continue
    delete data[key]
    const old = original[field]
    if (data.weapons !== undefined || !Array.isArray(old) || !old.length) continue
    const levels = old.map((n, i) => overrides[i + 1] ?? n)
    if (
      levels.every(
        (n, i) =>
          typeof n === 'number' &&
          Number.isSafeInteger(n) &&
          n > 0 &&
          n <= 1000000 &&
          (i === 0 || n > Number(levels[i - 1])),
      )
    )
      data[field] = levels
  }
  for (const key of [
    'bio',
    'unit-absorb',
    'grinder',
    'cloner',
    'spyable',
    'radar',
    'c4-proof',
    'bombable',
    'unselectable',
    'drainable',
    'resource-destination',
    'detect-disguise',
    'default-area-guard',
    'hold-position',
    'opportunity',
    'deploy-to-land',
    'sensors',
    'stealth',
    'sensor-array',
    'rubble',
    'crate-beneath',
    'money-crate',
    'carries-crate',
    'train',
  ]) {
    if (!Object.hasOwn(data, key)) continue
    const tags = new Set((data.tags ?? original.tags ?? []) as string[])
    if (key === 'stealth' && tags.has('submerged')) {
      if (data[key] === true) tags.add('dive')
      else tags.delete('dive')
    }
    if (data[key] === true) tags.add(key)
    else tags.delete(key)
    data.tags = [...tags]
    delete data[key]
  }
  return data
}
function applyMap(field: Battlefield, tables: Tables, packs: Pack[], edits: MapRule[], patches: Patch[]) {
  const patch = editor(tables, patches),
    ids = new Set(packs.filter((p) => !p.viewOnly).map((p) => p.id))
  const instances = new Map<string, MapRule[]>(),
    match: Fields = {}
  const active = edits.filter(
    (e) =>
      (!e.when || ids.has(e.when)) &&
      (!e.id ||
        e.table === 'warheads' ||
        e.table === 'projectiles' ||
        e.table === 'rotation' ||
        Object.hasOwn(tables[e.table] ?? {}, e.id)),
  )
  const known = new Set([
    ...Object.keys(tables.products!),
    ...Object.keys(tables.sides!).map((id) => 'stolen-' + id),
  ])
  for (const value of [...Object.values(tables.products!), ...active.map((e) => e.value)]) {
    if (record(value))
      for (const list of [value.provides, value.grants])
        if (Array.isArray(list)) for (const tag of list) known.add(String(tag))
  }
  function resolveReferences(table: string, id: string, changes: Fields) {
    if (
      table === 'units' &&
      Array.isArray(changes.weapons) &&
      changes.weapons.some((k) => !Object.hasOwn(tables.weapons!, String(k)))
    ) {
      delete changes.weapons
      delete changes.thresholds
      field.warnings.push('OPTIONAL_WEAPON_SKIPPED ' + id)
    }
    if (table === 'products') {
      for (const fieldName of [
        'secondary',
        'alternate',
        'elite',
        'eliteSecondary',
        'occupy',
        'deathWeapon',
        'payload',
        'eliteOccupy',
        'demolition',
      ]) {
        const ref = changes[fieldName]
        if (ref && !Object.hasOwn(tables.weapons!, String(ref))) {
          delete changes[fieldName]
          field.warnings.push('OPTIONAL_WEAPON_SKIPPED ' + id)
        }
      }
    }
    if (table === 'products') {
      for (const name of ['bonus', 'deploy', 'worker']) {
        const ref = changes[name]
        if (ref && !Object.hasOwn(tables.units!, String(ref))) {
          delete changes[name]
          field.warnings.push('OPTIONAL_UNIT_SKIPPED ' + id)
        }
      }
    }
    // A missing prerequisite from an optional mod must not turn a locked
    // unit into a free unlock. Ignore that override, keeping the prior tree.
    for (const attr of ['requires', 'bypass']) {
      const needs = changes[attr]
      if (Array.isArray(needs) && needs.flat().some((v) => !known.has(String(v)))) {
        field.warnings.push('OPTIONAL_PREREQUISITE_SKIPPED ' + id)
        delete changes[attr]
      }
    }
  }
  for (const edit of active) {
    const { table, id, instance, value } = edit
    if (instance !== undefined) {
      const rows = instances.get(instance) ?? []
      rows.push(edit)
      instances.set(instance, rows)
      continue
    }
    if (table === 'projectiles' || table === 'rotation') {
      if (!id) continue
      if (table === 'rotation') {
        const product = tables.products?.[id]
        const rate = integer(value.turnRate, 'turnRate', 1, 256)
        if (record(product)) {
          const key = product.fixedWing
            ? 'flightTurnRate'
            : product.turretRate !== undefined
              ? 'turretRate'
              : product.turnRate !== undefined || product.group === 'naval'
                ? 'turnRate'
                : undefined
          if (key) patch('products', id, { [key]: Math.min(key === 'turnRate' ? 128 : 127, rate) })
        }
      }
      for (const [key, weapon] of Object.entries(tables.weapons!)) {
        if (!record(weapon) || weapon.projectile !== id || !record(weapon.guidance)) continue
        const guidance = { ...weapon.guidance }
        for (const field of ['courseLock', 'arm', 'acceleration', 'turnRate'])
          if (value[field] !== undefined && (table !== 'rotation' || field === 'turnRate'))
            guidance[field] = value[field]
        patch('weapons', key, { guidance })
      }
      continue
    }
    if (table === 'warheads') {
      if (!id) continue
      for (const [key, weapon] of Object.entries(tables.weapons!)) {
        if (!record(weapon) || weapon.warhead !== id) continue
        const changes: Fields = {}
        for (const attr of ['radius', 'proneDamage', 'edgePercent']) {
          if (attr === 'radius' && weapon.mode === 'control') continue
          if (value[attr] !== undefined) changes[attr] = value[attr]
        }
        if (record(value.verses) && record(weapon.verses))
          changes.verses = { ...weapon.verses, ...value.verses }
        if (Object.keys(changes).length) patch('weapons', key, changes)
      }
      continue
    }
    if (table === 'match') {
      for (const [prop, v] of Object.entries(value)) {
        check(
          [
            'credits',
            'tech',
            'crates',
            'crateRate',
            'truckCrate',
            'trainCrate',
            'soloCrates',
            'campaignSight',
            'crateHouses',
            'explored',
            'fogOfWar',
            'multiEngineer',
            'solidBridges',
            'allyBase',
            'invincibleTech',
            'alwaysRadar',
            'autoRepair',
            'redeploy',
            'superweapons',
            'shortGame',
            'grow',
            'playersAttackNeutral',
          ].includes(prop),
          'INVALID_MATCH_OVERRIDE ' + prop,
        )
        match[prop] = v
      }
      continue
    }
    if (!id || !table || !Object.hasOwn(tables[table] ?? {}, id)) continue
    const original = tables[table]![id] as Fields
    const changes =
      table === 'products'
        ? effects(value, original)
        : table === 'units'
          ? unitChanges(value, original)
          : { ...value }
    if (table === 'settings' && id === 'strategy' && record(changes.powerups)) {
      const odds = changes.powerups
      const base = Array.isArray(original.crateWeights) ? original.crateWeights : []
      changes.crateWeights = powerups.map((key, i) => odds[key] ?? base[i] ?? 0)
      delete changes.powerups
    }
    const timing = (tables.settings?.strategy as Fields | undefined)?.timing
    if (
      table === 'weapons' &&
      (original.arcing || original.rangeSpeed) &&
      record(timing) &&
      changes.speed === undefined &&
      changes.range !== undefined
    ) {
      const leptons = Math.trunc(Number(changes.range) / 100)
      changes.speed = 100 * ballisticSpeed(leptons, Number(timing.gravity))
    }
    if (edit.nativeSpeed !== undefined && changes.speed === undefined) {
      if (table === 'units') {
        const product = tables.products![id] as Fields
        // Native maps can include vehicle keys on a fixed foundation.
        // Only locomotors consume Speed. Jumpjets use JumpjetSpeed.
        if (
          !['structure', 'defense', 'civilian'].includes(String(product.group)) &&
          (original.movement !== 'air' || product.group === 'aircraft')
        )
          changes.speed = Math.min(
            25600,
            travelSpeed(edit.nativeSpeed, Number(product.driveSteps ?? 256)),
          )
        // A spawned rocket's type sets the speed of both launcher ranks.
        if (product.group === 'aircraft' && changes.speed)
          for (const [key, gun] of Object.entries(tables.weapons!))
            if (record(gun) && gun.missile === id) patch('weapons', key, { speed: changes.speed })
      } else if (
        table === 'weapons' &&
        original.speed &&
        !original.missile &&
        !original.arcing &&
        !original.rangeSpeed
      )
        changes.speed = travelSpeed(edit.nativeSpeed)
    }
    resolveReferences(table, id, changes)
    patch(table, id, changes)
  }
  const aliases: Record<string, string> = {},
    units: Fields = {},
    products: Fields = {}
  for (const obj of [...field.structures, ...field.civilians]) {
    const edits = obj.sourceId !== undefined ? instances.get(obj.sourceId) : undefined
    const ref = obj.type,
      base = tables.products![ref],
      unit = tables.units![ref]
    if (!edits || !record(base) || !record(unit)) continue
    const key = identifier('placed:' + obj.sourceId)
    check(!Object.hasOwn(tables.units!, key), 'INSTANCE_ID_COLLISION ' + key)
    let u: Fields = { ...unit },
      p: Fields = { ...base }
    for (const e of edits) {
      const incoming = e.table === 'units' ? unitChanges(e.value, u) : effects(e.value, p)
      resolveReferences(e.table, key, incoming)
      if (e.table === 'units') u = { ...u, ...incoming }
      else p = { ...p, ...incoming }
    }
    p.tech = -1
    p.provides = [...new Set([...((p.provides as string[]) ?? []), ref])]
    units[key] = u
    products[key] = p
    obj.type = key
    aliases[key] = ref
  }
  Object.assign(tables.units!, units)
  Object.assign(tables.products!, products)
  return { aliases, units, products, match }
}
// Program IDs are public strategy names. Controllers are dispatched per
// enabled package, so normalize colliding row keys without losing their IDs.
export function controllerLayers(packs: Pack[]) {
  const known = new Set<string>()
  return packs.map((pack, index) => {
    const table = pack.definitions?.controllers
    if (!table) return pack
    const rows: Fields = {}
    for (const [id, value] of Object.entries(table)) {
      check(record(value), 'INVALID_CONTROLLER')
      let key = identifier(id)
      let i = 0
      while (known.has(key)) key = 'controller:' + index + ':' + ++i
      known.add(key)
      rows[key] = key === id ? value : { id, ...value }
    }
    return { ...pack, definitions: { ...pack.definitions, controllers: rows } }
  })
}
export function resolveEvents(tables: Tables, overrides: Fields): Fields {
  // Expand reusable event templates into ordinary, validated engine clauses.
  // A map may specialize parameters or replace an event by the same key.
  return Object.fromEntries(
    Object.entries({ ...tables.events, ...overrides }).map(([id, row]) => {
      check(record(row), 'INVALID_EVENT ' + id)
      if (row.template === undefined) {
        check(Array.isArray(row.actions) && row.actions.every(record), 'INVALID_ACTIONS ' + id)
        return [id, row]
      }
      const base = tables.eventtypes?.[identifier(row.template)]
      check(record(base) && record(base.on), 'UNKNOWN_EVENT_TYPE ' + row.template)
      check(row.on === undefined || record(row.on), 'INVALID_EVENT_PARAMETERS ' + id)
      const when = [base.when ?? [], row.when ?? []]
      check(when.every(Array.isArray), 'INVALID_CONDITION ' + id)
      const actions = row.actions ?? base.actions
      check(Array.isArray(actions) && actions.every(record), 'INVALID_ACTIONS ' + id)
      return [id, { ...base, ...row, on: { ...base.on, ...row.on }, when: when.flat(), actions }]
    }),
  )
}
export function buildWorld(
  recipe: Recipe,
  entry: Entry,
  options: Settings = {},
  selection?: Selection,
  prepared?: { tables: Tables; presentation: Fields },
) {
  const field: Battlefield = {
    ...recipe.field,
    variants: new Map(recipe.field.variants),
    structures: recipe.field.structures.map((s) => ({ ...s })),
    civilians: recipe.field.civilians.map((s) => ({ ...s })),
    warnings: recipe.field.warnings.slice(),
  }
  let packs = selection ? assemble(selection.list, selection.plan, recipe.layers) : recipe.layers.slice()
  if (field.extension) {
    check(field.extension.id === 'editor:map' && !field.extension.viewOnly, 'INVALID_MAP_EXTENSION')
    packs.push(...splitLayers(field.extension))
  }
  packs = controllerLayers(packs)
  const data = (!selection && !field.extension && prepared) || compose(packs, true)
  const tables: Tables = { ...data.tables }
  for (const k of ruleTables) tables[k] = { ...tables[k] }
  field.triggers = resolveEvents(tables, field.triggers)
  const modes = modeList(tables.modes, data.presentation)

  const allowed = supported(entry, modes)
  const key = options.mode ?? allowed[0]
  check(key && allowed.includes(key), 'MODE_NOT_SUPPORTED')
  const mode = modes[key]!
  const lobby = field.lobby ?? entry.lobby
  if (lobby) {
    const policy = { ...entry, lobby, starts: field.starts }
    const count =
      options.countries?.length ?? Math.min(seatLimit(policy), Math.max(2, lobby.minPlayers ?? 1))
    const resolved = resolveSeats(
      Array.from({ length: count }, (_, i) => {
        const rule = lockedSeat(lobby.seats?.[(options.seatIds?.[i] ?? i + 1) - 1])
        return {
          country: options.countries?.[i] ?? (i % 2 ? 'russians' : 'americans'),
          position: options.positions?.[i] ?? -1,
          team: options.teams?.[i] ?? 0,
          color: '?',
          ...rule,
        }
      }),
      policy,
      {},
      0,
      options.seatIds,
    )
    options = {
      ...options,
      countries: resolved.map((s) => s.country),
      teams: resolved.map((s) => s.team),
      positions: resolved.map((s) => s.position),
    }
  }
  check((options.countries?.length ?? 2) <= entry.players, 'INVALID_PLAYERS')
  const modePatches: Patch[] = [],
    patch = editor(tables, modePatches)
  for (const name of ruleTables) {
    const rows = mode.row[name]
    if (!record(rows)) continue
    for (const [id, value] of Object.entries(rows)) {
      check(record(value), 'INVALID_MODE_ROW ' + id)
      patch(name, id, value)
    }
  }
  for (const [id, p] of Object.entries(tables.products!)) {
    const u = tables.units![id]
    if (record(p) && record(u) && Number(p.tech) >= 0 && bans(mode, u, p))
      patch('products', id, { tech: 11 })
  }
  const deps = packs.filter((p) => !p.viewOnly).map((p) => p.id)
  const modePack: Pack = {
    id: mode.harvest ? 'ww:mode' : 'ww:oil',
    version: '1.0.0',
    loadAfter: deps,
    patches: modePatches,
  }
  packs.push(modePack)
  const variants = mapDefenses(field, tables)
  Object.assign(tables.units!, variants.units)
  Object.assign(tables.products!, variants.products)
  const edits: MapRule[] = [
    ...(record(mode.row.match) ? [{ table: 'match', value: mode.row.match as Fields }] : []),
    ...(field.radiation ? [{ table: 'settings', id: 'strategy', value: field.radiation }] : []),
    ...Object.entries(field.overrides ?? {}).map(([id, value]) => ({ table: 'products', id, value })),
    ...(field.edits ?? []),
  ]
  const patches: Patch[] = []
  const local = applyMap(field, tables, packs, edits, patches)
  // Optional map content is resolved against enabled tables only. Never
  // synthesize rules from disabled editions or leave collision footprints.
  const present = (s: { type: string }) =>
    Object.hasOwn(tables.units!, s.type) && Object.hasOwn(tables.products!, s.type)
  const skipped = new Set(
    [...field.structures, ...field.civilians].filter((s) => !present(s)).map((s) => s.type),
  )
  if (skipped.size) field.warnings.push('OPTIONAL_CONTENT_SKIPPED ' + [...skipped].sort().join(','))
  field.structures = field.structures.filter(present)
  field.civilians = field.civilians.filter(present)
  const start = record(mode.row.start) ? mode.row.start : {}
  const edge = flightEdge(field, entry.width, entry.height)
  const { map, warnings, cleared, stride } = prepare(
    field,
    tables,
    {
      ...options,
      oil: !mode.harvest,
      ...(typeof start.yardStart === 'boolean' ? { yardStart: start.yardStart } : {}),
      ...(typeof start.units === 'number' ? { units: start.units } : {}),
      ...(typeof start.noHuts === 'boolean' ? { noHuts: start.noHuts } : {}),
    },
    mode,
  )
  if (edge) (map.match as Fields).flightEdge = edge
  Object.assign(map.match as Fields, local.match)
  if (lobby?.disableBots) (map.match as Fields).disableBots = true
  const id = 'world:' + entry.hash.slice(0, 16)
  const aliases = { ...variants.aliases, ...local.aliases }
  const defs: Record<string, Fields> = { maps: { [id]: map } }
  if (Object.keys(aliases).length) {
    defs.units = { ...variants.units, ...local.units }
    defs.products = { ...variants.products, ...local.products }
  }
  const last: Pack = {
    id: 'ww:scenario',
    version: '1.0.0',
    requires: { [modePack.id]: modePack.version },
    sourceDigest: entry.hash,
    definitions: defs,
    patches,
  }
  if (Object.keys(aliases).length)
    last.presentation = Object.fromEntries(
      Object.entries(aliases).map(([target, ref]) => [
        target,
        data.presentation[aliases[ref] ?? ref] ?? {},
      ]),
    )
  return {
    id,
    mode: mode.id,
    modeLabel: mode.displayName,
    troops: typeof start.units === 'number' ? start.units : (options.units ?? 0),
    actorAliases: aliases,
    packs: [...packs, ...splitLayers(last)],
    placement: {
      cleared,
      stride,
      types: Object.keys(tables.products!).filter((type) => {
        const unit = tables.units![type]
        return (
          present({ type }) &&
          !(options.noHuts && record(unit) && Array.isArray(unit.tags) && unit.tags.includes('repairhut'))
        )
      }),
    },
    warnings: [...new Set([...warnings, ...recipe.warnings])],
  }
}
