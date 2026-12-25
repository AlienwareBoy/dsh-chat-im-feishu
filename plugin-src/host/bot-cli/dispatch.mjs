import { fail } from '../../../cli/catalog.mjs';
import { timers } from './timers.mjs';
import { team } from './team.mjs';
import { manageEvent } from './events.mjs';
import { ownerOf } from './store.mjs';

export const hostStrategies = Object.freeze({
  repositories: ({ name,args,item,services,signal }) => services.repositories(name,args,item,signal),
  context: ({ name, args, item, services, signal, allowed }) =>
    name === 'turn-enqueue'
      ? services.enqueue(item.sessionId, args.text, signal)
      : {
          ...item.route.info,
          sessionId: item.sessionId,
          turn: item.turn,
          identity: 'bot',
          allowed,
        },
  process: ({ item }) => ({ sessionId: item.sessionId, turn: item.turn }),
  events: ({ name, args, item, services }) =>
    manageEvent(name, args, item, services),
  team: ({ name, args, item, services }) => team(name, args, item, services),
  timers: ({ name, args, item, services, signal }) =>
    timers(name, args, {
      sessionId: item.sessionId,
      signal,
      schedule: services.schedule?.(),
      db: services.store(),
      owner: ownerOf(item),
    }),
  feishu: ({ name, args, item, signal }) =>
    item.route.execute(name, args, signal),
  caller: async ({ name, args, item, services, signal, allowed }) => {
    if (!allowed.includes(args.command)) fail('COMMAND_NOT_ALLOWED');
    return item.route.execute(
      name,
      args,
      signal,
      await services.callerToken?.(item.route.info),
    );
  },
});
