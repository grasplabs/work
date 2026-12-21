/**
 * What the admin's pages read of organizations themselves: each core's
 * snapshot, summary and AI, asked through the router as the staff member
 * Access let in, beside the grid the deployer answers.
 */
import { createServerFn } from "@tanstack/react-start";
import { env } from "cloudflare:workers";
import { z } from "zod";

import { suggestedServers } from "../admin/integrations-suggested.ts";
import { pipelineRead } from "../admin/pipeline-read.ts";
import { adminCaller } from "./admin-call.ts";
import { clientAdmin, clientAdmins, defaultAdminReadOptions } from "./admin.ts";
import type { ClientAdmin } from "./admin.ts";
import { clientAiStatus } from "./ai-status.ts";
import { directoryOf } from "./directory.ts";
import { clientSummaries } from "./summary.ts";

const clientSchema = z.object({ clientId: z.string().min(1) });

/**
 * Every client's summary (`clientSummaries`): counts and dates only, for
 * the sidebar and the Inbox. No core audits it, as it names nobody.
 */
export const fetchClientSummaries = createServerFn({ method: "POST" }).handler(
  async ({ context }) =>
    await clientSummaries(
      env,
      await pipelineRead(env, context.accessToken, { kind: "grid" }),
      await adminCaller(env, await directoryOf(env))
    )
);

/**
 * Every client's admin snapshot, as its core answers the verified staff
 * member asking (whom its audit log records), or as not reachable now
 * (`clientAdmins`): for the pages that show what only the snapshot holds
 * (Home, Ask Grasp), never for the frame, which reads
 * summaries (`fetchClientSummaries`). A POST, though it reads: every
 * core's audit log records the read, as staff opening it, which a page
 * elsewhere mustn't make happen: Start's CSRF check (src/start.ts)
 * refuses any call another site could send, GET or POST.
 */
export const fetchClientAdmins = createServerFn({ method: "POST" }).handler(
  async ({ context }) =>
    await clientAdmins(
      env,
      context.staff,
      await pipelineRead(env, context.accessToken, { kind: "grid" }),
      await adminCaller(env, await directoryOf(env)),
      defaultAdminReadOptions
    )
);

/**
 * Every client's admin snapshot, as `fetchClientAdmins` reads them, with
 * the servers the companies suggested to the catalog worked out here
 * (`suggestedServers`), where the Public Suffix List their domains are
 * read by is: for Apps asked for.
 */
export const fetchConnectorAsks = createServerFn({ method: "POST" }).handler(
  async ({ context }) => {
    const admins = await clientAdmins(
      env,
      context.staff,
      await pipelineRead(env, context.accessToken, { kind: "grid" }),
      await adminCaller(env, await directoryOf(env)),
      defaultAdminReadOptions
    );
    return { admins, suggested: suggestedServers(admins) };
  }
);

/**
 * One client's admin snapshot, as its core answers the verified staff
 * member asking, with its customer in Stripe and its company in Attio,
 * within an organization page's deadline (`clientAdmin`); null for a
 * client the admin doesn't know, or has offboarded. A POST for the
 * reasons `fetchClientAdmins` is.
 */
export const fetchClientAdmin = createServerFn({ method: "POST" })
  .validator(clientSchema)
  .handler(async ({ data, context }): Promise<ClientAdmin | null> => {
    const rows = await pipelineRead(env, context.accessToken, {
      kind: "grid",
      clientId: data.clientId,
    });
    const row = rows.find(({ status }) => status !== "offboarded");
    return row === undefined
      ? null
      : await clientAdmin(
          env,
          context.staff,
          row,
          await adminCaller(env, await directoryOf(env))
        );
  });

/**
 * A client's AI as its core reports it, read live: the providers its
 * organization connected and how their calls last fared; null when
 * unknown.
 */
export const fetchClientAiStatus = createServerFn({ method: "GET" })
  .validator(clientSchema)
  .handler(async ({ data }) => await clientAiStatus(env, data.clientId));
