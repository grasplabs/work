import { kitPeerVersions } from "@grasp-os/compiler";
import type { AgentProposer } from "@grasp-os/shared/apps";
import { actorOf } from "@grasp-os/shared/audit";
import type {
  DependencyRequest,
  ResolvedDependencyRequest,
} from "@grasp-os/shared/dependencies";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { packageLimits, wholeEntry } from "@grasp-os/shared/packages";
import type { NpmAdvisories, PackageImports } from "@grasp-os/shared/packages";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { addMember, removeMember } from "../src/app-members.ts";
import { removeApp } from "../src/app-removal.ts";
import { setArchived } from "../src/app-status.ts";
import { createApp } from "../src/apps.ts";
import type { Acting } from "../src/auth/identity.ts";
import { buildPackages, checkPackages } from "../src/packages/build.ts";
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
import { SandboxUnavailableError } from "../src/sandboxed.ts";
import { personalChatsOf, says } from "./agent-chat.ts";
import {
  advise,
  daysAgo,
  failure,
  manifestEntry,
  named,
  noise,
  osvAnswers,
  plain,
  publish,
  reportToOsv,
  rescanDue,
  rescannedUntil,
} from "./npm.ts";
import type { Entries } from "./npm.ts";
import { sandboxStopping } from "./sandbox-stopping.ts";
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

/** Text that gzips to about `megabytes`: random base64, which gzip takes to three quarters. */
const gzipped = (megabytes: number): string =>
  noise(Math.ceil((megabytes * 1024 * 1024) / 0.75));

/** A package `name` that was published three days ago and more. */
const published = async (base = "dates"): Promise<string> => {
  const name = named(base);
  await publish(plain(name, "1.0.0"));
  return name;
};

/** Modules `m<from>.js` to `m<from + count - 1>.js`, each exporting its number. */
const numbered = (from: number, count: number): Record<string, string> =>
  Object.fromEntries(
    Array.from({ length: count }, (_, at) => [
      `m${from + at}.js`,
      `export const v${from + at} = ${from + at};`,
    ])
  );

/** An entry re-exporting modules `m<from>.js` to `m<from + count - 1>.js`. */
const reExporting = (from: number, count: number): string =>
  Array.from(
    { length: count },
    (_, at) => `export * from "./m${from + at}.js";`
  ).join("\n");

/** A package that keeps state, listing each copy of it that loads, as ag-grid's `ModuleRegistry` keeps its modules. */
const storePackage = (name: string) => ({
  name,
  version: "1.0.0",
  manifest: { type: "module", main: "index.js", license: "MIT" },
  files: {
    "index.js":
      'globalThis.storeCopies = [...(globalThis.storeCopies ?? []), "a copy of the store"];\nexport const registered = new Set();',
  },
});

/** What the package builder says of `name` where the App's packages are too large together. */
const tooLargeTogether = (name: string): string =>
  `${name} can't be added: the App's packages are too large together. Choose a smaller package, or one that does less.`;

/** How many times `text` is in a build's files, its entries' modules and chunks. */
const copiesIn = (
  built: { modules: Record<string, string>; chunks: Record<string, string> },
  text: string
): number =>
  [...Object.values(built.modules), ...Object.values(built.chunks)]
    .join("\n")
    .split(text).length - 1;

/** An App of a new builder's whose `name` is asked for and approved. */
const approvedPackage = async (name: string, entries?: string[]) => {
  const { builder, app } = await appOfBuilder();
  const request = await asked(builder, app, { [name]: "^1.0.0" }, entries);
  await decided(builder, request);
  return { builder, app, request };
};

/** A page's build of `entries`, taken whole, of the packages `asking` names (one at ^1.0.0, or each at its range), asked for and approved in a new App. */
const builtWhole = async (
  asking: string | Record<string, string>,
  entries: string[]
) => {
  const { builder, app } = await appOfBuilder();
  const request = await asked(
    builder,
    app,
    typeof asking === "string" ? { [asking]: "^1.0.0" } : asking,
    entries
  );
  await decided(builder, request);
  return await buildPackages(
    env,
    actorOf(builder),
    { type: "app", id: app },
    request.graphHash,
    "browser",
    whole
  );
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

  it("takes a decision only from a builder of the request's own app, never Grasp staff", async () => {
    const name = await published();
    const { builder, app } = await appOfBuilder();
    const request = await asked(builder, app, { [name]: "1" });
    const elsewhere = await appOfBuilder();

    expect({
      otherBuilder: await outcome(decided(elsewhere.builder, request)),
      user: await outcome(decided(await person("user"), request)),
      staff: await outcome(decided({ ...builder, staff: true }, request)),
      still: await pendingOf(builder, app),
    }).toStrictEqual({
      otherBuilder: "dependency.not_found",
      user: "dependency.not_found",
      staff: "dependency.forbidden",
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
      exports: modules[name]?.includes(JSON.stringify(name)),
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
      copies: files.join("\n").split('"shared "').length - 1,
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

  it("refuses an entry that imports a stylesheet, as a build loads only JavaScript and JSON, and builds the others", async () => {
    const name = named("styled");
    await publish({
      name,
      version: "1.0.0",
      manifest: {
        type: "module",
        license: "MIT",
        exports: {
          "./styled": "./styled.js",
          "./a": "./a.js",
          "./b": "./b.js",
        },
      },
      files: {
        "styles.css": ".grid { color: red; }",
        "styled.js": 'import "./styles.css";\nexport const styled = 1;',
        "shared.js": 'export const shared = (n) => "shared " + n;',
        "a.js":
          'import { shared } from "./shared.js";\nexport const a = () => shared("a");',
        "b.js":
          'import { shared } from "./shared.js";\nexport const b = () => shared("b");',
      },
    });
    const entries = [`${name}/styled`, `${name}/a`, `${name}/b`];
    const { builder, app, request } = await approvedPackage(name, entries);

    const { modules, refused } = await buildPackages(
      env,
      actorOf(builder),
      { type: "app", id: app },
      request.graphHash,
      "browser",
      whole
    );

    expect({ built: Object.keys(modules), refused }).toStrictEqual({
      built: [`${name}/a`, `${name}/b`],
      refused: {
        [`${name}/styled`]: [
          expect.stringContaining(
            "styles.css, which isn't JavaScript or JSON: a build loads nothing else of a package"
          ),
        ],
      },
    });
  });

  it("builds two entries of one package that share no module on their own, refuses two that share one and are too large together, saying the package is too large, and refuses an entry too large on its own alone, the others built", async () => {
    const half = packageLimits.buildModules / 2 + 50;
    const name = named("halves");
    await publish({
      name,
      version: "1.0.0",
      manifest: {
        type: "module",
        license: "MIT",
        exports: {
          "./a": "./a.js",
          "./b": "./b.js",
          "./sharedA": "./shared-a.js",
          "./sharedB": "./shared-b.js",
          "./small": "./small.js",
          "./tiny": "./tiny.js",
          "./huge": "./huge.js",
        },
      },
      files: {
        ...numbered(0, 2 * half + 100),
        "shared.js": "export const shared = 1;",
        "a.js": reExporting(0, half),
        "b.js": reExporting(half, half),
        "shared-a.js": `export { shared } from "./shared.js";\n${reExporting(0, half)}`,
        "shared-b.js": `export { shared } from "./shared.js";\n${reExporting(half, half)}`,
        "small.js": 'import { v0 } from "./m0.js";\nexport const small = v0;',
        "tiny.js": 'import { v0 } from "./m0.js";\nexport const tiny = v0;',
        "huge.js": reExporting(0, packageLimits.buildModules + 10),
      },
    });
    const apart = await builtWhole(name, [`${name}/a`, `${name}/b`]);
    const sharing = await builtWhole(name, [
      `${name}/sharedA`,
      `${name}/sharedB`,
    ]);
    const alone = await builtWhole(name, [
      `${name}/small`,
      `${name}/tiny`,
      `${name}/huge`,
    ]);
    const tooLarge = `${name} is too large to use in an App. Choose a smaller package, or one that does less.`;

    expect({
      apart: {
        built: Object.keys(apart.modules),
        refused: apart.refused,
      },
      sharing: {
        built: Object.keys(sharing.modules),
        chunks: Object.keys(sharing.chunks),
        refused: sharing.refused,
      },
      alone: {
        built: Object.keys(alone.modules),
        refused: alone.refused,
      },
    }).toStrictEqual({
      // One group by the first guess, too large; each builds alone and
      // shares nothing with the other: each keeps its own build.
      apart: {
        built: [`${name}/a`, `${name}/b`],
        refused: {},
      },
      sharing: {
        built: [],
        chunks: [],
        refused: {
          [`${name}/sharedA`]: [tooLarge],
          [`${name}/sharedB`]: [tooLarge],
        },
      },
      alone: {
        built: [`${name}/small`, `${name}/tiny`],
        refused: {
          [`${name}/huge`]: [
            expect.stringContaining(
              `${name}/huge, taken whole, reaches more than ${packageLimits.buildModules} modules`
            ),
          ],
        },
      },
    });
  });

  it("builds two large packages whose only link is a dependency named in a file their entries never reach, each on its own, and refuses two that really load it and are too large together, never returning either", async () => {
    const half = packageLimits.buildModules / 2 + 50;
    const [util, left, right, usesLeft, usesRight] = [
      named("util"),
      named("left"),
      named("right"),
      named("uses-left"),
      named("uses-right"),
    ];
    await publish(plain(util, "1.0.0"));
    for (const [name, uses] of [
      [left, false],
      [right, false],
      [usesLeft, true],
      [usesRight, true],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one package after another
      await publish({
        name,
        version: "1.0.0",
        manifest: {
          type: "module",
          main: "index.js",
          license: "MIT",
          dependencies: { [util]: "^1.0.0" },
        },
        files: {
          ...numbered(0, half),
          // Names the dependency, so the first guess joins them; nothing
          // the entry reaches imports it.
          "unused.js": `export * from ${JSON.stringify(util)};`,
          "index.js": `${uses ? `export * from ${JSON.stringify(util)};\n` : ""}${reExporting(0, half)}`,
        },
      });
    }
    const apart = await builtWhole({ [left]: "^1.0.0", [right]: "^1.0.0" }, [
      left,
      right,
    ]);
    const together = await builtWhole(
      { [usesLeft]: "^1.0.0", [usesRight]: "^1.0.0" },
      [usesLeft, usesRight]
    );

    expect({
      apart: {
        built: Object.keys(apart.modules),
        refused: apart.refused,
      },
      together: {
        modules: together.modules,
        chunks: together.chunks,
        refused: together.refused,
      },
    }).toStrictEqual({
      apart: { built: [left, right].toSorted(), refused: {} },
      together: {
        modules: {},
        chunks: {},
        refused: {
          [usesLeft]: [tooLargeTogether(usesLeft)],
          [usesRight]: [tooLargeTogether(usesRight)],
        },
      },
    });
  });

  it("gives a large graph one copy of a package two entries keep state in, or refuses cleanly, never two copies: a grid, its React wrapper and their store beside a package of two large entries", async () => {
    const half = packageLimits.buildModules / 2 + 50;
    const [store, grid, gridReact, big, joined] = [
      named("store"),
      named("grid"),
      named("grid-react"),
      named("big"),
      named("big-joined"),
    ];
    await publish(storePackage(store));
    for (const [name, code] of [
      [
        grid,
        `import { registered } from ${JSON.stringify(store)};\nexport const register = (name) => registered.add(name).size;`,
      ],
      [
        gridReact,
        `import { registered } from ${JSON.stringify(store)};\nexport const isRegistered = (name) => registered.has(name);`,
      ],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one package after another
      await publish({
        name,
        version: "1.0.0",
        manifest: {
          type: "module",
          main: "index.js",
          license: "MIT",
          dependencies: { [store]: "^1.0.0" },
        },
        files: { "index.js": code },
      });
    }
    // Two entries of 550 modules or more each that share a module: past
    // the limits together.
    for (const [name, uses] of [
      [big, false],
      [joined, true],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- as above
      await publish({
        name,
        version: "1.0.0",
        manifest: {
          type: "module",
          license: "MIT",
          exports: { "./a": "./a.js", "./b": "./b.js" },
          dependencies: { [store]: "^1.0.0" },
        },
        files: {
          ...numbered(0, 2 * half),
          "shared.js": "export const shared = 1;",
          "a.js": `export { shared } from "./shared.js";\n${uses ? `export { registered } from ${JSON.stringify(store)};\n` : ""}${reExporting(0, half)}`,
          "b.js": `export { shared } from "./shared.js";\n${reExporting(half, half)}`,
        },
      });
    }
    const apart = await builtWhole(
      { [grid]: "^1.0.0", [gridReact]: "^1.0.0", [big]: "^1.0.0" },
      [grid, gridReact, `${big}/a`, `${big}/b`]
    );
    const sharing = await builtWhole(
      { [grid]: "^1.0.0", [gridReact]: "^1.0.0", [joined]: "^1.0.0" },
      [grid, gridReact, `${joined}/a`, `${joined}/b`]
    );

    expect({
      apart: {
        built: Object.keys(apart.modules),
        copies: copiesIn(apart, "a copy of the store"),
        refused: apart.refused,
      },
      sharing: {
        built: Object.keys(sharing.modules),
        copies: copiesIn(sharing, "a copy of the store"),
        refused: sharing.refused,
      },
    }).toStrictEqual({
      apart: {
        built: [grid, gridReact].toSorted(),
        copies: 1,
        refused: {
          [`${big}/a`]: [
            `${big} is too large to use in an App. Choose a smaller package, or one that does less.`,
          ],
          [`${big}/b`]: [
            `${big} is too large to use in an App. Choose a smaller package, or one that does less.`,
          ],
        },
      },
      // The store joins them all: one group, past the limits, refused.
      sharing: {
        built: [],
        copies: 0,
        refused: Object.fromEntries(
          [grid, gridReact, `${joined}/a`, `${joined}/b`]
            .toSorted()
            .map((entry) => [
              entry,
              [tooLargeTogether(entry.startsWith(joined) ? joined : entry)],
            ])
        ),
      },
    });
  });

  it("leaves out of a group's links a package that holds no JavaScript and a dependency the code never imports, so two large packages beside them build apart", async () => {
    const half = packageLimits.buildModules / 2 + 50;
    const [types, unused, left, right] = [
      named("types"),
      named("unused"),
      named("left"),
      named("right"),
    ];
    await publish({
      name: types,
      version: "1.0.0",
      manifest: { types: "index.d.ts", license: "MIT" },
      files: { "index.d.ts": "export type Shared = string;" },
    });
    await publish(plain(unused, "1.0.0"));
    for (const name of [left, right]) {
      // oxlint-disable-next-line no-await-in-loop -- one package after another
      await publish({
        name,
        version: "1.0.0",
        manifest: {
          type: "module",
          main: "index.js",
          license: "MIT",
          dependencies: { [types]: "^1.0.0", [unused]: "^1.0.0" },
        },
        files: { ...numbered(0, half), "index.js": reExporting(0, half) },
      });
    }

    const { modules, refused } = await builtWhole(
      { [left]: "^1.0.0", [right]: "^1.0.0" },
      [left, right]
    );

    expect({ built: Object.keys(modules), refused }).toStrictEqual({
      built: [left, right].toSorted(),
      refused: {},
    });
  });

  it("builds one copy of a package whose code reaches it in a way the search for its name misses, joining the groups its builds share, the same files whatever order the entries come in", async () => {
    const [store, escaped, direct] = [
      named("store"),
      named("escaped"),
      named("direct"),
    ];
    await publish(storePackage(store));
    // Its specifier written with an escape: the same string to esbuild,
    // never the name as the search reads text.
    const spelt = `\\u${store.codePointAt(0)?.toString(16).padStart(4, "0")}${store.slice(1)}`;
    for (const [name, specifier] of [
      [escaped, `"${spelt}"`],
      [direct, JSON.stringify(store)],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one package after another
      await publish({
        name,
        version: "1.0.0",
        manifest: {
          type: "module",
          main: "index.js",
          license: "MIT",
          dependencies: { [store]: "^1.0.0" },
        },
        files: {
          "index.js": `import { registered } from ${specifier};\nexport const ${name.replaceAll("-", "_")} = () => registered.size;`,
        },
      });
    }

    const first = await builtWhole(
      { [escaped]: "^1.0.0", [direct]: "^1.0.0" },
      [escaped, direct]
    );
    const second = await builtWhole(
      { [direct]: "^1.0.0", [escaped]: "^1.0.0" },
      [direct, escaped]
    );

    expect({
      built: Object.keys(first.modules),
      copies: copiesIn(first, "a copy of the store"),
      chunks: Object.keys(first.chunks).length,
      refused: first.refused,
      again: { modules: second.modules, chunks: second.chunks },
    }).toStrictEqual({
      built: [direct, escaped].toSorted(),
      copies: 1,
      chunks: 1,
      refused: {},
      again: { modules: first.modules, chunks: first.chunks },
    });
  });

  it("refuses a tarball that isn't the one the lock's integrity names, as it is asked for", async () => {
    const name = named("swapped");
    await publish({
      ...plain(name, "1.0.0"),
      integrity: `sha512-${"C".repeat(86)}==`,
    });
    const { builder, app } = await appOfBuilder();

    await expect(
      outcome(asked(builder, app, { [name]: "^1.0.0" }))
    ).resolves.toBe("package.integrity_mismatch");
  });

  it("reaches nothing outside the lock's own packages: no undeclared package, built-in, URL, file outside its own or link", async () => {
    const name = named("escapes");
    const entries = [
      "undeclared",
      "builtin",
      "node",
      "addon",
      "remote",
      "climbs",
      "linked",
    ];
    await publish({
      name,
      version: "1.0.0",
      entries: [
        manifestEntry(name, {
          type: "module",
          exports: Object.fromEntries(
            entries.map((entry) => [`./${entry}`, `./${entry}.js`])
          ),
        }),
        {
          path: "package/undeclared.js",
          content: 'export * from "left-pad";',
        },
        { path: "package/builtin.js", content: 'export * from "node:fs";' },
        { path: "package/node.js", content: 'export * from "stream";' },
        {
          path: "package/addon.js",
          content: 'export * from "./build/addon.node";',
        },
        { path: "package/build/addon.node", content: "\u007FELF" },
        {
          path: "package/remote.js",
          content: 'export * from "https://example.com/x.js";',
        },
        { path: "package/climbs.js", content: 'export * from "../../x.js";' },
        { path: "package/linked.js", type: "2", linkname: "/etc/passwd" },
      ],
    });
    const { builder, app, request } = await approvedPackage(
      name,
      entries.map((entry) => `${name}/${entry}`)
    );

    const { modules, refused } = await buildPackages(
      env,
      actorOf(builder),
      { type: "app", id: app },
      request.graphHash,
      "worker",
      whole
    );
    const entry = (base: string) => `${name}/${base}`;

    expect({ built: Object.keys(modules), refused }).toStrictEqual({
      built: [],
      refused: {
        [entry("undeclared")]: [
          expect.stringContaining("left-pad, which it doesn't depend on"),
        ],
        [entry("builtin")]: [
          expect.stringContaining("needs Node.js's fs module"),
        ],
        [entry("node")]: [
          expect.stringMatching(
            /needs Node\.js's stream module.*look for a browser build/u
          ),
        ],
        [entry("addon")]: [
          expect.stringContaining("build/addon.node, a native add-on"),
        ],
        [entry("remote")]: [
          expect.stringContaining(
            "https://example.com/x.js, which is never fetched"
          ),
        ],
        [entry("climbs")]: [
          expect.stringContaining("../../x.js, which isn't a file of its own"),
        ],
        [entry("linked")]: [
          expect.stringContaining(
            `${entry("linked")}, which ${name}@1.0.0 doesn't export`
          ),
        ],
      },
    });
  });

  it("reaches no package of the graph that isn't one of the importing package's own dependencies", async () => {
    const sibling = await published("sibling");
    const name = named("reaches");
    await publish({
      name,
      version: "1.0.0",
      entries: [
        manifestEntry(name, { type: "module", main: "index.js" }),
        {
          path: "package/index.js",
          content: `export * from ${JSON.stringify(sibling)};`,
        },
      ],
    });
    // Both in the graph, as the App's own: neither depends on the other.
    const { builder, app } = await appOfBuilder();
    const request = await asked(
      builder,
      app,
      { [name]: "^1.0.0", [sibling]: "^1.0.0" },
      [name]
    );
    await decided(builder, request);

    const { modules, refused } = await buildPackages(
      env,
      actorOf(builder),
      { type: "app", id: app },
      request.graphHash,
      "worker",
      whole
    );

    expect({ built: Object.keys(modules), refused }).toStrictEqual({
      built: [],
      refused: {
        [name]: [
          expect.stringContaining(`${sibling}, which it doesn't depend on`),
        ],
      },
    });
  });

  it("reads a package's browser field for a page and for a server: the main it replaces, and the files and Node modules its code imports", async () => {
    const name = named("fields");
    await publish({
      name,
      version: "1.0.0",
      manifest: {
        type: "module",
        main: "node.js",
        license: "MIT",
        browser: {
          "./node.js": "./web.js",
          "./adapters/http.js": false,
          fs: false,
        },
      },
      files: {
        "node.js": 'import "http";\nexport const built = "for Node";',
        "web.js":
          'import * as http from "./adapters/http.js";\nimport fs from "fs";\nexport const built = "for the web";\nexport const left = [http, fs];',
        "adapters/http.js": 'export * from "http";',
      },
    });
    const { builder, app, request } = await approvedPackage(name);
    const built = async (target: "browser" | "worker") => {
      const { modules, refused } = await buildPackages(
        env,
        actorOf(builder),
        { type: "app", id: app },
        request.graphHash,
        target,
        whole
      );
      return {
        web: modules[name]?.includes("for the web"),
        node: modules[name]?.includes("for Node"),
        refused,
      };
    };

    expect({
      page: await built("browser"),
      server: await built("worker"),
    }).toStrictEqual({
      page: { web: true, node: false, refused: {} },
      server: { web: true, node: false, refused: {} },
    });
  });

  it("resolves a package's import of its own name through its own exports", async () => {
    const name = named("itself");
    await publish({
      name,
      version: "1.0.0",
      manifest: {
        type: "module",
        license: "MIT",
        exports: { ".": "./index.js", "./parts": "./parts.js" },
      },
      files: {
        "index.js": `export { part } from ${JSON.stringify(`${name}/parts`)};`,
        "parts.js": 'export const part = "a part of its own";',
      },
    });
    const { builder, app, request } = await approvedPackage(name);

    const { modules, refused } = await buildPackages(
      env,
      actorOf(builder),
      { type: "app", id: app },
      request.graphHash,
      "browser",
      whole
    );

    expect({
      built: modules[name]?.includes("a part of its own"),
      refused,
    }).toStrictEqual({ built: true, refused: {} });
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

  it("checks packages while other checks never end, as ones whose requests were cancelled: none holds a place another waits for or is turned away for", async () => {
    const holder = await published("holder");
    const { builder, app } = await appOfBuilder();
    const approved = await asked(builder, app, { [holder]: "^1.0.0" });
    // Connect that takes a tarball's download and doesn't answer it until
    // let go: the checks asking stop there, as cancelled ones would.
    const downloads: ((error: Error) => void)[] = [];
    const neverEnds = {
      ...env,
      CONNECT: new Proxy(env.CONNECT, {
        get: (target, property): unknown =>
          property === "npmTarball"
            ? async () => {
                const { promise, reject } = Promise.withResolvers<Uint8Array>();
                downloads.push(reject);
                return await promise;
              }
            : Reflect.get(target, property),
      }),
    };
    const check = async (on: typeof env) => {
      await checkPackages(on, { type: "app", id: app }, approved.lock, [
        holder,
      ]);
    };

    // Each observed from the start: once let go, it fails.
    const stopped = [1, 2, 3].map(async () => await outcome(check(neverEnds)));
    const after = await outcome(check(env));
    for (const reject of downloads) {
      reject(new Error("Let go by the test."));
    }
    const stoppedEnded = await Promise.all(stopped);

    expect({
      after,
      stoppedFailed: stoppedEnded.every((how) => how !== "ok"),
    }).toStrictEqual({ after: "ok", stoppedFailed: true });
  });

  it("refuses packages too large to store as they are asked for, naming the package asked for, with the limit and what to do for the agent: a tarball past one package's limit, tarballs past what one request downloads, an archive bomb, code past what one version stores, and more files than a build reads the list of", async () => {
    const [bringer, huge, large, larger, bomb, copies, listed] = [
      named("bringer"),
      named("huge"),
      named("large"),
      named("larger"),
      named("bomb"),
      named("copies"),
      named("listed"),
    ];
    await publish({
      ...plain(huge),
      files: { "index.js": "export {};", "data.txt": gzipped(16.5) },
    });
    // Each within one package's limit, together past one request's.
    await publish({
      ...plain(large),
      files: { "index.js": "export {};", "data.txt": gzipped(12.2) },
    });
    await publish({
      ...plain(larger),
      files: { "index.js": "export {};", "data.txt": gzipped(12.6) },
    });
    await publish(
      plain(bringer, "1.0.0", { dependencies: { [huge]: "^1.0.0" } })
    );
    await publish({
      name: bomb,
      version: "1.0.0",
      entries: [
        manifestEntry(bomb, { type: "module", main: "index.js" }),
        { path: "package/index.js", content: "export const answer = 42;" },
        // Zeros gzip shrinks a thousandfold, in a file no build reads.
        {
          path: "package/zeros.bin",
          zeros: packageLimits.unpackedBytes + 1024 * 1024,
        },
      ],
    });
    // One module of random text, four thousand times: gzip finds each
    // copy in the one before, deflating each on its own can't.
    const module = `export default ${JSON.stringify(noise(14_900))};`;
    await publish({
      ...plain(copies),
      files: Object.fromEntries(
        Array.from({ length: 4000 }, (_, at) => [`m${at}.js`, module])
      ),
    });
    // Names whose list is past what a build reads of one package, each
    // file empty.
    const names: Entries = [
      manifestEntry(listed, { type: "module", main: "index.js" }),
      { path: "package/index.js", content: "export {};" },
    ];
    for (
      let at = 0, left = packageLimits.indexBytes + 100_000;
      left > 0;
      at += 1
    ) {
      const length = Math.min(left, 8_000_000);
      names.push(
        {
          path: "package/PaxHeader",
          type: "x",
          pax: { path: `package/${String(at).padEnd(length - 3, "n")}.md` },
        },
        { path: "package/name.md", content: "" }
      );
      left -= length;
    }
    await publish({ name: listed, version: "1.0.0", entries: names });
    const { builder, app } = await appOfBuilder();
    /** Why asking for `dependencies` is refused, and whether its details say `fact`. */
    const refused = async (
      dependencies: Record<string, string>,
      fact: string
    ) => {
      const { code, details } = await failure(
        asked(builder, app, dependencies)
      );
      const { fact: said, ...rest } = details;
      return { code, ...rest, fact: String(said).includes(fact) };
    };

    expect({
      tarball: await refused(
        { [bringer]: "^1.0.0" },
        `The download of ${huge}@1.0.0 is more than 16 MB`
      ),
      together: await refused(
        { [large]: "^1.0.0", [larger]: "^1.0.0" },
        "Together the packages are more than 24 MB to download"
      ),
      unpacked: await refused({ [bomb]: "^1.0.0" }, "more than 256 MB"),
      stored: await refused({ [copies]: "^1.0.0" }, "more than 24 MB to store"),
      listed: await refused({ [listed]: "^1.0.0" }, "more than 4 MB"),
      said: await asked(builder, app, { [bomb]: "^1.0.0" }).then(
        () => "asked",
        (error: unknown) => (error instanceof Error ? error.message : "")
      ),
      pending: await pendingOf(builder, app),
    }).toStrictEqual({
      tarball: {
        code: "dependency.too_large",
        package: bringer,
        limit: "tarball",
        fact: true,
      },
      together: {
        code: "dependency.too_large",
        package: larger,
        limit: "tarballs",
        fact: true,
      },
      unpacked: {
        code: "dependency.too_large",
        package: bomb,
        limit: "unpackedBytes",
        fact: true,
      },
      stored: {
        code: "dependency.too_large",
        package: copies,
        limit: "storedBytes",
        fact: true,
      },
      listed: {
        code: "dependency.too_large",
        package: listed,
        limit: "indexBytes",
        fact: true,
      },
      said: `${bomb} is too large to use in an App. Choose a smaller package, or one that does less.`,
      pending: null,
    });
  });

  it("stores and builds a package whose declaration files alone would pass what a build reads of its file list", async () => {
    // Declaration files whose names together are past what a build reads
    // of one package's list of files, each empty, beside one module.
    const name = named("declared");
    const entries: Entries = [
      manifestEntry(name, { type: "module", main: "index.js" }),
      { path: "package/index.js", content: "export const answer = 42;" },
    ];
    for (
      let at = 0, left = packageLimits.indexBytes + 100_000;
      left > 0;
      at += 1
    ) {
      const length = Math.min(left, 3_000_000);
      entries.push(
        {
          path: "package/PaxHeader",
          type: "x",
          pax: { path: `package/${String(at).padEnd(length - 8, "d")}.d.ts` },
        },
        { path: "package/name.d.ts", content: "" }
      );
      left -= length;
    }
    await publish({ name, version: "1.0.0", entries });

    const { modules, refused } = await builtWhole(name, [name]);

    expect({
      built: Object.keys(modules),
      refused,
      answer: modules[name]?.includes("42"),
    }).toStrictEqual({ built: [name], refused: {}, answer: true });
  });

  it("refuses every entry once the package indexes a build reads pass what it holds, saying the packages are too large together, never that a build loads too much", async () => {
    // Three packages, each listing one file whose name makes its index
    // nearly 3 MB: within what a version stores, past what one build
    // reads of indexes together.
    const names = ["listing-a", "listing-b", "listing-c"].map((base) =>
      named(base)
    );
    for (const name of names) {
      // oxlint-disable-next-line no-await-in-loop -- one package at a time
      await publish({
        name,
        version: "1.0.0",
        entries: [
          manifestEntry(name, { type: "module", main: "index.js" }),
          {
            path: "package/index.js",
            content: `export const name = ${JSON.stringify(name)};`,
          },
          {
            path: "package/PaxHeader",
            type: "x",
            pax: { path: `package/${"n".repeat(2_900_000)}.md` },
          },
          { path: "package/name.md", content: "" },
        ],
      });
    }

    const built = await builtWhole(
      Object.fromEntries(names.map((name) => [name, "^1.0.0"])),
      names
    );
    expect({
      said: names.map((name) => built.refused[name]),
      built: Object.keys(built.modules),
    }).toStrictEqual({
      said: names.map((name) => [tooLargeTogether(name)]),
      built: [],
    });
  });

  it("builds a package large only for its source maps, TypeScript, docs and a code file past what a build loads, which it never holds, and refuses an entry that imports that file", async () => {
    const megabyte = 1024 * 1024;
    const name = named("mapped");
    await publish({
      name,
      version: "1.0.0",
      entries: [
        manifestEntry(name, {
          type: "module",
          exports: { ".": "./index.js", "./all": "./dist/everything.js" },
        }),
        { path: "package/index.js", content: "export const answer = 42;" },
        { path: "package/index.js.map", zeros: 30 * megabyte },
        { path: "package/src/index.ts", zeros: 8 * megabyte },
        { path: "package/README.md", zeros: 4 * megabyte },
        // Read past and never held: no build can load a file this large.
        { path: "package/dist/everything.js", zeros: 200 * megabyte },
      ],
    });
    const { builder, app, request } = await approvedPackage(name, [
      name,
      `${name}/all`,
    ]);

    const { modules, refused } = await buildPackages(
      env,
      actorOf(builder),
      { type: "app", id: app },
      request.graphHash,
      "worker",
      whole
    );

    expect({
      built: modules[name]?.includes("42"),
      refused: refused[`${name}/all`],
    }).toStrictEqual({
      built: true,
      refused: [
        expect.stringContaining(
          `more than ${packageLimits.buildModules} modules or 3 MB`
        ),
      ],
    });
  });

  it("builds a package whose package.json is larger than a module a build loads: it is read as metadata, never loaded", async () => {
    const name = named("described");
    await publish({
      name,
      version: "1.0.0",
      entries: [
        manifestEntry(name, {
          type: "module",
          main: "index.js",
          description: "x".repeat(packageLimits.buildBytes + 1024),
        }),
        { path: "package/index.js", content: "export const answer = 42;" },
      ],
    });
    const { builder, app, request } = await approvedPackage(name);

    const { modules } = await buildPackages(
      env,
      actorOf(builder),
      { type: "app", id: app },
      request.graphHash,
      "worker",
      whole
    );

    expect(modules[name]?.includes("42")).toBeTruthy();
  });

  it("reads a package's browser field only up to the file resolution finds: an entry for a later extension replaces nothing", async () => {
    const name = named("extensions");
    await publish({
      name,
      version: "1.0.0",
      manifest: {
        main: "index.js",
        license: "MIT",
        type: "module",
        browser: { "./foo.json": false },
      },
      files: {
        "index.js": 'export { from } from "./foo";',
        "foo.js": 'export const from = "from foo.js";',
        "foo.json": '{ "from": "from foo.json" }',
      },
    });
    const { builder, app, request } = await approvedPackage(name);

    const { modules } = await buildPackages(
      env,
      actorOf(builder),
      { type: "app", id: app },
      request.graphHash,
      "browser",
      whole
    );

    expect(modules[name]?.includes("from foo.js")).toBeTruthy();
  });

  it("builds a package whose browser field leads back to itself, replacing once", async () => {
    const name = named("circular");
    await publish({
      name,
      version: "1.0.0",
      manifest: {
        main: "index.js",
        license: "MIT",
        type: "module",
        browser: { "./index.js": name },
      },
      files: { "index.js": 'export const found = "found itself";' },
    });
    const { builder, app, request } = await approvedPackage(name);

    const { modules } = await buildPackages(
      env,
      actorOf(builder),
      { type: "app", id: app },
      request.graphHash,
      "browser",
      whole
    );

    expect(modules[name]?.includes("found itself")).toBeTruthy();
  });

  it("builds a package that branches on NODE_ENV for production, with no process left to read", async () => {
    const name = named("modes");
    await publish({
      ...plain(name, "1.0.0"),
      files: {
        "index.js":
          'export const mode = process.env.NODE_ENV === "production" ? "production" : "development";',
      },
    });
    const { builder, app, request } = await approvedPackage(name);

    const { modules } = await buildPackages(
      env,
      actorOf(builder),
      { type: "app", id: app },
      request.graphHash,
      "worker",
      whole
    );

    expect(modules[name]?.includes("process")).toBeFalsy();
  });

  it("refuses packages that stopped the builder themselves, and says the sandbox was unavailable when a crash cut it off, or that the packages couldn't be checked when it cut off their check", async () => {
    const name = await published();
    const { builder, app, request } = await approvedPackage(name);
    const build = async (stop: Parameters<typeof sandboxStopping>[0]) =>
      await buildPackages(
        { ...env, SANDBOX_HOST: sandboxStopping(stop).host },
        actorOf(builder),
        { type: "app", id: app },
        request.graphHash,
        "worker",
        whole
      );

    const checkCrashed = await outcome(
      resolveDependencies(
        { ...env, SANDBOX_HOST: sandboxStopping({ verdict: "crashed" }).host },
        builder,
        {
          app,
          purpose: "Double the quarter's total.",
          dependencies: [{ name: await published(), range: "^1.0.0" }],
        }
      )
    );

    expect({
      memory: await outcome(build({ verdict: "memory" })),
      crashed: await build({ verdict: "crashed" }).then(
        () => "built",
        (error: unknown) => error instanceof SandboxUnavailableError
      ),
      checkCrashed,
    }).toStrictEqual({
      memory: "dependency.too_large",
      crashed: true,
      checkCrashed: "dependency.unchecked",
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
