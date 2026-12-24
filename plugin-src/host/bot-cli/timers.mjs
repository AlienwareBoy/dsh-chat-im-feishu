import { fail } from '../../../cli/catalog.mjs';
function timing(a, required) {
  if ((a.cron && a.at) || (a.timezone && !a.cron)) fail('INVALID_TIMING');
  if (a.cron)
    return {
      kind: 'cron',
      cron: { expression: a.cron, time_zone: a.timezone || 'UTC' },
    };
  if (a.at) return { kind: 'at', at: a.at };
  if (required) fail('INVALID_TIMING');
}
export async function timers(
  name,
  a,
  { schedule, sessionId, signal, db, owner },
) {
  if (!schedule) fail('SCHEDULER_UNAVAILABLE');
  const mine = (t) =>
    t?.target?.kind === 'session' &&
    t.target.sessionId === sessionId &&
    db.get('timer:' + t.id)?.owner === owner;
  if (name === 'timer-list') return (await schedule.catalog()).filter(mine);
  if (name === 'timer-create') {
    const task = await schedule.create(
      {
        title: a.title,
        prompt: a.prompt,
        timing: timing(a, true),
        target: { kind: 'session', sessionId },
      },
      sessionId,
      signal,
    );
    db.set('timer:' + task.id, owner, 'timer', {});
    return task;
  }
  const task = await schedule.view({ id: a.id });
  if (!mine(task)) fail('TASK_NOT_FOUND');
  if (name === 'timer-get') return task;
  const t = timing(a, false);
  const patch = {
    ...(a.title ? { title: a.title } : {}),
    ...(a.prompt ? { prompt: a.prompt } : {}),
    ...(t ? { timing: t } : {}),
    ...(name === 'timer-resume' || name === 'timer-pause'
      ? { active: name === 'timer-resume' }
      : {}),
  };
  if (name !== 'timer-delete' && !Object.keys(patch).length)
    fail('EMPTY_UPDATE');
  const out = await schedule.edit(
    {
      id: a.id,
      expectedUpdatedAt: task.updatedAt,
      ...(name === 'timer-delete'
        ? { action: 'delete' }
        : { action: 'update', patch }),
    },
    sessionId,
    signal,
  );
  if (out.code && !['deleted'].includes(out.code)) fail(String(out.code));
  if (out.deleted) db.remove('timer:' + a.id, owner);
  return out;
}
