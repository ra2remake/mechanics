import type { BotPlugin } from '@ra2remake/engine/apps/local-match.js'
import type { Fields } from '@ra2remake/engine/packages/contracts/data.js'
import { Showcase } from '../bots.js'
import { laneOrders } from './lane-orders.js'
export { programs } from './bot-catalog.js'

export const createProgram = (program: Fields, ...[, seat, map]: Parameters<BotPlugin['createBot']>) => {
  const cadence = Number(program.cadence ?? 30)
  if (program.mode === 'lanes') return laneOrders(program, seat, map, cadence)
  const producer = new Showcase(seat, map, cadence, program.targets as Record<string, number> | undefined)
  const orders = (program.orders ?? {}) as Fields
  const rules = (program.rules ?? []) as Fields[]
  return {
    cadence,
    save: () => producer.save(),
    restore: producer.restore.bind(producer),
    step(tick: number) {
      if (tick % cadence) return
      if (program.produce !== false) producer.step(tick)
      if (tick < Number(program.after ?? 0)) return
      const { info, rows } = seat.output.query()
      const home = map.starts[info.player - 1],
        team = map.teams[info.player]
      if (!home || !info.economy || info.economy.eliminated || info.outcome) return
      const enemy = rows.filter(
        (r) => r.owner && r.owner !== info.player && !(team && map.teams[r.owner] === team),
      )
      const army = rows.filter(
        (r) =>
          r.own &&
          map.units[r.type]!.speed &&
          !map.units[r.type]!.tags.some((t) => ['miner', 'worker', 'mcv'].includes(t)) &&
          (map.units[r.type]!.weapons.length || orders[r.type]),
      )
      const distance = (a: typeof home, b: typeof home) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2
      const closest = enemy.reduce((n, r) => Math.min(n, distance(r, home)), Infinity)
      const credits = info.economy.credits
      const applicable = rules.filter(
        (rule) =>
          tick >= Number(rule.after ?? 0) &&
          army.length >= Number(rule.minArmy ?? 0) &&
          credits >= Number(rule.minCredits ?? 0) &&
          (!rule.threatRadius || closest <= Number(rule.threatRadius) ** 2),
      )
      const other = map.starts.filter(
        (_, i) => i !== info.player - 1 && !(team && map.teams[i + 1] === team),
      )
      let sent = 0
      for (const r of army) {
        if (r.combat?.disabled) continue
        const rule = applicable.find(
          (v) =>
            (!v.unit || v.unit === r.type) &&
            (!v.tag || map.units[r.type]!.tags.includes(String(v.tag))) &&
            100 * r.hp <= r.maxHp * Number(v.maxHealth ?? 100),
        )
        const mode = rule?.mode ?? orders[r.type] ?? program.mode ?? 'attack'
        if (mode === 'retreat') {
          if (distance(home, r) > 9 && r.own!.order.kind !== 'move') {
            seat.input.submit({ type: 'order:move', payload: { entity: r.id, x: home.x, y: home.y } })
            if (++sent >= 24) break
          }
          continue
        }
        if (mode === 'hold' || r.own!.order.kind !== 'idle' || r.own!.status?.mission) continue
        if (!rule && mode === 'attack' && army.length < Number(program.threshold ?? 4)) continue
        const target =
          mode === 'scout'
            ? undefined
            : enemy.reduce<typeof r | undefined>((best, v) => {
                if (mode === 'defend' && distance(v, home) > Number(program.radius ?? 24) ** 2)
                  return best
                if (rule?.target && best && (best.type === rule.target) !== (v.type === rule.target))
                  return v.type === rule.target ? v : best
                return !best || distance(r, v) < distance(r, best) ? v : best
              }, undefined)
        const dest =
          target ?? (mode === 'defend' ? undefined : other[Math.floor(tick / 900) % other.length])
        if (!dest) continue
        if (target)
          seat.input.submit({ type: 'order:attack', payload: { entity: r.id, target: target.id } })
        else
          seat.input.submit({
            type: mode === 'scout' ? 'order:move' : 'order:advance',
            payload: { entity: r.id, x: dest.x, y: dest.y },
          })
        if (++sent >= 24) break
      }
    },
  }
}
