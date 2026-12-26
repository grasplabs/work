// Taking a hold on Grasp AI's monthly limit (src/models/meter.ts,
// `reserveRequest`) waits on the database: what happens in that wait.

/** `real`, which runs `then` once it took a request's hold, before it says so. */
export const afterHold = <T extends object>(
  real: T,
  then: () => Promise<void>,
  holding = false
): T =>
  new Proxy(real, {
    get: (target, name): unknown => {
      const member: unknown = Reflect.get(target, name);
      if (typeof member !== "function") {
        return member;
      }
      return (...given: unknown[]): unknown => {
        const made: unknown = Reflect.apply(member, target, given);
        if (holding && name === "run") {
          return (async () => {
            const taken = await made;
            await then();
            return taken;
          })();
        }
        const holds =
          name === "prepare" &&
          String(given[0]).includes("INSERT INTO grasp_ai_requests");
        return (holds || (holding && name === "bind")) &&
          typeof made === "object" &&
          made !== null
          ? afterHold(made, then, true)
          : made;
      };
    },
  });
