import type { MatchMode } from '@ra2remake/engine/apps/bridge.js'
import { integer, identifier } from '@ra2remake/engine/packages/contracts/data.js'
export function battleSettings(q: URLSearchParams) {
  const mode = q.get('mode')
  if (mode) identifier(mode, 'mode')
  const positions = (q.get('slots') ?? '').split(',').filter(Boolean).map(Number)
  const teams = (q.get('teams') ?? '').split(',').filter(Boolean).map(Number)
  return {
    expansion: q.get('yr') !== '0',
    expandedRules: q.get('rules') === '1',
    countries: (q.get('sides') ?? 'americans,russians').split(','),
    ...(mode ? { mode: mode as MatchMode } : {}),
    ...(q.get('solidBridges') === '1' ? { solidBridges: true } : {}),
    ...(q.get('noHuts') === '1' ? { noHuts: true } : {}),
    ...(q.get('allyBase') === '0' ? { allyBase: false } : {}),
    ...(q.get('multiEngineer') === '1' ? { multiEngineer: true } : {}),
    ...(q.get('yardStart') === '1' ? { yardStart: true } : {}),
    ...(q.has('seatIds') ? { seatIds: q.get('seatIds')!.split(',').map(Number) } : {}),
    positions,
    teams,
    crates: q.get('crates') === '1',
    ...(q.has('computerPlayers')
      ? {
          computerPlayers: q
            .get('computerPlayers')!
            .split(',')
            .filter(Boolean)
            .map((v) => integer(Number(v), 'computer player', 1, 16)),
        }
      : {}),
    ...(q.has('cratePlayers')
      ? { cratePlayers: integer(Number(q.get('cratePlayers')), 'crate players', 1, 16) }
      : {}),
    credits: integer(Number(q.get('credits') ?? 10000), 'credits', 0, 1000000),
    tech: integer(Number(q.get('tech') ?? 10), 'tech', 1, 10),
    fogOfWar: q.get('fog') === '1',
    explored: q.get('explored') === '1',
    ...(q.get('invincibleTech') === '1' ? { invincibleTech: true } : {}),
    alwaysRadar: q.get('alwaysRadar') === '1',
    autoRepair: q.get('autoRepair') !== '0',
    redeploy: q.get('redeploy') !== '0',
    shortGame: q.get('short') !== '0',
    superweapons: q.get('super') !== '0',
    units: integer(Number(q.get('units') ?? 0), 'units', 0, 10),
  }
}
