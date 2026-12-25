import { env } from "cloudflare:workers";

/**
 * Core's env with a connect of a release before `connectionAccess` said
 * what a connection is to, as a rollback has for a moment: connect goes
 * back first, then core.
 */
export const withEarlierConnect = (): Env => ({
  ...env,
  CONNECT: new Proxy(env.CONNECT, {
    get: (target, method): unknown => {
      if (method === "connectionAccess") {
        return async (ids: readonly string[]) => {
          const access = await target.connectionAccess(ids);
          return access.map(({ id, ownerUserId, status }) => ({
            id,
            ownerUserId,
            status,
          }));
        };
      }
      const value: unknown = Reflect.get(target, method);
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  }),
});
