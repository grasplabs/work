import { describe, expect, it } from "vite-plus/test";

import {
  adminBindingErrors,
  adminServiceErrors,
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
  "workers_dev": false,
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
    workers_dev: false,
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

  it("refuse a config without workers_dev false, and an env that turns its workers.dev address on", () => {
    expect({
      missing: wranglerConfigErrors(
        file,
        configWith({ workers_dev: undefined })
      ),
      on: wranglerConfigErrors(file, configWith({ workers_dev: true })),
      envOn: wranglerConfigErrors(
        file,
        configWith({ env: { staging: { workers_dev: true } } })
      ),
      envOff: wranglerConfigErrors(
        file,
        configWith({ env: { staging: { workers_dev: false } } })
      ),
    }).toStrictEqual({
      missing: [`${file}: set workers_dev to false.`],
      on: [`${file}: set workers_dev to false.`],
      envOn: [`${file} (env staging): set workers_dev to false.`],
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
        configWith({ route: "admin.joingrasp.app/*" })
      ),
      env: wranglerConfigErrors(
        file,
        configWith({
          env: {
            staging: {
              route: {
                pattern: "x.joingrasp.app/*",
                zone_name: "joingrasp.app",
              },
            },
          },
        })
      ),
      plural: wranglerConfigErrors(
        file,
        configWith({
          routes: [
            { pattern: "x.joingrasp.app/*", zone_name: "joingrasp.app" },
          ],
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

/** The router's routes in each stage: its clients' hosts, and its Apps' addresses. */
const productionRoutes = [
  { pattern: "*.joingrasp.app/*", zone_name: "joingrasp.app" },
  { pattern: "*.graspusercontent.com/*", zone_name: "graspusercontent.com" },
];
const stagingRoutes = [
  { pattern: "*.staging.joingrasp.app/*", zone_name: "joingrasp.app" },
  { pattern: "*.graspusercontent.dev/*", zone_name: "graspusercontent.dev" },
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
    workers_dev: false,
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

/** A gateway config in both stages, with `routing` (`routes` or `route`) in production. */
const gateway = (routing?: object) =>
  JSON.stringify({
    name: "grasp-gateway",
    workers_dev: false,
    vars: { STAGE: "production" },
    observability: tracing(0.1),
    ...routing,
    env: {
      staging: {
        name: "grasp-gateway-staging",
        vars: { STAGE: "staging" },
        observability: tracing(1),
      },
    },
  });

const sending = (production: string[], staging: string[]) =>
  JSON.stringify({
    ...JSON.parse(gateway()),
    send_email: [{ name: "MAIL", allowed_sender_addresses: production }],
    env: {
      staging: {
        name: "grasp-gateway-staging",
        vars: { STAGE: "staging" },
        observability: tracing(1),
        send_email: [{ name: "MAIL", allowed_sender_addresses: staging }],
      },
    },
  });

const declaring = (staging: object) =>
  JSON.stringify({
    ...JSON.parse(gateway()),
    durable_objects: {
      bindings: [{ name: "BUILDERS", class_name: "BuilderInstance" }],
    },
    containers: [
      { name: "grasp-package-builder", class_name: "BuilderInstance" },
    ],
    env: {
      staging: {
        name: "grasp-gateway-staging",
        vars: { STAGE: "staging" },
        observability: tracing(1),
        ...staging,
      },
    },
  });

const keeping = (production: object, staging: object) =>
  JSON.stringify({
    ...JSON.parse(gateway()),
    r2_buckets: [{ binding: "PACKAGES", ...production }],
    env: {
      staging: {
        name: "grasp-gateway-staging",
        vars: { STAGE: "staging" },
        observability: tracing(1),
        r2_buckets: [{ binding: "PACKAGES", ...staging }],
      },
    },
  });

const naming = (production: string, staging: string) =>
  JSON.stringify({
    ...JSON.parse(gateway()),
    containers: [{ name: production, class_name: "BuilderInstance" }],
    env: {
      staging: {
        name: "grasp-gateway-staging",
        vars: { STAGE: "staging" },
        observability: tracing(1),
        containers: [{ name: staging, class_name: "BuilderInstance" }],
      },
    },
  });

const schemasFile = "apps/schemas/wrangler.jsonc";
/** A schemas config in both stages, with `staging` merged over staging's. */
const schemas = (staging: object = {}, production: object = {}) =>
  JSON.stringify({
    name: "grasp-schemas",
    workers_dev: false,
    assets: {
      directory: "./public",
      html_handling: "none",
      not_found_handling: "none",
    },
    observability: tracing(0.1),
    routes: [
      { pattern: "joingrasp.app/schemas/*", zone_name: "joingrasp.app" },
    ],
    ...production,
    env: {
      staging: {
        name: "grasp-schemas-staging",
        observability: tracing(1),
        routes: [
          {
            pattern: "staging.joingrasp.app/schemas/*",
            zone_name: "joingrasp.app",
          },
        ],
        ...staging,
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
          workers_dev: false,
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
      // Its own clients' hosts, and production's Apps' addresses.
      productionsApps: platformNameErrors(
        routerFile,
        router({
          staging: { routes: [stagingRoutes[0], productionRoutes[1]] },
        })
      ),
      gatewayUnrouted: platformNameErrors(gatewayFile, gateway()),
      gatewayRouted: platformNameErrors(
        gatewayFile,
        gateway({ routes: productionRoutes })
      ),
    }).toStrictEqual({
      unrouted: [
        `${routerFile} (env staging): routes is none, not *.staging.joingrasp.app/* zone joingrasp.app, *.graspusercontent.dev/* zone graspusercontent.dev.`,
      ],
      productionsHosts: [
        `${routerFile} (env staging): routes is *.joingrasp.app/* zone joingrasp.app, *.graspusercontent.com/* zone graspusercontent.com, not *.staging.joingrasp.app/* zone joingrasp.app, *.graspusercontent.dev/* zone graspusercontent.dev.`,
      ],
      productionsApps: [
        `${routerFile} (env staging): routes is *.staging.joingrasp.app/* zone joingrasp.app, *.graspusercontent.com/* zone graspusercontent.com, not *.staging.joingrasp.app/* zone joingrasp.app, *.graspusercontent.dev/* zone graspusercontent.dev.`,
      ],
      gatewayUnrouted: [],
      gatewayRouted: [
        `${gatewayFile}: routes is *.joingrasp.app/* zone joingrasp.app, *.graspusercontent.com/* zone graspusercontent.com, not none.`,
      ],
    });
  });

  it("accept the schemas, with no STAGE, on /schemas/* of its stage's own domain, and refuse them on another stage's or anywhere wider", () => {
    expect({
      accepted: platformNameErrors(schemasFile, schemas()),
      productions: platformNameErrors(
        schemasFile,
        schemas({
          routes: [
            { pattern: "joingrasp.app/schemas/*", zone_name: "joingrasp.app" },
          ],
        })
      ),
      wider: platformNameErrors(
        schemasFile,
        schemas({
          routes: [
            { pattern: "staging.joingrasp.app/*", zone_name: "joingrasp.app" },
          ],
        })
      ),
      withCodeAndBinding: platformNameErrors(
        schemasFile,
        schemas(
          {
            main: "src/index.ts",
            assets: { directory: "./public", binding: "ASSETS" },
            kv_namespaces: [{ binding: "KV", id: "1" }],
          },
          {
            build: { command: "echo hi" },
            vars: { EXTRA: "1" },
            ai_search: [{ binding: "SEARCH", name: "idx" }],
            assets: {
              directory: "./other",
              binding: "ASSETS",
              html_handling: "auto-trailing-slash",
              not_found_handling: "single-page-application",
            },
          }
        )
      ),
    }).toStrictEqual({
      accepted: [],
      productions: [
        `${schemasFile} (env staging): routes is joingrasp.app/schemas/* zone joingrasp.app, not staging.joingrasp.app/schemas/* zone joingrasp.app.`,
      ],
      wider: [
        `${schemasFile} (env staging): routes is staging.joingrasp.app/* zone joingrasp.app, not staging.joingrasp.app/schemas/* zone joingrasp.app.`,
      ],
      withCodeAndBinding: [
        `${schemasFile}: schemas serves static files alone; remove build.`,
        `${schemasFile}: schemas serves static files alone; remove vars.`,
        `${schemasFile}: schemas serves static files alone; remove ai_search.`,
        `${schemasFile}: schemas serves static files alone; remove assets.binding.`,
        `${schemasFile}: assets.directory is ./other, not ./public.`,
        `${schemasFile}: assets.html_handling is auto-trailing-slash, not none.`,
        `${schemasFile}: assets.not_found_handling is single-page-application, not none.`,
        `${schemasFile} (env staging): schemas serves static files alone; remove main.`,
        `${schemasFile} (env staging): schemas serves static files alone; remove assets.`,
        `${schemasFile} (env staging): schemas serves static files alone; remove kv_namespaces.`,
      ],
    });
  });

  it("refuse a gateway that sends mail from anyone but its stage's one sender", () => {
    const production = "onboarding@mail.joingrasp.app";
    const staging = "onboarding@mail.staging.joingrasp.app";
    expect({
      own: platformNameErrors(gatewayFile, sending([production], [staging])),
      swapped: platformNameErrors(
        gatewayFile,
        sending([staging], [production])
      ),
      restrictedTeammate: platformNameErrors(
        gatewayFile,
        JSON.stringify({
          ...JSON.parse(gateway()),
          send_email: [
            { name: "MAIL", allowed_sender_addresses: [production] },
            { name: "TEAMMATE_MAIL", allowed_sender_addresses: [production] },
          ],
          env: {
            staging: {
              name: "grasp-gateway-staging",
              vars: { STAGE: "staging" },
              observability: tracing(1),
              send_email: [
                { name: "MAIL", allowed_sender_addresses: [staging] },
                { name: "TEAMMATE_MAIL" },
              ],
            },
          },
        })
      ),
      missingStagingTeammate: platformNameErrors(
        gatewayFile,
        JSON.stringify({
          ...JSON.parse(gateway()),
          send_email: [
            { name: "MAIL", allowed_sender_addresses: [production] },
            { name: "TEAMMATE_MAIL" },
          ],
          env: {
            staging: {
              name: "grasp-gateway-staging",
              vars: { STAGE: "staging" },
              observability: tracing(1),
              send_email: [
                { name: "MAIL", allowed_sender_addresses: [staging] },
              ],
            },
          },
        })
      ),
    }).toStrictEqual({
      own: [],
      swapped: [
        `${gatewayFile}: the senders of MAIL is ["${staging}"], not ["${production}"].`,
        `${gatewayFile} (env staging): the senders of MAIL is ["${production}"], not ["${staging}"].`,
      ],
      restrictedTeammate: [
        `${gatewayFile}: TEAMMATE_MAIL must not restrict allowed_sender_addresses; teammate senders are dynamic per org and checked in src/mail.ts.`,
      ],
      missingStagingTeammate: [
        `${gatewayFile} (env staging): declare the send_email binding TEAMMATE_MAIL as the top level does, as an environment inherits none.`,
      ],
    });
  });

  it("refuse a gateway whose package builder keeps tarballs in another stage's bucket, or outside the EU", () => {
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

  it("refuse a gateway whose package builder runs in a container application named otherwise than the names module names it", () => {
    expect({
      own: platformNameErrors(
        gatewayFile,
        naming("grasp-package-builder", "grasp-package-builder-staging")
      ),
      swapped: platformNameErrors(
        gatewayFile,
        naming("grasp-package-builder-staging", "grasp-package-builder")
      ),
      afterTheWorker: platformNameErrors(
        gatewayFile,
        naming("grasp-gateway-builder", "grasp-gateway-builder-staging")
      ),
    }).toStrictEqual({
      own: [],
      swapped: [
        `${gatewayFile}: the container application of BuilderInstance is grasp-package-builder-staging, not grasp-package-builder.`,
        `${gatewayFile} (env staging): the container application of BuilderInstance is grasp-package-builder, not grasp-package-builder-staging.`,
      ],
      afterTheWorker: [
        `${gatewayFile}: the container application of BuilderInstance is grasp-gateway-builder, not grasp-package-builder.`,
        `${gatewayFile} (env staging): the container application of BuilderInstance is grasp-gateway-builder-staging, not grasp-package-builder-staging.`,
      ],
    });
  });

  it("refuse a staging gateway that leaves out the Durable Object bindings and containers the top level declares", () => {
    expect({
      own: platformNameErrors(
        gatewayFile,
        declaring({
          durable_objects: {
            bindings: [{ name: "BUILDERS", class_name: "BuilderInstance" }],
          },
          containers: [
            {
              name: "grasp-package-builder-staging",
              class_name: "BuilderInstance",
            },
          ],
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

  it("let the admin's config drop every migration, as its script is replaced fresh with no object, and hold any other config, or the admin's keeping some, to main's", () => {
    const adminConfigFile = "apps/admin/wrangler.jsonc";
    expect({
      adminWithNone: migrationOrderErrors(
        adminConfigFile,
        config([mail]),
        config([])
      ),
      adminKeepingSome: migrationOrderErrors(
        adminConfigFile,
        config([mail, builder]),
        config([builder])
      ),
      otherWithNone: migrationOrderErrors(
        "apps/gateway/wrangler.jsonc",
        config([mail]),
        config([])
      ),
    }).toStrictEqual({
      adminWithNone: [],
      adminKeepingSome: [
        `${adminConfigFile}: list main's migrations (v1, v2) first, unchanged, then this branch's.`,
        `${adminConfigFile} (env staging): list main's migrations (v1, v2) first, unchanged, then this branch's.`,
      ],
      otherWithNone: [
        "apps/gateway/wrangler.jsonc: list main's migrations (v1) first, unchanged, then this branch's.",
        "apps/gateway/wrangler.jsonc (env staging): list main's migrations (v1) first, unchanged, then this branch's.",
      ],
    });
  });
});

const adminFile = "apps/admin/wrangler.jsonc";
const deployerFile = "apps/deployer/wrangler.jsonc";

/**
 * Access vars naming application `aud` of the tests' team, and MCP
 * application `mcp` unless it is undefined.
 */
const access = (aud: string, mcp: string | undefined) => ({
  CF_ACCESS_AUD: aud,
  CF_ACCESS_ISS: "https://grasp-test.cloudflareaccess.com",
  ...(mcp === undefined ? {} : { CF_ACCESS_MCP_AUD: mcp }),
});

/** An MCP application's tag in each stage, none where unset. */
interface McpAud {
  production?: string;
  staging?: string;
}

/** The admin MCP's Access applications, in each stage. */
const mcpAud = { production: "mcp-aud", staging: "mcp-staging-aud" };

/** The admin's Access applications, in each stage. */
const adminAud = { production: "admin-aud", staging: "admin-staging-aud" };

/**
 * A config binding `services` and naming Access application `aud`, and
 * MCP application `mcp`, in each stage.
 */
const binding = (
  name: string,
  services: { production: string[]; staging: string[] },
  aud: { production: string; staging: string },
  mcp: McpAud = mcpAud
) =>
  JSON.stringify({
    name,
    workers_dev: false,
    vars: { STAGE: "production", ...access(aud.production, mcp.production) },
    services: services.production.map((service) => ({
      binding: "BOUND",
      service,
      entrypoint: "Deployer",
    })),
    env: {
      staging: {
        name: `${name}-staging`,
        vars: { STAGE: "staging", ...access(aud.staging, mcp.staging) },
        services: services.staging.map((service) => ({
          binding: "BOUND",
          service,
          entrypoint: "Deployer",
        })),
      },
    },
  });

/** The admin, binding the deployer in each stage. */
const adminBinding = (
  aud: { production: string; staging: string },
  mcp: McpAud = mcpAud
) =>
  binding(
    "grasp-admin",
    {
      production: ["grasp-deployer"],
      staging: ["grasp-deployer-staging"],
    },
    aud,
    mcp
  );

/** The deployer, binding nothing it is called by. */
const deployerBinding = (
  aud: { production: string; staging: string },
  mcp: McpAud = mcpAud
) => binding("grasp-deployer", { production: [], staging: [] }, aud, mcp);

describe("the admin's private services", () => {
  it("rejects a second lab caller and a lab accepting another stage's staff tokens", () => {
    const labFile = "apps/research/wrangler.jsonc";
    expect(
      adminServiceErrors([
        { file: adminFile, text: adminBinding(adminAud) },
        {
          file: labFile,
          text: binding(
            "grasp-interview-lab",
            { production: [], staging: [] },
            { ...adminAud, staging: adminAud.production },
            { production: mcpAud.production }
          ),
        },
        {
          file: routerFile,
          text: binding(
            "grasp-router",
            { production: ["grasp-interview-lab"], staging: [] },
            adminAud
          ),
        },
      ])
    ).toStrictEqual([
      `${routerFile}: binds the interview-lab, which only the admin calls (${adminFile}).`,
      `${labFile} (production): remove vars.CF_ACCESS_MCP_AUD. Only staff pages call LabAdmin.`,
      `${labFile} (staging): vars.CF_ACCESS_AUD is admin-aud, not the admin's admin-staging-aud.`,
    ]);
  });

  it("accept the admin alone binding the deployer, which verifies the admin's Access application in each stage", () => {
    expect(
      adminServiceErrors([
        { file: adminFile, text: adminBinding(adminAud) },
        { file: deployerFile, text: deployerBinding(adminAud) },
      ])
    ).toStrictEqual([]);
  });

  it("refuse any other Worker binding the deployer, in either stage", () => {
    const routerBinding = binding(
      "grasp-router",
      { production: [], staging: ["grasp-deployer-staging"] },
      adminAud
    );
    expect(
      adminServiceErrors([
        { file: adminFile, text: adminBinding(adminAud) },
        { file: deployerFile, text: deployerBinding(adminAud) },
        { file: routerFile, text: routerBinding },
      ])
    ).toStrictEqual([
      `${routerFile}: binds the deployer, which only the admin calls (${adminFile}).`,
    ]);
  });

  it("refuse a stage whose admin names no Access application, or whose deployer names another one than the admin's", () => {
    expect(
      adminServiceErrors([
        {
          file: adminFile,
          text: adminBinding({ production: "", staging: "admin-staging-aud" }),
        },
        {
          file: deployerFile,
          text: deployerBinding({
            production: "",
            staging: "another-application",
          }),
        },
      ])
    ).toStrictEqual([
      `${adminFile} (production): set vars.CF_ACCESS_AUD, the production admin's Access application's.`,
      `${deployerFile} (staging): vars.CF_ACCESS_AUD is another-application, not the admin's admin-staging-aud.`,
    ]);
  });

  it("hold the deployer to the admin's MCP application, set in each stage and never the pages' one", () => {
    const errorsOf = (admin: McpAud, deployer: McpAud) =>
      adminServiceErrors([
        { file: adminFile, text: adminBinding(adminAud, admin) },
        { file: deployerFile, text: deployerBinding(adminAud, deployer) },
      ]);
    expect({
      unset: errorsOf({}, {}),
      empty: errorsOf({ production: "", staging: "" }, {}),
      wrong: errorsOf(
        { production: "admin-aud", staging: "mcp-staging-aud" },
        { production: "admin-aud" }
      ),
    }).toStrictEqual({
      unset: [
        `${adminFile} (production): set vars.CF_ACCESS_MCP_AUD, the production admin's Access application's.`,
        `${adminFile} (staging): set vars.CF_ACCESS_MCP_AUD, the staging admin's Access application's.`,
      ],
      empty: [
        `${adminFile} (production): set vars.CF_ACCESS_MCP_AUD, the production admin's Access application's.`,
        `${adminFile} (staging): set vars.CF_ACCESS_MCP_AUD, the staging admin's Access application's.`,
      ],
      wrong: [
        `${adminFile} (production): vars.CF_ACCESS_MCP_AUD is the pages' application's: the MCP needs its own.`,
        `${deployerFile} (staging): vars.CF_ACCESS_MCP_AUD is undefined, not the admin's mcp-staging-aud.`,
      ],
    });
  });

  it("refuse a platform Worker binding another stage's Workers", () => {
    const crossed = JSON.stringify({
      ...JSON.parse(router()),
      services: [{ binding: "BOUND", service: "grasp-deployer-staging" }],
    });
    expect(platformNameErrors(routerFile, crossed)).toStrictEqual([
      `${routerFile}: BOUND binds grasp-deployer-staging, not one of grasp-admin, grasp-deployer, grasp-router, grasp-gateway, grasp-schemas, grasp-interview-lab.`,
    ]);
  });
});

/** An admin config binding `bound` in production, and only its own in staging. */
const adminWith = (bound: Record<string, unknown>) =>
  JSON.stringify({
    name: "grasp-admin",
    d1_databases: [{ binding: "ADMIN_DB" }],
    ratelimits: [{ name: "ADMIN_MCP_RATE_LIMIT" }],
    services: [
      {
        binding: "DEPLOYER",
        service: "grasp-deployer",
        entrypoint: "Deployer",
      },
      { binding: "ROUTER", service: "grasp-router" },
    ],
    secrets_store_secrets: [{ binding: "ADMIN_KEY" }],
    ...bound,
    env: {
      staging: {
        name: "grasp-admin-staging",
        d1_databases: [{ binding: "ADMIN_DB" }],
      },
    },
  });

describe("the admin's bindings", () => {
  it("accept the admin binding its own database, rate limit, the deployer, the router and its pages' secrets", () => {
    expect(adminBindingErrors(adminFile, adminWith({}))).toStrictEqual([]);
  });

  it("refuse the admin binding anything of the deploy pipeline's: the clients' namespace, the hostname map, the releases, objects, crons, a queue or a deploy secret", () => {
    expect(
      adminBindingErrors(
        adminFile,
        adminWith({
          dispatch_namespaces: [{ binding: "DISPATCHER" }],
          kv_namespaces: [{ binding: "ROUTER_HOSTS" }],
          r2_buckets: [{ binding: "RELEASES" }],
          durable_objects: { bindings: [{ name: "ADMIN_RUNS" }] },
          triggers: { crons: ["* * * * *"] },
          queues: { consumers: [{ queue: "grasp-release-manifests" }] },
          secrets_store_secrets: [
            { binding: "ADMIN_KEY" },
            { binding: "DEPLOYER_API_TOKEN" },
          ],
        })
      )
    ).toStrictEqual([
      `${adminFile} (production): binds r2_buckets, which only the deployer may: the admin binds d1_databases, ratelimits, services, secrets_store_secrets alone.`,
      `${adminFile} (production): binds kv_namespaces, which only the deployer may: the admin binds d1_databases, ratelimits, services, secrets_store_secrets alone.`,
      `${adminFile} (production): binds durable_objects, which only the deployer may: the admin binds d1_databases, ratelimits, services, secrets_store_secrets alone.`,
      `${adminFile} (production): binds dispatch_namespaces, which only the deployer may: the admin binds d1_databases, ratelimits, services, secrets_store_secrets alone.`,
      `${adminFile} (production): binds DEPLOYER_API_TOKEN in secrets_store_secrets; the admin may bind ADMIN_KEY, OPENAI_API_KEY, STRIPE_RESTRICTED_KEY, ATTIO_READ_KEY there alone.`,
      `${adminFile} (production): binds queues, which only the deployer may: the admin binds d1_databases, ratelimits, services, secrets_store_secrets alone.`,
      `${adminFile} (production): binds triggers, which only the deployer may: the admin binds d1_databases, ratelimits, services, secrets_store_secrets alone.`,
    ]);
  });

  it("refuse the admin binding the deployer or the router at another Worker or entrypoint than its own", () => {
    expect(
      adminBindingErrors(
        adminFile,
        adminWith({
          services: [
            { binding: "DEPLOYER", service: "grasp-deployer" },
            {
              binding: "ROUTER",
              service: "grasp-gateway",
              entrypoint: "MailControl",
            },
          ],
        })
      )
    ).toStrictEqual([
      `${adminFile} (production): DEPLOYER binds grasp-deployer at Deployer alone.`,
      `${adminFile} (production): ROUTER binds grasp-router's default entrypoint alone.`,
    ]);
  });

  it("hold no other Worker to the admin's list", () => {
    expect(
      adminBindingErrors(
        deployerFile,
        adminWith({ dispatch_namespaces: [{ binding: "DISPATCHER" }] })
      )
    ).toStrictEqual([]);
  });
});
