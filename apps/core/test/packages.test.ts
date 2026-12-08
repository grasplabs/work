import { kitPeerVersions } from "@grasp-os/compiler";
import type { AgentProposer } from "@grasp-os/shared/apps";
import { actorOf } from "@grasp-os/shared/audit";
import { npmRegistryOrigin } from "@grasp-os/shared/dependencies";
import type {
  DependencyRequest,
  ResolvedDependencyRequest,
} from "@grasp-os/shared/dependencies";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { packageAnswerBytes, wholeEntry } from "@grasp-os/shared/packages";
import type {
  GraspLock,
  NpmAdvisories,
  PackageImports,
} from "@grasp-os/shared/packages";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import {
  tookTooLong,
  tooLargeToBuild,
} from "../../../packages/builder/src/settings.ts";
import { addMember, removeMember } from "../src/app-members.ts";
import { removeApp } from "../src/app-removal.ts";
import { setArchived } from "../src/app-status.ts";
import { createApp } from "../src/apps.ts";
import type { Acting } from "../src/auth/identity.ts";
import { cacheKeyOf } from "../src/build-cache.ts";
import { buildPackages } from "../src/packages/build.ts";
import { builtByBuilder, oneAtATime } from "../src/packages/builder.ts";
import type { BuilderEnv } from "../src/packages/builder.ts";
import {
  chatPackageRequests,
  decideDependency,
  dependencyStatus,
} from "../src/packages/requests.ts";
import {
  rescanBatch,
  rescanMs,
  rescanPackages,
} from "../src/packages/rescan.ts";
import { resolveDependencies } from "../src/packages/resolve.ts";
import { personalWorkspaceId } from "../src/personal-workspace.ts";
import { personalChatsOf, says } from "./agent-chat.ts";
import {
  advise,
  daysAgo,
  failure,
  named,
  osvAnswers,
  plain,
  publish,
  reportToOsv,
  rescanDue,
  rescannedUntil,
} from "./npm.ts";
import { builderAsked, setBuilder } from "./package-builder.ts";
import type { BuilderControls } from "./package-builder.ts";
import { person } from "./sealed-apps.ts";
import { auditedDuring, outcome, unique } from "./sign-in.ts";

// npm packages, from the threat model on GRA-1636: the agent asks and
// never approves; only the App's builder decides, in their
// own session, on exactly the graph they were shown; known malware is
// refused at every step; a lookalike name is shown to the builder; a
// build reaches only the lock's own packages, at its integrity, and
// nothing outside them; and the clock revokes what is later reported as
// malware and tells builders of new advisories. Each test is an attack
// or a failure, and each fails when its check is taken away.

/** An App of a new builder's: whose packages these tests ask for. */
const appOfBuilder = async () => {
  const builder = await person("builder");
  const { id } = await createApp(env, builder, { name: `p-${unique()}` });
  return { builder, app: id };
};

/** `by`'s request for App `app`'s `dependencies`. */
const asked = async (
  by: Acting,
  app: string,
  dependencies: Record<string, string>,
  entries?: string[]
): Promise<ResolvedDependencyRequest> =>
  await resolveDependencies(env, by, {
    app,
    purpose: "Double the quarter's total.",
    dependencies: Object.entries(dependencies).map(([name, range]) => ({
      name,
      range,
    })),
    ...(entries === undefined ? {} : { entries }),
  });

/** `by`'s request taking `names` out of App `app`'s packages. */
const removing = async (
  by: Acting,
  app: string,
  names: string[]
): Promise<DependencyRequest> =>
  await resolveDependencies(env, by, {
    app,
    purpose: "No longer needed.",
    dependencies: [],
    remove: names,
  });

/** Every one of `entries` taken whole, as `import * as` takes one: what these tests build. */
const whole = (entries: readonly string[]): PackageImports =>
  Object.fromEntries(entries.map((entry) => [entry, [wholeEntry]]));

/** What building App `app`'s graph `graphHash` comes to. */
const builds = async (by: Acting, app: string, graphHash: string) =>
  await outcome(
    buildPackages(
      env,
      actorOf(by),
      { type: "app", id: app },
      graphHash,
      "worker",
      whole
    )
  );

/** How many builds the builder was asked for while `run` ran. */
const buildsDuring = async (run: () => Promise<unknown>): Promise<number> => {
  const { builds: before } = await builderAsked();
  await run();
  const { builds: after } = await builderAsked();
  return after - before;
};

/** `by`'s decision on `request`, on the graph it shows. */
const decided = async (
  by: Acting,
  request: Pick<DependencyRequest, "id" | "graphHash">,
  approved = true
) =>
  await decideDependency(env, by, request.id, {
    approved,
    graphHash: request.graphHash,
  });

/** The request waiting for `app`'s builders, if any. */
const pendingOf = async (by: Acting, app: string) => {
  const { pending } = await dependencyStatus(env, by, { app });
  return pending?.id ?? null;
};

/** The approval `app`'s builders gave last, if any. */
const approvedOf = async (by: Acting, app: string) => {
  const { approved } = await dependencyStatus(env, by, { app });
  return approved?.id ?? null;
};

/** A package `name` that was published three days ago and more. */
const published = async (base = "dates"): Promise<string> => {
  const name = named(base);
  await publish(plain(name, "1.0.0"));
  return name;
};

/** An App of a new builder's whose `name` is asked for and approved. */
const approvedPackage = async (name: string, entries?: string[]) => {
  const { builder, app } = await appOfBuilder();
  const request = await asked(builder, app, { [name]: "^1.0.0" }, entries);
  await decided(builder, request);
  return { builder, app, request };
};

/** The chat's agent, acting for `by` in their chat `chatId`. */
const agentFor = (
  by: Acting,
  chatId: string,
  workspaceId: string = personalWorkspaceId(by.userId)
): Acting => {
  const via: AgentProposer = {
    type: "agent",
    agentId: "agent-1",
    onBehalfOf: by.userId,
    workspaceId,
    chatId,
  };
  return {
    ...by,
    actor: { type: "agent", agentId: "agent-1", onBehalfOf: by.userId },
    via,
  };
};

describe("asking for packages", () => {
  it("resolves each dependency to its newest version three days old with an integrity, and proposes it, waiting for a builder", async () => {
    const name = named("dates");
    await publish(plain(name, "1.0.0"));
    await publish({ ...plain(name, "1.1.0"), publishedAt: daysAgo(1) });
    const { builder, app } = await appOfBuilder();

    const events = await auditedDuring(async () => {
      await asked(builder, app, { [name]: "^1.0.0" });
    });
    const status = await dependencyStatus(env, builder, { app });

    expect({
      direct: status.pending?.lock.direct,
      approved: status.approved,
      audited: events.map(({ action }) => action),
    }).toStrictEqual({
      direct: { [name]: "1.0.0" },
      approved: null,
      audited: ["dependency.requested"],
    });
  });

  it("picks the version npm installs: the latest tag's where the range takes it, moved back past a release too new as pnpm moves it, else the newest it takes, passing over deprecated versions and prereleases", async () => {
    const [
      retagged,
      recent,
      above,
      deprecated,
      onlyDeprecated,
      beta,
      candidate,
    ] = [
      named("retagged"),
      named("recent"),
      named("above"),
      named("deprecated"),
      named("only-deprecated"),
      named("beta"),
      named("candidate"),
    ];
    // An older major line published on under higher numbers, under a tag
    // of its own: the range takes those too, `latest` names the one meant.
    await publish(plain(retagged, "6.0.2"));
    await publish({ ...plain(retagged, "6.65.7"), tag: "legacy" });
    // The same, with `latest` moved to a release too new to resolve to.
    await publish(plain(recent, "6.0.2"));
    await publish({ ...plain(recent, "6.65.7"), tag: "legacy" });
    await publish({ ...plain(recent, "6.0.3"), publishedAt: daysAgo(1) });
    await publish(plain(above, "1.0.0"));
    await publish(plain(above, "1.2.0"));
    await publish(plain(above, "1.3.0", { deprecated: "Broken, use 1.2.0" }));
    await publish(plain(above, "2.0.0"));
    await publish(plain(deprecated, "1.0.0"));
    await publish(plain(deprecated, "1.1.0", { deprecated: "Broken" }));
    await publish(plain(onlyDeprecated, "1.0.0", { deprecated: "Unkept" }));
    await publish(plain(beta, "1.0.0"));
    await publish({ ...plain(beta, "1.1.0-beta.1"), tag: "next" });
    await publish(plain(candidate, "1.0.0"));
    await publish(plain(candidate, "2.0.0-rc.1"));
    const { builder, app } = await appOfBuilder();

    const { lock } = await asked(builder, app, {
      [retagged]: "^6.0.0",
      [recent]: "^6.0.0",
      [above]: "^1.0.0",
      [deprecated]: "^1.0.0",
      [onlyDeprecated]: "^1.0.0",
      [beta]: "^1.0.0",
      [candidate]: "*",
    });

    expect(lock.direct).toStrictEqual({
      [retagged]: "6.0.2",
      [recent]: "6.0.2",
      [above]: "1.2.0",
      [deprecated]: "1.0.0",
      [onlyDeprecated]: "1.0.0",
      [beta]: "1.0.0",
      // `*` takes whatever `latest` names, as npm reads it.
      [candidate]: "2.0.0-rc.1",
    });
  });

  it("links optional peers only when present and in range, installs missing required peers, and refuses conflicting required peers", async () => {
    const [styled, engine, theme, brings, absent] = [
      named("styled"),
      named("engine"),
      named("theme"),
      named("brings"),
      named("absent"),
    ];
    await publish(plain(engine, "1.0.0"));
    await publish(plain(engine, "2.0.0"));
    await publish(plain(theme, "1.0.0"));
    await publish(plain(theme, "2.0.0"));
    await publish(
      plain(brings, "1.0.0", { dependencies: { [engine]: "^1.0.0" } })
    );
    // `absent` is never published: nothing asks the registry for it.
    await publish(
      plain(styled, "1.0.0", {
        peerDependencies: {
          [engine]: "^1.0.0",
          [theme]: "^1.0.0",
          [absent]: "^1.0.0",
        },
        peerDependenciesMeta: {
          [engine]: { optional: true },
          [absent]: { optional: true },
        },
      })
    );
    const { builder, app } = await appOfBuilder();
    const edgesOf = async (dependencies: Record<string, string>) => {
      const { lock } = await asked(builder, app, dependencies, [styled]);
      return {
        styled: lock.packages[`${styled}@1.0.0`]?.dependencies,
        packages: Object.keys(lock.packages).toSorted(),
      };
    };

    const alone = await edgesOf({ [styled]: "^1.0.0" });
    const askedFor = await edgesOf({ [styled]: "^1.0.0", [engine]: "^1.0.0" });
    const brought = await edgesOf({ [styled]: "^1.0.0", [brings]: "^1.0.0" });
    const optionalOutside = await edgesOf({
      [styled]: "^1.0.0",
      [engine]: "^2.0.0",
    });
    const requiredConflict = await failure(
      asked(builder, app, { [styled]: "^1.0.0", [theme]: "^2.0.0" }, [styled])
    );

    expect({
      alone,
      askedFor,
      brought,
      optionalOutside,
      requiredConflict: requiredConflict.code,
    }).toStrictEqual({
      alone: {
        styled: { [theme]: "1.0.0" },
        packages: [`${styled}@1.0.0`, `${theme}@1.0.0`].toSorted(),
      },
      askedFor: {
        styled: { [engine]: "1.0.0", [theme]: "1.0.0" },
        packages: [
          `${styled}@1.0.0`,
          `${engine}@1.0.0`,
          `${theme}@1.0.0`,
        ].toSorted(),
      },
      brought: {
        styled: { [engine]: "1.0.0", [theme]: "1.0.0" },
        packages: [
          `${styled}@1.0.0`,
          `${brings}@1.0.0`,
          `${engine}@1.0.0`,
          `${theme}@1.0.0`,
        ].toSorted(),
      },
      optionalOutside: {
        styled: { [theme]: "1.0.0" },
        packages: [
          `${styled}@1.0.0`,
          `${engine}@2.0.0`,
          `${theme}@1.0.0`,
        ].toSorted(),
      },
      requiredConflict: "package.conflict",
    });
  });

  it("keeps disjoint regular dependencies and disjoint non-direct peers separate, and resolves the same set to the same graph in any order", async () => {
    const [holder, plugin, shared, first, second, wide, narrow, both] = [
      named("holder"),
      named("plugin"),
      named("shared"),
      named("first"),
      named("second"),
      named("wide"),
      named("narrow"),
      named("both"),
    ];
    await publish(plain(shared, "1.0.0"));
    await publish(plain(shared, "2.0.0"));
    await publish(plain(both, "1.0.0"));
    await publish(plain(both, "2.0.0"));
    await publish(
      plain(holder, "1.0.0", { dependencies: { [shared]: "^1.0.0" } })
    );
    await publish(
      plain(plugin, "1.0.0", { peerDependencies: { [shared]: "^2.0.0" } })
    );
    await publish(
      plain(first, "1.0.0", { peerDependencies: { [both]: "^1.0.0" } })
    );
    await publish(
      plain(second, "1.0.0", { peerDependencies: { [both]: "^2.0.0" } })
    );
    await publish(plain(wide, "1.0.0", { dependencies: { [both]: "*" } }));
    await publish(
      plain(narrow, "1.0.0", { dependencies: { [both]: "^1.0.0" } })
    );
    const { builder, app } = await appOfBuilder();
    const graphOf = async (dependencies: Record<string, string>) => {
      const { lock } = await asked(builder, app, dependencies);
      return { direct: lock.direct, packages: lock.packages };
    };

    const held = await graphOf({ [holder]: "^1.0.0", [plugin]: "^1.0.0" });
    const peers = await graphOf({ [first]: "^1.0.0", [second]: "^1.0.0" });
    const peersAgain = await graphOf({ [second]: "^1.0.0", [first]: "^1.0.0" });
    const deps = await graphOf({ [wide]: "^1.0.0", [narrow]: "^1.0.0" });
    const depsAgain = await graphOf({ [narrow]: "^1.0.0", [wide]: "^1.0.0" });

    expect({
      holder: held.packages[`${holder}@1.0.0`]?.dependencies,
      plugin: held.packages[`${plugin}@1.0.0`]?.dependencies,
      first: peers.packages[`${first}@1.0.0`]?.dependencies,
      second: peers.packages[`${second}@1.0.0`]?.dependencies,
      peersInEitherOrder: peersAgain,
      wide: deps.packages[`${wide}@1.0.0`]?.dependencies,
      narrow: deps.packages[`${narrow}@1.0.0`]?.dependencies,
      depsInEitherOrder: depsAgain,
    }).toStrictEqual({
      holder: { [shared]: "1.0.0" },
      plugin: { [shared]: "2.0.0" },
      first: { [both]: "1.0.0" },
      second: { [both]: "2.0.0" },
      peersInEitherOrder: peers,
      wide: { [both]: "1.0.0" },
      narrow: { [both]: "1.0.0" },
      depsInEitherOrder: deps,
    });
  });

  it("never refuses kit-provided peer mismatches and emits agent-only peerNotes for kit mismatches and lowered direct versions", async () => {
    const [legacyWidget, engine, binding] = [
      named("legacy-widget"),
      named("engine"),
      named("binding"),
    ];
    await publish(plain("react", "18.3.1"));
    await publish(plain("react", "19.3.1"));
    await publish(
      plain("react-dom", "19.3.1", {
        peerDependencies: { react: "^19.3.1" },
      })
    );
    await publish(
      plain(legacyWidget, "1.0.0", {
        peerDependencies: { react: "^18.0.0" },
      })
    );
    await publish(plain(engine, "1.1.0"));
    await publish(plain(engine, "2.0.0"));
    await publish(
      plain(binding, "1.0.0", {
        peerDependencies: { [engine]: "^1.0.0" },
      })
    );
    const { builder, app } = await appOfBuilder();

    const withNotes = await asked(
      builder,
      app,
      {
        [legacyWidget]: "^1.0.0",
        "react-dom": "^19.0.0",
        [engine]: "*",
        [binding]: "^1.0.0",
      },
      [legacyWidget, binding]
    );
    const status = await dependencyStatus(env, builder, { app });

    expect({
      notes: withNotes.peerNotes,
      engineDirect: withNotes.lock.direct[engine],
      persistedHasNotes: "peerNotes" in (status.pending ?? {}),
    }).toStrictEqual({
      notes: [
        {
          kind: "kit",
          package: `${legacyWidget}@1.0.0`,
          peer: "react",
          range: "^18.0.0",
          provided: kitPeerVersions.react,
        },
        {
          kind: "lowered",
          package: engine,
          requested: "*",
          newest: "2.0.0",
          resolved: "1.1.0",
          requiredBy: [{ package: `${binding}@1.0.0`, range: "^1.0.0" }],
        },
      ],
      engineDirect: "1.1.0",
      persistedHasNotes: false,
    });
  });

  it("links a peer to the App's own package when it meets the range, before another package's own copy, a prerelease one included", async () => {
    const [shared, holder, pinner, plugin] = [
      named("shared"),
      named("holder"),
      named("pinner"),
      named("plugin"),
    ];
    await publish(plain(shared, "1.0.0"));
    await publish(plain(shared, "2.0.0"));
    await publish({ ...plain(shared, "3.0.0-rc.1"), tag: "next" });
    await publish(
      plain(holder, "1.0.0", { dependencies: { [shared]: "^2.0.0" } })
    );
    await publish(
      plain(pinner, "1.0.0", { dependencies: { [shared]: "3.0.0-rc.1" } })
    );
    await publish(
      plain(plugin, "1.0.0", { peerDependencies: { [shared]: "*" } })
    );
    const { builder, app } = await appOfBuilder();
    const pluginGets = async (dependencies: Record<string, string>) => {
      const { lock } = await asked(builder, app, dependencies);
      return lock.packages[`${plugin}@1.0.0`]?.dependencies;
    };

    expect({
      beside: await pluginGets({
        [shared]: "^1.0.0",
        [holder]: "^1.0.0",
        [plugin]: "^1.0.0",
      }),
      besidePrerelease: await pluginGets({
        [shared]: "^1.0.0",
        [pinner]: "^1.0.0",
        [plugin]: "^1.0.0",
      }),
    }).toStrictEqual({
      beside: { [shared]: "1.0.0" },
      besidePrerelease: { [shared]: "1.0.0" },
    });
  });

  it("ends on packages whose edges lead back to them, a prerelease `latest` reused wherever `*` asks for it: two packages, one alone, and three through peers", async () => {
    const [one, two, self, peerA, peerB, peerC] = [
      named("one"),
      named("two"),
      named("self"),
      named("peer-a"),
      named("peer-b"),
      named("peer-c"),
    ];
    const rc = "1.0.0-rc.1";
    await publish(plain(one, rc, { dependencies: { [two]: "*" } }));
    await publish(plain(two, rc, { dependencies: { [one]: "*" } }));
    await publish(plain(self, rc, { dependencies: { [self]: "*" } }));
    await publish(plain(peerA, rc, { peerDependencies: { [peerB]: "*" } }));
    await publish(plain(peerB, rc, { peerDependencies: { [peerC]: "*" } }));
    await publish(plain(peerC, rc, { peerDependencies: { [peerA]: "*" } }));
    const { builder, app } = await appOfBuilder();
    const edgesOf = async (dependencies: Record<string, string>) => {
      const { lock } = await asked(builder, app, dependencies);
      return Object.fromEntries(
        Object.entries(lock.packages).map(([key, entry]) => [
          key,
          entry.dependencies,
        ])
      );
    };

    expect({
      pair: await edgesOf({ [one]: "*" }),
      alone: await edgesOf({ [self]: "*" }),
      peers: await edgesOf({ [peerA]: "*" }),
    }).toStrictEqual({
      pair: {
        [`${one}@${rc}`]: { [two]: rc },
        [`${two}@${rc}`]: { [one]: rc },
      },
      alone: { [`${self}@${rc}`]: { [self]: rc } },
      peers: {
        [`${peerA}@${rc}`]: { [peerB]: rc },
        [`${peerB}@${rc}`]: { [peerC]: rc },
        [`${peerC}@${rc}`]: { [peerA]: rc },
      },
    });
  });

  it("never resolve, count or hash the types of a package the App asks for: a new @types version asks for no approval of the same code", async () => {
    const untyped = named("untyped");
    await publish(plain(untyped, "1.0.0"));
    await publish(plain(`@types/${untyped}`, "1.0.0"));
    const { builder, app } = await appOfBuilder();
    const first = await asked(builder, app, { [untyped]: "^1.0.0" });
    await decideDependency(env, builder, first.id, {
      approved: true,
      graphHash: first.graphHash,
    });
    // DefinitelyTyped publishes again.
    await publish(plain(`@types/${untyped}`, "1.0.1"));

    const again = await asked(builder, app, { [untyped]: "^1.0.0" });

    expect({
      packages: Object.keys(first.lock.packages),
      same: again.graphHash === first.graphHash,
      request: again.id === first.id,
      status: again.status,
    }).toStrictEqual({
      packages: [`${untyped}@1.0.0`],
      same: true,
      request: true,
      status: "approved",
    });
  });

  it("refuses sources other than the registry, and someone else's package in the platform's scope", async () => {
    const { builder, app } = await appOfBuilder();
    const sources: Record<string, string>[] = [
      { a: "github:acme/a" },
      { a: "latest" },
      { a: "npm:other@1" },
      { "@grasp-os/sdk": "^1.0.0" },
    ];
    const codes = await Promise.all(
      sources.map(async (dependencies) => {
        const { code } = await failure(asked(builder, app, dependencies));
        return code;
      })
    );

    expect(codes).toStrictEqual(
      Array.from({ length: 4 }, () => "package.unsupported_source")
    );
  });

  it("shows the builder a lookalike name and the registry's advisories", async () => {
    // A popular name under a scope of its own: someone else's react.
    const lookalike = `@acme-${unique()}/react`;
    await publish(plain(lookalike, "1.0.0"));
    const advised = await published();
    await advise(advised, {
      id: 1_000_001,
      url: "https://github.com/advisories/GHSA-aaaa-bbbb-cccc",
      title: "Regular expression denial of service",
      severity: "high",
      vulnerable_versions: "<1.2.1",
    });
    const { builder, app } = await appOfBuilder();

    const request = await asked(builder, app, {
      [lookalike]: "^1.0.0",
      [advised]: "^1.0.0",
    });

    expect(
      request.findings.map(({ kind, package: { name } }) => ({ kind, name }))
    ).toStrictEqual([
      { kind: "security", name: advised },
      { kind: "lookalike", name: lookalike },
    ]);
  });

  it("refuses known malware before anything is proposed, audited", async () => {
    const name = await published("evil");
    await reportToOsv(name, "1.0.0", "MAL-2026-40001");
    const { builder, app } = await appOfBuilder();

    let code = "";
    const events = await auditedDuring(async () => {
      ({ code } = await failure(asked(builder, app, { [name]: "1" })));
    });

    expect({
      code,
      audited: events.map(({ action }) => action),
      pending: await pendingOf(builder, app),
    }).toStrictEqual({
      code: "dependency.malware",
      audited: ["dependency.malware_refused"],
      pending: null,
    });
  });

  it("keeps one request waiting per App: another takes its place, audited", async () => {
    const [first, second] = [await published(), await published()];
    const { builder, app } = await appOfBuilder();
    const replaced = await asked(builder, app, { [first]: "1" });

    const events = await auditedDuring(async () => {
      await asked(builder, app, { [second]: "1" });
    });

    expect({
      audited: events.map(({ action }) => action),
      replaced: await outcome(decided(builder, replaced)),
    }).toStrictEqual({
      audited: ["dependency.superseded", "dependency.requested"],
      replaced: "dependency.not_found",
    });
  });
});

describe("deciding packages", () => {
  it("never takes a decision from the chat's agent, though it may ask, and shows its request on the chat's card", async () => {
    const name = await published();
    const { builder, app } = await appOfBuilder();
    const chatId = chatIdSchema.parse(crypto.randomUUID());
    const agent = agentFor(builder, chatId);
    const request = await asked(agent, app, { [name]: "1" });

    const chat = { workspaceId: personalWorkspaceId(builder.userId), chatId };
    const shown = await chatPackageRequests(env, chat);
    const byAgent = await outcome(decided(agent, request));
    const byBuilder = await outcome(decided(builder, request));

    expect({
      shown: shown.map(({ id }) => id),
      byAgent,
      byBuilder,
      left: await chatPackageRequests(env, chat),
    }).toStrictEqual({
      shown: [request.id],
      byAgent: "dependency.forbidden",
      byBuilder: "ok",
      left: [],
    });
  });

  it("shows a request on the card of every chat whose agent asked for it, one that asked as it was decided too, and tells each the decision", async () => {
    const name = await published();
    const { builder, app } = await appOfBuilder();
    // Two real chats of the builder's, each with its agent asking.
    const chats = await personalChatsOf(
      builder.userId,
      says("Going on."),
      says("Going on here too.")
    );
    const chatIn = async () => {
      const { chat, ask } = await chats.newChat();
      return { id: chat.id, ask, agent: agentFor(builder, chat.id, chats.id) };
    };
    const [first, second] = [await chatIn(), await chatIn()];
    const request = await asked(first.agent, app, { [name]: "1" });
    // The second chat asks for the same graph while the approval is being
    // checked for malware: after the request was read, before it lands.
    let again: DependencyRequest | undefined;
    let shownBefore: string[] = [];
    const connect = new Proxy(env.CONNECT, {
      get: (target, key): unknown =>
        key === "npmAdvisories"
          ? async (
              ...args: Parameters<typeof target.npmAdvisories>
            ): Promise<NpmAdvisories> => {
              again ??= await asked(second.agent, app, { [name]: "1" });
              const shown = await chatPackageRequests(env, {
                workspaceId: chats.id,
                chatId: second.id,
              });
              shownBefore = shown.map(({ id }) => id);
              const advisories: NpmAdvisories = await target.npmAdvisories(
                ...args
              );
              return advisories;
            }
          : Reflect.get(target, key),
    });

    await decideDependency({ ...env, CONNECT: connect }, builder, request.id, {
      approved: true,
      graphHash: request.graphHash,
    });
    // Each agent reads what it was told with its next request.
    await first.ask("Carry on in the first chat.");
    await second.ask("Carry on in the second chat.");
    const told = (question: string) =>
      chats.provider.requests
        .map(({ body }) => JSON.stringify(body))
        .some(
          (body) =>
            body.includes(question) &&
            body.includes("The npm packages you asked for were approved")
        );
    const cards = async (chatId: typeof first.id) =>
      await chatPackageRequests(env, { workspaceId: chats.id, chatId });

    expect({
      same: again?.id === request.id,
      shownBefore,
      told: [
        told("Carry on in the first chat."),
        told("Carry on in the second chat."),
      ],
      cards: [await cards(first.id), await cards(second.id)],
    }).toStrictEqual({
      same: true,
      shownBefore: [request.id],
      told: [true, true],
      cards: [[], []],
    });
  });

  it("takes no decision from a builder whose role was taken away while it was checked for malware", async () => {
    const name = await published();
    const { builder: owner, app } = await appOfBuilder();
    const other = await person("builder");
    await addMember(env, owner, app, {
      type: "person",
      id: other.userId,
      role: "builder",
    });
    const request = await asked(owner, app, { [name]: "1" });
    // Unshared as the malware sources are asked, before the decision lands.
    const connect = new Proxy(env.CONNECT, {
      get: (target, key): unknown =>
        key === "npmAdvisories"
          ? async (
              ...args: Parameters<typeof target.npmAdvisories>
            ): Promise<NpmAdvisories> => {
              await removeMember(env, owner, app, {
                type: "person",
                id: other.userId,
              });
              const advisories: NpmAdvisories = await target.npmAdvisories(
                ...args
              );
              return advisories;
            }
          : Reflect.get(target, key),
    });

    const decision = await outcome(
      decideDependency({ ...env, CONNECT: connect }, other, request.id, {
        approved: true,
        graphHash: request.graphHash,
      })
    );

    expect({ decision, still: await pendingOf(owner, app) }).toStrictEqual({
      decision: "dependency.not_found",
      still: request.id,
    });
  });

  it("takes a decision only from a builder of the request's own app", async () => {
    const name = await published();
    const { builder, app } = await appOfBuilder();
    const request = await asked(builder, app, { [name]: "1" });
    const elsewhere = await appOfBuilder();

    expect({
      otherBuilder: await outcome(decided(elsewhere.builder, request)),
      user: await outcome(decided(await person("user"), request)),
      still: await pendingOf(builder, app),
    }).toStrictEqual({
      otherBuilder: "dependency.not_found",
      user: "dependency.not_found",
      still: request.id,
    });
  });

  it("takes one decision, on the graph its builder was shown, never one replayed for another", async () => {
    const [mine, theirs] = [await published(), await published()];
    const { builder, app } = await appOfBuilder();
    const request = await asked(builder, app, { [mine]: "1" });
    const other = await appOfBuilder();
    const otherRequest = await asked(other.builder, other.app, {
      [theirs]: "1",
    });

    const replayed = await outcome(
      decided(builder, { id: request.id, graphHash: otherRequest.graphHash })
    );
    let first = "";
    const events = await auditedDuring(async () => {
      first = await outcome(decided(builder, request));
    });

    expect({
      replayed,
      first,
      again: await outcome(decided(builder, request, false)),
      audited: events.map(({ action, detail }) => ({
        action,
        selfDecided: detail.selfDecided,
      })),
    }).toStrictEqual({
      replayed: "dependency.stale",
      first: "ok",
      again: "dependency.stale",
      audited: [{ action: "dependency.approved", selfDecided: true }],
    });
  });

  it("refuses to approve known malware reported after it was asked for, audited, and fails closed when it can't be checked", async () => {
    const [reported, unchecked] = [await published(), await published()];
    const { builder, app } = await appOfBuilder();
    const request = await asked(builder, app, { [reported]: "1" });
    await reportToOsv(reported, "1.0.0", "MAL-2026-40002");
    const second = await appOfBuilder();
    const uncheckable = await asked(second.builder, second.app, {
      [unchecked]: "1",
    });
    await osvAnswers(unchecked, 503);

    const malware = await auditedDuring(async () => {
      await expect(outcome(decided(builder, request))).resolves.toBe(
        "dependency.malware"
      );
    });
    const closed = await outcome(decided(second.builder, uncheckable));
    await osvAnswers(unchecked, null);

    expect({
      audited: malware.map(({ action, detail }) => [action, detail.at]),
      closed,
      still: await pendingOf(builder, app),
    }).toStrictEqual({
      audited: [["dependency.malware_refused", "approval"]],
      closed: "package.malware_unchecked",
      still: request.id,
    });
  });
});

describe("one current approval", () => {
  it("lets a removal hold: a graph approved before is no longer built once another replaces it", async () => {
    const [a, b] = [await published("left"), await published("right")];
    const { builder, app } = await appOfBuilder();
    const first = await asked(builder, app, { [a]: "^1.0.0" });
    await decided(builder, first);
    const both = await asked(builder, app, { [b]: "^1.0.0" });
    await decided(builder, both);

    const removal = await removing(builder, app, [b]);
    const waiting = removal.status;
    await decided(builder, removal);

    expect({
      // The same graph as the first approval, asked for again: a new
      // request, never the replaced approval standing in for it.
      sameGraph: removal.graphHash === first.graphHash,
      waiting,
      current: await approvedOf(builder, app),
      onlyA: await builds(builder, app, removal.graphHash),
      both: await builds(builder, app, both.graphHash),
    }).toStrictEqual({
      sameGraph: true,
      waiting: "pending",
      current: removal.id,
      onlyA: "ok",
      both: "dependency.approval_required",
    });
  });

  it("asks again for a package removed before, never stuck on the approval that had it", async () => {
    const [a, b] = [await published("left"), await published("right")];
    const { builder, app } = await appOfBuilder();
    const both = await asked(builder, app, {
      [a]: "^1.0.0",
      [b]: "^1.0.0",
    });
    await decided(builder, both);
    await decided(builder, await removing(builder, app, [b]));

    const again = await asked(builder, app, { [b]: "^1.0.0" });
    const waiting = again.status;
    await decided(builder, again);

    expect({
      sameGraph: again.graphHash === both.graphHash,
      waiting,
      current: await approvedOf(builder, app),
      built: await builds(builder, app, again.graphHash),
    }).toStrictEqual({
      sameGraph: true,
      waiting: "pending",
      current: again.id,
      built: "ok",
    });
  });

  it("falls back on nothing once the current approval is revoked", async () => {
    const [a, b] = [await published("left"), await published("right")];
    const { builder, app } = await appOfBuilder();
    const first = await asked(builder, app, { [a]: "^1.0.0" });
    await decided(builder, first);
    const both = await asked(builder, app, { [b]: "^1.0.0" });
    await decided(builder, both);
    await reportToOsv(b, "1.0.0", "MAL-2026-40005");

    await rescannedUntil(both.id, rescanDue());

    expect({
      current: await approvedOf(builder, app),
      before: await builds(builder, app, first.graphHash),
      revoked: await builds(builder, app, both.graphHash),
    }).toStrictEqual({
      current: null,
      before: "dependency.approval_required",
      revoked: "dependency.revoked",
    });
  });
});

describe("building approved packages", () => {
  it("builds nothing nobody approved", async () => {
    const name = await published();
    const { builder, app } = await appOfBuilder();
    const request = await asked(builder, app, { [name]: "1" });

    await expect(
      outcome(
        buildPackages(
          env,
          actorOf(builder),
          { type: "app", id: app },
          request.graphHash,
          "worker",
          whole
        )
      )
    ).resolves.toBe("dependency.approval_required");
  });

  it("builds each entry of an approved graph into one module, audited as installed", async () => {
    const name = await published();
    const { builder, app, request } = await approvedPackage(name);

    let modules: Record<string, string> = {};
    const events = await auditedDuring(async () => {
      ({ modules } = await buildPackages(
        env,
        actorOf(builder),
        { type: "app", id: app },
        request.graphHash,
        "worker",
        whole
      ));
    });

    expect({
      entries: Object.keys(modules),
      exports: modules[name]?.includes(name),
      audited: events.map(({ action }) => action),
    }).toStrictEqual({
      entries: [name],
      exports: true,
      audited: ["dependency.built"],
    });
  });

  it("builds the entries an App imports together, the code they share once in a chunk each imports by its file, the same files every time for the same graph", async () => {
    const name = named("parts");
    await publish({
      name,
      version: "1.0.0",
      manifest: {
        type: "module",
        license: "MIT",
        exports: { "./a": "./a.js", "./b": "./b.js" },
      },
      files: {
        "shared.js": 'export const shared = (n) => "shared " + n;',
        "a.js":
          'import { shared } from "./shared.js";\nexport const a = () => shared("a");',
        "b.js":
          'import { shared } from "./shared.js";\nexport const b = () => shared("b");',
      },
    });
    const entries = [`${name}/a`, `${name}/b`];
    const { builder, app, request } = await approvedPackage(name, entries);
    const build = async () =>
      await buildPackages(
        env,
        actorOf(builder),
        { type: "app", id: app },
        request.graphHash,
        "browser",
        whole
      );

    const first = await build();
    const second = await build();
    const files = [
      ...Object.values(first.modules),
      ...Object.values(first.chunks),
    ];
    const [chunk = ""] = Object.keys(first.chunks);

    expect({
      entries: Object.keys(first.modules),
      chunks: Object.keys(first.chunks).length,
      copies: files.join("\n").split("shared ").length - 1,
      imported: entries.every(
        (entry) => first.modules[entry]?.includes(`./${chunk}`) === true
      ),
      again: { modules: second.modules, chunks: second.chunks },
    }).toStrictEqual({
      entries,
      chunks: 1,
      copies: 1,
      imported: true,
      again: { modules: first.modules, chunks: first.chunks },
    });
  });

  it("refuses a tarball that isn't the one the lock's integrity names where the App builds it, keeping nothing", async () => {
    const name = named("swapped");
    await publish({
      ...plain(name, "1.0.0"),
      integrity: `sha512-${"C".repeat(86)}==`,
    });
    // Two Apps with the graph: each App's object holds what it was
    // answered, so only the second App's ask shows nothing was kept.
    const apps = [await approvedPackage(name), await approvedPackage(name)];

    const said: unknown[] = [];
    const asks = await buildsDuring(async () => {
      for (const { builder, app, request } of apps) {
        // oxlint-disable-next-line no-await-in-loop -- one build after another
        const { code, details } = await failure(
          buildPackages(
            env,
            actorOf(builder),
            { type: "app", id: app },
            request.graphHash,
            "worker",
            whole
          )
        );
        said.push({ code, details });
      }
    });

    expect({ said, asks }).toStrictEqual({
      said: Array.from({ length: 2 }, () => ({
        code: "package.refused",
        // For now: a mirror may serve it right later.
        details: {
          refusals: [`${name}@1.0.0 doesn't match its approved version.`],
          final: false,
        },
      })),
      asks: 2,
    });
  });

  it("builds a package that can do without an optional dependency the lock leaves out, failing as not installed where it loads it, refuses one it imports statically naming the package to ask for, and builds it once the App asks for that package", async () => {
    const [name, optional, peer] = [
      named("extras"),
      named("optional"),
      named("peer"),
    ];
    await publish({
      name,
      version: "1.0.0",
      manifest: {
        type: "module",
        license: "MIT",
        exports: { "./later": "./later.js", "./now": "./now.js" },
        optionalDependencies: { [optional]: "^1.0.0" },
        peerDependencies: { [peer]: "^1.0.0" },
        peerDependenciesMeta: { [peer]: { optional: true } },
      },
      files: {
        "later.js": `export const later = async () => await import(${JSON.stringify(optional)});`,
        "now.js": `export * from ${JSON.stringify(peer)};`,
      },
    });
    const { builder, app, request } = await approvedPackage(name, [
      `${name}/later`,
      `${name}/now`,
    ]);

    const { modules, chunks, refused } = await buildPackages(
      env,
      actorOf(builder),
      { type: "app", id: app },
      request.graphHash,
      "browser",
      whole
    );
    // What it imports as it runs is a chunk of its own, loaded only then.
    const later = modules[`${name}/later`] ?? "";
    const loaded = Object.entries(chunks)
      .filter(([file]) => later.includes(`./${file}`))
      .map(([, code]) => code)
      .join("\n");

    expect({
      built: Object.keys(modules),
      notInstalled:
        !later.includes("MODULE_NOT_FOUND") &&
        loaded.includes("MODULE_NOT_FOUND"),
      refused,
    }).toStrictEqual({
      built: [`${name}/later`],
      notInstalled: true,
      refused: {
        [`${name}/now`]: [
          expect.stringContaining(
            `needs ${peer}, which the App's approved packages don't give it. Ask for ${peer} as one of the App's packages.`
          ),
        ],
      },
    });

    await publish(plain(peer, "1.0.0"));
    const both = await asked(
      builder,
      app,
      { [name]: "^1.0.0", [peer]: "^1.0.0" },
      [`${name}/later`, `${name}/now`]
    );
    await decided(builder, both);
    const linked = await buildPackages(
      env,
      actorOf(builder),
      { type: "app", id: app },
      both.graphHash,
      "browser",
      whole
    );

    expect({
      built: Object.keys(linked.modules).toSorted(),
      refused: linked.refused,
    }).toStrictEqual({
      built: [`${name}/later`, `${name}/now`],
      refused: {},
    });
  });
});

/** The notifications of `type` `personId` was given. */
const noticesOf = async (personId: string, type: string) => {
  const { results } = await env.DB.prepare(
    "SELECT package_name AS name, advisory FROM notifications WHERE person_id = ? AND type = ?"
  )
    .bind(personId, type)
    .all<{ name: string; advisory: string }>();
  return results;
};

/** Approval `request` was last found clean at `ms` (epoch milliseconds). */
const scannedAt = async (request: string, ms: number): Promise<void> => {
  await env.DB.prepare(
    "UPDATE dependency_requests SET malware_checked_at = ? WHERE id = ?"
  )
    .bind(ms, request)
    .run();
};

/**
 * `count` approvals of the same graph as `request`, each of an App of its
 * own, last found clean at `ms`: their IDs.
 */
const copiesOf = async (
  request: string,
  count: number,
  ms: number
): Promise<string[]> => {
  const row = await env.DB.prepare(
    "SELECT * FROM dependency_requests WHERE id = ?"
  )
    .bind(request)
    .first();
  if (row === null) {
    throw new Error(`No request ${request}`);
  }
  const columns = Object.keys(row);
  const builder = await person("builder");
  const apps: string[] = [];
  for (let at = 0; at < count; at += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one App after another
    const { id } = await createApp(env, builder, { name: `c-${unique()}` });
    apps.push(id);
  }
  const ids = apps.map(() => crypto.randomUUID());
  await env.DB.batch(
    ids.map((id, at) =>
      env.DB.prepare(
        `INSERT INTO dependency_requests (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`
      ).bind(
        ...columns.map((column) => {
          if (column === "id") {
            return id;
          }
          if (column === "subject_id") {
            return apps[at];
          }
          return column === "malware_checked_at" ? ms : row[column];
        })
      )
    )
  );
  return ids;
};

/** How many approvals in force are due a rescan `at`. */
const dueCount = async (at: Date): Promise<number> => {
  const row = await env.DB.prepare(
    "SELECT count(*) AS n FROM dependency_requests WHERE subject_type = 'app' AND status IN ('approved', 'retired') AND coalesce(malware_checked_at, decided_at, 0) < ?"
  )
    .bind(at.getTime() - rescanMs)
    .first<{ n: number }>();
  return row?.n ?? 0;
};

/**
 * What `by`'s build of App `app`'s graph `graphHash` comes to twice with
 * the builder set to `controls` under a version of its own, and how many
 * builds it asked for; the controls undone after.
 */
const buildsTwice = async (
  apps: readonly [Built, Built],
  version: string,
  controls: BuilderControls
): Promise<{ said: string[]; asks: number; kept: boolean }> => {
  await setBuilder({ version, ...controls });
  const said: string[] = [];
  const asks = await buildsDuring(async () => {
    for (const { builder, app, request } of apps) {
      // oxlint-disable-next-line no-await-in-loop -- one App after the other
      said.push(await builds(builder, app, request.graphHash));
    }
  });
  await setBuilder({ versionStatus: null, build: null, madeBy: null });
  const [{ request }] = apps;
  const key = await cacheKeyOf(
    "package-modules",
    [request.graphHash, "worker", whole(request.lock.entries)],
    `builder-${version}`
  );
  return { said, asks, kept: (await env.FILES.head(key)) !== null };
};

/** An App whose packages were approved (`approvedPackage`). */
type Built = Awaited<ReturnType<typeof approvedPackage>>;

/** The builder answering each build with `body`, a refusal of the whole build. */
const refusing = (body: unknown): BuilderControls => ({
  build: { status: 422, body },
});

describe("the package builder", () => {
  it("fetches and builds nothing as packages are asked for and approved: a package made for Node.js is approved, and refused only where an App's build imports it", async () => {
    const name = named("server-only");
    await publish({
      ...plain(name),
      files: {
        "index.js":
          'import { readFileSync } from "node:fs";\nexport const read = () => readFileSync("/etc/hosts");',
      },
    });
    const { builder, app } = await appOfBuilder();

    let approval: string | null = null;
    const asks = await buildsDuring(async () => {
      await decided(builder, await asked(builder, app, { [name]: "^1.0.0" }));
      approval = await approvedOf(builder, app);
    });

    expect({ asks, approved: approval !== null }).toStrictEqual({
      asks: 0,
      approved: true,
    });
  });

  it("builds a graph once for every App, and again once the builder is another version", async () => {
    const name = await published();
    const first = await approvedPackage(name);
    const second = await approvedPackage(name);

    const asks = [
      await buildsDuring(
        async () =>
          await builds(first.builder, first.app, first.request.graphHash)
      ),
      await buildsDuring(
        async () =>
          await builds(first.builder, first.app, first.request.graphHash)
      ),
      await buildsDuring(
        async () =>
          await builds(second.builder, second.app, second.request.graphHash)
      ),
    ];
    await setBuilder({ version: "another" });
    asks.push(
      await buildsDuring(
        async () =>
          await builds(first.builder, first.app, first.request.graphHash)
      )
    );

    expect({
      graphs: first.request.graphHash === second.request.graphHash,
      asks,
    }).toStrictEqual({ graphs: true, asks: [1, 0, 0, 1] });
  });

  it("keeps a build only where it is the builder's answer for good, by the version it named: never one it couldn't make now, made too slowly, or made as another version", async () => {
    const name = await published();
    const apps = [
      await approvedPackage(name),
      await approvedPackage(name),
    ] as const;
    const twice = async (version: string, controls: BuilderControls) =>
      await buildsTwice(apps, version, controls);

    expect({
      busy: await twice("busy", {
        build: { status: 503, body: { unavailable: true } },
      }),
      limited: await twice("limited", {
        build: { status: 429, body: { unavailable: true } },
      }),
      noVersion: await twice("no-version", { versionStatus: 503 }),
      slow: await twice(
        "slow",
        refusing({ refusal: tookTooLong, final: false })
      ),
      deployedBetween: await twice("deployed-between", {
        madeBy: "rolled-back",
      }),
      tooLarge: await twice(
        "too-large",
        refusing({ refusal: tooLargeToBuild })
      ),
      built: await twice("built", {}),
    }).toStrictEqual({
      busy: {
        said: ["dependency.unchecked", "dependency.unchecked"],
        asks: 2,
        kept: false,
      },
      limited: {
        said: ["dependency.unchecked", "dependency.unchecked"],
        asks: 2,
        kept: false,
      },
      noVersion: {
        said: ["dependency.unchecked", "dependency.unchecked"],
        asks: 0,
        kept: false,
      },
      slow: {
        said: ["package.refused", "package.refused"],
        asks: 2,
        kept: false,
      },
      deployedBetween: { said: ["ok", "ok"], asks: 2, kept: false },
      tooLarge: {
        said: ["package.refused", "package.refused"],
        asks: 1,
        kept: true,
      },
      built: { said: ["ok", "ok"], asks: 1, kept: true },
    });
  });

  it("keeps nothing of an answer it can't take whole, and asks again: past what it reads of one, not JSON, cut short, not a build, a refusal answered as a build, or leaving out an entry asked for", async () => {
    const name = await published();
    const apps = [
      await approvedPackage(name),
      await approvedPackage(name),
    ] as const;
    const twice = async (version: string, body: unknown) =>
      await buildsTwice(apps, version, { build: { status: 200, body } });
    const unchecked = {
      said: ["dependency.unchecked", "dependency.unchecked"],
      asks: 2,
      kept: false,
    };
    const leftOut = {
      ok: true,
      modules: {},
      chunks: {},
      refused: {},
      commonJs: [],
    };

    expect({
      pastBytes: await twice("past-bytes", "x".repeat(packageAnswerBytes + 1)),
      notJson: await twice("not-json", "{ not JSON"),
      cutShort: await twice("cut-short", JSON.stringify(leftOut).slice(0, 20)),
      notBuild: await twice("not-a-build", { ok: true }),
      refusal: await twice("refusal", { refusal: tooLargeToBuild }),
      leftOut: await twice("left-out", leftOut),
    }).toStrictEqual({
      pastBytes: unchecked,
      notJson: unchecked,
      cutShort: unchecked,
      notBuild: unchecked,
      refusal: unchecked,
      leftOut: unchecked,
    });
  });

  it("asks the builder once for two of the same build at once, though it keeps neither", async () => {
    const name = await published();
    const { builder, app, request } = await approvedPackage(name);
    // Made as another version than asked for, so nothing is kept: only
    // sharing the call explains one build.
    await setBuilder({ version: "shared", madeBy: "rolled-back", hold: true });

    const asks = await buildsDuring(async () => {
      const both = Promise.all([
        builds(builder, app, request.graphHash),
        builds(builder, app, request.graphHash),
      ]);
      // The first build held, and the second asked the builder's version
      // after it, on its way to the build under way.
      await builderAsked({ held: 1, asked: 2 });
      await setBuilder({ hold: false });
      await expect(both).resolves.toStrictEqual(["ok", "ok"]);
    });

    expect(asks).toBe(1);
  });
});

/** A lock of entry `a` alone: what an answer is read against. */
const lock = {
  lockfileVersion: 2,
  registry: npmRegistryOrigin,
  requested: {},
  direct: {},
  entries: ["a"],
  packages: {},
} satisfies GraspLock;
const entryRequest = {
  lock,
  target: "browser" as const,
  imports: { a: ["x"] },
};
/** The builder `answer` stands in for: each request answered by it, as a fetch would. */
const builderOf = (answer: () => Promise<Response>): BuilderEnv => ({
  PACKAGE_BUILDER: {
    ...env.PACKAGE_BUILDER,
    fetch: answer,
    connect: env.PACKAGE_BUILDER.connect.bind(env.PACKAGE_BUILDER),
  },
});
const built = new TextEncoder().encode(
  JSON.stringify({
    ok: true,
    modules: { a: "export const x = 1;" },
    chunks: {},
    refused: {},
    commonJs: [],
  })
);

/** Keeps nothing: an answer read with nowhere to keep it. */
const keepNothing = async (): Promise<void> => {
  await Promise.resolve();
};

/** What builder version `now` answered `body` with (200) was kept as, and what came of it. */
const keptOf = async (body: string) => {
  const said: string[] = [];
  // Kept by the call alone, whatever the shape it is handed.
  const keep = Object.assign(
    async () => {
      said.push("kept");
      await Promise.resolve();
    },
    {
      keep: async () => {
        said.push("kept");
        await Promise.resolve();
      },
      forget: async () => {
        said.push("forgotten");
        await Promise.resolve();
      },
    }
  );
  const builder = builderOf(
    async () =>
      await Promise.resolve(
        new Response(body, {
          status: 200,
          headers: { "x-builder-version": "now" },
        })
      )
  );
  const answered = await outcome(
    builtByBuilder(builder, entryRequest, "now", keep, oneAtATime())
  );
  return { answered, said };
};

describe("core's reading of the package builder's answers", () => {
  it("reads an App's answers one at a time, from their first byte to their check: a second answer's body is read only once the first's ended", async () => {
    const bodies: { read: boolean; end: () => void }[] = [];
    const firstRead = Promise.withResolvers<null>();
    const secondAnswered = Promise.withResolvers<null>();
    const builder = builderOf(async () => {
      const ended = Promise.withResolvers<null>();
      const body = {
        read: false,
        end: () => {
          ended.resolve(null);
        },
      };
      bodies.push(body);
      if (bodies.length === 2) {
        secondAnswered.resolve(null);
      }
      const stream = new ReadableStream<Uint8Array>(
        {
          pull: async (controller) => {
            if (body.read) {
              await ended.promise;
              controller.close();
              return;
            }
            body.read = true;
            if (bodies[0] === body) {
              firstRead.resolve(null);
            }
            controller.enqueue(built);
          },
        },
        { highWaterMark: 0 }
      );
      return await Promise.resolve(new Response(stream, { status: 200 }));
    });
    const inTurn = oneAtATime();

    const reading = [1, 2].map(
      async () =>
        await builtByBuilder(builder, entryRequest, "now", keepNothing, inTurn)
    );
    await Promise.all([firstRead.promise, secondAnswered.promise]);
    // A turn for whatever the second answer's reading does once answered.
    await scheduler.wait(0);
    const secondReadEarly = bodies[1]?.read === true;
    bodies[0]?.end();
    bodies[1]?.end();
    const answers = await Promise.all(reading);

    expect({
      secondReadEarly,
      answers: answers.map((answer) => "text" in answer),
    }).toStrictEqual({ secondReadEarly: false, answers: [true, true] });
  });

  it("keeps an answer only once it is read whole and found a build: one that isn't is never written, and none is deleted after", async () => {
    const text = new TextDecoder().decode(built);

    expect({
      refusal: await keptOf(JSON.stringify({ refusal: "No." })),
      leftOut: await keptOf(
        JSON.stringify({
          ok: true,
          modules: {},
          chunks: {},
          refused: {},
          commonJs: [],
        })
      ),
      cutShort: await keptOf(text.slice(0, 20)),
      whole: await keptOf(text),
    }).toStrictEqual({
      refusal: { answered: "dependency.unchecked", said: [] },
      leftOut: { answered: "dependency.unchecked", said: [] },
      cutShort: { answered: "dependency.unchecked", said: [] },
      whole: { answered: "ok", said: ["kept"] },
    });
  });
});

describe("rescanning approved packages", () => {
  it("revokes what is later reported as malware, audited, tells its builders, and builds none of it again", async () => {
    const name = await published();
    const { builder, app, request } = await approvedPackage(name);
    await reportToOsv(name, "1.0.0", "MAL-2026-40003");

    const events = await auditedDuring(async () => {
      await rescannedUntil(request.id, rescanDue());
    });

    expect({
      audited: events
        .filter(({ detail }) => detail.app === app)
        .map(({ action }) => action),
      told: await noticesOf(builder.userId, "package_revoked"),
      status: await approvedOf(builder, app),
      build: await outcome(
        buildPackages(
          env,
          actorOf(builder),
          { type: "app", id: app },
          request.graphHash,
          "worker",
          whole
        )
      ),
    }).toStrictEqual({
      audited: ["dependency.revoked", "dependency.malware_refused"],
      told: [{ name, advisory: "MAL-2026-40003" }],
      status: null,
      build: "dependency.revoked",
    });
  });

  it("tells its builders once of an advisory the approval didn't know, and leaves it approved", async () => {
    const name = await published();
    const { builder, app, request } = await approvedPackage(name);
    await advise(name, {
      id: 1_000_002,
      url: "https://github.com/advisories/GHSA-dddd-eeee-ffff",
      title: "Prototype pollution",
      severity: "moderate",
      vulnerable_versions: "<2.0.0",
    });

    await rescannedUntil(request.id, rescanDue());
    await rescannedUntil(request.id, new Date(Date.now() + 7 * 60 * 60 * 1000));

    expect({
      told: await noticesOf(builder.userId, "package_advisory"),
      approved: await approvedOf(builder, app),
    }).toStrictEqual({
      told: [{ name, advisory: "GHSA-dddd-eeee-ffff" }],
      approved: request.id,
    });
  });

  it("revokes a graph reported as malware for every App approved with it, at once", async () => {
    const name = await published();
    const one = await approvedPackage(name);
    const other = await approvedPackage(name);
    const at = rescanDue();
    // The other's approval just scanned: only one is due on this run.
    await env.DB.prepare(
      "UPDATE dependency_requests SET malware_checked_at = ? WHERE id = ?"
    )
      .bind(at.getTime(), other.request.id)
      .run();
    await reportToOsv(name, "1.0.0", "MAL-2026-40006");

    await rescannedUntil(one.request.id, at);

    expect({
      sameGraph: one.request.graphHash === other.request.graphHash,
      one: await approvedOf(one.builder, one.app),
      other: await approvedOf(other.builder, other.app),
      told: await noticesOf(other.builder.userId, "package_revoked"),
    }).toStrictEqual({
      sameGraph: true,
      one: null,
      other: null,
      told: [{ name, advisory: "MAL-2026-40006" }],
    });
  });

  it("stops on a removed App's packages: its approval is withdrawn, audited", async () => {
    const name = await published();
    const { builder, app, request } = await approvedPackage(name);
    await setArchived(env, builder, app, true);

    const events = await auditedDuring(async () => {
      await removeApp(env, builder, app);
    });
    const row = await env.DB.prepare(
      "SELECT status FROM dependency_requests WHERE id = ?"
    )
      .bind(request.id)
      .first<{ status: string }>();

    expect({
      status: row?.status,
      audited: events.some(({ action }) => action === "dependency.withdrawn"),
    }).toStrictEqual({ status: "revoked", audited: true });
  });

  it("passes over an approval whose scan keeps failing, scanning every other one due within the runs they take", async () => {
    const [failing, fine] = [await published(), await published()];
    const bad = await approvedPackage(failing);
    const good = await approvedPackage(fine);
    const at = new Date(Date.now() + 10 * rescanMs);
    // The failing one has gone longest without a scan: it would lead every run.
    await scannedAt(bad.request.id, 1);
    const copies = await copiesOf(good.request.id, 98, 2);
    await osvAnswers(failing, 503);
    try {
      const runs = Math.ceil((await dueCount(at)) / rescanBatch);
      for (let run = 0; run < runs; run += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one run after another
        await rescanPackages(env, at);
      }
    } finally {
      await osvAnswers(failing, null);
    }
    const unscanned = await env.DB.prepare(
      `SELECT count(*) AS n FROM dependency_requests WHERE id IN (${[good.request.id, ...copies].map(() => "?").join(", ")}) AND coalesce(malware_checked_at, 0) < ?`
    )
      .bind(good.request.id, ...copies, at.getTime())
      .first<{ n: number }>();
    const failed = await env.DB.prepare(
      "SELECT malware_checked_at AS scanned, malware_attempted_at AS tried FROM dependency_requests WHERE id = ?"
    )
      .bind(bad.request.id)
      .first<{ scanned: number; tried: number }>();

    expect({ unscanned: unscanned?.n, failed }).toStrictEqual({
      unscanned: 0,
      failed: { scanned: 1, tried: at.getTime() },
    });
  });

  it("ends a run when a whole batch of scans fails, as the sources are out of reach", async () => {
    const [failing, fine] = [await published(), await published()];
    const bad = await approvedPackage(failing);
    const good = await approvedPackage(fine);
    const at = new Date(Date.now() + 20 * rescanMs);
    // A batch's worth of the failing graph first, then the one that would scan.
    await scannedAt(bad.request.id, 1);
    await copiesOf(bad.request.id, 7, 1);
    await scannedAt(good.request.id, 2);
    await osvAnswers(failing, 503);
    try {
      await rescanPackages(env, at);
    } finally {
      await osvAnswers(failing, null);
    }
    const row = await env.DB.prepare(
      "SELECT malware_checked_at AS scanned FROM dependency_requests WHERE id = ?"
    )
      .bind(good.request.id)
      .first<{ scanned: number }>();

    expect(row?.scanned).toBe(2);
  });

  it("changes nothing when the sources can't be read", async () => {
    const name = await published();
    const { builder, app, request } = await approvedPackage(name);
    await reportToOsv(name, "1.0.0", "MAL-2026-40004");
    await osvAnswers(name, 503);

    await rescanPackages(env, rescanDue());
    const approved = await approvedOf(builder, app);
    await osvAnswers(name, null);

    expect(approved).toBe(request.id);
  });
});
