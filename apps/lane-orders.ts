import type { BotSeat } from '@ra2remake/engine/apps/local-match.js'
import type { Briefing } from '@ra2remake/engine/apps/briefing.js'
import type { Fields, Json } from '@ra2remake/engine/packages/contracts/data.js'
import { check, integer, record } from '@ra2remake/engine/packages/contracts/data.js'
import { encodePlan, type Point, type Row } from '@ra2remake/engine/modules/tactics/api.js'

const distance = (a: Point, b: Point) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2
const nearest = <T extends Point>(origin: Point, points: readonly T[]) =>
  points.reduce<T | undefined>(
    (best, p) => (!best || distance(origin, p) < distance(origin, best) ? p : best),
    undefined,
  )

// A map program only receives the public briefing and its seat's observations.
// Every maneuver goes through the same inputs, visibility and queues as a player.
export function laneOrders(program: Fields, seat: BotSeat, map: Briefing, cadence: number) {
  const front = map.front
  check(front, 'MISSING_FRONT')
  let bought = 0,
    lastEngineer = -1
  const cleared = new Set<number>()
  const rotation = (program.rotation ?? []) as string[]
  const engineer = String(program.engineer ?? '')
  return {
    cadence,
    save: (): Json => ({ bought, lastEngineer, cleared: [...cleared] }),
    restore(data: Json) {
      check(record(data), 'INVALID_BOT_MEMORY')
      bought = integer(data.bought, 'bought')
      lastEngineer = integer(data.lastEngineer, 'last engineer', -1)
      check(
        Array.isArray(data.cleared) && data.cleared.length <= front.objectives.length,
        'INVALID_BOT_MEMORY',
      )
      cleared.clear()
      for (const key of data.cleared)
        cleared.add(integer(key, 'objective', 0, map.width * map.tiles.length - 1))
    },
    step(tick: number) {
      if (tick % cadence) return
      const { info, rows } = seat.output.query()
      const h = info.economy,
        owner = info.player,
        team = map.teams[owner]
      if (!h || h.eliminated || info.outcome) return
      const base = front.bases.find((b) => map.teams[b.owner] === team)!
      const home = map.starts[base.owner - 1]!
      const routes = base.routes,
        army = rows.filter((r) => r.own && map.units[r.type]!.speed && !r.combat?.disabled)
      const opponents = rows.filter(
        (r) =>
          r.owner &&
          map.teams[r.owner] !== team &&
          !r.combat?.missile &&
          !map.units[r.type]!.tags.includes('invulnerable'),
      )
      const objectives = opponents.filter(
        (r) => front.bases.some((b) => b.owner === r.owner) && !map.units[r.type]!.speed,
      )
      const pending = front.objectives.filter((p) => {
        const key = p.x + p.y * map.width
        if (map.teams[p.owner] === team || cleared.has(key)) return false
        if (objectives.some((r) => r.x === p.x && r.y === p.y) || !info.visible.includes(key)) return true
        cleared.add(key)
        return false
      })
      const danger = opponents.filter((r) => distance(home, r) < 21 ** 2 && map.units[r.type]!.speed)
      const locations = map.sites.filter(
        (p) => !rows.some((r) => r.x === p.x && r.y === p.y && r.owner && map.teams[r.owner] === team),
      )
      const captain = base.owner !== owner
      if (
        captain &&
        program.produce !== false &&
        rotation.length &&
        army.length < Number(program.threshold ?? 24)
      ) {
        // Run both queues, but reserve unpaid installments to avoid starving
        // an expensive tank with a stream of cheap infantry.
        let budget =
          h.credits -
          [...h.queues.infantry, ...h.queues.vehicle].reduce((sum, j) => sum + j.cost - j.paid, 0)
        const ok = (id: string) => h.available.includes(id) && h.prices[id]! <= budget
        const train = (type: string) => {
          seat.input.submit({ type: 'build:queue', payload: { type } })
          budget -= h.prices[type]!
        }
        const exclusive = front.tiers.flatMap((t) => t.exclusive[h.country] ?? [])
        const trainGroup = (group: 'infantry' | 'vehicle') => {
          const choices = [...rotation, ...exclusive].filter(
            (id) => h.available.includes(id) && map.products[id]!.group === group,
          )
          if (!choices.length || h.queues[group].length) return
          const type = choices[(group === 'vehicle' ? bought : h.built) % choices.length]!
          if (ok(type)) {
            train(type)
            if (group === 'vehicle') bought++
          }
        }
        trainGroup('vehicle')
        const target = nearest(map.starts[owner - 1]!, locations)
        if (
          engineer &&
          ok(engineer) &&
          !h.queues.infantry.length &&
          !army.some((r) => r.type === engineer) &&
          target &&
          !danger.length &&
          (lastEngineer < 0 || tick - lastEngineer > 1350)
        ) {
          train(engineer)
          lastEngineer = tick
        } else if (budget > 900 || h.queues.vehicle.length || danger.length) trainGroup('infantry')
      }
      const lane = map.starts.filter(
        (_, i) => i + 1 !== base.owner && i + 1 < owner && map.teams[i + 1] === team,
      ).length
      const engineerOrders = (r: Row) => {
        const target = nearest(
          r,
          rows.filter(
            (b) =>
              map.products[b.type]!.capturable &&
              map.units[b.type]!.tags.includes('tech-site') &&
              (!b.owner || map.teams[b.owner] !== team),
          ),
        )
        if (target)
          seat.input.submit({ type: 'order:enter', payload: { entity: r.id, target: target.id } })
        else {
          const dest = nearest(r, locations)
          if (dest)
            seat.input.submit({ type: 'order:move', payload: { entity: r.id, x: dest.x, y: dest.y } })
        }
      }
      for (const r of army) {
        const own = r.own!
        if (own.order.kind !== 'idle' || own.status?.mission || own.status?.plan?.length) continue
        if (r.type === engineer) {
          engineerOrders(r)
          continue
        }
        if (!map.units[r.type]!.weapons.length) continue
        if (captain && danger.length && distance(r, home) < 32 ** 2) {
          const at = nearest(r, danger)!
          seat.input.submit({ type: 'order:advance', payload: { entity: r.id, x: at.x, y: at.y } })
          continue
        }
        const objective = nearest(r, objectives)
        if (objective && distance(r, objective) < 17 ** 2) {
          seat.input.submit({ type: 'order:attack', payload: { entity: r.id, target: objective.id } })
          continue
        }
        // Reinforcements use the closest lane. Commanders spread by seat,
        // periodically rotate, then recover the closest segment after combat.
        let path = routes[(lane + Math.floor(tick / 1350)) % routes.length]!
        let i = 0,
          best = Infinity
        if (!captain || distance(home, r) > 20 ** 2)
          for (const route of routes)
            for (const [k, p] of route.entries()) {
              const d = distance(r, p)
              if (d < best) {
                best = d
                path = route
                i = k
              }
            }
        if (distance(r, path[i]!) <= 5 ** 2) i++
        // After breaching the courtyard, sweep the surviving side towers.
        // Finish an unseen site with an attack-move, never a hidden target ID.
        if (i >= path.length || distance(r, path.at(-1)!) < 11 ** 2) {
          const site = nearest(r, pending)
          if (site)
            seat.input.submit({ type: 'order:advance', payload: { entity: r.id, x: site.x, y: site.y } })
          else if (objective)
            seat.input.submit({ type: 'order:attack', payload: { entity: r.id, target: objective.id } })
          continue
        }
        const steps = path
          .slice(i)
          .map(({ x, y }) => ({ type: 'order:advance' as const, args: { x, y } }))
        seat.input.submit({ type: 'order:plan', payload: { entity: r.id, steps: encodePlan(steps) } })
      }
    },
  }
}
