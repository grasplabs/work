// A Durable Object has one alarm, which each of its duties (an audit
// outbox, a sweep, a retry) may need. Each says when it next needs waking,
// or null for not at all; the object sets its alarm for the soonest of
// them, deletes it when none needs it, and asks again whenever one
// changes, so no duty's time replaces another's. Called with no await
// before it in the step that changed a duty, its alarm write is stored
// atomically with that step's other writes.

/** When each duty next needs waking, null for not at all. */
export type Duty = () => number | null;

/** Sets `ctx`'s one alarm for the soonest of `duties`, or none. */
export const wakeFor = (
  ctx: DurableObjectState,
  duties: readonly Duty[]
): void => {
  const times = duties.flatMap((duty) => {
    const time = duty();
    return time === null ? [] : [time];
  });
  ctx.waitUntil(
    times.length === 0
      ? ctx.storage.deleteAlarm()
      : ctx.storage.setAlarm(Math.min(...times))
  );
};
