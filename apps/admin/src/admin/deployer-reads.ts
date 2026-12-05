/**
 * What the admin's pages read of the deploy pipeline: each a server
 * function that asks the deployer (src/deployer.ts), forwarding the staff
 * member's Access token, which the deployer verifies again where it reads.
 * The live columns of the grid are the admin's own composition: the
 * deployer's read of each account, and its own of each core
 * (src/clients/org-live.ts).
 */
import { readQuerySchemas } from "@grasp-os/shared/deployer";
import { changeSchema } from "@grasp-os/shared/deployer/change";
import { organizationSchema } from "@grasp-os/shared/deployer/client-id";
import { createServerFn } from "@tanstack/react-start";
import { env } from "cloudflare:workers";

import { defaultLiveOptions, gridLive } from "../clients/org-live.ts";
import type { LiveStatus } from "../clients/org-live.ts";
import { pipelineRead } from "./pipeline-read.ts";

/** Every client, as the deployer recorded it. */
export const fetchClientGrid = createServerFn({ method: "GET" }).handler(
  async ({ context }) =>
    await pipelineRead(env, context.accessToken, { kind: "grid" })
);

/** Each active client's live columns, read after the grid shows. */
export const fetchGridLive = createServerFn({ method: "GET" }).handler(
  async ({ context }) => await gridLive(env, context.accessToken)
);

/** Client `clientId`'s live columns alone, read anew, for its own page. */
export const fetchClientLive = createServerFn({ method: "GET" })
  .validator(organizationSchema)
  .handler(async ({ data, context }): Promise<LiveStatus | null> => {
    const live = await gridLive(
      env,
      context.accessToken,
      { ...defaultLiveOptions, cache: false },
      data.clientId
    );
    return live[data.clientId] ?? null;
  });

/** Client `clientId`'s Setup, as the deployer has it. */
export const fetchClientSetup = createServerFn({ method: "GET" })
  .validator(organizationSchema)
  .handler(
    async ({ data, context }) =>
      await pipelineRead(env, context.accessToken, {
        kind: "setup",
        clientId: data.clientId,
      })
  );

/** Client `clientId`'s mail: its daily limit, whether it is stopped, today's count. */
export const fetchClientMail = createServerFn({ method: "GET" })
  .validator(organizationSchema)
  .handler(
    async ({ data, context }) =>
      await pipelineRead(env, context.accessToken, {
        kind: "mail",
        clientId: data.clientId,
      })
  );

/**
 * Every client's hosting use over the last days, or client `clientId`'s
 * alone: one read of Cloudflare's analytics either way.
 */
export const fetchHostingUse = createServerFn({ method: "GET" })
  .validator(readQuerySchemas.hostingUse)
  .handler(
    async ({ data, context }) =>
      await pipelineRead(env, context.accessToken, {
        kind: "hostingUse",
        ...data,
      })
  );

/** Client `clientId`'s Teams app package, to download. */
export const fetchTeamsPackageFn = createServerFn({ method: "GET" })
  .validator(organizationSchema)
  .handler(
    async ({ data, context }) =>
      await pipelineRead(env, context.accessToken, {
        kind: "teamsPackage",
        clientId: data.clientId,
      })
  );

/** Client `clientId`'s hosting: where it's placed, and what it has there. */
export const fetchClientHosting = createServerFn({ method: "GET" })
  .validator(organizationSchema)
  .handler(
    async ({ data, context }) =>
      await pipelineRead(env, context.accessToken, {
        kind: "hosting",
        clientId: data.clientId,
      })
  );

/** Client `clientId`'s setting up, line by line. */
export const fetchProvisioningProgress = createServerFn({ method: "GET" })
  .validator(organizationSchema)
  .handler(
    async ({ data, context }) =>
      await pipelineRead(env, context.accessToken, {
        kind: "provisioning",
        clientId: data.clientId,
      })
  );

/** The clients offboarded, while their resources are kept. */
export const fetchOffboardedClients = createServerFn({ method: "GET" }).handler(
  async ({ context }) =>
    await pipelineRead(env, context.accessToken, { kind: "offboarded" })
);

/** The releases imported, with the channels each is on and what didn't import. */
export const fetchReleases = createServerFn({ method: "GET" }).handler(
  async ({ context }) =>
    await pipelineRead(env, context.accessToken, { kind: "releases" })
);

/** Release `id`, with its history and the companies whose core runs it. */
export const fetchRelease = createServerFn({ method: "GET" })
  .validator(readQuerySchemas.release)
  .handler(
    async ({ data, context }) =>
      await pipelineRead(env, context.accessToken, {
        kind: "release",
        id: data.id,
      })
  );

/** Each channel and where its rollout stands. */
export const fetchChannels = createServerFn({ method: "GET" }).handler(
  async ({ context }) =>
    await pipelineRead(env, context.accessToken, { kind: "channels" })
);

/** The Platform page: channels, history, what staff did, and what didn't import. */
export const fetchPlatform = createServerFn({ method: "GET" }).handler(
  async ({ context }) =>
    await pipelineRead(env, context.accessToken, { kind: "platform" })
);

/** What a change would do; null for one that can't be made as asked. */
export const previewChangeFn = createServerFn({ method: "GET" })
  .validator(changeSchema)
  .handler(
    async ({ data, context }) =>
      await pipelineRead(env, context.accessToken, {
        kind: "changePreview",
        change: data,
      })
  );

/** What runs in client `clientId`'s account, read from Cloudflare now. */
export const fetchDrift = createServerFn({ method: "GET" })
  .validator(organizationSchema)
  .handler(
    async ({ data, context }) =>
      await pipelineRead(env, context.accessToken, {
        kind: "drift",
        clientId: data.clientId,
      })
  );

/** Whether every client runs the shared secrets the store holds now. */
export const checkRevocationFn = createServerFn({ method: "GET" }).handler(
  async ({ context }) =>
    await pipelineRead(env, context.accessToken, { kind: "revocation" })
);

/** Where the admin alerts staff, and whether each is on. */
export const fetchAlertChannelsFn = createServerFn({ method: "GET" }).handler(
  async ({ context }) =>
    await pipelineRead(env, context.accessToken, { kind: "alertChannels" })
);

/** Whether this stage can onboard an organization, check by check. */
export const fetchReadiness = createServerFn({ method: "GET" }).handler(
  async ({ context }) =>
    await pipelineRead(env, context.accessToken, { kind: "readiness" })
);

/** Client `clientId`'s trail, for its log. */
export const fetchOrganizationTrail = createServerFn({ method: "GET" })
  .validator(organizationSchema)
  .handler(
    async ({ data, context }) =>
      await pipelineRead(env, context.accessToken, {
        kind: "trail",
        clientId: data.clientId,
      })
  );

/** Whether `clientId` is free for a new organization, or why it isn't. */
export const checkClientIdFn = createServerFn({ method: "GET" })
  .validator(readQuerySchemas.clientIdAvailable)
  .handler(
    async ({ data, context }) =>
      await pipelineRead(env, context.accessToken, {
        kind: "clientIdAvailable",
        clientId: data.clientId,
      })
  );
