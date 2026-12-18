/**
 * Every name the platform gives a Cloudflare resource on Grasp's account
 * (Nick, 28 Oct): one scheme, from this module alone.
 *
 * | What                         | Production              | Staging                          |
 * | ---------------------------- | ----------------------- | -------------------------------- |
 * | Admin Worker                 | `grasp-admin`           | `grasp-admin-staging`            |
 * | Admin's D1                   | `grasp-admin-db`        | `grasp-admin-db-staging`         |
 * | Deployer Worker              | `grasp-deployer`        | `grasp-deployer-staging`         |
 * | Deployer's D1                | `grasp-deployer-db`     | `grasp-deployer-db-staging`      |
 * | Router Worker                | `grasp-router`          | `grasp-router-staging`           |
 * | Gateway Worker               | `grasp-gateway`         | `grasp-gateway-staging`          |
 * | Schemas Worker               | `grasp-schemas`         | `grasp-schemas-staging`          |
 * | Its packages bucket (R2)     | `grasp-packages`        | `grasp-packages-staging`         |
 * | Its builder's containers     | `grasp-package-builder` | `grasp-package-builder-staging`  |
 * | Releases bucket (R2)         | `grasp-releases`        | `grasp-releases-staging`         |
 * | Its manifests' queue         | `grasp-release-manifests` | `grasp-release-manifests-staging` |
 * | Router's hostname map (KV)   | `grasp-router-hosts`    | `grasp-router-hosts-staging`     |
 * | Clients' dispatch namespace  | `grasp-clients`         | `grasp-clients-staging`          |
 * | A Secrets Store secret       | `NAME`                  | `NAME_STAGING`                   |
 * | Clients' domain              | `joingrasp.app`         | `staging.joingrasp.app`          |
 * | Admin's host                 | `admin.joingrasp.app`   | `admin.staging.joingrasp.app`    |
 * | Auth relay's host            | `auth.joingrasp.app`    | `auth.staging.joingrasp.app`     |
 * | Mail sender's domain         | `mail.joingrasp.app`    | `mail.staging.joingrasp.app`     |
 * | Inbound mail domain          | `joingrasp.email`       | `joingrasp-staging.email`        |
 * | Apps' domain (a zone)        | `graspusercontent.com`  | `graspusercontent.dev`           |
 *
 * A staging client is never placed beside a production one: each stage
 * has its own namespace. Each placed client's resources are named after
 * its deployment id ({id}: 10 base32 characters the deployer generates, never
 * the client's name), by the release's names for them (`clientRoleNames`):
 *
 * | A client's                   | Name                                    |
 * | ---------------------------- | --------------------------------------- |
 * | core and connect Workers     | `grasp-{id}-core`, `grasp-{id}-connect` |
 * | core's databases (D1)        | `grasp-{id}-core-db`, `-core-knowledge` |
 * | core's buckets (R2)          | `grasp-{id}-core-files`, `-core-audit`, `-core-brain`, `-core-models` |
 * | connect's database (D1)      | `grasp-{id}-connect-db`                 |
 * | Durable Object classes       | `<its script>:<class>`                  |
 * Package scopes (`@grasp-os/*`) and code
 * identifiers aren't Cloudflare names and keep their own.
 */

/** Where a platform Worker runs: Grasp's clients, or staging. */
export const stages = ["production", "staging"] as const;
export type Stage = (typeof stages)[number];

/** The start of every name in the scheme. */
export const namePrefix = "grasp-";

/** What a staging name ends with. */
const stagingSuffix = "-staging";

/** `base` in `stage`: as is in production, `-staging` appended in staging. */
const staged = (base: string, stage: Stage): string =>
  stage === "staging" ? `${base}${stagingSuffix}` : base;

/**
 * The platform's own Workers: the admin (Grasp's staff's pages), the
 * deployer (the deploy pipeline, which the admin alone reaches, by service
 * binding), the router, the gateway (connect's calls, mail and the
 * package builder: apps/gateway), the interview lab and the schemas (the definition schemas'
 * static files, at the URLs their `$schema` names: apps/schemas).
 */
export const platformWorkers = [
  "admin",
  "deployer",
  "router",
  "gateway",
  "schemas",
  "interview-lab",
] as const;
export type PlatformWorker = (typeof platformWorkers)[number];

/** Platform Worker `worker`'s name in `stage`. */
export const platformWorkerName = (
  worker: PlatformWorker,
  stage: Stage
): string => staged(`${namePrefix}${worker}`, stage);

/** The Workers that keep a D1 database of their own. */
export type DatabaseWorker = Extract<PlatformWorker, "admin" | "deployer">;

/**
 * Worker `worker`'s D1 database in `stage`: its name with `-db`, as a
 * client's core's is (`grasp-{id}-core-db`).
 */
export const platformDatabaseName = (
  worker: DatabaseWorker,
  stage: Stage
): string => staged(`${namePrefix}${worker}-db`, stage);

/**
 * The R2 bucket the gateway's package builder keeps npm tarballs in, by
 * their integrity (apps/gateway/src/builder.ts), in `stage`: created in
 * the EU jurisdiction before the gateway's first deploy (deploy-platform).
 */
export const packagesBucketName = (stage: Stage): string =>
  staged(`${namePrefix}packages`, stage);

/**
 * The container application of the gateway's package builder (its
 * `BuilderInstance` objects' containers) in `stage`: named after the
 * builder, not the Worker, as its wrangler.jsonc declares it.
 */
export const packageBuilderContainerName = (stage: Stage): string =>
  staged(`${namePrefix}package-builder`, stage);

/** Private EU storage for consented Research recordings only. */
export const researchAudioBucketName = (stage: Stage): string =>
  staged(`${namePrefix}research-audio`, stage);

/** The R2 bucket the deployer imports releases from, in `stage`. */
export const releasesBucketName = (stage: Stage): string =>
  staged(`${namePrefix}releases`, stage);

/**
 * The queue the releases bucket in `stage` tells of each manifest written
 * to, which the deployer consumes.
 */
export const releaseManifestsQueueName = (stage: Stage): string =>
  staged(`${namePrefix}release-manifests`, stage);

/**
 * Grasp's Cloudflare account, where both stages run: an id, not a
 * credential.
 */
export const platformAccountId = "e8ff423bc46eb025fca37494777c1cc0";

/** The account's one Secrets Store, which both stages share. */
export const platformSecretsStoreId = "f134987a836f433abe211c817a51662e";

/** The account's R2 S3 endpoint, in the EU, where the releases buckets are. */
export const platformR2Endpoint = `https://${platformAccountId}.eu.r2.cloudflarestorage.com`;

/** The router's hostname map (KV) in `stage`, by its title. */
export const routerHostsName = (stage: Stage): string =>
  staged(`${namePrefix}router-hosts`, stage);

/** Production's domain; staging's is a subdomain of it. */
const productionDomain = "joingrasp.app";

/**
 * The domain `stage`'s clients are served under, a client being
 * `<id>.<domain>`: staging's is `staging.` below production's.
 */
export const clientDomain = (stage: Stage): string =>
  stage === "staging" ? `staging.${productionDomain}` : productionDomain;

/** The public interview host, separate from the staff pages. */
export const interviewLabHost = (stage: Stage): string =>
  `research.${clientDomain(stage)}`;

/**
 * The interview lab's first host, which serves only the private links
 * mailed before interviews moved to `interviewLabHost` (2026-12-14): their
 * session cookie is host-only, so each must go on where it began. Retire
 * its route once the last of those interviews reached its `retainUntil`
 * (labRetentionDays, five years, after it was issued). Its name stays
 * reserved for good (@grasp-os/shared/router's `reservedClientIds`), so no
 * client can ever answer at an address an old link points to.
 */
export const legacyInterviewHost = (stage: Stage): string =>
  `interviews.${clientDomain(stage)}`;

/** The admin's own hostname in `stage`. */
export const adminHost = (stage: Stage): string =>
  `admin.${clientDomain(stage)}`;

/** The auth relay's hostname in `stage`. */
export const authRelayHost = (stage: Stage): string =>
  `auth.${clientDomain(stage)}`;

/** The Cloudflare zone every stage's hostnames are in: production's domain. */
export const platformZone = productionDomain;

/**
 * The domain `stage`'s Apps are served under, and its own Cloudflare zone:
 * every App's address, and its draft's, is one label below it
 * (@grasp-os/shared/app-addresses), apart from Grasp's own domain, so no
 * App shares a site with Grasp. Staging's is a domain of its own, not a
 * name below production's: one level of wildcard each, which the zone's
 * free certificate covers, and no setting of production's zone reaches
 * staging's Apps.
 */
export const appsDomain = (stage: Stage): string =>
  stage === "staging" ? "graspusercontent.dev" : "graspusercontent.com";

/**
 * The domain `stage`'s organizations receive mail at, a zone of its own
 * whose Email Routing sends every message to the stage's router: mail in
 * only, as every mail the platform sends is from `platformMailSender`.
 */
export const inboundMailDomain = (stage: Stage): string =>
  stage === "staging" ? "joingrasp-staging.email" : "joingrasp.email";

/**
 * Single apex domain per stage for managed Teammate addresses
 * (`<handle>.<org>-<4digits>@<domain>`): staging never shares production's
 * apex zone.
 */
export const teammateMailDomainForStage = (stage: Stage): string =>
  stage === "staging" ? "graspmail-staging.com" : "graspmail.com";

/** The platform's own zones, every stage's: no vendor's host is in them. */
const platformZones: readonly string[] = [
  platformZone,
  ...stages.flatMap((stage) => [
    appsDomain(stage),
    inboundMailDomain(stage),
    teammateMailDomainForStage(stage),
  ]),
];

/**
 * Whether `host` (a lower-case DNS name) is the platform's own: a client's
 * core, the admin, the relay, an App's address or the inbound mail
 * domain, in any stage. A host someone types for a vendor's server is
 * never one of them (runtime's connector/hosts.ts).
 */
export const isPlatformHost = (host: string): boolean =>
  platformZones.some((zone) => host === zone || host.endsWith(`.${zone}`));

/**
 * Client `clientId`'s one inbound address in `stage`, `<clientId>@<domain>`
 * (`inboundMailDomain`): what its core is told as its `MAIL_INBOX` (the
 * deployer's src/deploy/core-config.ts), and the address the router sorts
 * its mail to it by (@grasp-os/shared/inbound-mail).
 */
export const organizationInbox = (clientId: string, stage: Stage): string =>
  `${clientId}@${inboundMailDomain(stage)}`;

/**
 * Who every organization's mail is from in `stage`: one sender for all of
 * them, on a sending domain onboarded to Cloudflare's Email Sending in
 * Grasp's account (message preview off). The gateway sends it
 * (apps/gateway, its `Mail` entrypoint), and refuses any other sender;
 * each mail's own reply-to says whom answers go to. Each organization's
 * core is told it as its `MAIL_FROM` (the deployer's src/deploy/core-config.ts).
 */
export const platformMailSender = (
  stage: Stage
): { name: string; address: string } => ({
  name: "Grasp",
  address: `onboarding@mail.${clientDomain(stage)}`,
});

/**
 * Where a platform Worker answers in `stage`, as its wrangler.jsonc
 * declares it (`routes`), so every deploy applies it:
 *
 * - the admin and the interview lab, each on its own hostname;
 * - the router, on a route for every host below `clientDomain` (each
 *   client's, and the auth relay's), in `platformZone`, and one for every
 *   App's address, below `appsDomain`, in that domain's own zone;
 * - the schemas, on a route for `/schemas/*` of `clientDomain` itself;
 * - the deployer and the gateway, nowhere: each is reached by
 *   service binding alone.
 *
 * Each zone's proxied wildcard DNS record covers its hosts, but for the
 * schemas': `joingrasp.app` and `staging.joingrasp.app` each have a
 * proxied record of their own (`AAAA 100::`, made in the dashboard, as
 * the repo manages no DNS). A wildcard never covers its zone's apex, and
 * `staging.joingrasp.app` has names below it (staging's hosts, and
 * `mail.staging.joingrasp.app`), so it is an empty non-terminal that
 * `*.joingrasp.app` doesn't match either (RFC 4592, 2.2.1).
 *
 * The admin's is a route, not a Custom Domain: Cloudflare runs a zone's
 * routes before a Custom Domain's Worker, so the router's wildcard would
 * take the admin's hostname from one. Among routes, the most specific
 * that matches wins: the admin's exact host beats the router's wildcard,
 * and staging's `*.staging.joingrasp.app/*` beats production's
 * `*.joingrasp.app/*`, which matches staging's hosts too, as `*` takes any
 * number of labels. That wildcard matches `staging.joingrasp.app` itself
 * too, where no route of staging's router does: staging's schemas' exact
 * `staging.joingrasp.app/schemas/*` is more specific and wins there, as
 * the admin's does. Production's `joingrasp.app/schemas/*` contends with
 * no route, as no wildcard matches the apex. Each router still refuses
 * another stage's host itself (`stageOfHost`), should a route ever send
 * it one.
 */
export const platformRoutes = (
  worker: PlatformWorker,
  stage: Stage
): { pattern: string; zone_name: string }[] => {
  if (worker === "interview-lab") {
    return [
      { pattern: `${interviewLabHost(stage)}/*`, zone_name: platformZone },
      // Old private links, until their interviews' retention ends.
      { pattern: `${legacyInterviewHost(stage)}/*`, zone_name: platformZone },
    ];
  }
  if (worker === "admin") {
    return [{ pattern: `${adminHost(stage)}/*`, zone_name: platformZone }];
  }
  if (worker === "router") {
    return [
      { pattern: `*.${clientDomain(stage)}/*`, zone_name: platformZone },
      { pattern: `*.${appsDomain(stage)}/*`, zone_name: appsDomain(stage) },
    ];
  }
  if (worker === "schemas") {
    return [
      { pattern: `${clientDomain(stage)}/schemas/*`, zone_name: platformZone },
    ];
  }
  return [];
};

/**
 * The stage hostname `host` belongs to: staging for staging's domain and
 * everything below it, and for its Apps' domain (`appsDomain`), production
 * for anything else. Staging's domain sits below production's, so
 * production's `*.joingrasp.app` would take a staging host unless it asks
 * this first; staging takes nothing of production's, which is never below
 * staging's domains.
 */
export const stageOfHost = (host: string): Stage => {
  const name = host.toLowerCase().replace(/\.$/u, "");
  return [clientDomain("staging"), appsDomain("staging")].some(
    (staging) => name === staging || name.endsWith(`.${staging}`)
  )
    ? "staging"
    : "production";
};

/** What a staging secret's name ends with in the account's Secrets Store. */
const stagingSecretSuffix = "_STAGING";

/**
 * The name secret `name` (a Worker's binding name, as 1Password holds it)
 * has in the account's one Secrets Store, in `stage`: as is in production,
 * `_STAGING` appended in staging. No secret is shared between stages, so a
 * staging deploy, which needs no reviewer, never writes what production
 * reads.
 */
export const storeSecretName = (name: string, stage: Stage): string =>
  stage === "staging" ? `${name}${stagingSecretSuffix}` : name;

/**
 * The Workers for Platforms dispatch namespace of `stage`'s clients: the
 * one its router and deployer bind (`DISPATCHER`), the deployer placing
 * clients in it.
 */
export const clientsNamespace = (stage: Stage): string =>
  staged(`${namePrefix}clients`, stage);

/** The stage whose clients' namespace `namespace` is, if it's either's. */
export const stageOfNamespace = (namespace: unknown): Stage | undefined =>
  stages.find((stage) => clientsNamespace(stage) === namespace);

/**
 * `value` as a stage when it is exactly one, else undefined: never
 * production by default, so a deployer whose STAGE is missing or misspelt
 * places no client anywhere (apps/deployer/src/deploy/context.ts).
 */
export const stageNamed = (value: unknown): Stage | undefined =>
  stages.find((stage) => stage === value);

/**
 * The longest name Cloudflare takes for a Worker, a D1 database, an R2
 * bucket, a KV namespace's title it shows in full, a Workflow and a
 * dispatch namespace alike.
 */
export const maxResourceName = 63;

/**
 * A name every one of those takes: lowercase letters, digits and `-`,
 * starting and ending with a letter or digit (R2's rule, the strictest),
 * at least 3 characters.
 */
export const resourceNamePattern = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/u;

/** Whether `name` is one Cloudflare takes for every kind of resource above. */
export const isResourceName = (name: string): boolean =>
  name.length <= maxResourceName && resourceNamePattern.test(name);

/** How long a placement's deployment id is (the deployer generates it). */
export const deploymentIdLength = 10;

/** What a deployment id is made of: lowercase base32. */
export const deploymentIdAlphabet = "abcdefghijklmnopqrstuvwxyz234567";

/** The start of every name placement `deploymentId`'s resources have. */
export const deploymentPrefix = (deploymentId: string): string =>
  `${namePrefix}${deploymentId}-`;

/**
 * What each resource a release names becomes in a client's names, by its
 * inventory role (apps/deployer/src/hosting/inventory.ts): its component,
 * then its purpose for storage. The release keeps its own names; a
 * resource not here isn't named, and the deployer refuses to allocate it.
 */
export const clientRoleNames: Readonly<Record<string, string>> = {
  "worker:grasp-os-core": "core",
  "worker:grasp-os-connect": "connect",
  "d1:grasp-os-core": "core-db",
  // Knowledge's database, which releases since GRA-1941 no longer bind:
  // named while a channel may still deploy a release from before then.
  "d1:grasp-os-knowledge": "core-knowledge",
  "r2:grasp-os-files": "core-files",
  "r2:grasp-os-audit-archive": "core-audit",
  "r2:grasp-os-brain-objects": "core-brain",
  "r2:grasp-os-models": "core-models",
  "d1:grasp-os-connect": "connect-db",
};

/**
 * Placement `deploymentId`'s name for the resource with inventory role
 * `role`, or undefined for a role `clientRoleNames` doesn't name.
 */
export const clientResourceName = (
  deploymentId: string,
  role: string
): string | undefined => {
  const name = clientRoleNames[role];
  return name === undefined
    ? undefined
    : `${deploymentPrefix(deploymentId)}${name}`;
};

const deploymentIdSource = `[${deploymentIdAlphabet}]{${deploymentIdLength}}`;

/** A placed client's connect script: what the gateway may reach. */
export const clientConnectScriptPattern = new RegExp(
  `^${namePrefix}${deploymentIdSource}-connect$`,
  "u"
);
