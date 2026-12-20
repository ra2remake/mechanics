import { mechanics } from '../index.js'
import type { Pack } from '@ra2remake/engine/packages/content/index.js'
// The host needs the edition contracts even when their data is not installed.
// plugin() verifies each installed manifest against these expected versions.
export { mechanics }
export const roster: Pack = {
  id: 'ww:ra2',
  version: '2.0.0',
  requires: { [mechanics.id]: mechanics.version },
}
export const extended: Pack = {
  id: 'ww:yr-mechanics',
  version: '1.0.0',
  requires: { [mechanics.id]: mechanics.version },
}
export const expansion: Pack = {
  id: 'ww:yr',
  version: '2.0.0',
  requires: { [roster.id]: roster.version, [extended.id]: extended.version },
}
export const editions = [mechanics, roster, extended, expansion]

export function mapLayer(entry: { hash: string }): Pack {
  return {
    id: 'ww:map',
    version: '1.0.0',
    sourceDigest: entry.hash,
    loadAfter: [extended.id, expansion.id],
    requires: { [roster.id]: roster.version },
  }
}
