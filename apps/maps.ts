import type { Plan } from '@ra2remake/engine/apps/mods.js'
import type { MapEntry } from '@ra2remake/engine/apps/bridge.js'

export const bundledMaps = ['community-maps', 'expansion-maps']
export const sources = [
  ...['ra2', 'yr'].map((folder) => ({ folder, owner: 'ww:' + folder, optional: false })),
  ...['official-maps', ...bundledMaps].map((folder) => ({
    folder,
    owner: 'ww:' + folder,
    optional: true,
  })),
]
export function mapEnabled(
  entry: Pick<MapEntry, 'sourcePack' | 'additionalProviders' | 'userMap' | 'lobby'>,
  plan: Plan,
) {
  const owner = entry.sourcePack
  if (entry.lobby?.requires?.some((id) => !plan.enabled.includes(id))) return false
  if (entry.userMap || !owner || owner === 'user') return true
  const enabled = (id: string) =>
    sources.some((s) => s.owner === id && !s.optional) || plan.enabled.includes(id)
  return enabled(owner) || !!entry.additionalProviders?.some(enabled)
}
