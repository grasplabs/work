/**
 * The deployer, as the admin reaches it (`@grasp-os/shared/deployer`):
 * the one way in to the deploy pipeline from the admin's screens, chat
 * and MCP, in this Worker for now, the shape it keeps as its own. Each
 * read and act verifies the staff member's forwarded Access token here,
 * where it happens (src/access-token.ts `staffOfToken`), then reads the
 * query or command by its kind's schema in the contract, relying on no
 * check its caller made: a token that doesn't verify, or a query or
 * command of no kind or not as its kind's are, is refused as a value,
 * before anything is read or done. An act is done as the staff member the
 * token names (src/actors.ts). `directory` takes no token and only reads.
 */
import "@tanstack/react-start/server-only";
import { actCommandSchemas, readQuerySchemas } from "@grasp-os/shared/deployer";
import type {
  ActAnswer,
  ActCommand,
  ActRefused,
  Deployer,
  DirectoryEntry,
  ReadAnswer,
  ReadAnswers,
  ReadQuery,
  ReadRefused,
} from "@grasp-os/shared/deployer";
import type { Channel } from "@grasp-os/shared/deployer/channel-ids";
import { and, eq } from "drizzle-orm";
import type { z } from "zod";

import { staffOfToken } from "./access-token.ts";
import { actors } from "./actors.ts";
import { alertChannelStates } from "./alerts/channels.ts";
import { clientGrid, deployedLive } from "./clients/grid.ts";
import { readMailLimits } from "./clients/settings.ts";
import { getClientSetup } from "./clients/setup.ts";
import { clientTeamsPackage } from "./clients/teams-package.ts";
import { organizationTrail } from "./clients/trail.ts";
import { adminDatabase } from "./db/act.ts";
import { clients, clientWorkers } from "./db/schema.ts";
import { deploySecrets } from "./deploy/context.ts";
import { readinessOf } from "./deploy/readiness.ts";
import { liveGeneration } from "./deploy/secrets.ts";
import { offboardedClients } from "./hosting/offboarding.ts";
import { getClientHosting } from "./hosting/placement.ts";
import { provisioningProgress } from "./hosting/progress.ts";
import { clientIdAvailability } from "./provision/control.ts";
import {
  getRelease,
  importFailures,
  listReleases,
} from "./releases/queries.ts";
import { previewChange } from "./rollout/change-preview.ts";
import { channelsOfReleases, promotionHistory } from "./rollout/channels.ts";
import { driftOf } from "./rollout/drift.ts";
import { RolloutError } from "./rollout/errors.ts";
import { platformData } from "./rollout/platform-reads.ts";
import { channelsProgress, moveEstimate } from "./rollout/progress.ts";
import {
  checkRevocation,
  sharedSecretsStatus,
  storeCheck,
} from "./rollout/shared-secrets.ts";
import { ifStored } from "./secrets-store.ts";

/** How each kind of read is answered. */
const readers: {
  [Kind in ReadQuery["kind"]]: (
    env: Env,
    query: Extract<ReadQuery, { kind: Kind }>
  ) => Promise<ReadAnswers[Kind]>;
} = {
  grid: async (env, { clientId }) => await clientGrid(env, clientId),
  live: async (env, { clientIds, concurrency, rowDeadlineMs }) =>
    await deployedLive(env, clientIds, { concurrency, rowDeadlineMs }),
  setup: async (env, { clientId }) =>
    await getClientSetup(env, clientId, new Date()),
  mail: async (env, { clientId }) => await readMailLimits(env, clientId),
  hosting: async (env, { clientId }) => await getClientHosting(env, clientId),
  provisioning: async (env, { clientId }) =>
    await provisioningProgress(env, clientId),
  offboarded: async (env) => await offboardedClients(adminDatabase(env.DB)),
  teamsPackage: async (env, { clientId }) =>
    await clientTeamsPackage(adminDatabase(env.DB), clientId),
  releases: async (env) => {
    const db = adminDatabase(env.DB);
    const listed = await listReleases(db);
    const pairs = await channelsOfReleases(
      db,
      listed.releases.map(({ id }) => id)
    );
    // One pair per release and channel, so none repeats.
    const channelsOn: Record<string, Channel[]> = {};
    for (const { releaseId, channel } of pairs) {
      const on = channelsOn[releaseId] ?? [];
      on.push(channel);
      channelsOn[releaseId] = on;
    }
    return { ...listed, channelsOn, failures: await importFailures(db) };
  },
  release: async (env, { id }) => {
    const db = adminDatabase(env.DB);
    const release = await getRelease(db, env.RELEASES, id);
    if (release === null) {
      return null;
    }
    // The companies whose core runs it: the one their people meet.
    const running = await db
      .select({ id: clients.id, name: clients.name })
      .from(clientWorkers)
      .innerJoin(clients, eq(clients.id, clientWorkers.clientId))
      .where(
        and(
          eq(clientWorkers.releaseId, id),
          eq(clientWorkers.worker, "core"),
          eq(clients.status, "active")
        )
      );
    return {
      ...release,
      history: await promotionHistory(db, { releaseIds: [id] }),
      running: running.toSorted((a, b) => a.name.localeCompare(b.name)),
    };
  },
  channels: async (env) => {
    const { channels } = await channelsProgress(env);
    return channels;
  },
  platform: async (env) => await platformData(env),
  changePreview: async (env, { change }) => {
    try {
      const preview = await previewChange(
        adminDatabase(env.DB),
        env.RELEASES,
        change
      );
      return change.action === "channel.promote"
        ? {
            ...preview,
            estimate: await moveEstimate(env, change.channel, change.releaseId),
          }
        : preview;
    } catch (error) {
      if (error instanceof RolloutError) {
        return null;
      }
      throw error;
    }
  },
  drift: async (env, { clientId }) => {
    const db = adminDatabase(env.DB);
    const store = await ifStored(async () => await deploySecrets(env));
    const drift = await driftOf(
      db,
      clientId,
      store === null
        ? undefined
        : { dispatcher: env.DISPATCHER, secrets: store }
    );
    if (drift === null) {
      return null;
    }
    return {
      ...drift,
      sharedSecretsCurrent:
        store === null
          ? null
          : await sharedSecretsStatus(db, drift, await storeCheck(store)),
    };
  },
  revocation: async (env) => await checkRevocation(env),
  alertChannels: async (env) => await alertChannelStates(env),
  readiness: async (env) => await readinessOf(env),
  trail: async (env, { clientId }) =>
    await organizationTrail(adminDatabase(env.DB), clientId),
  clientIdAvailable: async (env, { clientId }) =>
    await clientIdAvailability(adminDatabase(env.DB), clientId),
};

/** Whether `kind` is one of `schemas`' own kinds: never a name every object has. */
const isKindOf = <Schemas extends Record<string, z.ZodObject>>(
  schemas: Schemas,
  kind: unknown
): kind is keyof Schemas & string =>
  typeof kind === "string" && Object.hasOwn(schemas, kind);

/**
 * `asked`, a query or command, as its kind's schema in `schemas` reads it:
 * its kind, and its fields as the schema gives them back; null when it
 * has no such kind, or isn't as that kind's are.
 */
const checkedOf = <Schemas extends Record<string, z.ZodObject>>(
  schemas: Schemas,
  asked: unknown
): { kind: keyof Schemas & string; fields: object } | null => {
  if (typeof asked !== "object" || asked === null || !("kind" in asked)) {
    return null;
  }
  const { kind } = asked;
  if (!isKindOf(schemas, kind)) {
    return null;
  }
  const parsed = schemas[kind]?.safeParse(asked);
  return parsed?.success === true ? { kind, fields: parsed.data } : null;
};

/** The deployer of `env`'s pipeline. */
export const deployer = (env: Env): Deployer => ({
  read: async <Query extends ReadQuery>(
    token: string,
    query: Query
  ): Promise<{ answer: ReadAnswer<Query> } | ReadRefused> => {
    if ((await staffOfToken(token, env)) === null) {
      return { refused: "unverified_token" };
    }
    const checked = checkedOf(readQuerySchemas, query);
    if (checked === null) {
      return { refused: "invalid_query" };
    }
    const { kind, fields } = checked;
    const reader = readers[kind];
    // SAFETY: `readers` has a reader for each kind, taking a query of
    // that kind (its type says so), and `fields` are as that kind's schema
    // gives them back; TypeScript can't carry the kind through the lookup,
    // so the call takes it as any kind's.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const answer: unknown = await reader(env, { ...fields, kind } as never);
    // SAFETY: the reader of the query's own kind answers that kind's answer.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    return { answer: answer as ReadAnswer<Query> };
  },
  act: async <Command extends ActCommand>(
    token: string,
    command: Command
  ): Promise<{ answer: ActAnswer<Command> } | ActRefused> => {
    const staff = await staffOfToken(token, env);
    if (staff === null) {
      return { refused: "unverified_token" };
    }
    const checked = checkedOf(actCommandSchemas, command);
    if (checked === null) {
      return { refused: "invalid_command" };
    }
    const { kind, fields } = checked;
    const actor = actors[kind];
    // SAFETY: as for `readers` above: `actors` has an actor for each kind,
    // taking a command of that kind, as its schema gives it back.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const answer: unknown = await actor(env, staff, {
      ...fields,
      kind,
    } as never);
    // SAFETY: the actor of the command's own kind answers that kind's answer.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    return { answer: answer as ActAnswer<Command> };
  },
  directory: async (): Promise<DirectoryEntry[]> => {
    const rows = await adminDatabase(env.DB)
      .select({
        id: clients.id,
        name: clients.name,
        status: clients.status,
        generation: clients.generation,
        rotationLiveAt: clients.rotationLiveAt,
      })
      .from(clients);
    return rows.map(({ rotationLiveAt, generation, ...row }) => ({
      ...row,
      generation: liveGeneration({ generation, rotationLiveAt }),
    }));
  },
});
