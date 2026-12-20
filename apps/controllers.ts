import type { BotType } from '@ra2remake/engine/apps/bridge.js'
import { createProgram } from './programs.js'
import type { BotPlugin } from '@ra2remake/engine/apps/local-match.js'
import { check } from '@ra2remake/engine/packages/contracts/data.js'

export { activeBots, matchBots } from './bot-catalog.js'

export type BotModule = Pick<BotPlugin, 'createBot'>
export function controllers(
  types: readonly BotType[],
  load: (folder: string) => BotModule | undefined,
): BotPlugin {
  const first = types[0]
  check(first, 'CONTROLLER_REQUIRED')
  return {
    botRevision: 1,
    defaultStrategy: first.id,
    createBot(id, seat, map) {
      const type = types.find((t) => t.id === id)
      check(type, 'UNKNOWN_BOT ' + id)
      if (type.program) return createProgram(type.program, id, seat, map)
      const mod = load(type.folder)
      check(typeof mod?.createBot === 'function', 'INVALID_BOT_MODULE ' + type.owner)
      return mod.createBot(id, seat, map)
    },
  }
}
