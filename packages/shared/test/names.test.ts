import { describe, expect, it } from "vite-plus/test";

import {
  clientConnectScriptPattern,
  clientResourceName,
  clientRoleNames,
  deploymentIdAlphabet,
  deploymentIdLength,
  adminHost,
  appsDomain,
  authRelayHost,
  clientDomain,
  clientsNamespace,
  isResourceName,
  packageBuilderContainerName,
  platformDatabaseName,
  platformRoutes,
  platformWorkerName,
  platformWorkers,
  releasesBucketName,
  routerHostsName,
  stageNamed,
  stageOfHost,
  stages,
} from "../src/names.ts";
import * as namesModule from "../src/names.ts";
import { reservedClientIds } from "../src/router.ts";

// The platform's Cloudflare names, as the scheme's table gives them, and
// every one a name Cloudflare takes for each kind of resource.

/** Hosts of `stage`: a client's, cased and dotted as a request may, the admin's and the relay's. */
const hostsOf = (stage: (typeof stages)[number]): string[] => [
  `acme.${clientDomain(stage)}`,
  `ACME.${clientDomain(stage)}.`,
  adminHost(stage),
  authRelayHost(stage),
  // An App's address, on the stage's Apps' domain.
  `abcdefghijklmnop-acme.${appsDomain(stage)}`,
];

describe("the platform's names", () => {
  it("are grasp-<what> in production and grasp-<what>-staging in staging", () => {
    expect(
      Object.fromEntries(
        stages.map((stage) => [
          stage,
          {
            workers: platformWorkers.map((worker) =>
              platformWorkerName(worker, stage)
            ),
            databases: [
              platformDatabaseName("admin", stage),
              platformDatabaseName("deployer", stage),
            ],
            releases: releasesBucketName(stage),
            hosts: routerHostsName(stage),
            namespace: clientsNamespace(stage),
            packageBuilder: packageBuilderContainerName(stage),
          },
        ])
      )
    ).toStrictEqual({
      production: {
        workers: [
          "grasp-admin",
          "grasp-deployer",
          "grasp-router",
          "grasp-gateway",
          "grasp-schemas",
          "grasp-interview-lab",
        ],
        databases: ["grasp-admin-db", "grasp-deployer-db"],
        releases: "grasp-releases",
        hosts: "grasp-router-hosts",
        namespace: "grasp-clients",
        packageBuilder: "grasp-package-builder",
      },
      staging: {
        workers: [
          "grasp-admin-staging",
          "grasp-deployer-staging",
          "grasp-router-staging",
          "grasp-gateway-staging",
          "grasp-schemas-staging",
          "grasp-interview-lab-staging",
        ],
        databases: ["grasp-admin-db-staging", "grasp-deployer-db-staging"],
        releases: "grasp-releases-staging",
        hosts: "grasp-router-hosts-staging",
        namespace: "grasp-clients-staging",
        packageBuilder: "grasp-package-builder-staging",
      },
    });
  });

  it("are each a name Cloudflare takes for a Worker, a D1 database, an R2 bucket and a namespace", () => {
    const names = stages.flatMap((stage) => [
      ...platformWorkers.map((worker) => platformWorkerName(worker, stage)),
      platformDatabaseName("admin", stage),
      platformDatabaseName("deployer", stage),
      releasesBucketName(stage),
      routerHostsName(stage),
      clientsNamespace(stage),
    ]);
    expect({
      refused: names.filter((name) => !isResourceName(name)),
      tooLong: isResourceName(`grasp-${"a".repeat(58)}`),
      upper: isResourceName("grasp-Admin"),
      edge: isResourceName("grasp-admin-"),
    }).toStrictEqual({
      refused: [],
      tooLong: false,
      upper: false,
      edge: false,
    });
  });

  it("take a stage only as exactly staging or production, never production by default", () => {
    expect(
      [
        "production",
        "staging",
        undefined,
        "",
        "Production",
        "prod",
        "staging ",
        "STAGING",
      ].map(stageNamed)
    ).toStrictEqual([
      "production",
      "staging",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("serve staging below production's domain, and give every host to exactly one stage", () => {
    expect({
      domains: stages.map((stage) => clientDomain(stage)),
      relays: stages.map((stage) => authRelayHost(stage)),
      production: hostsOf("production").map((host) => stageOfHost(host)),
      staging: hostsOf("staging").map((host) => stageOfHost(host)),
      stagingDomainItself: stageOfHost(clientDomain("staging")),
      lookalike: stageOfHost("acme.notstaging.joingrasp.app"),
    }).toStrictEqual({
      domains: ["joingrasp.app", "staging.joingrasp.app"],
      // What Grasp's Google and Entra apps name as their redirect URIs' host.
      relays: ["auth.joingrasp.app", "auth.staging.joingrasp.app"],
      production: [
        "production",
        "production",
        "production",
        "production",
        "production",
      ],
      staging: ["staging", "staging", "staging", "staging", "staging"],
      stagingDomainItself: "staging",
      lookalike: "production",
    });
  });

  it("put the admin on a route for its own host, the router on every host below the stage's domain and its Apps' domain, the schemas on /schemas/* of the stage's domain, and the deployer and the gateway nowhere", () => {
    expect(
      Object.fromEntries(
        stages.map((stage) => [
          stage,
          platformWorkers.map((worker) => platformRoutes(worker, stage)),
        ])
      )
    ).toStrictEqual({
      production: [
        [{ pattern: "admin.joingrasp.app/*", zone_name: "joingrasp.app" }],
        [],
        [
          { pattern: "*.joingrasp.app/*", zone_name: "joingrasp.app" },
          {
            pattern: "*.graspusercontent.com/*",
            zone_name: "graspusercontent.com",
          },
        ],
        [],
        [{ pattern: "joingrasp.app/schemas/*", zone_name: "joingrasp.app" }],
        [
          { pattern: "research.joingrasp.app/*", zone_name: "joingrasp.app" },
          { pattern: "interviews.joingrasp.app/*", zone_name: "joingrasp.app" },
        ],
      ],
      staging: [
        [
          {
            pattern: "admin.staging.joingrasp.app/*",
            zone_name: "joingrasp.app",
          },
        ],
        [],
        [
          { pattern: "*.staging.joingrasp.app/*", zone_name: "joingrasp.app" },
          {
            pattern: "*.graspusercontent.dev/*",
            zone_name: "graspusercontent.dev",
          },
        ],
        [],
        [
          {
            pattern: "staging.joingrasp.app/schemas/*",
            zone_name: "joingrasp.app",
          },
        ],
        [
          {
            pattern: "research.staging.joingrasp.app/*",
            zone_name: "joingrasp.app",
          },
          {
            pattern: "interviews.staging.joingrasp.app/*",
            zone_name: "joingrasp.app",
          },
        ],
      ],
    });
  });
});

describe("a placed client's names", () => {
  // The longest a deployment id gets is its fixed length; the "z" and "7"
  // ends of its alphabet stand in for any.
  const longest = "z7".repeat(deploymentIdLength / 2);

  it("are grasp-<id>-<component and purpose> for every resource a release names, each one Cloudflare takes", () => {
    const names = Object.keys(clientRoleNames).map((role) =>
      clientResourceName(longest, role)
    );
    expect({
      core: clientResourceName(longest, "worker:grasp-os-core"),
      db: clientResourceName(longest, "d1:grasp-os-core"),
      connectDb: clientResourceName(longest, "d1:grasp-os-connect"),
      refused: names.filter(
        (name) => name === undefined || !isResourceName(name)
      ),
      longestLength: Math.max(...names.map((name) => name?.length ?? 0)),
      unnamed: clientResourceName(longest, "r2:grasp-os-backups"),
      idLength: longest.length,
      alphabet: new RegExp(`^[${deploymentIdAlphabet}]+$`, "u").test(longest),
    }).toStrictEqual({
      core: `grasp-${longest}-core`,
      db: `grasp-${longest}-core-db`,
      connectDb: `grasp-${longest}-connect-db`,
      refused: [],
      longestLength: 28,
      unnamed: undefined,
      idLength: 10,
      alphabet: true,
    });
  });

  it("let the gateway reach a client's connect, and nothing else", () => {
    const connect =
      clientResourceName(longest, "worker:grasp-os-connect") ?? "";
    expect({
      connect: clientConnectScriptPattern.test(connect),
      core: clientConnectScriptPattern.test(
        clientResourceName(longest, "worker:grasp-os-core") ?? ""
      ),
      platform: clientConnectScriptPattern.test("grasp-gateway"),
      shortId: clientConnectScriptPattern.test("grasp-abc-connect"),
      oldScheme: clientConnectScriptPattern.test(
        `g${longest}-grasp-os-connect`
      ),
    }).toStrictEqual({
      connect: true,
      core: false,
      platform: false,
      shortId: false,
      oldScheme: false,
    });
  });
});

/**
 * Every hostname the names module gives the platform in either stage,
 * found in what each of its functions answers for that stage (a host,
 * a route's pattern, a sender's address), so one added later is found
 * too.
 */
const platformHosts = (): string[] => {
  const found = new Set<string>();
  const visit = (value: unknown): void => {
    if (typeof value === "string") {
      const host = value
        .slice(value.lastIndexOf("@") + 1)
        .replace(/\/\*$/u, "")
        .replace(/^\*\./u, "");
      if (
        stages.some(
          (stage) =>
            host === clientDomain(stage) ||
            host.endsWith(`.${clientDomain(stage)}`)
        )
      ) {
        found.add(host);
      }
    } else if (Array.isArray(value)) {
      for (const each of value) {
        visit(each);
      }
    } else if (typeof value === "object" && value !== null) {
      for (const each of Object.values(value)) {
        visit(each);
      }
    }
  };
  for (const exported of Object.values(namesModule)) {
    for (const stage of stages) {
      // Each function asked for a stage: one that takes more (a client's
      // resource names) answers a name, never a platform host.
      visit(
        typeof exported === "function"
          ? Reflect.apply(exported, undefined, [stage])
          : exported
      );
    }
  }
  return [...found];
};

describe("the platform's own hostnames", () => {
  it("are each below a label no client may take, in either stage's domain", () => {
    // The label a client with that id would have to take the host, or
    // a host below it: each stage's `<id>.<domain>`.
    const taken = platformHosts().flatMap((host) =>
      stages.flatMap((stage) => {
        const domain = clientDomain(stage);
        if (!host.endsWith(`.${domain}`)) {
          return [];
        }
        const below = host.slice(0, -domain.length - 1).split(".");
        return [below.at(-1) ?? ""];
      })
    );
    expect({
      found: taken.length > 0,
      unreserved: taken.filter((label) => !reservedClientIds.has(label)),
    }).toStrictEqual({ found: true, unreserved: [] });
  });
});
