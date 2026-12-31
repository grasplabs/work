import { kitPeerVersions } from "@grasp-os/compiler";
import type { AgentProposer } from "@grasp-os/shared/apps";
import { npmRegistryOrigin } from "@grasp-os/shared/dependencies";
import type {
  DependencyRequest,
  ResolvedDependencyRequest,
} from "@grasp-os/shared/dependencies";
import { sha256Hex, sha256HexOfBytes } from "@grasp-os/shared/encoding";
import { chatIdSchema } from "@grasp-os/shared/ids";
import {
  graspLockHash,
  packageAssetAddress,
  packageBuildEntries,
  packageManifestBytes,
  packageManifestSchema,
  serverPackageBytes,
  tooManyEntriesSentence,
  wholeEntry,
} from "@grasp-os/shared/packages";
import type {
  GraspLock,
  NpmAdvisories,
  PackageImports,
} from "@grasp-os/shared/packages";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import {
  tookTooLong,
  tooLargeToBuild,
} from "../../../packages/builder/src/settings.ts";
import { createApp } from "../src/apps/apps.ts";
import { addMember, removeMember } from "../src/apps/members.ts";
import { removeApp } from "../src/apps/removal.ts";
import { setArchived } from "../src/apps/status.ts";
import { cacheKeyOf } from "../src/apps/versions/build-cache.ts";
import type { Acting } from "../src/auth/identity.ts";
import { dependencyRequests } from "../src/db/core/schema.ts";
import { boundParametersMax } from "../src/db/d1.ts";
import { appPackageModules } from "../src/packages/build.ts";
import {
  builderBackoffMs,
  builderRateLimitBackoffMs,
} from "../src/packages/builder-backoff.ts";
import { builtByBuilder } from "../src/packages/builder.ts";
import type {
  BuilderFilesEnv,
  PackageTarget,
} from "../src/packages/builder.ts";
import {
  copyPackageFile,
  PackageFileGoneError,
  packageFileKey,
} from "../src/packages/files.ts";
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
import { personalWorkspaceId } from "../src/platform/personal-workspace.ts";
import { personalChatsOf, says } from "./agent-chat.ts";
import { previewsNoBuildReaches } from "./app-preview-harness.ts";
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
import { tellingOf } from "./page-revocation.ts";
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
  dependencies: Record<string, string>
): Promise<ResolvedDependencyRequest> =>
  await resolveDependencies(env, by, {
    app,
    purpose: "Double the quarter's total.",
    dependencies: Object.entries(dependencies).map(([name, range]) => ({
      name,
      range,
    })),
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

/** App code for `target` importing each of `entries` whole, as `import * as` does. */
const importing = (
  target: PackageTarget,
  entries: readonly string[]
): Record<string, string> => ({
  [target === "worker" ? "server/uses.ts" : "src/lib/uses.ts"]: `${entries
    .map((entry, at) => `import * as p${at} from ${JSON.stringify(entry)};`)
    .join(
      "\n"
    )}\nexport const used = [${entries.map((_, at) => `p${at}`).join(", ")}];\n`,
});

/** The text of package file `sha256`, as core keeps it (packages/files.ts); empty where it isn't. */
const packageText = async (sha256: string): Promise<string> => {
  const kept = await env.FILES.get(packageFileKey(sha256));
  return kept === null ? "" : await kept.text();
};

/** What a build is handed of its packages (`text`), each file's code read from where core keeps it (`builtFor`). */
const readHanded = async (text: string) => {
  const { manifest } = z
    .object({ manifest: packageManifestSchema })
    .parse(JSON.parse(text));
  const entryFiles = new Set(
    Object.values(manifest.entries).map(({ file }) => file)
  );
  const texts = new Map<string, string>();
  for (const { address, sha256 } of manifest.files) {
    // oxlint-disable-next-line no-await-in-loop -- one file's text at a time
    texts.set(address, await packageText(sha256));
  }
  return {
    modules: Object.fromEntries(
      Object.entries(manifest.entries).map(([entry, { file }]) => [
        entry,
        texts.get(file) ?? "",
      ])
    ),
    chunks: Object.fromEntries(
      manifest.files
        .filter(({ address }) => !entryFiles.has(address))
        .map(({ address }) => [`${address}.js`, texts.get(address) ?? ""])
    ),
    refused: manifest.refused,
  };
};

/**
 * What App `app`'s build for `target` of code importing each of
 * `entries` whole is handed of its approved packages (packages/build.ts
 * `appPackageModules`), read: each entry's file's code (`modules`), the
 * code of every other file, by its name in the build (`chunks`), each
 * read from where core keeps it, and why each entry that didn't build
 * didn't; none for an App with no approval.
 */
const builtFor = async (
  app: string,
  target: PackageTarget,
  entries: readonly string[]
) => {
  const handed = await appPackageModules(
    env,
    app,
    target,
    importing(target, entries)
  );
  return handed === undefined
    ? undefined
    : await readHanded(await handed.text());
};

/**
 * What building App `app`'s `entries` for its server comes to: the
 * refusal's code, `ok`, or `none` where the App has no approval, so
 * nothing of npm is handed to its build.
 */
const builds = async (
  app: string,
  entries: readonly string[]
): Promise<string> => {
  let built: Awaited<ReturnType<typeof builtFor>>;
  const said = await outcome(
    (async () => {
      built = await builtFor(app, "worker", entries);
    })()
  );
  return said === "ok" && built === undefined ? "none" : said;
};

/** The manifest App `app`'s page build is handed, its code taking `names` of each entry. */
const pageManifest = async (app: string, names: Record<string, string[]>) => {
  const taken = Object.entries(names);
  const built = await appPackageModules(env, app, "browser", {
    "src/lib/uses.ts": `${taken
      .map(
        ([entry, each], at) =>
          `import { ${each.map((name) => `${name} as p${at}${name}`).join(", ")} } from ${JSON.stringify(entry)};`
      )
      .join("\n")}\nexport const used = [${taken
      .flatMap(([, each], at) => each.map((name) => `p${at}${name}`))
      .join(", ")}];\n`,
  });
  const text = (await built?.text()) ?? "{}";
  return z.object({ manifest: packageManifestSchema }).parse(JSON.parse(text))
    .manifest;
};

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
const approvedPackage = async (name: string) => {
  const { builder, app } = await appOfBuilder();
  const request = await asked(builder, app, { [name]: "^1.0.0" });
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
      const { lock } = await asked(builder, app, dependencies);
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
      asked(builder, app, { [styled]: "^1.0.0", [theme]: "^2.0.0" })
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

    const withNotes = await asked(builder, app, {
      [legacyWidget]: "^1.0.0",
      "react-dom": "^19.0.0",
      [engine]: "*",
      [binding]: "^1.0.0",
    });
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
      // An npm alias without a range (an empty one too), by a tag, of no
      // package's name, of the platform's scope, or naming it.
      { a: "npm:other" },
      { a: "npm:other@" },
      { a: "npm:@scope/other@" },
      { a: "npm:other@latest" },
      { a: "npm:Not_A_Name@1" },
      { a: "npm:@grasp-os/sdk@^1.0.0" },
      { "@grasp-os/sdk": "npm:other@1" },
      { a: "npm:other@npm:else@1" },
      { "@grasp-os/sdk": "^1.0.0" },
    ];
    const codes = await Promise.all(
      sources.map(async (dependencies) => {
        const { code } = await failure(asked(builder, app, dependencies));
        return code;
      })
    );

    expect(codes).toStrictEqual(
      Array.from({ length: sources.length }, () => "package.unsupported_source")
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

  it("resolves an npm alias to its target by its range, asked for or a dependency, scoped or not, linked under the name it is imported by, its target scanned and built as itself", async () => {
    const [layout, widths, colors] = [
      named("layout"),
      named("widths"),
      `@acme-${unique()}/tints`,
    ];
    await publish({
      ...plain(widths, "2.0.0"),
      files: { "index.js": "export const width = 2;" },
    });
    await publish({
      ...plain(colors, "1.0.0"),
      files: { "index.js": 'export const color = "red";' },
    });
    await publish({
      ...plain(layout, "1.0.0", {
        dependencies: { "widths-cjs": `npm:${widths}@^2.0.0` },
      }),
      files: {
        "index.js":
          'import { width } from "widths-cjs";\nexport const span = () => width;',
      },
    });
    await advise(widths, {
      id: 1_000_002,
      url: "https://github.com/advisories/GHSA-dddd-eeee-ffff",
      title: "Prototype pollution",
      severity: "moderate",
      vulnerable_versions: "<3.0.0",
    });
    const { builder, app } = await appOfBuilder();

    const request = await asked(builder, app, {
      [layout]: "^1.0.0",
      "colors-alias": `npm:${colors}@^1.0.0`,
    });
    await decided(builder, request);
    const built = await builtFor(app, "worker", [layout, "colors-alias"]);

    expect({
      direct: request.lock.direct,
      edges: request.lock.packages[`${layout}@1.0.0`]?.dependencies,
      packages: Object.keys(request.lock.packages).toSorted(),
      findings: request.findings.map(({ kind, package: ref }) => ({
        kind,
        ref,
      })),
      built: Object.keys(built?.modules ?? {}).toSorted(),
      refused: built?.refused,
    }).toStrictEqual({
      direct: { [layout]: "1.0.0", "colors-alias": `${colors}@1.0.0` },
      edges: { "widths-cjs": `${widths}@2.0.0` },
      packages: [
        `${colors}@1.0.0`,
        `${layout}@1.0.0`,
        `${widths}@2.0.0`,
      ].toSorted(),
      findings: [{ kind: "security", ref: { name: widths, version: "2.0.0" } }],
      built: [layout, "colors-alias"].toSorted(),
      refused: {},
    });
  });

  it("refuses known malware an npm alias leads to, by its target's own name", async () => {
    const [evil, wrapper] = [await published("evil"), named("wrapper")];
    await publish(
      plain(wrapper, "1.0.0", {
        dependencies: { "innocent-name": `npm:${evil}@^1.0.0` },
      })
    );
    await reportToOsv(evil, "1.0.0", "MAL-2026-40009");
    const { builder, app } = await appOfBuilder();

    const { code, details } = await failure(
      asked(builder, app, { [wrapper]: "^1.0.0" })
    );

    expect({ code, details }).toStrictEqual({
      code: "dependency.malware",
      details: { packages: [`${evil}@1.0.0 (MAL-2026-40009)`] },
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

  it("shows a request on the card of every chat that asked for it at the same moment", async () => {
    const name = await published();
    const { builder, app } = await appOfBuilder();
    const chatIds = Array.from({ length: 5 }, () =>
      chatIdSchema.parse(crypto.randomUUID())
    );
    const request = await asked(builder, app, { [name]: "1" });

    await Promise.all(
      chatIds.map(
        async (chatId) =>
          await asked(agentFor(builder, chatId), app, { [name]: "1" })
      )
    );
    const shown = await Promise.all(
      chatIds.map(
        async (chatId) =>
          await chatPackageRequests(env, {
            workspaceId: personalWorkspaceId(builder.userId),
            chatId,
          })
      )
    );

    expect(shown.map((cards) => cards.map(({ id }) => id))).toStrictEqual(
      chatIds.map(() => [request.id])
    );
  });

  it("approves nothing for a graph revoked for another App while it was checked for malware", async () => {
    const name = await published();
    const other = await approvedPackage(name);
    const { builder, app } = await appOfBuilder();
    const request = await asked(builder, app, { [name]: "1" });
    const connect = new Proxy(env.CONNECT, {
      get: (target, key): unknown =>
        key === "npmAdvisories"
          ? async (
              ...args: Parameters<typeof target.npmAdvisories>
            ): Promise<NpmAdvisories> => {
              await env.DB.prepare(
                "UPDATE dependency_requests SET status = 'revoked', ended_at = ? WHERE id = ?"
              )
                .bind(Date.now(), other.request.id)
                .run();
              const advisories: NpmAdvisories = await target.npmAdvisories(
                ...args
              );
              return advisories;
            }
          : Reflect.get(target, key),
    });
    const decide = async (from: Env) =>
      await outcome(
        decideDependency(from, builder, request.id, {
          approved: true,
          graphHash: request.graphHash,
        })
      );

    expect({
      sameGraph: request.graphHash === other.request.graphHash,
      during: await decide({ ...env, CONNECT: connect }),
      still: await pendingOf(builder, app),
      // Checked anew, after the revocation.
      after: await decide(env),
    }).toStrictEqual({
      sameGraph: true,
      during: "dependency.stale",
      still: request.id,
      after: "ok",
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
    const onlyA = await builtFor(app, "worker", [a, b]);

    expect({
      // The same graph as the first approval, asked for again: a new
      // request, never the replaced approval standing in for it.
      sameGraph: removal.graphHash === first.graphHash,
      waiting,
      current: await approvedOf(builder, app),
      onlyA: Object.keys(onlyA?.modules ?? {}),
    }).toStrictEqual({
      sameGraph: true,
      waiting: "pending",
      current: removal.id,
      // What the replaced approval had is built for no build.
      onlyA: [a],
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
      built: await builds(app, [a, b]),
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
      built: await builds(app, [a, b]),
    }).toStrictEqual({
      current: null,
      // Neither the approval before nor the one revoked.
      built: "none",
    });
  });
});

describe("building approved packages", () => {
  it("builds nothing nobody approved", async () => {
    const name = await published();
    const { builder, app } = await appOfBuilder();
    await asked(builder, app, { [name]: "1" });

    const asks = await buildsDuring(async () => {
      await expect(builds(app, [name])).resolves.toBe("none");
    });

    expect(asks).toBe(0);
  });

  it("builds each entry of an approved graph into one module, audited as installed", async () => {
    const name = await published();
    const { app } = await approvedPackage(name);

    let modules: Record<string, string> = {};
    const events = await auditedDuring(async () => {
      ({ modules } = (await builtFor(app, "worker", [name])) ?? { modules });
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
    const { app } = await approvedPackage(name);
    const build = async () =>
      (await builtFor(app, "browser", entries)) ?? {
        modules: {},
        chunks: {},
        refused: {},
      };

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

  it("builds any subpath of an approved package the App imports, 300 at once, with no approval of their own", async () => {
    const name = named("many");
    const count = 300;
    await publish({
      name,
      version: "1.0.0",
      manifest: {
        type: "module",
        license: "MIT",
        exports: { "./*": "./*.js" },
      },
      files: Object.fromEntries(
        Array.from({ length: count }, (_, at) => [
          `m${at}.js`,
          `export const m${at} = ${at};`,
        ])
      ),
    });
    const { builder, app } = await approvedPackage(name);
    const entries = Array.from({ length: count }, (_, at) => `${name}/m${at}`);

    const built = await builtFor(app, "browser", entries);

    expect({
      built: Object.keys(built?.modules ?? {}).length,
      refused: built?.refused,
      pending: await pendingOf(builder, app),
    }).toStrictEqual({ built: count, refused: {}, pending: null });
  });

  it("builds every entry of a lock approved with the entries it named then, its graph the one its hash covers with them", async () => {
    const name = named("named-then");
    await publish({
      name,
      version: "1.0.0",
      manifest: {
        type: "module",
        license: "MIT",
        exports: { ".": "./index.js", "./sub": "./sub.js" },
      },
      files: {
        "index.js": "export const main = 1;",
        "sub.js": "export const sub = 2;",
      },
    });
    const { app, request } = await approvedPackage(name);
    // As a lock was approved when it named what its App imported.
    const then = { ...request.lock, entries: [name] };
    const db = drizzle(env.DB);
    const row = await db
      .select({ snapshot: dependencyRequests.snapshot })
      .from(dependencyRequests)
      .where(eq(dependencyRequests.id, request.id))
      .get();
    const snapshot: unknown = JSON.parse(row?.snapshot ?? "{}");
    await db
      .update(dependencyRequests)
      .set({
        graphHash: await graspLockHash(then),
        snapshot: JSON.stringify({
          ...z.looseObject({}).parse(snapshot),
          lock: then,
        }),
      })
      .where(eq(dependencyRequests.id, request.id));

    const built = await builtFor(app, "worker", [name, `${name}/sub`]);

    expect({
      built: Object.keys(built?.modules ?? {}),
      refused: built?.refused,
    }).toStrictEqual({ built: [name, `${name}/sub`], refused: {} });
  });

  it("answers an edit taking another name of an entry built whole, or dropping an entry, from the graph's last build, asking the builder nothing; one taking a name it lacks, or of a barrel built down to its names, is built again", async () => {
    const [small, barrel] = [named("small"), named("barrel")];
    await publish({
      ...plain(small, "1.0.0"),
      files: { "index.js": "export const a = 1;\nexport const b = 2;" },
    });
    await publish({
      ...plain(barrel, "1.0.0"),
      files: {
        "index.js": Array.from(
          { length: 40 },
          (_, at) => `export { v${at} } from "./m${at}.js";`
        ).join("\n"),
        ...Object.fromEntries(
          Array.from({ length: 40 }, (_, at) => [
            `m${at}.js`,
            `export const v${at} = ${at};`,
          ])
        ),
      },
    });
    const { builder, app } = await appOfBuilder();
    await decided(
      builder,
      await asked(builder, app, { [small]: "^1.0.0", [barrel]: "^1.0.0" })
    );
    const handed = async (names: Record<string, string[]>) => {
      const { entries } = await pageManifest(app, names);
      return entries;
    };

    await handed({ [small]: ["a"] });
    let another: Awaited<ReturnType<typeof handed>> = {};
    let lacking: Awaited<ReturnType<typeof handed>> = {};
    const wholeAsks = await buildsDuring(async () => {
      another = await handed({ [small]: ["a", "b"] });
    });
    const lackingAsks = await buildsDuring(async () => {
      lacking = await handed({ [small]: ["a", "nope"] });
    });
    await handed({ [barrel]: ["v0"] });
    let barrelAgain: Awaited<ReturnType<typeof handed>> = {};
    const barrelAsks = await buildsDuring(async () => {
      barrelAgain = await handed({ [barrel]: ["v0", "v1"] });
    });
    // Both entries, then an edit dropping the barrel's: the build of both
    // covers it, its entry of the barrel left unloaded.
    await handed({ [small]: ["a"], [barrel]: ["v2"] });
    let dropped: Awaited<ReturnType<typeof handed>> = {};
    const droppedAsks = await buildsDuring(async () => {
      dropped = await handed({ [small]: ["b"] });
    });

    expect({
      wholeAsks,
      another: another[small] && { ...another[small], file: "" },
      lackingAsks,
      lacking: lacking[small]?.exports.includes("nope"),
      barrelAsks,
      barrel: barrelAgain[barrel] && { ...barrelAgain[barrel], file: "" },
      droppedAsks,
      dropped: Object.keys(dropped).toSorted(),
    }).toStrictEqual({
      wholeAsks: 0,
      another: { file: "", exports: ["a", "b"], commonJs: false, whole: true },
      lackingAsks: 1,
      lacking: false,
      barrelAsks: 1,
      barrel: {
        file: "",
        exports: ["v0", "v1"],
        commonJs: false,
        whole: false,
      },
      droppedAsks: 0,
      dropped: [barrel, small].toSorted(),
    });
  });

  it("builds again a name an ES module built whole gives through export * from a CommonJS one, which its exports lack, the entry then built down to its names", async () => {
    const dual = named("dual");
    await publish({
      ...plain(dual, "1.0.0"),
      files: {
        "index.js": 'export * from "./legacy.cjs";\nexport const esmFn = 1;',
        "legacy.cjs": "exports.cjsFn = 2;",
      },
    });
    const { app } = await approvedPackage(dual);

    const first = await pageManifest(app, { [dual]: ["esmFn"] });
    let second: Awaited<ReturnType<typeof pageManifest>> | undefined;
    const asks = await buildsDuring(async () => {
      second = await pageManifest(app, { [dual]: ["cjsFn", "esmFn"] });
    });

    expect({
      first: first.entries[dual]?.whole,
      asks,
      second: second?.entries[dual] && {
        exports: second.entries[dual].exports.toSorted(),
        whole: second.entries[dual].whole,
      },
      refused: second?.refused,
    }).toStrictEqual({
      first: true,
      asks: 1,
      second: { exports: ["cjsFn", "esmFn"], whole: false },
      refused: {},
    });
  });

  it("never answers an edit from a build that refused an entry, nor lets one take the place of the clean build before it", async () => {
    const name = named("typo");
    await publish({
      ...plain(name, "1.0.0"),
      files: { "index.js": "export const a = 1;\nexport const b = 2;" },
    });
    const { app } = await approvedPackage(name);

    await pageManifest(app, { [name]: ["a"] });
    const typo = await pageManifest(app, {
      [name]: ["a"],
      [`${name}/missing`]: ["a"],
    });
    let after: Awaited<ReturnType<typeof pageManifest>> | undefined;
    const asks = await buildsDuring(async () => {
      after = await pageManifest(app, { [name]: ["a", "b"] });
    });

    expect({
      typo: Object.keys(typo.refused),
      asks,
      after: after?.entries[name]?.exports,
    }).toStrictEqual({
      typo: [`${name}/missing`],
      asks: 0,
      after: ["a", "b"],
    });
  });

  it(`refuses more entries than one build takes (${packageBuildEntries}) for good, asking the builder nothing`, async () => {
    const name = named("too-many");
    await publish(plain(name, "1.0.0"));
    const { app } = await approvedPackage(name);
    const entries = Array.from(
      { length: packageBuildEntries + 1 },
      (_, at) => `${name}/m${at}`
    );

    let refused: unknown;
    const asks = await buildsDuring(async () => {
      refused = await failure(builtFor(app, "worker", entries));
    });

    expect({ asks, refused }).toStrictEqual({
      asks: 0,
      refused: {
        code: "package.refused",
        details: { refusals: [tooManyEntriesSentence], final: true },
      },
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
      for (const { app, request } of apps) {
        // oxlint-disable-next-line no-await-in-loop -- one build after another
        const { code, details } = await failure(
          builtFor(app, "worker", Object.keys(request.lock.direct))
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
    const { builder, app } = await approvedPackage(name);

    const { modules, chunks, refused } = (await builtFor(app, "browser", [
      `${name}/later`,
      `${name}/now`,
    ])) ?? { modules: {}, chunks: {}, refused: {} };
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
    const both = await asked(builder, app, {
      [name]: "^1.0.0",
      [peer]: "^1.0.0",
    });
    await decided(builder, both);
    const linked = (await builtFor(app, "browser", [
      `${name}/later`,
      `${name}/now`,
    ])) ?? { modules: {}, refused: {} };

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
 * builds it asked for; the controls undone after, and the clock a minute
 * on, so what either App held of the builder's "not now" is let go of.
 */
const buildsTwice = async (
  apps: readonly [Built, Built],
  version: string,
  controls: BuilderControls
): Promise<{ said: string[]; asks: number; kept: boolean }> => {
  if (!vi.isFakeTimers()) {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
  }
  await setBuilder({ version, ...controls });
  const said: string[] = [];
  const asks = await buildsDuring(async () => {
    for (const { app, request } of apps) {
      // oxlint-disable-next-line no-await-in-loop -- one App after the other
      said.push(await builds(app, Object.keys(request.lock.direct)));
    }
  });
  await setBuilder({ versionStatus: null, build: null, madeBy: null });
  vi.setSystemTime(Date.now() + builderBackoffMs);
  const [{ request }] = apps;
  const key = await cacheKeyOf(
    "package-modules",
    [request.graphHash, "worker", whole(Object.keys(request.lock.direct))],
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
          await builds(first.app, Object.keys(first.request.lock.direct))
      ),
      await buildsDuring(
        async () =>
          await builds(first.app, Object.keys(first.request.lock.direct))
      ),
      await buildsDuring(
        async () =>
          await builds(second.app, Object.keys(second.request.lock.direct))
      ),
    ];
    await setBuilder({ version: "another" });
    asks.push(
      await buildsDuring(
        async () =>
          await builds(first.app, Object.keys(first.request.lock.direct))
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
      slow: await twice(
        "slow",
        refusing({ refusal: tookTooLong, final: false })
      ),
      deployedBetween: await twice("deployed-between", {
        madeBy: "rolled-back",
      }),
      tooLarge: await twice(
        "too-large",
        refusing({ refusal: tooLargeToBuild, final: true })
      ),
      built: await twice("built", {}),
      // Last: its graph's builds answered as held for a minute after.
      noVersion: await twice("no-version", { versionStatus: 503 }),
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
      slow: {
        said: ["package.refused", "package.refused"],
        asks: 2,
        kept: false,
      },
      // Made by another version than asked under: nothing used or filed.
      deployedBetween: {
        said: ["dependency.unchecked", "dependency.unchecked"],
        asks: 2,
        kept: false,
      },
      tooLarge: {
        said: ["package.refused", "package.refused"],
        asks: 1,
        kept: true,
      },
      built: { said: ["ok", "ok"], asks: 1, kept: true },
      noVersion: {
        said: ["dependency.unchecked", "dependency.unchecked"],
        asks: 0,
        kept: false,
      },
    });
  });

  it("lets a refusal the builder doesn't say is final block nobody a minute on: the App that asked and another build the same graph once it builds it", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const name = await published();
    const [first, second] = [
      await approvedPackage(name),
      await approvedPackage(name),
    ];
    // A "no" with nothing saying it is final: never the packages' verdict.
    await setBuilder({
      version: `unsure-${unique()}`,
      ...refusing({ refusal: tooLargeToBuild }),
    });
    const said: string[] = [];
    const down = await buildsDuring(async () => {
      said.push(
        await builds(first.app, Object.keys(first.request.lock.direct)),
        await builds(first.app, Object.keys(first.request.lock.direct))
      );
    });
    vi.setSystemTime(Date.now() + builderBackoffMs);
    await setBuilder({ build: null });
    const back = await buildsDuring(async () => {
      said.push(
        await builds(first.app, Object.keys(first.request.lock.direct)),
        await builds(second.app, Object.keys(second.request.lock.direct))
      );
    });

    expect({ said, down, back }).toStrictEqual({
      said: ["package.refused", "package.refused", "ok", "ok"],
      down: 1,
      back: 1,
    });
  });

  it("asks the builder once for an App when its minute's hold ends: another build the App asks for meanwhile answered as held, the builder not asked again", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { app, request } = await approvedPackage(await published());
    const entries = Object.keys(request.lock.direct);
    await setBuilder({
      version: `back-${unique()}`,
      build: { status: 503, body: { unavailable: true } },
    });
    const down = await builds(app, entries);
    vi.setSystemTime(Date.now() + builderBackoffMs);
    await setBuilder({ build: null, hold: true });
    const first = builds(app, entries);
    await builderAsked({ held: 1 });
    // The App's page asks while its server's build is with the builder.
    const askedAgain = new AbortController();
    const asking = (async () => {
      try {
        await builderAsked({ held: 2, signal: askedAgain.signal });
        return "asked the builder again";
      } catch {
        return "not asked again";
      }
    })();
    const second = await Promise.race([
      outcome(builtFor(app, "browser", entries)),
      asking,
    ]);
    askedAgain.abort();
    await asking;
    await setBuilder({ hold: false });

    expect({ down, first: await first, second }).toStrictEqual({
      down: "dependency.unchecked",
      first: "ok",
      second: "dependency.unchecked",
    });
  });

  it("asks the builder again seconds after it refused an App for its organization's limit (429), and a minute after it was down (503)", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    // Packages of their own: a build one makes is never the other's.
    const limited = await approvedPackage(await published());
    const down = await approvedPackage(await published());
    const said: string[] = [];
    const build = async ({ app, request }: Built): Promise<void> => {
      said.push(await builds(app, Object.keys(request.lock.direct)));
    };
    await setBuilder({
      version: `limited-${unique()}`,
      build: { status: 429, body: { unavailable: true } },
    });
    const refused = await buildsDuring(async () => {
      await build(limited);
      await build(limited);
    });
    await setBuilder({ build: { status: 503, body: { unavailable: true } } });
    const outage = await buildsDuring(async () => {
      await build(down);
      await build(down);
    });
    vi.setSystemTime(Date.now() + builderRateLimitBackoffMs);
    await setBuilder({ build: null });
    const seconds = await buildsDuring(async () => {
      await build(limited);
      await build(down);
    });
    vi.setSystemTime(Date.now() + builderBackoffMs);
    const minute = await buildsDuring(async () => {
      await build(down);
    });

    expect({ said, refused, outage, seconds, minute }).toStrictEqual({
      said: [
        "dependency.unchecked",
        "dependency.unchecked",
        "dependency.unchecked",
        "dependency.unchecked",
        "ok",
        "dependency.unchecked",
        "ok",
      ],
      refused: 1,
      outage: 1,
      seconds: 1,
      minute: 1,
    });
  });

  it("asks the builder its version once for an App when its minute's hold ends: another build the App asks for meanwhile answered as held", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    const { APP_PREVIEWS: previews } = env;
    env.APP_PREVIEWS = previewsNoBuildReaches(previews);
    onTestFinished(() => {
      env.APP_PREVIEWS = previews;
      vi.useRealTimers();
    });
    const { app, request } = await approvedPackage(await published());
    const entries = Object.keys(request.lock.direct);
    await setBuilder({ versionStatus: 503 });
    const down = await builds(app, entries);
    vi.setSystemTime(Date.now() + builderBackoffMs);
    await setBuilder({ versionStatus: null, holdVersions: true });
    const first = builds(app, entries);
    await builderAsked({ heldVersions: 1 });
    const askedAgain = new AbortController();
    const asking = (async () => {
      try {
        await builderAsked({ heldVersions: 2, signal: askedAgain.signal });
        return "asked the builder again";
      } catch {
        return "not asked again";
      }
    })();
    const second = await Promise.race([
      outcome(builtFor(app, "browser", entries)),
      asking,
    ]);
    askedAgain.abort();
    await asking;
    await setBuilder({ holdVersions: false });

    expect({ down, first: await first, second }).toStrictEqual({
      down: "dependency.unchecked",
      first: "ok",
      second: "dependency.unchecked",
    });
  });

  it("asks the builder its version once a minute while it can't answer it: an App's builds between answered as held, the builder asked nothing", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    const { APP_PREVIEWS: previews } = env;
    // The approval's own preparation reaches nothing: every version asked
    // for below is a build's.
    env.APP_PREVIEWS = previewsNoBuildReaches(previews);
    onTestFinished(() => {
      env.APP_PREVIEWS = previews;
      vi.useRealTimers();
    });
    const { app, request } = await approvedPackage(await published());
    await setBuilder({ versionStatus: 503 });
    // The first, which asks.
    const said = [await builds(app, Object.keys(request.lock.direct))];
    const { versions: before } = await builderAsked();
    for (let at = 0; at < 2; at += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one reload after another
      said.push(await builds(app, Object.keys(request.lock.direct)));
    }
    const { versions: held } = await builderAsked();
    vi.setSystemTime(Date.now() + builderBackoffMs);
    await setBuilder({ versionStatus: null });
    said.push(await builds(app, Object.keys(request.lock.direct)));
    const { versions: after } = await builderAsked();

    expect({ said, held: held - before, after: after - held }).toStrictEqual({
      said: [
        "dependency.unchecked",
        "dependency.unchecked",
        "dependency.unchecked",
        "ok",
      ],
      held: 0,
      after: 1,
    });
  });

  it("keeps nothing of an answer it can't take whole, and asks again: a manifest past what it reads of one, not JSON, not a build, a refusal answered as a build, leaving out an entry asked for, a file cut short, bytes after the last, or a file other than its SHA-256", async () => {
    const name = await published();
    const apps = [
      await approvedPackage(name),
      await approvedPackage(name),
    ] as const;
    const twice = async (version: string, body: string) =>
      await buildsTwice(apps, version, { build: { status: 200, body } });
    const unchecked = {
      said: ["dependency.unchecked", "dependency.unchecked"],
      asks: 2,
      kept: false,
    };
    const code = "export const a = 1;\n";
    const sha256 = await sha256Hex(code);
    /** A manifest of one file, `code`, said to be `size` bytes with SHA-256 `named`, the entry's: its line. */
    const manifest = (size: number, stated = sha256): string =>
      `${JSON.stringify({
        files: [
          {
            address: sha256,
            sha256: stated,
            size,
            type: "js",
            imports: [],
            kit: [],
          },
        ],
        entries: {
          [name]: {
            file: sha256,
            exports: ["a"],
            commonJs: false,
            whole: false,
          },
        },
        refused: {},
      })}\n`;
    const leftOut = `${JSON.stringify({ files: [], entries: {}, refused: {} })}\n`;

    expect({
      pastBytes: await twice(
        "past-bytes",
        "x".repeat(packageManifestBytes + 1)
      ),
      notJson: await twice("not-json", "{ not JSON\n"),
      notBuild: await twice("not-a-build", '{"ok":true}\n'),
      refusal: await twice(
        "refusal",
        `${JSON.stringify({ refusal: tooLargeToBuild })}\n`
      ),
      leftOut: await twice("left-out", leftOut),
      cutShort: await twice(
        "cut-short",
        manifest(code.length) + code.slice(0, 5)
      ),
      bytesAfter: await twice(
        "bytes-after",
        `${manifest(code.length)}${code}more`
      ),
      otherBytes: await twice(
        "other-bytes",
        manifest(code.length, "0".repeat(64)) + code
      ),
      whole: await twice("whole", manifest(code.length) + code),
    }).toStrictEqual({
      pastBytes: unchecked,
      notJson: unchecked,
      notBuild: unchecked,
      refusal: unchecked,
      leftOut: unchecked,
      cutShort: unchecked,
      bytesAfter: unchecked,
      otherBytes: unchecked,
      whole: { said: ["ok", "ok"], asks: 1, kept: true },
    });
  });

  it("keeps nothing of a manifest that claims more than was asked: an entry nobody asked for, one built and refused at once, a kit module the server has none of, files past the server's total, or a refusal another builder version made", async () => {
    const name = await published();
    const apps = [
      await approvedPackage(name),
      await approvedPackage(name),
    ] as const;
    const twice = async (version: string, controls: BuilderControls) =>
      await buildsTwice(apps, version, controls);
    const unchecked = {
      said: ["dependency.unchecked", "dependency.unchecked"],
      asks: 2,
      kept: false,
    };
    /** An answer of `files` (their text), the first the entry's, with `entries` and `refused` beside it, and `kit` on its first file. */
    const answer = async ({
      files = ["export const a = 1;\n"],
      entries = {},
      refused = {},
      kit = [],
    }: {
      files?: string[];
      entries?: Record<string, unknown>;
      refused?: Record<string, string[]>;
      kit?: string[];
    }): Promise<BuilderControls> => {
      const listed = await Promise.all(
        files.map(async (code, at) => ({
          address: await sha256Hex(`${at}`),
          sha256: await sha256Hex(code),
          size: new TextEncoder().encode(code).byteLength,
          type: "js",
          imports: [],
          kit: at === 0 ? kit : [],
        }))
      );
      const [first] = listed;
      const line = JSON.stringify({
        files: listed,
        entries: {
          [name]: {
            file: first?.address,
            exports: ["a"],
            commonJs: false,
            whole: false,
          },
          ...entries,
        },
        refused,
      });
      return { build: { status: 200, body: `${line}\n${files.join("")}` } };
    };
    const half = "a".repeat(serverPackageBytes / 2 + 1);

    expect({
      notAsked: await twice(
        "not-asked",
        await answer({
          entries: {
            "not-asked": {
              file: await sha256Hex("0"),
              exports: [],
              commonJs: false,
              whole: false,
            },
          },
        })
      ),
      builtAndRefused: await twice(
        "built-and-refused",
        await answer({ refused: { [name]: ["Not this one."] } })
      ),
      kitOnServer: await twice(
        "kit-on-server",
        await answer({ kit: ["react.js"] })
      ),
      pastTotal: await twice(
        "past-total",
        await answer({ files: [`export const a = "${half}";\n`, half] })
      ),
      otherVersionsRefusal: await twice("other-versions-refusal", {
        ...refusing({ refusal: tooLargeToBuild, final: true }),
        madeBy: "older",
      }),
    }).toStrictEqual({
      notAsked: unchecked,
      builtAndRefused: unchecked,
      kitOnServer: unchecked,
      pastTotal: unchecked,
      otherVersionsRefusal: unchecked,
    });
  });

  it("never writes a kept answer again as it is read, so it ages with its files: a final refusal is answered as kept, the builder asked nothing", async () => {
    const name = await published();
    const [first, second] = [
      await approvedPackage(name),
      await approvedPackage(name),
    ];
    await setBuilder({
      version: "kept-refusal",
      ...refusing({ refusal: tooLargeToBuild, final: true }),
    });
    const key = await cacheKeyOf(
      "package-modules",
      [
        first.request.graphHash,
        "worker",
        whole(Object.keys(first.request.lock.direct)),
      ],
      "builder-kept-refusal"
    );
    const said = [
      await builds(first.app, Object.keys(first.request.lock.direct)),
    ];
    const kept = await env.FILES.head(key);
    const asks = await buildsDuring(async () => {
      said.push(
        await builds(second.app, Object.keys(second.request.lock.direct))
      );
    });
    const after = await env.FILES.head(key);

    expect({
      said,
      asks,
      rewritten: after?.uploaded.getTime() !== kept?.uploaded.getTime(),
    }).toStrictEqual({
      said: ["package.refused", "package.refused"],
      asks: 0,
      rewritten: false,
    });
  });

  it("keeps no manifest of an answer whose stream is cut midway, and the next ask builds it", async () => {
    const name = await published();
    const apps = [
      await approvedPackage(name),
      await approvedPackage(name),
    ] as const;

    // Past its manifest line, into its files: the builder gone midway.
    const cut = await buildsTwice(apps, "cut", { cutAt: 10 });
    // The next ask, of Apps that hold nothing of the cut (the Apps that
    // asked hold it a minute, as any answer for now).
    const next = await buildsTwice(
      [await approvedPackage(name), await approvedPackage(name)],
      "cut",
      { cutAt: null }
    );

    expect({ cut, next }).toStrictEqual({
      cut: {
        said: ["dependency.unchecked", "dependency.unchecked"],
        asks: 2,
        kept: false,
      },
      next: { said: ["ok", "ok"], asks: 1, kept: true },
    });
  });

  it("asks the builder once for two of the same build at once, though it keeps neither", async () => {
    const name = await published();
    const { app, request } = await approvedPackage(name);
    // Made as another version than asked for, so nothing is used or
    // kept: only sharing the call explains one build.
    await setBuilder({ version: "shared", madeBy: "rolled-back", hold: true });

    const asks = await buildsDuring(async () => {
      const both = Promise.all([
        builds(app, Object.keys(request.lock.direct)),
        builds(app, Object.keys(request.lock.direct)),
      ]);
      // The first build held, and the second asked the builder's version
      // after it, on its way to the build under way.
      await builderAsked({ held: 1, asked: 2 });
      await setBuilder({ hold: false });
      await expect(both).resolves.toStrictEqual([
        "dependency.unchecked",
        "dependency.unchecked",
      ]);
    });

    expect(asks).toBe(1);
  });
});

/** A lock of entry `a` alone: what an answer is read against. */
const lock = {
  lockfileVersion: 2,
  registry: npmRegistryOrigin,
  requested: {},
  direct: { a: "1.0.0" },
  packages: {},
} satisfies GraspLock;
const entryRequest = {
  lock,
  target: "browser" as const,
  imports: { a: ["x"] },
};

/** The builder `answer` stands in for, each request answered by it, and core's storage. */
const builderOf = (answer: () => Promise<Response>): BuilderFilesEnv => ({
  FILES: env.FILES,
  PACKAGE_BUILDER: {
    ...env.PACKAGE_BUILDER,
    fetch: answer,
    connect: env.PACKAGE_BUILDER.connect.bind(env.PACKAGE_BUILDER),
  },
});

describe("core's reading of the package builder's answers", () => {
  it("streams each file into storage as it comes, a piece at a time: a file is kept once all of it came, and none before", async () => {
    const pieces = ["export const x = ", '"', "b".repeat(64 * 1024), '";\n'];
    const code = pieces.join("");
    const sha256 = await sha256Hex(code);
    const head = `${JSON.stringify({
      files: [
        {
          address: sha256,
          sha256,
          size: code.length,
          type: "js",
          imports: [],
          kit: [],
        },
      ],
      entries: {
        a: { file: sha256, exports: ["x"], commonJs: false, whole: false },
      },
      refused: {},
    })}\n`;
    const sent = [head, ...pieces];
    const pulled: number[] = [];
    let at = 0;
    const builder = builderOf(
      async () =>
        await Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>(
              {
                pull: (controller) => {
                  const piece = sent[at];
                  at += 1;
                  pulled.push(at);
                  if (piece === undefined) {
                    controller.close();
                    return;
                  }
                  controller.enqueue(new TextEncoder().encode(piece));
                },
              },
              { highWaterMark: 0 }
            ),
            { headers: { "x-builder-version": "now" } }
          )
        )
    );
    const before = await env.FILES.head(packageFileKey(sha256));

    const answered = await builtByBuilder(builder, entryRequest, "now");
    const kept = await env.FILES.get(packageFileKey(sha256));

    expect({
      before: before === null,
      manifest: "line" in answered ? answered.manifest.entries : undefined,
      kept: await kept?.text(),
      // Every piece pulled, once, and the end.
      pulled: pulled.length,
    }).toStrictEqual({
      before: true,
      manifest: {
        a: { file: sha256, exports: ["x"], commonJs: false, whole: false },
      },
      kept: code,
      pulled: sent.length + 1,
    });
  });

  it("takes an answer whose stream hands pieces of no bytes, before its files, among them and before its end, as the answer they come to", async () => {
    const code = 'export const x = "empty pieces";\n';
    const sha256 = await sha256Hex(code);
    const head = `${JSON.stringify({
      files: [
        {
          address: sha256,
          sha256,
          size: code.length,
          type: "js",
          imports: [],
          kit: [],
        },
      ],
      entries: {
        a: { file: sha256, exports: ["x"], commonJs: false, whole: false },
      },
      refused: {},
    })}\n`;
    const sent = [head, "", code.slice(0, 10), "", code.slice(10), ""];
    let at = 0;
    const builder = builderOf(
      async () =>
        await Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>(
              {
                pull: (controller) => {
                  const piece = sent[at];
                  at += 1;
                  if (piece === undefined) {
                    controller.close();
                    return;
                  }
                  controller.enqueue(new TextEncoder().encode(piece));
                },
              },
              { highWaterMark: 0 }
            ),
            { headers: { "x-builder-version": "now" } }
          )
        )
    );

    const answered = await builtByBuilder(builder, entryRequest, "now");
    const kept = await env.FILES.get(packageFileKey(sha256));

    expect({
      manifest: "line" in answered ? answered.manifest.entries : answered,
      kept: await kept?.text(),
    }).toStrictEqual({
      manifest: {
        a: { file: sha256, exports: ["x"], commonJs: false, whole: false },
      },
      kept: code,
    });
  });

  it("takes a page's file that is no module only at the address of its SHA-256 and its type, so the same bytes as two types are two files: one at its SHA-256 alone is unchecked", async () => {
    const encoder = new TextEncoder();
    const code = 'import "./style.css";\nexport const x = 1;\n';
    const css = ".a{color:red}";
    const [codeSha, cssSha] = await Promise.all([
      sha256Hex(code),
      sha256Hex(css),
    ]);
    /** The builder's answer of the entry and its stylesheet, at `address`. */
    const answerAt = (address: string) =>
      builderOf(
        async () =>
          await Promise.resolve(
            new Response(
              `${JSON.stringify({
                files: [
                  {
                    address: codeSha,
                    sha256: codeSha,
                    size: encoder.encode(code).byteLength,
                    type: "js",
                    imports: [address],
                    kit: [],
                  },
                  {
                    address,
                    sha256: cssSha,
                    size: encoder.encode(css).byteLength,
                    type: "css",
                    imports: [],
                    kit: [],
                  },
                ],
                entries: {
                  a: {
                    file: codeSha,
                    exports: ["x"],
                    commonJs: false,
                    whole: false,
                  },
                },
                refused: {},
              })}\n${code}${css}`,
              { headers: { "x-builder-version": "now" } }
            )
          )
      );
    const atItsAddress = await builtByBuilder(
      answerAt(await packageAssetAddress(cssSha, "css")),
      entryRequest,
      "now"
    );

    expect({
      atItsAddress:
        "line" in atItsAddress
          ? atItsAddress.manifest.files.map(({ type }) => type)
          : atItsAddress,
      atItsSha256: await outcome(
        builtByBuilder(answerAt(cssSha), entryRequest, "now")
      ),
    }).toStrictEqual({
      atItsAddress: ["js", "css"],
      atItsSha256: "dependency.unchecked",
    });
  });

  it("uses an answer only where the builder version it names is the one asked under: another is unchecked, its files never read", async () => {
    let cancelled = false;
    const builder = builderOf(
      async () =>
        await Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              cancel: () => {
                cancelled = true;
              },
            }),
            { headers: { "x-builder-version": "rolled-back" } }
          )
        )
    );

    expect({
      answered: await outcome(builtByBuilder(builder, entryRequest, "now")),
      cancelled,
    }).toStrictEqual({ answered: "dependency.unchecked", cancelled: true });
  });
});

describe("the package builder's files as core keeps them", () => {
  it("deletes one recorded as its SHA-256 whose bytes stream as others as it is copied, and says it is gone, so the builder puts it again", async () => {
    const encoder = new TextEncoder();
    const bytes = encoder.encode("export const kept = 1;\n");
    const other = encoder.encode("export const kept = 2;\n");
    const sha256 = await sha256HexOfBytes(bytes);
    const key = packageFileKey(sha256);
    await env.FILES.put(key, bytes, { sha256 });
    // Storage hands other bytes than those it recorded.
    const files: Pick<R2Bucket, "get" | "put" | "delete"> = {
      get: async (at: string) => {
        const kept = await env.FILES.get(at);
        if (kept === null) {
          return null;
        }
        await kept.body.cancel();
        const body = new Blob([other]).stream();
        return new Proxy(kept, {
          get: (target, property): unknown =>
            property === "body" ? body : Reflect.get(target, property, target),
        });
      },
      put: async (at, value, options) =>
        await env.FILES.put(at, value, options),
      delete: async (keys) => {
        await env.FILES.delete(keys);
      },
    };
    /** How the copy ended: copied, or the file gone. */
    const copy = async (): Promise<unknown> => {
      try {
        await copyPackageFile(
          { FILES: files },
          { sha256, size: bytes.byteLength },
          "copies/kept.js"
        );
        return "copied";
      } catch (error) {
        return error instanceof PackageFileGoneError ? "gone" : error;
      }
    };
    const copied = await copy();

    expect({
      copied,
      kept: await env.FILES.head(key),
      copy: await env.FILES.head("copies/kept.js"),
    }).toStrictEqual({ copied: "gone", kept: null, copy: null });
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
      build: await builds(app, [name]),
    }).toStrictEqual({
      audited: ["dependency.revoked", "dependency.malware_refused"],
      told: [{ name, advisory: "MAL-2026-40003" }],
      status: null,
      build: "none",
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

  it("revokes a graph reported as malware also for an App approved with it as it is revoked for the others", async () => {
    const name = await published();
    const { builder, app, request } = await approvedPackage(name);
    await reportToOsv(name, "1.0.0", "MAL-2026-40011");
    // Another App's approval lands just before each batch, so also between
    // the one that revokes the graph and the read of whom it is approved for.
    const late: string[] = [];
    const db = new Proxy(env.DB, {
      get: (target, key): unknown => {
        if (key === "batch") {
          return async (statements: D1PreparedStatement[]) => {
            if ((await approvedOf(builder, app)) !== null) {
              late.push(...(await copiesOf(request.id, 1, Date.now())));
            }
            return await target.batch(statements);
          };
        }
        const member: unknown = Reflect.get(target, key);
        return typeof member === "function" ? member.bind(target) : member;
      },
    });
    const at = rescanDue();

    for (let run = 0; run < 20; run += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one run after another
      await rescanPackages({ ...env, DB: db }, at);
      // oxlint-disable-next-line no-await-in-loop -- as above
      if ((await approvedOf(builder, app)) === null) {
        break;
      }
    }
    const left = await env.DB.prepare(
      "SELECT count(*) AS n FROM dependency_requests WHERE graph_hash = ? AND status IN ('approved', 'retired')"
    )
      .bind(request.graphHash)
      .first<{ n: number }>();

    expect({ landed: late.length > 0, inForce: left?.n }).toStrictEqual({
      landed: true,
      inForce: 0,
    });
  });

  it("revokes a graph more Apps share than D1 binds to one statement, and tells every one of them", async () => {
    const name = await published();
    const first = await approvedPackage(name);
    // As many more Apps as one statement binds, each approved with the
    // same graph: its row copied for each.
    const columns = await env.DB.prepare(
      "SELECT name FROM pragma_table_info('dependency_requests')"
    ).all<{ name: string }>();
    const names = columns.results.map((column) => column.name);
    const placed: Readonly<Record<string, string>> = {
      id: "?1",
      subject_id: "?2",
    };
    const copied = names.map((column) => placed[column] ?? column);
    const others: string[] = [];
    for (let at = 0; at < boundParametersMax; at += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one App after another
      const { id } = await createApp(env, first.builder, {
        name: `p-${unique()}`,
      });
      others.push(id);
    }
    await env.DB.batch(
      others.map((app) =>
        env.DB.prepare(
          `INSERT INTO dependency_requests (${names.join(", ")}) SELECT ${copied.join(", ")} FROM dependency_requests WHERE id = ?3`
        ).bind(crypto.randomUUID(), app, first.request.id)
      )
    );
    await reportToOsv(name, "1.0.0", "MAL-2026-40007");
    const { namespace, told } = tellingOf(env.APPS);
    const at = rescanDue();

    for (let run = 0; run < 20; run += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one run after another
      await rescanPackages({ ...env, APPS: namespace }, at);
      // oxlint-disable-next-line no-await-in-loop -- as above
      if ((await approvedOf(first.builder, first.app)) === null) {
        break;
      }
    }
    const left = await env.DB.prepare(
      "SELECT count(*) AS n FROM dependency_requests WHERE graph_hash = ? AND status IN ('approved', 'retired')"
    )
      .bind(first.request.graphHash)
      .first<{ n: number }>();

    expect({
      inForce: left?.n,
      untold: [first.app, ...others].filter((app) => !told.has(app)),
    }).toStrictEqual({ inForce: 0, untold: [] });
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
