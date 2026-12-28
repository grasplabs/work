/**
 * The workerd config the on-prem smoke run (`workerd-smoke.ts`) serves core
 * with: plain workerd, as on-prem runs it. So it says
 * `RUNTIME_PROFILE=workerd`: Code Mode's run record then claims no CPU limit
 * (apps/core/src/chat/assistant/code-mode.ts), which plain workerd doesn't
 * enforce. And it binds `SANDBOX_HOST` to the sandbox supervisor
 * (packages/sandbox), so core inspects untrusted App code in workerd processes
 * of its own, killed at their deadline, never in its own
 * (apps/core/src/sandbox/host-client.ts), and `PACKAGE_BUILDER` to the package
 * builder the supervisor serves beside it (packages/builder/src/serve.ts). Its
 * `ASSETS` are the on-prem profile's assets service (workerd-assets.ts).
 *
 * Connect runs beside it, as on-prem runs it: core's `CONNECT` is bound to
 * it, it keeps its D1 on the same D1 service as core and its Durable
 * Objects on disk of their own, and it goes out only through the three
 * networks an install gives it (workerd-connect-networks.ts): its own,
 * public addresses only, the AI endpoints' and the company network's.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import { parseJsonc } from "../jsonc.ts";
import { assetsBinding, assetsOf, assetsServices } from "./workerd-assets.ts";
import { connectNetworks } from "./workerd-connect-networks.ts";
import { d1Bindings, d1DatabasesOf, d1Service } from "./workerd-d1.ts";
import { r2Bindings, r2BucketsOf, r2Services } from "./workerd-r2.ts";

export const coreWranglerConfig = path.join(
  import.meta.dirname,
  "../../apps/core/wrangler.jsonc"
);

export const connectWranglerConfig = path.join(
  import.meta.dirname,
  "../../apps/connect/wrangler.jsonc"
);

/** What a Worker's wrangler.jsonc says of how it runs. */
const wranglerSchema = z.object({
  compatibility_date: z.string(),
  compatibility_flags: z.array(z.string()),
  durable_objects: z.object({
    bindings: z.array(z.object({ name: z.string(), class_name: z.string() })),
  }),
});

/**
 * A Worker's compatibility date and flags, its Durable Object bindings and
 * their namespaces, read from its wrangler.jsonc so none is left out: a
 * class defined but not bound fails every route that reaches it.
 */
const workerOf = (wranglerConfig: string) => {
  const config = wranglerSchema.parse(
    parseJsonc(readFileSync(wranglerConfig, "utf-8"))
  );
  const durableObjects = config.durable_objects.bindings;
  return {
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: JSON.stringify(config.compatibility_flags),
    durableObjectBindings: durableObjects.map(
      ({ name, class_name: className }) =>
        `(name = "${name}", durableObjectNamespace = (className = "${className}"))`
    ),
    durableObjectNamespaces: durableObjects.map(
      ({ class_name: className }) =>
        `(className = "${className}", uniqueKey = "${className}", enableSql = true)`
    ),
  };
};

/**
 * The addresses an install opens for its AI endpoints (`AI_PRIVATE_HOSTS`)
 * and its company network: documentation addresses (RFC 5737) the smoke
 * never reaches, there only so connect runs with all three networks.
 */
const aiHost = "192.0.2.8";
const companyHost = "192.0.2.9";

/** The deployment's own hostname, as the install sets it (`SIGN_IN.origin`). */
const smokeHostname = "acme.grasp.test";

/**
 * Where the install's Apps open (`APPS_ORIGIN`), its one wildcard name,
 * which its own DNS and certificate authority serve: every App one label
 * below it.
 */
export const smokeAppsOrigin = "https://*.apps.acme.test";

/**
 * The one address the install receives mail at (`MAIL_INBOX`), on a
 * domain of its own, as an install on its own premises sets it: its mail
 * server hands core what comes for it, signed, at core's raw-mail ingress.
 */
export const smokeInbox = "grasp@mail.acme.test";

/**
 * Its sign-in config: an Entra tenant that isn't one, and no client secret
 * for it, so nobody signs in.
 */
const signIn = {
  origin: `https://${smokeHostname}`,
  domains: [smokeHostname],
  entra: {
    tenantId: "00000000-0000-4000-8000-000000000000",
    clientId: "smoke",
  },
};

/** What the config is made from. */
export interface SmokeConfigInputs {
  /** The local port core is served on. */
  port: number;
  /** The Unix socket the sandbox supervisor answers on. */
  sandboxSocket: string;
  /** The Unix socket the package builder answers on, beside the supervisor's. */
  builderSocket: string;
  /** The router secret every request to core must carry. */
  routerSecret: string;
  /** The key core signs what it asks connect with, which connect checks. */
  capabilitySigningKey: string;
  /** The key connect seals what it keeps with. */
  tokenEncryptionKey: string;
  /** Core's modules, as capnp module entries. */
  modules: readonly string[];
  /** Connect's modules, as capnp module entries. */
  connectModules: readonly string[];
  /**
   * The directory Durable Objects keep their SQLite databases in, core's
   * and the D1 service's: workerd has no SQLite in memory.
   */
  storage: string;
  /** The directory connect's Durable Objects keep theirs in. */
  connectStorage: string;
  /** The directory the R2 service keeps the objects' bodies in. */
  files: string;
}

/** The `config.capnp` text that serves core, and connect beside it, on plain workerd. */
export const smokeConfig = ({
  port,
  sandboxSocket,
  builderSocket,
  routerSecret,
  capabilitySigningKey,
  tokenEncryptionKey,
  modules,
  connectModules,
  storage,
  connectStorage,
  files,
}: SmokeConfigInputs): string => {
  const assets = assetsOf(coreWranglerConfig);
  const core = workerOf(coreWranglerConfig);
  const connect = workerOf(connectWranglerConfig);
  const networks = connectNetworks([`${aiHost}/32`], [`${companyHost}/32`]);
  return `using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  # One JSON line per log, with its level: the smoke reads them.
  structuredLogging = true,
  services = [
    (name = "core", worker = .core),
    (name = "connect", worker = .connect),
    (name = "storage", disk = (path = "${storage}", writable = true)),
    (name = "connect-storage", disk = (path = "${connectStorage}", writable = true)),
    # Core's and connect's D1 databases, on the on-prem profile's D1
    # service: workerd has D1's client but no D1 (apps/core/src/on-prem/d1.ts).
    ${d1Service("storage")},
    # Core's R2 buckets, on the on-prem profile's R2 service: workerd has
    # R2's client but no R2 (apps/core/src/on-prem/r2.ts).
    ${r2Services("storage", files).join(",\n    ")},
    # Where untrusted App code runs: the sandbox supervisor, outside core's
    # process, which plain workerd's lack of a CPU limit can't stall.
    (name = "sandbox", external = (address = "unix:${sandboxSocket}", http = ())),
    # Where an App's approved packages are built: the package builder the
    # supervisor serves, each build a Node process of its own.
    (name = "builder", external = (address = "unix:${builderSocket}", http = ())),
    # Core's static assets (the frontend, and the compiler, SDK and kit
    # files a seal, a build and a workflow run read), on the on-prem
    # profile's assets service: workerd has no assets binding
    # (apps/core/src/on-prem/assets.ts).
    ${assetsServices(assets.directory).join(",\n    ")},
    # Connect's ways out: its own network, the AI endpoints' and the
    # company network's (scripts/workerd/workerd-connect-networks.ts).
    ${networks.services.join(",\n    ")},
  ],
  sockets = [(name = "http", address = "127.0.0.1:${port}", http = (), service = "core")],
);

const core :Workerd.Worker = (
  modules = [${modules.join(", ")}],
  compatibilityDate = "${core.compatibilityDate}",
  compatibilityFlags = ${core.compatibilityFlags},
  bindings = [
    (name = "ROUTER_SECRET", text = "${routerSecret}"),
    (name = "CAPABILITY_SIGNING_KEY", text = "${capabilitySigningKey}"),
    (name = "DURABLE_OBJECT_JURISDICTION", text = "none"),
    (name = "RUNTIME_PROFILE", text = "workerd"),
    (name = "SIGN_IN", text = ${JSON.stringify(JSON.stringify(signIn))}),
    (name = "MAIL_INBOX", text = "${smokeInbox}"),
    (name = "APPS_ORIGIN", text = "${smokeAppsOrigin}"),
    (name = "SANDBOX_HOST", service = "sandbox"),
    (name = "PACKAGE_BUILDER", service = "builder"),
    (name = "CONNECT", service = "connect"),
    ${assetsBinding(assets.binding)},
    ${core.durableObjectBindings.join(",\n    ")},
    ${d1Bindings(d1DatabasesOf(coreWranglerConfig)).join(",\n    ")},
    ${r2Bindings(r2BucketsOf(coreWranglerConfig)).join(",\n    ")},
    # No LOADER (experimental in workerd): apps, pages and sealed workflow
    # runs need workerd's --experimental. The workflow engine itself is a
    # Durable Object (WORKFLOW_RUNS), bound with the others.
  ],
  durableObjectNamespaces = [
    ${core.durableObjectNamespaces.join(",\n    ")},
  ],
  # On disk, as on-prem: workerd keeps no SQLite in memory, and in-memory
  # storage aborts workerd when an alarm fires (the audit log's retention).
  durableObjectStorage = (localDisk = "storage"),
);

const connect :Workerd.Worker = (
  modules = [${connectModules.join(", ")}],
  compatibilityDate = "${connect.compatibilityDate}",
  compatibilityFlags = ${connect.compatibilityFlags},
  # Every request connect sends goes out through its own network unless
  # it takes AI_NETWORK or COMPANY_NETWORK.
  globalOutbound = ${networks.globalOutbound},
  bindings = [
    (name = "CAPABILITY_SIGNING_KEY", text = "${capabilitySigningKey}"),
    (name = "TOKEN_ENCRYPTION_KEY", text = "${tokenEncryptionKey}"),
    (name = "DURABLE_OBJECT_JURISDICTION", text = "none"),
    (name = "RUNTIME_PROFILE", text = "workerd"),
    (name = "AI_PRIVATE_HOSTS", text = "${aiHost}"),
    ${networks.bindings.join(",\n    ")},
    ${connect.durableObjectBindings.join(",\n    ")},
    ${d1Bindings(d1DatabasesOf(connectWranglerConfig)).join(",\n    ")},
    # No LOADER either: native connectors need workerd's --experimental.
  ],
  durableObjectNamespaces = [
    ${connect.durableObjectNamespaces.join(",\n    ")},
  ],
  durableObjectStorage = (localDisk = "connect-storage"),
);
`;
};
