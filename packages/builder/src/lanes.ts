/**
 * A lane of `slots` places that requests take turns in, at most one of an
 * organization at a time, shared round the organizations: when a place
 * comes free, it goes to the first waiting request of an organization that
 * holds none, preferring one other than the organization that just left,
 * first come within each. A request that waits longer than `waitMs` is
 * told no, to be answered busy. The server has two (server.ts): fetches,
 * beside each other, and the build's turn, one at a time.
 */

/** One request waiting for a place. */
interface Waiter {
  organization: string;
  resolve: (placed: boolean) => void;
  timer?: NodeJS.Timeout;
}

export const laneOf = (slots: number, waitMs: number) => {
  const holding = new Map<string, number>();
  const waiting: Waiter[] = [];
  let held = 0;
  const take = (organization: string): void => {
    held += 1;
    holding.set(organization, (holding.get(organization) ?? 0) + 1);
  };
  const free = (organization: string): boolean =>
    held < slots && (holding.get(organization) ?? 0) === 0;
  return {
    /** Whether a place came for `organization`: at once, after those before it, or never (past the wait). */
    acquire: async (organization: string): Promise<boolean> => {
      // Whoever waits is held back by an organization's own place (a
      // place that comes free is given at once), so a free one is this
      // request's.
      if (free(organization)) {
        take(organization);
        return true;
      }
      const { promise, resolve } = Promise.withResolvers<boolean>();
      const waiter: Waiter = { organization, resolve };
      waiter.timer = setTimeout(() => {
        waiting.splice(waiting.indexOf(waiter), 1);
        resolve(false);
      }, waitMs);
      waiting.push(waiter);
      return await promise;
    },
    /** `organization`'s place given up, and the next request's given, as above. */
    release: (organization: string): void => {
      held -= 1;
      const left = (holding.get(organization) ?? 1) - 1;
      if (left === 0) {
        holding.delete(organization);
      } else {
        holding.set(organization, left);
      }
      for (;;) {
        const placeable = waiting.filter((each) => free(each.organization));
        const next =
          placeable.find((each) => each.organization !== organization) ??
          placeable[0];
        if (next === undefined) {
          return;
        }
        waiting.splice(waiting.indexOf(next), 1);
        clearTimeout(next.timer);
        take(next.organization);
        next.resolve(true);
      }
    },
  };
};
