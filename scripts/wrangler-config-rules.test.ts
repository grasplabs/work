import { describe, expect, it } from "vite-plus/test";

import {
  migrationOrderErrors,
  platformNameErrors,
  sharedRateLimitIds,
  wranglerConfigErrors,
} from "./wrangler-config-rules.ts";

const file = "apps/example/wrangler.jsonc";

/** A config that follows every rule, as JSONC with a comment and trailing commas. */
const compliant = `{
  // A Worker.
  "name": "example",
  "preview_urls": false,
  "observability": {
    "redact_query_string": true,
    "logs": { "invocation_logs": false },
  },
}`;

/**
 * `compliant` with `changes` merged over its top level; a key set to
 * undefined is left out.
 */
const configWith = (changes: Record<string, unknown>): string =>
  JSON.stringify({
    name: "example",
    preview_urls: false,
    observability: {
      redact_query_string: true,
      logs: { invocation_logs: false },
    },
    ...changes,
  });

/** A rate limit binding, `perMinute` a minute. */
const limit = (name: string, id: string, perMinute: number) => ({
  name,
  namespace_id: id,
  simple: { limit: perMinute, period: 60 },
});

describe("wrangler config rules", () => {
  it("accept a config that follows every rule", () => {
    expect(wranglerConfigErrors(file, compliant)).toStrictEqual([]);
  });

  it("refuse a config without preview_urls false, and an env that turns preview URLs on", () => {
    expect({
      missing: wranglerConfigErrors(
        file,
        configWith({ preview_urls: undefined })
      ),
      on: wranglerConfigErrors(file, configWith({ preview_urls: true })),
      envOn: wranglerConfigErrors(
        file,
        configWith({ env: { staging: { preview_urls: true } } })
      ),
      envOff: wranglerConfigErrors(
        file,
        configWith({ env: { staging: { preview_urls: false } } })
      ),
    }).toStrictEqual({
      missing: [`${file}: set preview_urls to false.`],
      on: [`${file}: set preview_urls to false.`],
      envOn: [`${file} (env staging): set preview_urls to false.`],
      envOff: [],
    });
  });

  it("refuse invocation logs or unredacted query strings, at the top level or in an env that sets its own observability", () => {
    expect({
      missing: wranglerConfigErrors(
        file,
        configWith({ observability: undefined })
      ),
      envLogs: wranglerConfigErrors(
        file,
        configWith({
          env: {
            staging: {
              observability: {
                redact_query_string: true,
                logs: { invocation_logs: true },
              },
            },
          },
        })
      ),
    }).toStrictEqual({
      missing: [
        `${file}: set observability.logs.invocation_logs to false.`,
        `${file}: set observability.redact_query_string to true.`,
      ],
      envLogs: [
        `${file} (env staging): set observability.logs.invocation_logs to false.`,
      ],
    });
  });

  it("refuse wrangler's singular route, at the top level or in an env, as no deploy of ours reads it", () => {
    expect({
      top: wranglerConfigErrors(
        file,
        configWith({ route: "admin.ongrasp.app/*" })
      ),
      env: wranglerConfigErrors(
        file,
        configWith({
          env: {
            staging: {
              route: { pattern: "x.ongrasp.app/*", zone_name: "ongrasp.app" },
            },
          },
        })
      ),
      plural: wranglerConfigErrors(
        file,
        configWith({
          routes: [{ pattern: "x.ongrasp.app/*", zone_name: "ongrasp.app" }],
        })
      ),
    }).toStrictEqual({
      top: [`${file}: declare routes under "routes", not "route".`],
      env: [
        `${file} (env staging): declare routes under "routes", not "route".`,
      ],
      plural: [],
    });
  });

  it("refuse an env that leaves out a rate limit the top level binds, or binds it to another limit, as an env inherits none", () => {
    const withLimits = (staging: unknown[]) =>
      configWith({
        ratelimits: [
          limit("AUTH", "1001", 300),
          limit("INTERVIEW", "1003", 20),
        ],
        env: { staging: { ratelimits: staging } },
      });
    expect({
      same: wranglerConfigErrors(
        file,
        withLimits([limit("AUTH", "2001", 300), limit("INTERVIEW", "2003", 20)])
      ),
      missing: wranglerConfigErrors(
        file,
        withLimits([limit("AUTH", "2001", 300)])
      ),
      other: wranglerConfigErrors(
        file,
        withLimits([
          limit("AUTH", "2001", 300),
          limit("INTERVIEW", "2003", 200),
        ])
      ),
      none: wranglerConfigErrors(
        file,
        configWith({
          ratelimits: [limit("AUTH", "1001", 300)],
          env: { staging: {} },
        })
      ),
    }).toStrictEqual({
      same: [],
      missing: [
        `${file} (env staging): bind rate limit INTERVIEW as the top level does (20 a 60 s), with its own namespace_id.`,
      ],
      other: [
        `${file} (env staging): bind rate limit INTERVIEW as the top level does (20 a 60 s), with its own namespace_id.`,
      ],
      none: [
        `${file} (env staging): bind rate limit AUTH as the top level does (300 a 60 s), with its own namespace_id.`,
      ],
    });
  });

  it("refuse a TOML config", () => {
    expect(
      wranglerConfigErrors("apps/example/wrangler.toml", 'name = "example"')
    ).toStrictEqual([
      "apps/example/wrangler.toml: use wrangler.jsonc, as every Worker here does.",
    ]);
  });
});

/** The router's routes in each stage. */
const productionRoutes = [
  { pattern: "*.ongrasp.app/*", zone_name: "ongrasp.app" },
];
const stagingRoutes = [
  { pattern: "*.staging.ongrasp.app/*", zone_name: "ongrasp.app" },
];

/** Observability that traces `rate` of requests, as each stage sets its own. */
const tracing = (rate: number) => ({
  enabled: true,
  redact_query_string: true,
  logs: { invocation_logs: false },
  traces: { enabled: true, head_sampling_rate: rate },
});

/** A router config in both stages, with `overrides` merged over each. */
const router = (overrides: { production?: object; staging?: object } = {}) =>
  JSON.stringify({
    name: "grasp-router",
    vars: { STAGE: "production" },
    observability: tracing(0.1),
    routes: productionRoutes,
    ratelimits: [{ name: "A", namespace_id: "1001" }],
    dispatch_namespaces: [
      { binding: "DISPATCHER", namespace: "grasp-clients" },
    ],
    ...overrides.production,
    env: {
      staging: {
        name: "grasp-router-staging",
        vars: { STAGE: "staging" },
        observability: tracing(1),
        routes: stagingRoutes,
        ratelimits: [{ name: "A", namespace_id: "2001" }],
        dispatch_namespaces: [
          { binding: "DISPATCHER", namespace: "grasp-clients-staging" },
        ],
        ...overrides.staging,
      },
    },
  });
const routerFile = "apps/router/wrangler.jsonc";

/** A router secret binding, stored as `name`. */
const secret = (name: string) => [
  { binding: "ROUTER_KEY", store_id: "s", secret_name: name },
];

const gatewayFile = "apps/gateway/wrangler.jsonc";

/** A connect gateway config in both stages, with `routing` (`routes` or `route`) in production. */
const gateway = (routing?: object) =>
  JSON.stringify({
    name: "grasp-connect-gateway",
    vars: { STAGE: "production" },
    observability: tracing(0.1),
    ...routing,
    env: {
      staging: {
        name: "grasp-connect-gateway-staging",
        vars: { STAGE: "staging" },
        observability: tracing(1),
      },
    },
  });

describe("platform names", () => {
  it("accept a platform config named as @grasp-os/shared/names does, in both stages", () => {
    expect({
      errors: platformNameErrors(routerFile, router()),
      shared: sharedRateLimitIds([{ file: routerFile, text: router() }]),
      other: platformNameErrors(file, router({ production: { name: "x" } })),
    }).toStrictEqual({ errors: [], shared: [], other: [] });
  });

  it("refuse a staging Worker named or placed like production, and a rate limit id both stages share", () => {
    const placedInProduction = router({
      staging: {
        dispatch_namespaces: [
          { binding: "DISPATCHER", namespace: "grasp-clients" },
        ],
      },
    });
    const sharedLimit = router({
      staging: { ratelimits: [{ name: "A", namespace_id: "1001" }] },
    });
    expect({
      named: platformNameErrors(
        routerFile,
        router({ staging: { name: "grasp-router" } })
      ),
      placed: platformNameErrors(routerFile, placedInProduction),
      shared: sharedRateLimitIds([{ file: routerFile, text: sharedLimit }]),
      noStaging: platformNameErrors(
        routerFile,
        JSON.stringify({
          name: "grasp-router",
          vars: { STAGE: "production" },
          observability: tracing(0.1),
          routes: productionRoutes,
        })
      ),
    }).toStrictEqual({
      named: [
        `${routerFile} (env staging): name is grasp-router, not grasp-router-staging.`,
      ],
      placed: [
        `${routerFile} (env staging): the dispatch namespace is grasp-clients, not grasp-clients-staging.`,
      ],
      shared: ["1001"],
      noStaging: [
        `${routerFile}: add env.staging, the staging platform's names.`,
      ],
    });
  });

  it("refuse a platform Worker that traces another share of requests than its stage's, staging's inherited from production too", () => {
    expect({
      production: platformNameErrors(
        routerFile,
        router({ production: { observability: tracing(1) } })
      ),
      inherited: platformNameErrors(
        routerFile,
        router({ staging: { observability: undefined } })
      ),
    }).toStrictEqual({
      production: [
        `${routerFile}: observability.traces.head_sampling_rate is 1, not 0.1.`,
      ],
      inherited: [
        `${routerFile} (env staging): observability.traces.head_sampling_rate is undefined, not 1.`,
      ],
    });
  });

  it("refuse a platform Worker that answers nowhere, on another stage's hosts, or, for the gateway, anywhere", () => {
    expect({
      unrouted: platformNameErrors(
        routerFile,
        router({ staging: { routes: undefined } })
      ),
      productionsHosts: platformNameErrors(
        routerFile,
        router({ staging: { routes: productionRoutes } })
      ),
      gatewayUnrouted: platformNameErrors(gatewayFile, gateway()),
      gatewayRouted: platformNameErrors(
        gatewayFile,
        gateway({ routes: productionRoutes })
      ),
    }).toStrictEqual({
      unrouted: [
        `${routerFile} (env staging): routes is none, not *.staging.ongrasp.app/* zone ongrasp.app.`,
      ],
      productionsHosts: [
        `${routerFile} (env staging): routes is *.ongrasp.app/* zone ongrasp.app, not *.staging.ongrasp.app/* zone ongrasp.app.`,
      ],
      gatewayUnrouted: [],
      gatewayRouted: [
        `${gatewayFile}: routes is *.ongrasp.app/* zone ongrasp.app, not none.`,
      ],
    });
  });

  it("refuse a gateway that sends mail from anyone but its stage's one sender", () => {
    const sending = (production: string[], staging: string[]) =>
      JSON.stringify({
        ...JSON.parse(gateway()),
        send_email: [{ name: "MAIL", allowed_sender_addresses: production }],
        env: {
          staging: {
            name: "grasp-connect-gateway-staging",
            vars: { STAGE: "staging" },
            observability: tracing(1),
            send_email: [{ name: "MAIL", allowed_sender_addresses: staging }],
          },
        },
      });
    const production = "onboarding@mail.joingrasp.app";
    const staging = "onboarding@mail.staging.joingrasp.app";
    expect({
      own: platformNameErrors(gatewayFile, sending([production], [staging])),
      swapped: platformNameErrors(
        gatewayFile,
        sending([staging], [production])
      ),
    }).toStrictEqual({
      own: [],
      swapped: [
        `${gatewayFile}: the senders of MAIL is ["${staging}"], not ["${production}"].`,
        `${gatewayFile} (env staging): the senders of MAIL is ["${production}"], not ["${staging}"].`,
      ],
    });
  });

  it("refuse a gateway whose package builder keeps tarballs in another stage's bucket, or outside the EU", () => {
    const keeping = (production: object, staging: object) =>
      JSON.stringify({
        ...JSON.parse(gateway()),
        r2_buckets: [{ binding: "PACKAGES", ...production }],
        env: {
          staging: {
            name: "grasp-connect-gateway-staging",
            vars: { STAGE: "staging" },
            observability: tracing(1),
            r2_buckets: [{ binding: "PACKAGES", ...staging }],
          },
        },
      });
    const production = { bucket_name: "grasp-packages", jurisdiction: "eu" };
    const staging = {
      bucket_name: "grasp-packages-staging",
      jurisdiction: "eu",
    };
    expect({
      own: platformNameErrors(gatewayFile, keeping(production, staging)),
      swapped: platformNameErrors(gatewayFile, keeping(staging, production)),
      anywhere: platformNameErrors(
        gatewayFile,
        keeping({ bucket_name: "grasp-packages" }, staging)
      ),
    }).toStrictEqual({
      own: [],
      swapped: [
        `${gatewayFile}: the bucket of PACKAGES is grasp-packages-staging, not grasp-packages.`,
        `${gatewayFile} (env staging): the bucket of PACKAGES is grasp-packages, not grasp-packages-staging.`,
      ],
      anywhere: [
        `${gatewayFile}: the jurisdiction of PACKAGES is undefined, not eu.`,
      ],
    });
  });

  it("refuse a staging gateway that leaves out the Durable Object bindings and containers the top level declares", () => {
    const declaring = (staging: object) =>
      JSON.stringify({
        ...JSON.parse(gateway()),
        durable_objects: {
          bindings: [{ name: "BUILDERS", class_name: "BuilderInstance" }],
        },
        containers: [{ class_name: "BuilderInstance" }],
        env: {
          staging: {
            name: "grasp-connect-gateway-staging",
            vars: { STAGE: "staging" },
            observability: tracing(1),
            ...staging,
          },
        },
      });
    expect({
      own: platformNameErrors(
        gatewayFile,
        declaring({
          durable_objects: {
            bindings: [{ name: "BUILDERS", class_name: "BuilderInstance" }],
          },
          containers: [{ class_name: "BuilderInstance" }],
        })
      ),
      inherited: platformNameErrors(gatewayFile, declaring({})),
    }).toStrictEqual({
      own: [],
      inherited: [
        `${gatewayFile} (env staging): declare the Durable Object binding BUILDERS as the top level does, as an environment inherits none.`,
        `${gatewayFile} (env staging): declare the container of BuilderInstance as the top level does, as an environment inherits none.`,
      ],
    });
  });

  it("refuse a staging secret under production's name in the store, and a production one under staging's", () => {
    expect({
      own: platformNameErrors(
        routerFile,
        router({
          production: { secrets_store_secrets: secret("ROUTER_KEY") },
          staging: { secrets_store_secrets: secret("ROUTER_KEY_STAGING") },
        })
      ),
      stagingShares: platformNameErrors(
        routerFile,
        router({ staging: { secrets_store_secrets: secret("ROUTER_KEY") } })
      ),
      productionTakesStaging: platformNameErrors(
        routerFile,
        router({
          production: { secrets_store_secrets: secret("ROUTER_KEY_STAGING") },
        })
      ),
    }).toStrictEqual({
      own: [],
      stagingShares: [
        `${routerFile} (env staging): the Secrets Store secret of ROUTER_KEY is ROUTER_KEY, not ROUTER_KEY_STAGING.`,
      ],
      productionTakesStaging: [
        `${routerFile}: the Secrets Store secret of ROUTER_KEY is ROUTER_KEY_STAGING, not ROUTER_KEY.`,
      ],
    });
  });
});

/** Two migrations, and a config of them per stage. */
const mail = { tag: "v1", new_sqlite_classes: ["MailQuota"] };
const builder = { tag: "v2", new_sqlite_classes: ["BuilderInstance"] };
const config = (top: object[], staging?: object[]) =>
  JSON.stringify({
    migrations: top,
    env: { staging: staging === undefined ? {} : { migrations: staging } },
  });

describe("migration order", () => {
  it("accept a branch that lists main's migrations first, unchanged, in every stage", () => {
    expect(
      migrationOrderErrors(
        file,
        config([mail]),
        config([mail], [mail, builder])
      )
    ).toStrictEqual([]);
  });

  it("refuse a branch merged after main gained a migration it doesn't list first", () => {
    expect({
      dropped: migrationOrderErrors(
        file,
        config([mail], [mail]),
        config([], [builder])
      ),
      reordered: migrationOrderErrors(
        file,
        config([mail]),
        config([mail], [builder, mail])
      ),
      changed: migrationOrderErrors(
        file,
        config([mail]),
        config([{ ...mail, new_sqlite_classes: ["Other"] }])
      ),
    }).toStrictEqual({
      dropped: [
        `${file}: list main's migrations (v1) first, unchanged, then this branch's.`,
        `${file} (env staging): list main's migrations (v1) first, unchanged, then this branch's.`,
      ],
      reordered: [
        `${file} (env staging): list main's migrations (v1) first, unchanged, then this branch's.`,
      ],
      changed: [
        `${file}: list main's migrations (v1) first, unchanged, then this branch's.`,
        `${file} (env staging): list main's migrations (v1) first, unchanged, then this branch's.`,
      ],
    });
  });
});
