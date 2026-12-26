/** Reading a client's settings and history, as its page shows them. */
import { historyLimit } from "@grasp-os/shared/deployer/organizations";
import type {
  HistoryEntry,
  TeamsBot,
} from "@grasp-os/shared/deployer/organizations";
import { clientSignInSchema } from "@grasp-os/shared/deployer/sign-in";
import type { ClientSignInRecord } from "@grasp-os/shared/deployer/sign-in";
import { and, desc, eq, ne, sql } from "drizzle-orm";

import type { AdminDatabase } from "../db/act.ts";
import { auditEvents, clients } from "../db/schema.ts";
import { isConfigPending } from "../rollout/targets.ts";
import { teamsBotOf } from "./teams-bot.ts";

/** A client's settings, as its page shows them. */
export interface ClientSettingsView {
  /** Whether it's live: only then can its settings be applied now. */
  active: boolean;
  /** The release promotions leave it on, if it's pinned. */
  pinnedReleaseId: string | null;
  /** Its record's sign-in; null when it has none, or one that doesn't parse. */
  signIn: ClientSignInRecord | null;
  /** Its own Teams bot (src/clients/teams-bot.ts); null when it has none. */
  teamsBot: TeamsBot | null;
  /** Whether a change to its sign-in or bot waits for its next deploy. */
  configPending: boolean;
}

/** JSON `text`, parsed; undefined when it isn't JSON. */
const parsedJson = (text: string | null | undefined): unknown => {
  try {
    return JSON.parse(text ?? "null");
  } catch {
    return undefined;
  }
};

/** Client `clientId`'s settings, or null when there's no such client. */
export const clientSettings = async (
  db: AdminDatabase,
  clientId: string
): Promise<ClientSettingsView | null> => {
  const [client] = await db
    .select({
      status: clients.status,
      pinnedReleaseId: clients.pinnedReleaseId,
      signIn: clients.signIn,
      teamsBot: clients.teamsBot,
      configChangedAt: clients.configChangedAt,
    })
    .from(clients)
    .where(eq(clients.id, clientId));
  if (client === undefined) {
    return null;
  }
  const signIn = clientSignInSchema.safeParse(parsedJson(client.signIn));
  return {
    active: client.status === "active",
    pinnedReleaseId: client.pinnedReleaseId,
    signIn: signIn.success ? signIn.data : null,
    teamsBot: teamsBotOf(client.teamsBot),
    configPending: await isConfigPending(db, clientId, client.configChangedAt),
  };
};

/**
 * Client `clientId`'s latest admin actions, newest first: staff's
 * changes, and its provisioning and deploys, as the audit log recorded
 * them, without how far each step was.
 */
export const clientHistory = async (
  db: AdminDatabase,
  clientId: string
): Promise<HistoryEntry[]> =>
  await db
    .select({
      id: auditEvents.id,
      at: auditEvents.at,
      actor: auditEvents.actor,
      action: auditEvents.action,
      target: auditEvents.target,
      detail: auditEvents.detail,
    })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.clientId, clientId),
        ne(auditEvents.action, "provision.progress")
      )
    )
    // Events of one millisecond in the order they were written.
    .orderBy(desc(auditEvents.at), desc(sql`rowid`))
    .limit(historyLimit);
