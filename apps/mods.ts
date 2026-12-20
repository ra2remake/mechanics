import type { Pack } from '@ra2remake/engine/packages/content/index.js'
import {
  catalog as makeCatalog,
  toggleMod,
  type Catalog,
  type Plan,
} from '@ra2remake/engine/apps/mods.js'
import { sources } from './maps.js'
import { editions, extended, roster, expansion } from '../mods/editions.js'
export * from '@ra2remake/engine/apps/mods.js'
export const isEdition = (id: string) => editions.some((p) => p.id === id)
export function catalog(extra: readonly Pack[]) {
  return makeCatalog(extra, {
    editions,
    anchor: roster,
    mapId: 'ww:map',
    finalLayers: ['ww:mode', 'ww:oil', 'ww:scenario'],
    defaults: [
      ...editions,
      ...extra.filter((p) => p.id === 'lab:bots' || sources.some((s) => s.optional && s.owner === p.id)),
    ].map((p) => p.id),
  })
}
export function setEdition(list: Catalog, plan: Plan, yr: boolean) {
  if (yr) return toggleMod(list, plan, expansion.id, true)
  return toggleMod(list, toggleMod(list, plan, extended.id, false), roster.id, true)
}
