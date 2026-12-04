/**
 * The deployer, as the admin reaches it (`@grasp-os/shared/deployer`):
 * the deploy pipeline's own Worker, through the admin's service binding to
 * its `Deployer` entrypoint (wrangler.jsonc, `DEPLOYER`), the one way in
 * from the admin's screens, chat and MCP. Every read and act forwards the
 * staff member's Access token, which the deployer verifies again itself
 * and acts as; `directory` and `notify` take none.
 */
import "@tanstack/react-start/server-only";
import type {
  ActAnswer,
  ActCommand,
  ActRefused,
  Deployer,
  DirectoryEntry,
  ReadAnswer,
  ReadQuery,
  ReadRefused,
} from "@grasp-os/shared/deployer";

/**
 * What the deployer's `method` answers for `args`, through the binding,
 * which wrangler types only as a Service, not as the entrypoint it is.
 */
const call = async (
  env: Env,
  method: keyof Deployer,
  args: readonly unknown[]
): Promise<unknown> => {
  const entry: unknown = Reflect.get(env.DEPLOYER, method);
  if (typeof entry !== "function") {
    throw new TypeError("DEPLOYER isn't the deployer's Deployer entrypoint");
  }
  const answer: unknown = await Reflect.apply(entry, env.DEPLOYER, args);
  return answer;
};

/** The deployer, through `env`'s binding to it. */
export const deployer = (env: Env): Deployer => ({
  read: async <Query extends ReadQuery>(token: string, query: Query) => {
    const answer = await call(env, "read", [token, query]);
    // SAFETY: the binding is the deployer's `Deployer` entrypoint, which
    // implements the contract (apps/deployer/src/deployer.ts): its `read`
    // answers this.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    return answer as { answer: ReadAnswer<Query> } | ReadRefused;
  },
  act: async <Command extends ActCommand>(token: string, command: Command) => {
    const answer = await call(env, "act", [token, command]);
    // SAFETY: as for `read`: the entrypoint's `act` answers this.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    return answer as { answer: ActAnswer<Command> } | ActRefused;
  },
  directory: async () => {
    const answer = await call(env, "directory", []);
    // SAFETY: as for `read`: the entrypoint's `directory` answers this.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    return answer as DirectoryEntry[];
  },
  notify: async (clientId) => {
    await call(env, "notify", [clientId]);
  },
});
