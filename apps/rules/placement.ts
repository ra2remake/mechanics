import { check, integer, record } from '@ra2remake/engine/packages/contracts/data.js'
import type { Fields } from '@ra2remake/engine/packages/contracts/data.js'
import type { Point } from '@ra2remake/engine/modules/tactics/api.js'
import { ring, footprint } from '@ra2remake/engine/modules/tactics/foundation.js'
import type { Battlefield } from './field.js'
import type { Mode } from './modes.js'
import type { MatchMode } from '@ra2remake/engine/apps/bridge.js'
export interface Settings {
  mode?: MatchMode
  solidBridges?: boolean
  noHuts?: boolean
  multiEngineer?: boolean
  yardStart?: boolean
  allyBase?: boolean
  expansion?: boolean
  expandedRules?: boolean
  countries?: string[]
  seatIds?: number[]
  positions?: number[]
  teams?: number[]
  credits?: number
  units?: number
  tech?: number
  fogOfWar?: boolean
  explored?: boolean
  alwaysRadar?: boolean
  invincibleTech?: boolean
  autoRepair?: boolean
  redeploy?: boolean
  shortGame?: boolean
  superweapons?: boolean
  rush?: boolean
  oil?: boolean
  crates?: boolean
  cratePlayers?: number
  computerPlayers?: number[]
}
const table = (t: Fields | undefined, id: string): Fields =>
  t && Object.hasOwn(t, id) ? (t[id] as Fields) : {}
// A map may place a capturable variant of a standard defense. Only reuse a
// template when its core combat attributes match. Never mutate global rules,
// turn the variant into a factory product or resolve user-supplied file names.
export function mapDefenses(field: Battlefield, tables: Record<string, Fields>) {
  const aliases: Record<string, string> = {},
    units: Fields = {},
    products: Fields = {}
  for (const [id, raw] of field.variants) {
    const ref = (raw.image ?? '').toLowerCase()
    if (Object.hasOwn(tables.units!, id)) continue
    const u = table(tables.units, ref),
      d = table(tables.products, ref)
    if (
      d.group !== 'defense' ||
      !raw.primary ||
      raw.secondary ||
      (u.weapons as string[])[0] !== 'gun:' + raw.primary.toLowerCase() ||
      u.hp !== Number(raw.strength) ||
      u.armor !== raw.armor?.toLowerCase() ||
      d.power !== Number(raw.power) ||
      !/^(yes|true|1|no|false|0)$/i.test(raw.capturable ?? '')
    )
      continue
    aliases[id] = ref
    units[id] = u
    products[id] = { ...d, tech: -1, capturable: /^(yes|true|1)$/i.test(raw.capturable ?? '') }
  }
  return { aliases, units, products }
}
export function prepare(
  field: Battlefield,
  source: Record<string, Fields>,
  options: Settings = {},
  mode?: Mode,
) {
  const variants = mapDefenses(field, source)
  const tables: Record<string, Fields> = Object.keys(variants.aliases).length
    ? {
        ...source,
        units: { ...source.units, ...variants.units },
        products: { ...source.products, ...variants.products },
      }
    : source
  const { levels, structures } = field
  const tiles = field.tiles.slice()
  const warnings = field.warnings.slice()
  const size = tiles.length
  const active = options.countries ?? ['americans', 'russians']
  check(
    active.length >= 1 && active.length <= 16 && active.length <= field.starts.length,
    'INVALID_PLAYERS',
  )
  const assignment = options.teams ?? []
  check(!assignment.length || assignment.length === active.length, 'INVALID_TEAMS')
  const slots = options.positions ?? []
  check(
    !slots.length || (slots.length === active.length && new Set(slots).size === slots.length),
    'INVALID_STARTS',
  )
  const teams: Fields = {}
  const key = (p: Point) => p.x + p.y * size,
    at = (p: Point) => tiles[p.y]?.[p.x]
  const blocked = new Set<number>(),
    ore = new Set(field.fields.map(key))
  const obstacles: Fields = {}
  for (const wall of field.obstacles) {
    const k = key(wall)
    blocked.add(k)
    const def = table(tables.units, wall.type)
    if (def.hp && (def.tags as string[]).some((tag) => tag === 'wall' || tag === 'tree'))
      obstacles[k] = wall.type
    else {
      const line = tiles[wall.y]!
      tiles[wall.y] = line.slice(0, wall.x) + 'b' + line.slice(wall.x + 1)
    }
  }
  const spawns: Fields[] = [],
    players: number[] = [],
    starts: Point[] = []
  const factions: Fields = {},
    countries: Fields = {}
  const products = tables.products!
  function dims(type: string) {
    const d = table(products, type)
    return { width: Number(d.width ?? 1), height: Number(d.height ?? 1) }
  }
  // Initial Change House actions apply to all tagged actors. An explicit
  // editor assignment takes precedence and follows shuffled start slots.
  function ownerAt(initialSlot?: number, tag?: string, ignoreGrant?: boolean) {
    const slot =
      initialSlot ?? (ignoreGrant || tag === undefined ? undefined : field.grants['tag-' + tag])
    return slot === undefined ? 0 : active.findIndex((_, i) => (options.positions?.[i] ?? i) === slot) + 1
  }
  let missing = 0,
    border = 0,
    overlaps = 0
  for (const { x, y, type, hp, tag, neutral, slot: initialSlot, ignoreGrant } of structures) {
    const d = table(products, type)
    if (options.noHuts && (table(tables.units, type).tags as string[] | undefined)?.includes('repairhut'))
      continue
    if (!d.group) {
      missing++
      continue
    }
    if (at({ x, y }) === 'x') {
      border++
      continue
    }
    const cells = [...footprint({ x, y }, dims(type))]
    if (cells.some((p) => !at(p) || (blocked.has(key(p)) && obstacles[key(p)] !== 'terrain:tree'))) {
      overlaps++
      continue
    }
    const movement = String(table(tables.units, type).movement)
    if (!table(tables.terrain, tiles[y]![x]!)[movement]) {
      overlaps++
      continue
    }
    const owner = ownerAt(initialSlot, tag, ignoreGrant)
    // Empty command posts belong to absent seats, not the neutral house.
    if (field.front && initialSlot !== undefined && !owner) continue
    if (
      !owner &&
      !tag &&
      cells.length === 1 &&
      (table(tables.units, type).tags as string[] | undefined)?.includes('light-wall')
    ) {
      blocked.add(key({ x, y }))
      obstacles[key({ x, y })] = type
      continue
    }
    spawns.push({ x, y, type, owner, health: hp, mission: 'Guard', ...(neutral ? { neutral } : {}) })
    // Native maps place decorative trees inside foundations. A building owns the cell.
    for (const p of cells) {
      blocked.add(key(p))
      delete obstacles[key(p)]
    }
  }
  const cleared = [...blocked].filter((cell) => !obstacles[cell])
  if (missing) warnings.push('OPTIONAL_STRUCTURE_SKIPPED ' + missing)
  if (border) warnings.push('BORDER_SCENERY ' + border)
  if (overlaps) warnings.push('SKIPPED_STRUCTURE ' + overlaps)
  function* nearby(p: Point, n: number) {
    yield p
    for (let r = 1; r <= n; r++) yield* ring(p, 1, 1, r)
  }
  const pad = new Set<number>()
  const initial = integer(options.units ?? 0, 'starting units', 0, 10)
  for (const [index, country] of active.entries()) {
    const owner = index + 1
    const side = Object.keys(tables.sides!).find((id) =>
      (table(tables.sides, id).countries as string[]).includes(country),
    )
    check(side, 'INVALID_COUNTRY ' + country)
    teams[owner] = integer(assignment[index] ?? 0, 'team', 0, 8)
    countries[owner] = country
    factions[owner] = side
    players.push(owner)
    const offset = options.positions?.[index] ?? index
    check(Number.isInteger(offset) && offset >= 0 && offset < field.starts.length, 'INVALID_START')
    const start = field.starts[offset]!
    if (field.front) {
      starts.push(start)
      continue
    }
    const bases = mode?.bases.length
      ? [...mode.bases].sort((a, b) => Number(b === side) - Number(a === side))
      : [side]
    let home: Point | undefined
    for (const faction of bases) {
      check(Object.hasOwn(tables.sides!, faction), 'UNKNOWN_START_SIDE ' + faction)
      const mcv = String(table(tables.sides, faction).mcv)
      const yard = String(table(products, mcv).deploy)
      const box = dims(yard)
      let placed: Point | undefined
      // Some maps mark an ore field, cliff or a whole city block as the start.
      // Keep the old search order, then try a wider ring before rejecting the map.
      for (const p of nearby(start, 48)) {
        if (!at(p) || !table(tables.terrain, at(p)!).build || blocked.has(key(p)) || ore.has(key(p)))
          continue
        const origin = { x: p.x - Math.floor(box.width / 2), y: p.y - Math.floor(box.height / 2) }
        const cells = [...footprint(origin, box)]
        if (
          !cells.every(
            (c) =>
              at(c) &&
              table(tables.terrain, at(c)!).build &&
              !blocked.has(key(c)) &&
              !pad.has(key(c)) &&
              !ore.has(key(c)) &&
              levels[c.y]![c.x] === levels[p.y]![p.x],
          )
        )
          continue
        placed = p
        for (const c of cells) pad.add(key(c))
        break
      }
      // A mobile start can leave a narrow or ore-covered pad. An expanded
      // construction yard must always have its complete foundation.
      if (!placed && !options.yardStart) {
        const movement = String(table(tables.units, mcv).movement)
        for (const p of nearby(start, 32)) {
          const t = at(p)
          if (t && table(tables.terrain, t)[movement] && !blocked.has(key(p)) && !pad.has(key(p))) {
            placed = p
            pad.add(key(p))
            warnings.push('MOBILE_START_ONLY ' + owner)
            break
          }
        }
      }
      check(placed, 'NO_DEPLOYMENT_AREA ' + owner)
      if (!home && placed !== start)
        warnings.push(
          'SHIFTED_START ' + owner + ' ' + start.x + ',' + start.y + ' -> ' + placed.x + ',' + placed.y,
        )
      if (!home) {
        starts.push(placed)
        home = placed
      }
      if (options.yardStart) {
        const at = { x: placed.x - Math.floor(box.width / 2), y: placed.y - Math.floor(box.height / 2) }
        spawns.push({ ...at, owner, type: yard })
        for (const cell of footprint(at, box)) blocked.add(key(cell))
      } else {
        spawns.push({ ...placed, owner, type: mcv })
        blocked.add(key(placed))
      }
    }
    const placed = home!
    for (let i = 0; i < initial; i++) {
      const preference = mode
        ? (i === 0 && mode.firstTroop) || mode.troops[i % mode.troops.length]!
        : options.rush
          ? 'scout'
          : options.oil && i === 0
            ? 'engineer'
            : i % 3 === 0
              ? 'tank'
              : 'basic'
      const type =
        Object.keys(products).find((id) => {
          const product = table(products, id)
          if (
            Number(product.tech) < 0 ||
            product.group === 'civilian' ||
            (product.faction && product.faction !== side)
          )
            return false
          if ((product.excluded as string[] | undefined)?.includes(country)) return false
          const allowed = (product.countries ?? []) as string[]
          return (
            (!allowed.length || allowed.includes(country)) &&
            (table(tables.units, id).tags as string[]).includes(preference)
          )
        }) ?? String(table(tables.sides, side).infantry)
      const p = [...nearby(placed, 8)].find(
        (a) =>
          at(a) &&
          !pad.has(key(a)) &&
          !blocked.has(key(a)) &&
          table(tables.terrain, at(a)!)[String(table(tables.units, type).movement)],
      )
      if (!p) break
      blocked.add(key(p))
      spawns.push({ ...p, type, owner, mission: 'Guard' })
    }
  }
  let skipped = 0
  const infantry = new Map<number, { owner: number; count: number }>()
  for (const {
    x,
    y,
    type,
    hp,
    neutral,
    slot,
    tag,
    ignoreGrant,
    direction,
    veterancy,
    mission,
    subcell,
  } of field.civilians) {
    const pos = { x, y },
      t = at(pos),
      movement = table(tables.units, type).movement,
      foot = table(products, type).group === 'infantry' && movement !== 'air',
      owner = ownerAt(slot, tag, ignoreGrant),
      group = infantry.get(key(pos))
    if (!t || !movement) {
      skipped++
      continue
    }
    // Some official maps put traffic on the cropped margin, rocks or fences.
    // Move to the closest free legal cell, without crossing large gaps.
    const valid = (p: Point) =>
      at(p) && table(tables.terrain, at(p)!)[String(movement)] && !pad.has(key(p)) && !blocked.has(key(p))
    if (
      !valid(pos) &&
      !(foot && group?.owner === owner && group.count < 3 && table(tables.terrain, t)[String(movement)])
    ) {
      const near = [...nearby(pos, 6)].find(valid)
      if (!near) {
        skipped++
        continue
      }
      Object.assign(pos, near)
    }
    if (foot) infantry.set(key(pos), { owner, count: (infantry.get(key(pos))?.count ?? 0) + 1 })
    spawns.push({
      ...pos,
      type,
      owner,
      health: hp,
      ...(neutral ? { neutral } : {}),
      ...(foot && subcell ? { subcell } : {}),
      ...(mission ? { mission } : {}),
      ...(direction !== undefined ? { direction } : {}),
      ...(veterancy ? { veterancy } : {}),
    })
    blocked.add(key(pos))
  }
  if (skipped) warnings.push('SKIPPED_CIVILIAN ' + skipped)
  const bridges: number[] = []
  for (const [y, line] of tiles.entries())
    for (let x = line.indexOf('j'); x >= 0; x = line.indexOf('j', x + 1)) bridges.push(y * size + x)
  const match: Fields = {
    ...field.diplomacy,
    obstacles,
    crates: !!mode?.crateRate || (options.crates ?? false),
    ...(options.computerPlayers?.length ? { computerPlayers: options.computerPlayers } : {}),
    ...(options.cratePlayers !== undefined
      ? { cratePlayers: Math.min(players.length, options.cratePlayers) }
      : {}),
    ...(!!mode?.crateRate ? { crateRate: mode.crateRate } : {}),
    ...(options.solidBridges ? { solidBridges: true } : {}),
    ...(options.allyBase === false ? { allyBase: false } : {}),
    ...(options.multiEngineer ? { multiEngineer: true } : {}),
    bridges,
    ...(field.brokenBridges?.length ? { brokenBridges: field.brokenBridges } : {}),
    ...(field.underDeck ? { underDeck: field.underDeck } : {}),
    ...(field.bridgeScale ? { bridgeScale: field.bridgeScale } : {}),
    tech: Math.min(mode?.tech ?? 10, options.tech ?? 10),
    credits: options.credits ?? 10000,
    ...(options.fogOfWar === false ? { fogOfWar: false } : {}),
    ...(options.explored ? { explored: true } : {}),
    ...(options.invincibleTech ? { invincibleTech: true } : {}),
    ...(options.alwaysRadar ? { alwaysRadar: true } : {}),
    ...(options.autoRepair ? { autoRepair: true } : {}),
    redeploy: options.redeploy ?? true,
    shortGame: options.shortGame ?? true,
    superweapons: options.superweapons ?? true,
    teams,
    factions,
    countries,
    starts,
    levels,
    mines: options.oil ? [] : field.mines.map((p) => ({ ...p })),
    // Map packages and the editor store a one-based overlay frame. Frame
    // zero has no collectible ore. Engine scenarios carry actual bale counts.
    fields: options.oil
      ? []
      : field.fields
          .filter((p) => p.amount > 1 && !blocked.has(key(p)))
          .map((f) => ({ ...f, amount: f.amount - 1 })),
    grow: !options.oil && field.grow,
  }
  if (field.front) {
    const bases = field.front.bases
    check(Array.isArray(bases), 'INVALID_FRONT_BASES')
    match.front = {
      ...field.front,
      bases: bases.map((row) => {
        check(record(row), 'INVALID_FRONT_BASE')
        const slot = integer(row.position, 'position', 1, field.starts.length) - 1
        return { owner: ownerAt(slot), routes: row.routes!, mirrored: row.mirrored ?? false }
      }),
    }
  }
  // Do not allow a map script to introduce a production unit as an arbitrary neutral team.
  const triggers = Object.fromEntries(
    Object.entries(field.triggers).filter(([, row]) => {
      const good = ((row as Fields).actions as Fields[]).every(
        (a) =>
          a.type !== 'field:patrol' ||
          (Number(table(tables.products, String(a.unit)).tech) < 0 &&
            Number(table(tables.units, String(a.unit)).speed) > 0),
      )
      if (!good) warnings.push('UNSUPPORTED_TEAM')
      return good
    }),
  )
  for (const [id, raw] of Object.entries(triggers)) {
    const row = raw as Fields
    const actions = row.actions as Fields[]
    if (actions.some((a) => a.type === 'field:transfer')) {
      triggers[id] = {
        ...row,
        actions: actions.map((a) =>
          a.type === 'field:transfer'
            ? { ...a, owner: active.findIndex((_, i) => (options.positions?.[i] ?? i) === a.slot) + 1 }
            : a,
        ),
      }
    }
  }
  const map: Fields = {
    tiles,
    spawns,
    players,
    match,
    eliminate: true,
    triggers,
    ...(field.zones ? { zones: field.zones } : {}),
  }
  return { map, warnings, variants, cleared, stride: size }
}
