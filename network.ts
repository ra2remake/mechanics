import { defaultColors } from '@ra2remake/engine/apps/bridge.js'
import { allowedController, resolveSeats } from '@ra2remake/engine/apps/lobby.js'
import { compose } from '@ra2remake/engine/packages/content/index.js'
import { assemble } from '@ra2remake/engine/apps/mods.js'
import type { NetworkMod } from '@ra2remake/engine/apps/network.js'
import { describe } from '@ra2remake/engine/apps/records.js'
import { check, integer, record } from '@ra2remake/engine/packages/contracts/data.js'
import { activeBots, controllers } from './apps/controllers.js'
import { programs } from './apps/programs.js'
import { battleSettings } from './apps/rules/settings.js'
import { buildWorld, controllerLayers, type Recipe } from './apps/rules/world.js'
import { catalog, defaultPlan, isEdition } from './apps/mods.js'
import { mechanics, extended, expansion, roster, editions, mapLayer } from './mods/editions.js'

// These options are part of the mechanics MOD's protocol. The host never
// interprets a country, a game mode, terrain or a placement rule itself.
export const network: NetworkMod = {
  version: 3,
  roster(setup) {
    const raw = setup.settings[mechanics.id]
    check(record(raw), 'MISSING_SETTINGS')
    const options = battleSettings(new URLSearchParams(raw as Record<string, string>))
    check(options.countries.length === setup.slots.length, 'INVALID_PLAYERS')
    return options.countries.map((country, i) => ({
      country,
      team: options.teams[i] ?? 0,
      position: options.positions[i] ?? i,
    }))
  },
  arrange(setup, seats) {
    const settings = setup.settings[mechanics.id]!
    settings.sides = seats.map((s) => s.country).join(',')
    settings.slots = seats.map((s) => s.position).join(',')
    settings.teams = seats.map((s) => s.team).join(',')
  },
  prepare({ setup, entry, field, packs, bots, loadBot }) {
    const raw = setup.settings[mechanics.id]
    check(record(raw), 'MISSING_SETTINGS')
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(raw)) {
      check(typeof value === 'string' && value.length <= 1024, 'INVALID_SETTINGS')
      params.set(key, value)
    }
    const { enabled, colors, slots } = setup
    check(!entry.lobby?.requires?.some((id) => !enabled.includes(id)), 'MAP_PROVIDER_DISABLED')
    check(
      slots.every((id, i) => allowedController(entry.lobby, setup.seatIds?.[i] ?? i + 1, id)),
      'MAP_SEAT_LOCKED',
    )
    const launch = describe(entry, enabled, params, colors)
    check(Object.keys(launch.options).length === Object.keys(raw).length, 'UNKNOWN_SETTING')
    // Only the room can assign computer seats. A client setting must not
    // change whether a human's moving infantry stop to take cover.
    const computers = slots.flatMap((controller, i) => (controller === 'open' ? [] : [i + 1]))
    if (computers.length) {
      params.set('computerPlayers', computers.join(','))
      launch.options.computerPlayers = computers.join(',')
    } else {
      params.delete('computerPlayers')
      delete launch.options.computerPlayers
    }
    // The startup crate count uses participating humans only. Derive it
    // from authoritative seats and preserve it when replaying offline.
    if (params.get('crates') === '1' || params.get('mode') === 'crates') {
      const players = String(Math.max(1, slots.filter((id) => id === 'open').length))
      params.set('cratePlayers', players)
      launch.options.cratePlayers = players
    }
    const requested = battleSettings(params)
    const count = slots.length
    check(requested.countries.length === count && count <= entry.players, 'INVALID_PLAYERS')
    check(!requested.positions.length || requested.positions.length === count, 'INVALID_SLOTS')
    check(!requested.teams.length || requested.teams.length === count, 'INVALID_TEAMS')
    check(!params.has('seatIds'), 'INVALID_SEATS')
    if (setup.seatIds) {
      params.set('seatIds', setup.seatIds.join(','))
      launch.options.seatIds = setup.seatIds.join(',')
    }
    const layers = packs.filter((p) => isEdition(p.id))
    for (const p of layers)
      check(editions.find((e) => e.id === p.id)?.version === p.version, 'INVALID_EDITION')
    const list = catalog(packs.filter((p) => !isEdition(p.id)))
    const plan = defaultPlan(list, { order: enabled, enabled })
    check(plan.enabled.join() === enabled.join(), 'INVALID_MOD_ORDER')
    const countries: Record<string, string> = {}
    if (requested.countries.some((c) => c.startsWith('?'))) {
      const { tables } = compose(controllerLayers(assemble(list, plan, layers)), true)
      for (const [side, row] of Object.entries(tables.sides!))
        if (record(row) && Array.isArray(row.countries))
          for (const id of row.countries) countries[String(id)] = side
    }
    const resolvedSeats = resolveSeats(
      requested.countries.map((country, i) => ({
        country,
        team: requested.teams[i] ?? 0,
        position: requested.positions[i] ?? i,
        color: colors[i + 1]?.toLowerCase() ?? defaultColors[i + 1]!,
      })),
      { ...entry, starts: (field as Recipe['field']).starts },
      countries,
      setup.seed,
      setup.seatIds,
    )
    for (const [key, value] of Object.entries({
      sides: resolvedSeats.map((s) => s.country).join(','),
      slots: resolvedSeats.map((s) => s.position).join(','),
      teams: resolvedSeats.map((s) => s.team).join(','),
    }))
      if (params.has(key)) {
        params.set(key, value)
        launch.options[key] = value
      }
    if (colors.length) launch.colors = [colors[0]!, ...resolvedSeats.map((s) => s.color)]
    const options = battleSettings(params)
    check(
      options.expansion === enabled.includes(expansion.id) &&
        (options.expansion || options.expandedRules) === enabled.includes(extended.id) &&
        enabled.includes(roster.id),
      'INVALID_EDITION',
    )
    const speed = integer(Number(params.get('initialSpeed') ?? 3), 'speed', 1, 5)
    const result = buildWorld(
      {
        field: field as Recipe['field'],
        layers: [...layers, mapLayer(entry)],
        warnings: entry.warnings.filter((w) => w.startsWith('EMBEDDED_RULES')),
      },
      entry,
      options,
      { list, plan },
    )
    const types = activeBots(
      [...bots, ...packs.flatMap((p) => programs(p.id, p.definitions?.controllers))],
      enabled,
      (field as Recipe['field']).extension?.definitions?.controllers ?? entry.controllers,
      entry.lobby?.disableBots,
    )
    return {
      resolvedSeats,
      packs: result.packs,
      id: result.id,
      launch,
      rate: speed,
      bots: types.map((t) => t.id).filter((id) => id !== 'open' && id !== 'closed'),
      ...(types.length ? { controllers: controllers(types, loadBot) } : {}),
    }
  },
}
