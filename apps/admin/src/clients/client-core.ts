/**
 * Where one live client's core is, to ask it directly (src/clients/
 * kickoff.ts, src/clients/commands.ts), as the admin calls any
 * (`adminCallOf`).
 */
import "@tanstack/react-start/server-only";
import { adminCallOf } from "./admin-call.ts";
import type { ClientCore } from "./admin-call.ts";
import { clientGrid } from "./grid.ts";

/** Client `clientId`'s core, while it's live (`adminCallOf`); null when it isn't, or can't be asked. */
export const clientCore = async (
  env: Env,
  clientId: string
): Promise<ClientCore | null> => {
  const grid = await clientGrid(env, clientId);
  return grid.some(({ status }) => status === "active")
    ? await adminCallOf(env, clientId)
    : null;
};
