import { compose } from '@ra2remake/engine/packages/content/index.js'
import type { Pack } from '@ra2remake/engine/packages/content/index.js'
import { check, identifier, integer, record } from '@ra2remake/engine/packages/contracts/data.js'
import type { Fields } from '@ra2remake/engine/packages/contracts/data.js'
import { modesOf } from '@ra2remake/engine/apps/bridge.js'
import type { Entry } from '@ra2remake/engine/apps/bridge.js'
import type { Catalog, Plan } from '@ra2remake/engine/apps/mods.js'

function names(raw: unknown) {
  if (raw === undefined) return []
  check(Array.isArray(raw), 'INVALID_MODE_LIST')
  return raw.map((x) => identifier(x))
}
function mode(id: string, raw: unknown, view: unknown) {
  check(record(raw), 'INVALID_MODE ' + id)
  const row = raw as Fields
  const label = record(view) ? view : {}
  const maps = names(row.maps ?? ['standard'])
  const bases = names(row.bases)
  check(bases.length === new Set(bases).size, 'DUPLICATE_BASE')
  const troops = names(row.troops ?? ['tank', 'basic', 'basic'])
  check(troops.length, 'EMPTY_TROOPS')
  const crateRate = integer(row.crateRate ?? 0, 'crateRate', 0, 100)
  return {
    id: identifier(id),
    displayName: label.label ?? row.label ?? id,
    displayHint: label.hint ?? row.hint ?? '',
    label: String(label.label ?? row.label ?? id),
    hint: String(label.hint ?? row.hint ?? ''),
    maps,
    bases,
    troops,
    firstTroop: row.firstTroop ? identifier(row.firstTroop) : '',
    harvest: row.harvest !== false,
    tech: integer(row.tech ?? 10, 'tech', 0, 100),
    crateRate,
    banTags: names(row.banTags),
    banMovement: names(row.banMovement),
    banGroups: names(row.banGroups),
    banProducers: names(row.banProducers),
    row,
  }
}
export type Mode = ReturnType<typeof mode>
export function modeList(raw: Fields = {}, presentation: Fields = {}) {
  return Object.fromEntries(
    Object.entries(raw).map(([id, val]) => [id, mode(id, val, presentation['mode:' + id])]),
  )
}
export function supported(entry: Entry, modes: Record<string, Mode>) {
  const tags = [...modesOf(entry), ...(entry.modeTags ?? [])]
  const ids = Object.values(modes).filter(
    (m) =>
      m.maps.some((t) => tags.includes(t)) && (!entry.lobby?.fixedMode || m.id === entry.lobby.fixedMode),
  )
  const original = modesOf(entry)
  return ids
    .sort(
      (a, b) =>
        Number(original.includes(b.id)) - Number(original.includes(a.id)) ||
        original.indexOf(a.id) - original.indexOf(b.id),
    )
    .map((m) => m.id)
}
// Build only the menu projection. No unit data or artwork is needed to browse maps.
export function modeLayer(p: Pack, skin: Pack = p): Pack {
  return {
    id: p.id,
    version: p.version,
    presentation: Object.fromEntries(
      Object.entries(skin.presentation ?? {}).filter(([k]) => k.startsWith('mode:')),
    ),
    definitions: { modes: p.definitions?.modes ?? {} },
    patches: p.patches?.filter((a) => a.path[0] === 'modes') ?? [],
  }
}
export function menuModes(stock: readonly Pack[], list: Catalog, plan: Plan) {
  const base = new Map(stock.map((p) => [p.id, p]))
  const layers = plan.enabled.map((id) => modeLayer(base.get(id) ?? list.get(id)!))
  const { tables, presentation } = compose(layers, true)
  return modeList(tables.modes, presentation)
}
export function bans(m: Mode, unit: Fields, p: Fields) {
  return (
    m.banGroups.includes(String(p.group)) ||
    m.banMovement.includes(String(unit.movement)) ||
    m.banProducers.some((k) => (p.producers as string[] | undefined)?.includes(k)) ||
    m.banTags.some((k) => (unit.tags as string[] | undefined)?.includes(k))
  )
}
