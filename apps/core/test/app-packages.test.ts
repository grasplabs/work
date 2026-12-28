import { createHash } from "node:crypto";

import { compilerVersion, kitModuleName } from "@grasp-os/compiler";
import { clientInternals, GraspClient } from "@grasp-os/runtime/host";
import type { ClientTransport } from "@grasp-os/runtime/host";
import { dependencyErrors } from "@grasp-os/shared/dependencies";
import { appIdSchema } from "@grasp-os/shared/ids";
import { checkTypesBytes, packageErrors } from "@grasp-os/shared/packages";
import type { AppVersionPush } from "@grasp-os/shared/pages";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { appKind, latestVersion } from "../src/apps/apps.ts";
import { draftOf, saveDraft } from "../src/apps/drafts/drafted.ts";
import { PreviewResults } from "../src/apps/drafts/preview-results.ts";
import { callAppFunction } from "../src/apps/functions/functions.ts";
import { buildCachePrefix } from "../src/apps/versions/build-cache.ts";
import { inspectAppCode, buildPages } from "../src/apps/versions/builds.ts";
import { filesManifest } from "../src/apps/versions/inspection.ts";
import { appVersions } from "../src/db/core/schema.ts";
import {
  newPackageWork,
  packageTypesKept,
  preparePackageTypes,
} from "../src/packages/build.ts";
import { builderBackoffMs } from "../src/packages/builder-backoff.ts";
import { packageFileKey, packageFilesPrefix } from "../src/packages/files.ts";
import { decideDependency } from "../src/packages/requests.ts";
import { cleanScanMaxAgeMs, rescanPackages } from "../src/packages/rescan.ts";
import { resolveDependencies } from "../src/packages/resolve.ts";
import { appPreview, inJurisdiction } from "../src/platform/durable-objects.ts";
import { publish as publishDraft } from "../src/versions/publish.ts";
import { withFiles } from "./app-definitions.ts";
import {
  appFiles,
  approved,
  callErrorOf,
  chart,
  checkedAs,
  common,
  copiesIn,
  dates,
  definitelyTyped,
  heavyTypes,
  maths,
  memoryPastWithTypes,
  mathsOf,
  packageFilesSwept,
  packageModuleOf,
  packagesLoaded,
  pageOnlyFiles,
  pagesSaved,
  previewCalled,
  previewChecked,
  previewed,
  saidOf,
  scannedAgo,
  sharingPackages,
  showing,
  typeErrorsOf,
  typeMistakes,
  typed,
  whileSourcesDown,
  withPage,
  withTypes,
} from "./app-packages-harness.ts";
import { previewsNoBuildReaches } from "./app-preview-harness.ts";
import { commitDefined } from "./apps.ts";
import { countingRequests } from "./database-requests.ts";
import { agentWriting } from "./draft-writers.ts";
import { mockIdp } from "./idp.ts";
import { makeLive } from "./live-version.ts";
import {
  named,
  plain as plainOf,
  publish,
  reportToOsv,
  rescanDue,
  rescannedUntil,
} from "./npm.ts";
import {
  builderAsked,
  setBuilder,
  withBuilderHeld,
} from "./package-builder.ts";
import type { BuilderControls } from "./package-builder.ts";
import { eventually, pageTransport, reading } from "./page-client.ts";
import {
  appModulesOf,
  enteredFrame,
  frameCall,
  frameWatch,
  fromFrame,
  loadFrame,
  markedBuild,
  pastModuleChecks,
} from "./page-frames.ts";
import type { AppFrame } from "./page-frames.ts";
import { tellingOf } from "./page-revocation.ts";
import { appWith, calledAs, failure, seal, sweptAway } from "./sealed-apps.ts";
import { auditedDuring, outcome, refusalCode, signedInApi } from "./sign-in.ts";
import { startedChat } from "./started-chats.ts";

// An App's approved npm packages (app-packages-harness.ts tells what
// holds): imported, type-checked, scanned and revoked. How a build takes
// of them only what the App's code imports: app-packages-bundling.test.ts.

/**
 * Every R2 key under `prefix` that `kept` keeps, a listing after
 * another: one listing holds at most 1,000, and a file's tests before
 * may keep more.
 */
const keysUnder = async (
  prefix: string,
  kept: (key: string) => boolean = () => true
): Promise<string[]> => {
  const keys: string[] = [];
  let cursor: string | undefined;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- each listing goes on from the last
    const listed = await env.FILES.list({ prefix, cursor });
    keys.push(...listed.objects.map(({ key }) => key).filter(kept));
    if (!listed.truncated) {
      return keys;
    }
    ({ cursor } = listed);
  }
};

const idp = mockIdp();

/** A call's result as a frame's runtime gets it, over its socket or pushed. */
const frameResultSchema = z.object({
  result: z.object({
    ok: z.boolean(),
    value: z.unknown().optional(),
    error: z
      .object({
        code: z.string(),
        // Why an outcome was withheld, of one that was.
        details: z.object({ refusal: z.string() }).partial().optional(),
      })
      .optional(),
  }),
});

/**
 * What `answer` (`frameResultSchema`) says: the value, or the refusal's
 * code, with why an outcome was withheld after it.
 */
const saidBy = (answer: unknown): unknown => {
  const { result } = frameResultSchema.parse(answer);
  const refusal = result.error?.details?.refusal;
  return result.ok
    ? result.value
    : [result.error?.code, ...(refusal === undefined ? [] : [refusal])].join(
        ": "
      );
};

/** A call of `name` of the App's, as its page client writes it. */
const callOf = (name: string, kind: "query" | "action", key?: string): string =>
  JSON.stringify({
    reference: { name, kind },
    args: { n: 21 },
    ...(key === undefined ? {} : { idempotencyKey: key }),
  });

/** What a frame's call answers, as its runtime gets it: the value, or the refusal's code, answered or thrown. */
const frameAnswer = async (
  frame: AppFrame,
  call: { name: string; kind: "query" | "action"; key?: string }
): Promise<unknown> => {
  try {
    return saidBy(
      await frameCall(frame, callOf(call.name, call.kind, call.key))
    );
  } catch (error) {
    return refusalCode(error);
  }
};

/** What a request for `address`, of a frame's own with `cookie`, is answered: its status and words. */
const served = async (
  address: string,
  cookie: string
): Promise<{ status: number; text: string }> => {
  const response = await fromFrame(address, cookie);
  return { status: response.status, text: await response.text() };
};

/** Deletes `keys` from R2, at most the 1,000 one delete takes at a time. */
const deleteKeys = async (keys: readonly string[]): Promise<void> => {
  for (let at = 0; at < keys.length; at += 1000) {
    // oxlint-disable-next-line no-await-in-loop -- one batch after another
    await env.FILES.delete(keys.slice(at, at + 1000));
  }
};

/** Forgets every package bundle in the build cache: the next build bundles its graph. */
const forgetCachedBundles = async (): Promise<void> => {
  await deleteKeys(
    await keysUnder(buildCachePrefix, (key) =>
      key.includes("/package-modules/")
    )
  );
};

/** What R2 key `key` holds of a graph's kept package types: their small entry (their head), or their object (the blob it names). */
const keptTypesAs = (key: string): "entry" | "object" | undefined => {
  if (key.startsWith(packageFilesPrefix) && key.endsWith(".types")) {
    return "object";
  }
  return key.startsWith(buildCachePrefix) && key.includes("/package-types/")
    ? "entry"
    : undefined;
};

/** The R2 keys of every graph's kept package types' objects. */
const keptTypeObjects = async (): Promise<string[]> =>
  await keysUnder(packageFilesPrefix, (key) => keptTypesAs(key) === "object");

/** Forgets every graph's kept package types. */
const forgetKeptTypes = async (): Promise<void> => {
  await deleteKeys(
    await keysUnder(buildCachePrefix, (key) => keptTypesAs(key) !== undefined)
  );
};

/** The compiler released anew: nothing kept under its version is found. */
const released = async (): Promise<void> => {
  await deleteKeys(await keysUnder(`${buildCachePrefix}${compilerVersion}/`));
};

/** The warning that what a file uses from `name` isn't type-checked, as the App's packages' types are too large together. */
const together = (name: string): string =>
  `The App's packages' types are too large to check together, so what this file uses from ${name} isn't type-checked.`;

/** An App test calling the App's server code, which doubles through its package. */
const doublingSuite = `import { appTest } from "@grasp-os/sdk/app/testing";
import { api } from "@server/_generated/api";
import { expect } from "vitest";
import schema from "../server/schema.ts";

export default appTest(schema, {
  "doubles through its package": async (t) => {
    const owner = t.withIdentity({ name: "Ada" });
    expect(await owner.query(api.points.doubled, { n: 21 })).toBe(42);
  },
});
`;

describe("an App's approved packages", () => {
  it("are imported in its pages and server code, a page's from the build's own modules on the kit's React, a server's running in its isolate", async () => {
    const [page, server] = [await chart(), await maths()];
    const files = appFiles(page, server);
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [page, server]);

    const pages = await buildPages(env, files.files, fixture.app);
    await seal(fixture);
    await makeLive(env, fixture.owner, fixture.app, 1);
    const doubled = await calledAs(
      fixture.owner,
      fixture.app,
      { name: "points.doubled", kind: "query" },
      { n: 21 }
    );
    const module = await packageModuleOf(pages, fixture.app, files.files, page);

    expect({
      built: pages.ok,
      // On the kit's React module, by name: never a copy of React.
      onKitReact: module?.includes(kitModuleName("react")),
      doubled,
    }).toMatchObject({
      built: true,
      onKitReact: true,
      doubled: { ok: true, value: 42 },
    });
  });

  it("are built again by the package builder after a release of the compiler only where the builder is another version", async () => {
    const [page, server] = [await chart(), await maths()];
    const files = appFiles(page, server);
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [page, server]);
    /** How many builds the builder was asked for building the App's pages, and whether they built. */
    const built = async () => {
      const { builds: before } = await builderAsked();
      const pages = await buildPages(env, files.files, fixture.app);
      const { builds: after } = await builderAsked();
      return { ok: pages.ok, asks: after - before };
    };
    const first = await built();
    await released();
    const afterRelease = await built();
    await released();
    await setBuilder({ version: "another" });
    const afterBuilder = await built();

    // Two builds each time it builds: the pages' and the server code's.
    expect({ first, afterRelease, afterBuilder }).toStrictEqual({
      first: { ok: true, asks: 2 },
      afterRelease: { ok: true, asks: 0 },
      afterBuilder: { ok: true, asks: 2 },
    });
  });

  it("leave the type check of the App's own code as it is: the same mistakes give the same errors with packages and without", async () => {
    // Neither package ships types: each entry is typed loosely, which
    // checks nothing less of the App's own code.
    const [page, server] = [await chart(), await maths()];
    const withPackages = withFiles(appFiles(page, server), typeMistakes);
    const packaged = await appWith(withPackages, "Charts");
    await approved(packaged, [page, server]);
    const withoutPackages = withFiles(withPackages, {
      "src/routes/index.tsx":
        'import { createFileRoute } from "@tanstack/react-router";\n\nexport const Route = createFileRoute("/")({ component: () => <p>Points</p> });\n',
      "server/points.ts":
        'import { v } from "@grasp-os/sdk/app";\nimport { query } from "@server/_generated/server";\n\nexport const doubled = query({\n  args: { n: v.number() },\n  returns: v.number(),\n  handler: async (_ctx, args) => args.n * 2,\n});\n',
    });
    const plain = await appWith(withoutPackages, "Charts");
    const errors = {
      pages: [
        "src/components/m-assign.tsx:1:14 TS2322",
        "src/components/m-prop.tsx:3:36 TS2322",
        "src/components/m-query.tsx:5:62 TS2322",
      ],
      server: ["server/mistakes.ts:4:76 TS2322"],
    };

    expect({
      withPackages: await typeErrorsOf(packaged, withPackages.files),
      withoutPackages: await typeErrorsOf(plain, withoutPackages.files),
    }).toStrictEqual({ withPackages: errors, withoutPackages: errors });
  });

  it("type-check the App's code against their own types, or DefinitelyTyped's: a wrong use is an error, a right one none, and one with neither is typed loosely with a warning", async () => {
    const [own, published, untyped] = [
      await typed(),
      await definitelyTyped(),
      await maths(),
    ];
    const files = withPage(
      showing(`import { double } from ${JSON.stringify(own)};
import { triple } from ${JSON.stringify(published)};
import { double as twice } from ${JSON.stringify(untyped)};

const right = [double(1), triple(2), twice("3")];
const wrong = [double("1"), triple("2")];
const shown = [...right, ...wrong].length;`)
    );
    const fixture = await appWith(files, "Charts");
    await withTypes(fixture, [own, published, untyped]);

    expect(
      checkedAs(await buildPages(env, files.files, fixture.app))
    ).toStrictEqual([
      "src/routes/index.tsx:7:23 TS2345",
      "src/routes/index.tsx:7:36 TS2345",
      `src/routes/index.tsx:4:33 package-types ${untyped} has no types among the App's approved packages, so what this file uses from it isn't type-checked.`,
    ]);
  });

  it("check a build against the types of the graph it bundled, never another approved while it compiles", async () => {
    const name = named("retyped");
    /** Version `number` of the package, whose `double` takes `takes`. */
    const version = async (number: string, takes: string) =>
      await publish({
        name,
        version: number,
        manifest: {
          type: "module",
          main: "index.js",
          types: "index.d.ts",
          license: "MIT",
        },
        files: {
          "index.js": "export const double = (n) => n;",
          "index.d.ts": `export declare const double: (n: ${takes}) => ${takes};\n`,
        },
      });
    await version("1.0.0", "number");
    const files = withPage(
      showing(`import { double } from ${JSON.stringify(name)};

const shown = double("2");`)
    );
    const fixture = await appWith(files, "Charts");
    await withTypes(fixture, [name]);
    // Its graph bundled anew, not read from the build cache, and held
    // there while another is approved, whose types would pass the page.
    await forgetCachedBundles();
    const built = await withBuilderHeld(async ({ reached, release }) => {
      const building = buildPages(env, files.files, fixture.app);
      const said = outcome(building);
      await reached();
      await version("1.1.0", "string");
      await approved(fixture, [name]);
      await release();
      return (await said) === "ok" ? checkedAs(await building) : await said;
    });

    // Its own graph's types, which the page fails, or its own graph
    // refused: never the other's, which would pass it.
    expect([
      ["src/routes/index.tsx:4:22 TS2345"],
      "dependency.approval_required",
    ]).toContainEqual(built);
  });

  it("bring the draft's check to its packages' types once their approval is told to the App's object, with no edit: a wrong call written right after the approval is refused once they are ready", async () => {
    const name = await typed();
    const fixture = await appWith(
      withPage(showing("const shown = 1;")),
      "Charts"
    );
    const request = await approved(fixture, [name]);
    // Written right after the approval, before its types may be ready.
    const { id: chatId } = await startedChat(fixture.owner, "Charts");
    const { revision } = await draftOf(env, fixture.app);
    const written = await saveDraft(
      env,
      fixture.app,
      revision,
      {
        changes: {
          "src/routes/index.tsx":
            showing(`import { double } from ${JSON.stringify(name)};

const shown = double("2");`),
        },
      },
      await agentWriting(fixture.owner, chatId)
    );

    // What the approval tells the App's object, awaited here.
    await appPreview(env, fixture.app).packagesApproved(request.graphHash);
    // The verdict the object keeps of its draft, read without asking for one.
    const kept = await runInDurableObject(
      appPreview(env, fixture.app),
      (_object, state) =>
        state.storage.sql
          .exec<{
            revision: number;
            outcome: string;
            builds: string;
          }>("SELECT revision, outcome, builds FROM gate_results")
          .toArray()
    );

    expect(
      kept.map(({ revision: at, outcome: verdict, builds }) => ({
        at,
        verdict,
        typeError: builds.includes('"rule":"TS2345"'),
      }))
    ).toStrictEqual([
      { at: written.revision, verdict: "refused", typeError: true },
    ]);
  });

  it("keeps typesLater on a server-only draft whose kept package types blob is gone, and catches server type errors once types return despite the cached loose seal", async () => {
    const name = await typed();
    const fixture = await appWith(
      withFiles(withPage(showing("const shown = 1;")), {
        "server/points.ts":
          'import { v } from "@grasp-os/sdk/app";\nimport { query } from "@server/_generated/server";\n\nexport const doubled = query({\n  args: { n: v.number() },\n  returns: v.number(),\n  handler: async (_ctx, args) => args.n * 2,\n});\n',
      }),
      "Charts"
    );
    const request = await withTypes(fixture, [name]);
    // Their object gone from storage while their head stays kept.
    await env.FILES.delete(await keptTypeObjects());
    const { id: chatId } = await startedChat(fixture.owner, "Charts");
    const { revision } = await draftOf(env, fixture.app);
    const { APP_PREVIEWS: previews } = env;
    env.APP_PREVIEWS = previewsNoBuildReaches(previews);
    let written: Awaited<ReturnType<typeof saveDraft>>;
    try {
      written = await saveDraft(
        env,
        fixture.app,
        revision,
        {
          changes: {
            "server/points.ts": `import { v } from "@grasp-os/sdk/app";
import { query } from "@server/_generated/server";
import { double } from ${JSON.stringify(name)};

export const doubled = query({
  args: { n: v.number() },
  returns: v.number(),
  handler: async (_ctx, args) => await Promise.resolve(double(String(args.n))),
});
`,
          },
        },
        await agentWriting(fixture.owner, chatId)
      );
    } finally {
      env.APP_PREVIEWS = previews;
    }

    // First check runs with the types blob missing: seals loosely (caching
    // the preview seal), passes loosely, and must mark `typesLater` on the
    // server build even though no page imports the package.
    const loose = await appPreview(env, fixture.app).checked(written.revision);
    const keptLoose = await runInDurableObject(
      appPreview(env, fixture.app),
      (_object, state) =>
        state.storage.sql
          .exec<{
            builds: string;
          }>(
            "SELECT builds FROM gate_results WHERE revision = ?",
            written.revision
          )
          .toArray()
    );

    // Once package types are rebuilt and the approval notifies the preview,
    // the same revision must be checked against the types rather than
    // reusing the cached loose seal.
    await appPreview(env, fixture.app).packagesApproved(request.graphHash);
    const typedCheck = await appPreview(env, fixture.app).checked(
      written.revision,
      true
    );

    expect({
      loose: loose.outcome,
      looseTypesLater: keptLoose.some(({ builds }) =>
        builds.includes('"typesLater":true')
      ),
      typedOutcome: typedCheck.outcome,
      typedError:
        typedCheck.outcome === "refused" &&
        (typedCheck.builds.server.diagnostics ?? []).some(
          ({ rule }) => rule === "TS2345"
        ),
    }).toStrictEqual({
      loose: "passed",
      looseTypesLater: true,
      typedOutcome: "refused",
      typedError: true,
    });
  });

  it("make a graph's types once for every check asking at once, and ask no more after an answer that refuses them, can't be had now, can't be read or names another builder", async () => {
    const name = await typed();
    const fixture = await appWith(
      withPage(showing("const shown = 1;")),
      "Charts"
    );
    const request = await withTypes(fixture, [name]);
    /** Two makings of the types at once under builder version `version` set to `controls`: types asked for, how each ended, and whether they are kept. */
    const madeWith = async (version: string, controls: BuilderControls) => {
      await setBuilder({ version, ...controls });
      const { types: before } = await builderAsked();
      // As the App's object makes them: two asks at once share one call.
      const work = newPackageWork();
      const made = await Promise.allSettled(
        [1, 2].map(
          async () =>
            await preparePackageTypes(env, work, fixture.app, request.graphHash)
        )
      );
      const { types: after } = await builderAsked();
      await setBuilder({ typesAnswer: null, madeBy: null });
      return {
        asked: after - before,
        made: made.map(({ status }) => status),
        kept: await packageTypesKept(env, fixture.app, request.graphHash),
      };
    };
    const failed = { asked: 1, made: ["rejected", "rejected"], kept: false };

    expect({
      refused: await madeWith("refused", {
        typesAnswer: { status: 422, body: { refusal: "Not these types." } },
      }),
      busy: await madeWith("busy", {
        typesAnswer: { status: 503, body: { unavailable: true } },
      }),
      unreadable: await madeWith("unreadable", {
        typesAnswer: { status: 200, body: "not a types object" },
      }),
      otherBuilder: await madeWith("other-builder", { madeBy: "rolled-back" }),
      made: await madeWith("made", {}),
    }).toStrictEqual({
      refused: failed,
      busy: failed,
      unreadable: failed,
      otherBuilder: failed,
      made: { asked: 1, made: ["fulfilled", "fulfilled"], kept: true },
    });
  });

  it("keep no types head the builder answers beyond what was asked: a file out of its package or of another, an entry or a package the lock doesn't approve or the kit types, links the lock doesn't give, or more than one check holds", async () => {
    const name = await typed();
    const fixture = await appWith(
      withPage(showing("const shown = 1;")),
      "Charts"
    );
    const request = await withTypes(fixture, [name]);
    const key = `${name}@1.0.0`;
    const declaration = "export declare const double: (n: number) => number;\n";
    /** A head of `files` (by name and text) over `list`, and its object after it, as the builder answers. */
    const answer = (
      list: Record<string, unknown>,
      files: [string, string][] = [[`${key}/index.d.ts`, declaration]]
    ): string => {
      const object = files.map(([, text]) => text).join("");
      return `${JSON.stringify({
        size: new TextEncoder().encode(object).byteLength,
        sha256: createHash("sha256").update(object).digest("hex"),
        list: {
          packages: [name],
          direct: { [name]: "1.0.0" },
          edges: { [key]: {} },
          loose: [],
          files: files.map(([file, text]) => [
            file,
            new TextEncoder().encode(text).byteLength,
          ]),
          ...list,
        },
      })}\n${object}`;
    };
    /** Whether the head `body` is kept, made under builder version `version`. */
    const keptOf = async (version: string, body: string): Promise<boolean> => {
      await setBuilder({ version, typesAnswer: { status: 200, body } });
      await Promise.allSettled([
        preparePackageTypes(
          env,
          newPackageWork(),
          fixture.app,
          request.graphHash
        ),
      ]);
      const kept = await packageTypesKept(env, fixture.app, request.graphHash);
      await setBuilder({ typesAnswer: null });
      return kept;
    };

    expect({
      asked: await keptOf("asked", answer({})),
      outOfIt: await keptOf(
        "out-of-it",
        answer({}, [[`${key}/../../index.d.ts`, declaration]])
      ),
      notADeclaration: await keptOf(
        "not-a-declaration",
        answer({}, [[`${key}/index.js`, "export const double = 1;"]])
      ),
      another: await keptOf(
        "another",
        answer({}, [["elsewhere@1.0.0/index.d.ts", declaration]])
      ),
      looseUnapproved: await keptOf(
        "loose-unapproved",
        answer({ packages: [name, "elsewhere"], loose: ["elsewhere"] })
      ),
      kitTyped: await keptOf(
        "kit-typed",
        answer({ direct: { [name]: "1.0.0", react: "19.0.0" } })
      ),
      otherLinks: await keptOf(
        "other-links",
        answer({ edges: { [key]: { [name]: "1.0.0" } } })
      ),
      pastOneCheck: await keptOf(
        "past-one-check",
        answer({}, [
          [`${key}/index.d.ts`, `${declaration}${" ".repeat(checkTypesBytes)}`],
        ])
      ),
    }).toStrictEqual({
      asked: true,
      outOfIt: false,
      notADeclaration: false,
      another: false,
      looseUnapproved: false,
      kitTyped: false,
      otherLinks: false,
      pastOneCheck: false,
    });
  });

  it("keep a final refusal of the App's package types, as a build's: asked again in its object, the builder is asked nothing, until the builder changes, then once", async () => {
    const name = await typed();
    const fixture = await appWith(
      withPage(showing("const shown = 1;")),
      "Charts"
    );
    await setBuilder({
      typesAnswer: {
        status: 422,
        body: { refusal: "Not these types.", final: true },
      },
    });
    // Its approval makes them, here, to its end: refused.
    const request = await withTypes(fixture, [name]);
    /** How many times the builder is asked for types as the App's object makes them again. */
    const asked = async (): Promise<number> => {
      const { types: before } = await builderAsked();
      await appPreview(env, fixture.app).prepareTypes(request.graphHash);
      const { types: after } = await builderAsked();
      return after - before;
    };
    const again = await asked();
    await setBuilder({ version: "another" });
    const changed = await asked();
    const changedAgain = await asked();

    expect({
      again,
      changed,
      changedAgain,
      kept: await packageTypesKept(env, fixture.app, request.graphHash),
    }).toStrictEqual({ again: 0, changed: 1, changedAgain: 0, kept: false });
  });

  it("answer a final refusal of the App's package types kept to another object asking, the builder asked nothing, until the builder changes", async () => {
    const name = await typed();
    const fixture = await appWith(
      withPage(showing("const shown = 1;")),
      "Charts"
    );
    await setBuilder({
      typesAnswer: {
        status: 422,
        body: { refusal: "Not these types.", final: true },
      },
    });
    const request = await withTypes(fixture, [name]);
    /** How many times the builder is asked for types as a new object, holding nothing, makes them. */
    const asked = async (): Promise<number> => {
      const { types: before } = await builderAsked();
      await preparePackageTypes(
        env,
        newPackageWork(),
        fixture.app,
        request.graphHash
      ).catch(() => null);
      const { types: after } = await builderAsked();
      return after - before;
    };
    const again = await asked();
    await setBuilder({ version: "another" });
    const changed = await asked();
    const changedAgain = await asked();

    expect({ again, changed, changedAgain }).toStrictEqual({
      again: 0,
      changed: 1,
      changedAgain: 0,
    });
  });

  it("tell whether the App's package types are kept from their small entry as a gate starts, reading their blob only where a check runs, once per checker", async () => {
    const name = await typed();
    const fixture = await appWith(
      withPage(showing("const shown = 1;")),
      "Charts"
    );
    await withTypes(fixture, [name]);
    const { id: chatId } = await startedChat(fixture.owner, "Charts");
    const writer = await agentWriting(fixture.owner, chatId);
    /** What of the graph's kept types the gate of a write of `changes` reads. */
    const readWriting = async (
      changes: Record<string, string>
    ): Promise<{ entry: number; blob: number }> => {
      const read = { entry: 0, blob: 0 };
      const { FILES: files } = env;
      env.FILES = new Proxy(files, {
        get: (target, property): unknown => {
          if (property === "get") {
            return async (...args: Parameters<typeof target.get>) => {
              read.entry += Number(keptTypesAs(args[0]) === "entry");
              read.blob += Number(keptTypesAs(args[0]) === "object");
              return await target.get(...args);
            };
          }
          const value: unknown = Reflect.get(target, property);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      try {
        const { revision } = await draftOf(env, fixture.app);
        await saveDraft(env, fixture.app, revision, { changes }, writer);
      } finally {
        env.FILES = files;
      }
      return read;
    };

    // A page that imports the package: its check reads the blob, at most
    // once, and none where the checker kept it from a check of the same
    // types before (the compiler's checker.ts `blobOf`). Then a note
    // beside it: every build and every check part kept, the gate reads
    // the entry alone.
    const checking = await readWriting({
      "src/routes/index.tsx":
        showing(`import { double } from ${JSON.stringify(name)};

const shown = double(2);`),
    });
    const cached = await readWriting({ "notes.md": "What the chart shows." });

    expect({ checking: checking.blob <= 1, cached }).toStrictEqual({
      checking: true,
      cached: { entry: 1, blob: 0 },
    });
  });

  it("answer a build whose App's object resets as it builds that the packages couldn't be checked now", async () => {
    const name = await typed();
    const files = withPage(
      showing(`import { double } from ${JSON.stringify(name)};

const shown = double(2);`)
    );
    const fixture = await appWith(
      withPage(showing("const shown = 1;")),
      "Charts"
    );
    await approved(fixture, [name]);

    const said = await withBuilderHeld(async ({ reached, release }) => {
      const building = outcome(buildPages(env, files.files, fixture.app));
      await reached();
      await runInDurableObject(
        appPreview(env, fixture.app),
        (_object, state) => {
          state.abort("Reset by the test");
        }
      ).catch(() => {
        // Aborting fails the call that aborted: that is the reset.
      });
      await release();
      return await building;
    });
    // The App's new object holds nothing of the old one's: it asks at once.
    const { builds: before } = await builderAsked();
    const next = await outcome(buildPages(env, files.files, fixture.app));
    const { builds: after } = await builderAsked();

    expect({ said, next, asks: after - before }).toStrictEqual({
      said: "dependency.unchecked",
      next: "ok",
      asks: 1,
    });
  });

  it("find a build of the App's code in the build cache without its object: nothing is asked of it", async () => {
    const name = await typed();
    const files = withPage(
      showing(`import { double } from ${JSON.stringify(name)};

const shown = double(2);`)
    );
    const fixture = await appWith(
      withPage(showing("const shown = 1;")),
      "Charts"
    );
    await withTypes(fixture, [name]);
    const first = await outcome(buildPages(env, files.files, fixture.app));
    // Its object out of reach: any ask of it fails.
    const unreachable = {
      ...env,
      APP_PREVIEWS: new Proxy(env.APP_PREVIEWS, {
        get: (): never => {
          throw new Error("The App's object was asked.");
        },
      }),
    };
    const again = await outcome(
      buildPages(unreachable, files.files, fixture.app)
    );

    expect({ first, again }).toStrictEqual({ first: "ok", again: "ok" });
  });

  it("publish nothing checked without the App's package types: a draft checked while they couldn't be read is checked with them as it is published, and refused for what they find, no version number taken", async () => {
    const name = await typed();
    const fixture = await appWith(
      withPage(showing("const shown = 1;")),
      "Charts"
    );
    await withTypes(fixture, [name]);
    // Their object gone as the draft is written: its check runs without them.
    await env.FILES.delete(await keptTypeObjects());
    const { id: chatId } = await startedChat(fixture.owner, "Charts");
    const { revision } = await draftOf(env, fixture.app);
    const written = await saveDraft(
      env,
      fixture.app,
      revision,
      {
        changes: {
          "src/routes/index.tsx":
            showing(`import { double } from ${JSON.stringify(name)};

const shown = double("2");`),
        },
      },
      await agentWriting(fixture.owner, chatId)
    );
    // Made again in the App's object, as that check asked.
    await vi.waitFor(
      async () => {
        await expect(keptTypeObjects()).resolves.toHaveLength(1);
      },
      { timeout: 30_000, interval: 100 }
    );
    const before = await latestVersion(env, fixture.app);
    const refused = await failure(
      async () =>
        await publishDraft(
          env,
          appKind,
          fixture.owner,
          fixture.app,
          written.revision
        )
    );

    expect({
      written: written.gate.outcome,
      refused,
      version: await latestVersion(env, fixture.app),
    }).toStrictEqual({
      written: "passed",
      refused: "app.draft_failed",
      version: before,
    });
  });

  it("refuse for now to publish a draft whose App's package types can't be had, in plain words, no version number taken", async () => {
    const name = await typed();
    const fixture = await appWith(
      withPage(showing("const shown = 1;")),
      "Charts"
    );
    // The builder can't gather types now, from the approval on.
    await setBuilder({
      typesAnswer: { status: 503, body: { unavailable: true } },
    });
    await approved(fixture, [name]);
    const { id: chatId } = await startedChat(fixture.owner, "Charts");
    const { revision } = await draftOf(env, fixture.app);
    const written = await saveDraft(
      env,
      fixture.app,
      revision,
      {
        changes: {
          "src/routes/index.tsx":
            showing(`import { double } from ${JSON.stringify(name)};

const shown = double(2);`),
        },
      },
      await agentWriting(fixture.owner, chatId)
    );
    const before = await latestVersion(env, fixture.app);
    let said = "";
    const refused = await failure(async () => {
      try {
        await publishDraft(
          env,
          appKind,
          fixture.owner,
          fixture.app,
          written.revision
        );
      } catch (error) {
        said = error instanceof Error ? error.message : "";
        throw error;
      }
    });

    expect({
      refused,
      said,
      version: await latestVersion(env, fixture.app),
    }).toStrictEqual({
      refused: "dependency.unchecked",
      said: "The packages couldn't be checked right now. Try again in a minute.",
      version: before,
    });
  });

  it("publish a draft written as its packages were just approved, their types still being made: publishing waits for them and checks with them", async () => {
    const name = await typed();
    const fixture = await appWith(
      withPage(showing("const shown = 1;")),
      "Charts"
    );
    // The types the approval starts making, held until let go.
    await setBuilder({ holdTypes: true });
    await approved(fixture, [name]);
    const { id: chatId } = await startedChat(fixture.owner, "Charts");
    const { revision } = await draftOf(env, fixture.app);
    const written = await saveDraft(
      env,
      fixture.app,
      revision,
      {
        changes: {
          "src/routes/index.tsx":
            showing(`import { double } from ${JSON.stringify(name)};

const shown = double(2);`),
        },
      },
      await agentWriting(fixture.owner, chatId)
    );
    const before = await latestVersion(env, fixture.app);
    const published = (async () => {
      try {
        await publishDraft(
          env,
          appKind,
          fixture.owner,
          fixture.app,
          written.revision
        );
        return "published";
      } catch (error) {
        return error instanceof Error ? error.message : "failed";
      }
    })();
    await builderAsked({ heldTypes: 1 });
    await setBuilder({ holdTypes: false });

    expect({
      published: await published,
      version: await latestVersion(env, fixture.app),
    }).toStrictEqual({ published: "published", version: (before ?? 0) + 1 });
  });

  it("publish a draft whose page loads a package of more files than a release held before its packages' files were its own: what previews and passes the check publishes", async () => {
    // As many files past the old most as an App's own code makes.
    const loaded = 1100;
    const name = named("loading");
    await publish({
      name,
      version: "1.0.0",
      manifest: {
        type: "module",
        main: "index.js",
        types: "index.d.ts",
        license: "MIT",
      },
      files: {
        "index.js": `export const double = (n) => n * 2;
export const all = () => Promise.all([${Array.from({ length: loaded }, (_, at) => `import("./m${at}.js")`).join(",")}]);`,
        "index.d.ts": `export declare const double: (n: number) => number;
export declare const all: () => Promise<unknown[]>;
`,
        ...Object.fromEntries(
          Array.from({ length: loaded }, (_, at) => [
            `m${at}.js`,
            `export const n = ${at};`,
          ])
        ),
      },
    });
    const fixture = await appWith(
      withPage(showing("const shown = 1;")),
      "Charts"
    );
    await withTypes(fixture, [name]);
    const { id: chatId } = await startedChat(fixture.owner, "Charts");
    const { revision } = await draftOf(env, fixture.app);
    const written = await saveDraft(
      env,
      fixture.app,
      revision,
      {
        changes: {
          "src/routes/index.tsx":
            showing(`import { all, double } from ${JSON.stringify(name)};

void all;
const shown = double(2);`),
        },
      },
      await agentWriting(fixture.owner, chatId)
    );
    const before = await latestVersion(env, fixture.app);
    let published: string;
    try {
      await publishDraft(
        env,
        appKind,
        fixture.owner,
        fixture.app,
        written.revision
      );
      published = "published";
    } catch (error) {
      published = error instanceof Error ? error.message : "failed";
    }

    // The write's own check may answer "pending" where storing and
    // staging the package's files runs past the build wait (a loaded
    // machine): the draft's verdict is read once publishing has waited
    // for it.
    const checked = await appPreview(env, fixture.app).checked(
      written.revision
    );

    expect({
      checked: checked.outcome,
      published,
      version: await latestVersion(env, fixture.app),
    }).toStrictEqual({
      checked: "passed",
      published: "published",
      version: (before ?? 0) + 1,
    });
  });

  it("build a page that takes a package whole whose module exports more names than ten thousand, as an icon set's does", async () => {
    // An icon set's whole import names 10,750.
    const names = Array.from({ length: 10_750 }, (_, at) => `icon${at}`);
    const name = named("icons");
    await publish({
      name,
      version: "1.0.0",
      manifest: {
        type: "module",
        main: "index.js",
        types: "index.d.ts",
        license: "MIT",
      },
      files: {
        "index.js": names.map((each) => `export const ${each} = 1;`).join("\n"),
        "index.d.ts": names
          .map((each) => `export declare const ${each}: number;`)
          .join("\n"),
      },
    });
    const files = withPage(
      showing(`import * as icons from ${JSON.stringify(name)};

const shown = Object.keys(icons).length;`)
    );
    const fixture = await appWith(
      withPage(showing("const shown = 1;")),
      "Charts"
    );
    await withTypes(fixture, [name]);

    await expect(
      outcome(buildPages(env, files.files, fixture.app))
    ).resolves.toBe("ok");
  });

  it("make the App's package types again where their head is kept but their object is gone: the next check after it has them", async () => {
    const name = await typed();
    const files = withPage(
      showing(`import { double } from ${JSON.stringify(name)};

const shown = double("2");`)
    );
    const fixture = await appWith(
      withPage(showing("const shown = 1;")),
      "Charts"
    );
    await withTypes(fixture, [name]);
    // Their object gone from storage, their head kept.
    await env.FILES.delete(await keptTypeObjects());

    // Checked loosely, and their making started by the check itself, in
    // the App's object.
    const loose = checkedAs(await buildPages(env, files.files, fixture.app));
    await vi.waitFor(
      async () => {
        await expect(keptTypeObjects()).resolves.toHaveLength(1);
      },
      { timeout: 30_000, interval: 100 }
    );
    const checked = checkedAs(await buildPages(env, files.files, fixture.app));

    expect({ loose, checked }).toStrictEqual({
      loose: [],
      checked: ["src/routes/index.tsx:4:22 TS2345"],
    });
  });

  it("bring the draft's check to its packages' types once their approval is told to the App's object where their head is kept but their object is gone: made again, then checked with them", async () => {
    const name = await typed();
    const fixture = await appWith(
      withPage(showing("const shown = 1;")),
      "Charts"
    );
    const request = await withTypes(fixture, [name]);
    // Their object gone from storage, their head kept.
    await env.FILES.delete(await keptTypeObjects());
    const { id: chatId } = await startedChat(fixture.owner, "Charts");
    const { revision } = await draftOf(env, fixture.app);
    // Written as the approval lands: its own build reaches nothing, the
    // approval's builds it.
    const { APP_PREVIEWS: previews } = env;
    env.APP_PREVIEWS = previewsNoBuildReaches(previews);
    let written: Awaited<ReturnType<typeof saveDraft>>;
    try {
      written = await saveDraft(
        env,
        fixture.app,
        revision,
        {
          changes: {
            "src/routes/index.tsx":
              showing(`import { double } from ${JSON.stringify(name)};

const shown = double("2");`),
          },
        },
        await agentWriting(fixture.owner, chatId)
      );
    } finally {
      env.APP_PREVIEWS = previews;
    }

    // What the approval tells the App's object, awaited here.
    await appPreview(env, fixture.app).packagesApproved(request.graphHash);
    const kept = await runInDurableObject(
      appPreview(env, fixture.app),
      (_object, state) =>
        state.storage.sql
          .exec<{
            revision: number;
            outcome: string;
            builds: string;
          }>("SELECT revision, outcome, builds FROM gate_results")
          .toArray()
    );

    expect(
      kept.map(({ revision: at, outcome: verdict, builds }) => ({
        at,
        verdict,
        typeError: builds.includes('"rule":"TS2345"'),
      }))
    ).toStrictEqual([
      { at: written.revision, verdict: "refused", typeError: true },
    ]);
  });

  it("check loosely, keeping nothing, where the App's kept package types can't be read now: the check still answers", async () => {
    const name = await typed();
    const files = withPage(
      showing(`import { double } from ${JSON.stringify(name)};

const shown = double("2");`)
    );
    const fixture = await appWith(
      withPage(showing("const shown = 1;")),
      "Charts"
    );
    await withTypes(fixture, [name]);
    // Storage failing on the types' blob alone, whether asked for it or
    // only what it holds.
    const failing = {
      ...env,
      FILES: new Proxy(env.FILES, {
        get: (target, property): unknown => {
          if (property === "head") {
            return async (key: string) => {
              if (keptTypesAs(key) === "object") {
                throw new Error("R2 timed out.");
              }
              return await target.head(key);
            };
          }
          if (property === "get") {
            return async (...args: Parameters<typeof target.get>) => {
              if (keptTypesAs(args[0]) === "object") {
                throw new Error("R2 timed out.");
              }
              return await target.get(...args);
            };
          }
          const value: unknown = Reflect.get(target, property);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
    };

    const loose = checkedAs(
      await buildPages(failing, files.files, fixture.app)
    );
    const checked = checkedAs(await buildPages(env, files.files, fixture.app));

    expect({ loose, checked }).toStrictEqual({
      loose: [],
      checked: ["src/routes/index.tsx:4:22 TS2345"],
    });
  });

  it("check against types resolved after the approval and pinned for the graph: loosely and silently before they are ready, or while the registry is down, keeping nothing; a newer @types changes nothing", async () => {
    const name = await definitelyTyped();
    const files = withPage(
      showing(`import { triple } from ${JSON.stringify(name)};

const shown = triple("3");`)
    );
    // Its draft imports nothing: no build of it is this test's.
    const fixture = await appWith(
      withPage(showing("const shown = 1;")),
      "Charts"
    );
    const request = await withTypes(fixture, [name]);
    /** Forgets what was kept of the graph's types, and with `pin` what was pinned. */
    const forget = async (pin: boolean) => {
      await Promise.all([
        forgetKeptTypes(),
        ...(pin
          ? [
              env.DB.prepare("DELETE FROM package_types WHERE graph_hash = ?")
                .bind(request.graphHash)
                .run(),
            ]
          : []),
      ]);
    };
    // The registry down for types alone: the code builds as ever.
    const down = {
      ...env,
      CONNECT: new Proxy(env.CONNECT, {
        get: (target, property): unknown =>
          property === "npmMetadata"
            ? async (...args: Parameters<typeof target.npmMetadata>) =>
                String(args[0]).startsWith("@types/")
                  ? await Promise.reject(
                      packageErrors.create("package.registry_unavailable")
                    )
                  : await target.npmMetadata(...args)
            : Reflect.get(target, property),
      }),
    };

    // Not ready (none kept, as this build sees it, and none pinned), and
    // the registry down: loose, silent, and kept by no one.
    await forget(true);
    const handed: string[][] = [];
    const checksOf = (worker: WorkerStub): WorkerStub =>
      new Proxy(worker, {
        get: (target, property): unknown =>
          property === "getEntrypoint"
            ? (...args: Parameters<WorkerStub["getEntrypoint"]>) =>
                new Proxy(target.getEntrypoint(...args), {
                  get: (entrypoint, method): unknown => {
                    const value: unknown = Reflect.get(entrypoint, method);
                    return method === "check" && typeof value === "function"
                      ? async (...called: unknown[]): Promise<unknown> => {
                          const [asked] = called;
                          handed.push(
                            typeof asked === "object" && asked !== null
                              ? Object.keys(asked).toSorted()
                              : []
                          );
                          return await Reflect.apply(value, entrypoint, called);
                        }
                      : value;
                  },
                })
            : Reflect.get(target, property),
      });
    const notReady = {
      ...down,
      FILES: new Proxy(env.FILES, {
        get: (target, property): unknown => {
          if (property === "get") {
            return async (...args: Parameters<typeof target.get>) =>
              await (keptTypesAs(args[0]) === undefined
                ? target.get(...args)
                : Promise.resolve(null));
          }
          const value: unknown = Reflect.get(target, property);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
      // What the checker is handed: no sign of types not ready, only none.
      LOADER: {
        get: (worker, code) => checksOf(env.LOADER.get(worker, code)),
        load: (code) => checksOf(env.LOADER.load(code)),
      } satisfies WorkerLoader,
    };
    const loose = checkedAs(
      await buildPages(notReady, files.files, fixture.app)
    );
    // The preparation that build started in the App's object, to its end,
    // and what it kept forgotten: one now, the registry still down, fails,
    // and the next starts anew.
    await appPreview(env, fixture.app).prepareTypes(request.graphHash);
    await forget(true);
    await expect(
      preparePackageTypes(
        down,
        newPackageWork(),
        fixture.app,
        request.graphHash
      )
    ).rejects.toMatchObject({ code: "package.registry_unavailable" });
    const pinned = await preparePackageTypes(
      env,
      newPackageWork(),
      fixture.app,
      request.graphHash
    );
    const checked = checkedAs(await buildPages(env, files.files, fixture.app));
    // DefinitelyTyped publishes again, and what was kept goes.
    await publish({
      name: `@types/${name}`,
      version: "1.0.1",
      manifest: { types: "index.d.ts", license: "MIT" },
      files: {
        "index.d.ts": "export declare const triple: (n: string) => string;\n",
      },
    });
    await forget(false);
    const again = await preparePackageTypes(
      env,
      newPackageWork(),
      fixture.app,
      request.graphHash
    );

    expect({
      loose,
      handed:
        handed.length > 0 &&
        handed.every(
          (keys) => keys.includes("files") && !keys.includes("packages")
        ),
      checked,
      pinned: pinned.list.direct,
      again: again.list.direct,
    }).toStrictEqual({
      loose: [],
      handed: true,
      checked: ["src/routes/index.tsx:4:22 TS2345"],
      pinned: { [name]: "1.0.0", [`@types/${name}`]: "1.0.0" },
      again: { [name]: "1.0.0", [`@types/${name}`]: "1.0.0" },
    });
  });

  it("resolve an approved graph's types against its code, never changing it, and leave out types found to be malware, audited, never touching the approval", async () => {
    const [untyped, shared, only, harmful, evil] = [
      named("untyped"),
      named("shared"),
      named("types-only"),
      named("harmful"),
      named("evil"),
    ];
    await publish(plainOf(shared, "1.0.0"));
    await publish(plainOf(shared, "1.5.0"));
    await publish(plainOf(only, "1.0.0"));
    await publish(plainOf(evil, "1.0.0"));
    await reportToOsv(evil, "1.0.0", "MAL-2026-40178");
    await publish(
      plainOf(untyped, "1.0.0", { dependencies: { [shared]: "^1.0.0" } })
    );
    // Its types take an older copy of what its code depends on, and one of
    // their own.
    await publish({
      ...plainOf(`@types/${untyped}`, "1.0.0", {
        types: "index.d.ts",
        dependencies: { [shared]: "~1.0.0", [only]: "^1.0.0" },
      }),
      files: { "index.d.ts": "export declare const value: number;\n" },
    });
    await publish(plainOf(harmful, "1.0.0"));
    await publish({
      ...plainOf(`@types/${harmful}`, "1.0.0", {
        types: "index.d.ts",
        dependencies: { [evil]: "^1.0.0" },
      }),
      files: { "index.d.ts": "export declare const value: number;\n" },
    });
    const fixture = await appWith(
      withPage(showing("const shown = 1;")),
      "Charts"
    );

    let request: Awaited<ReturnType<typeof approved>> | undefined;
    let types: Awaited<ReturnType<typeof preparePackageTypes>> | undefined;
    const events = await auditedDuring(async () => {
      request = await approved(fixture, [untyped, harmful]);
      types = await preparePackageTypes(
        env,
        newPackageWork(),
        fixture.app,
        request.graphHash
      );
    });

    expect({
      code: Object.keys(request?.lock.packages ?? {}).toSorted(),
      direct: types?.list.direct,
      typesOf: types?.list.edges[`@types/${untyped}@1.0.0`],
      loose: types?.list.loose,
      audited: events.some(
        ({ action, detail }) =>
          action === "dependency.malware_refused" &&
          detail.package === evil &&
          detail.at === "types"
      ),
    }).toStrictEqual({
      code: [
        `${harmful}@1.0.0`,
        `${shared}@1.5.0`,
        `${untyped}@1.0.0`,
      ].toSorted(),
      // Typed loosely, the harmful one takes no part of the check.
      direct: {
        [untyped]: "1.0.0",
        [`@types/${untyped}`]: "1.0.0",
      },
      typesOf: { [shared]: "1.0.0", [only]: "1.0.0" },
      loose: [harmful],
      audited: true,
    });
  });

  it("type a check past its memory ceiling with their types loosely instead, never refusing the App for them, the same on a write and at publishing", async () => {
    const heavy = await heavyTypes();
    const taken = `import { ${Array.from({ length: 8 }, (_, at) => `keys${at}`).join(", ")} } from `;
    const files = withPage(
      showing(`${taken}${JSON.stringify(heavy)};

const shown = [${Array.from({ length: 8 }, (_, at) => `keys${at}.k${at}_00001`).join(", ")}].join();`)
    );
    const fixture = await appWith(files, "Charts");
    await withTypes(fixture, [heavy]);
    const warned = [
      `src/routes/index.tsx:2:${taken.length + 1} package-types ${heavy}'s types are too large to check, so what this file uses from it isn't type-checked.`,
    ];

    expect({
      published: checkedAs(await buildPages(env, files.files, fixture.app)),
      written: checkedAs(await previewChecked(fixture.app, files.files)),
    }).toStrictEqual({ published: warned, written: warned });
  });

  it("type a check whose packages' types are past what one check holds loosely, said before any of them is read, the App building with a plain warning, the same on a write and at publishing", async () => {
    const bulky = named("bulky");
    await publish({
      name: bulky,
      version: "1.0.0",
      manifest: {
        type: "module",
        main: "index.js",
        types: "index.d.ts",
        license: "MIT",
      },
      files: {
        "index.js": "export const value = 1;",
        "index.d.ts": "export declare const value: number;\n",
        // Declarations no check of the App reads: they take its types past
        // what one check holds all the same.
        "bulk.d.ts": `export declare const bulk: "${"a".repeat(checkTypesBytes)}";\n`,
      },
    });
    const taken = "import { value } from ";
    const files = withPage(
      showing(`${taken}${JSON.stringify(bulky)};\n\nconst shown = value;`)
    );
    const fixture = await appWith(files, "Charts");
    await withTypes(fixture, [bulky]);
    const warned = [
      `src/routes/index.tsx:2:${taken.length + 1} package-types ${bulky}'s types are too large to check, so what this file uses from it isn't type-checked.`,
    ];

    expect({
      published: checkedAs(await buildPages(env, files.files, fixture.app)),
      written: checkedAs(await previewChecked(fixture.app, files.files)),
    }).toStrictEqual({ published: warned, written: warned });
  });

  it("keep the check of the same files with other packages typed loosely apart: each warned of its own, one's types too large together, the other's none", async () => {
    const names = [await heavyTypes(), await heavyTypes(), await heavyTypes()];
    // Each package's eight maps, every one used: two of them past what
    // one check holds.
    const imported = names.map(
      (name, at) =>
        [
          `import { ${Array.from({ length: 8 }, (_, key) => `keys${key} as p${at}k${key}`).join(", ")} } from `,
          name,
        ] as const
    );
    const files = withPage(
      showing(`${imported.map(([taken, name]) => `${taken}${JSON.stringify(name)};`).join("\n")}

const shown = [${names.flatMap((_, at) => Array.from({ length: 8 }, (_unused, key) => `p${at}k${key}.k${key}_00001`)).join(", ")}].join();`)
    );
    // Past what one check holds with their types: typed loosely.
    const typedAll = await appWith(files, "Charts");
    await withTypes(typedAll, names);
    const first = checkedAs(await buildPages(env, files.files, typedAll.app));
    // A version of the first with no types at all, the same files
    // importing it: the other two still past what one check holds.
    const [untyped = ""] = names;
    await publish({
      name: untyped,
      version: "1.1.0",
      manifest: { type: "module", main: "index.js", license: "MIT" },
      files: {
        "index.js": Array.from(
          { length: 8 },
          (_, at) =>
            `export const keys${at} = { k${at}_00001: "k${at}_00001" };`
        ).join("\n"),
      },
    });
    const untypedFirst = await appWith(files, "Charts");
    await withTypes(untypedFirst, names);
    const second = checkedAs(
      await buildPages(env, files.files, untypedFirst.app)
    );
    /** Where the file imports the package at `line` (from 2). */
    const at = (line: number): string =>
      `src/routes/index.tsx:${line}:${(imported[line - 2]?.[0].length ?? 0) + 1} package-types`;
    const tooLargeAt = (line: number): string =>
      `${at(line)} The App's packages' types are too large to check together, so what this file uses from ${names[line - 2] ?? ""} isn't type-checked.`;

    expect({
      first: first.toSorted(),
      second: second.toSorted(),
    }).toStrictEqual({
      first: [tooLargeAt(2), tooLargeAt(3), tooLargeAt(4)],
      second: [
        `${at(2)} ${untyped} has no types among the App's approved packages, so what this file uses from it isn't type-checked.`,
        tooLargeAt(3),
        tooLargeAt(4),
      ],
    });
  });

  it("type a check whose checker runs out of memory with their types loosely instead, the App building with a plain warning", async () => {
    const [first, second] = [await typed(), await typed()];
    const [once, again] = [
      "import { double } from ",
      "import { double as twice } from ",
    ];
    const files = withPage(
      showing(`${once}${JSON.stringify(first)};
${again}${JSON.stringify(second)};

const shown = double(twice(1));`)
    );
    const fixture = await appWith(files, "Charts");
    await withTypes(fixture, [first, second]);
    const { LOADER: loader } = env;
    env.LOADER = memoryPastWithTypes(loader);
    let published: string[];
    try {
      published = checkedAs(await buildPages(env, files.files, fixture.app));
    } finally {
      env.LOADER = loader;
    }

    expect(published.toSorted()).toStrictEqual(
      [
        `src/routes/index.tsx:2:${once.length + 1} package-types ${together(first)}`,
        `src/routes/index.tsx:3:${again.length + 1} package-types ${together(second)}`,
      ].toSorted()
    );
  });

  it("give a CommonJS package's default import its module.exports, or the default one compiled from an ES module sets, null included", async () => {
    const page = await chart();
    const [plain, compiled, nulled] = [
      named("plain-cjs"),
      named("compiled-cjs"),
      named("nulled-cjs"),
    ];
    const esModule =
      'Object.defineProperty(exports, "__esModule", { value: true });\n';
    await publish({
      name: plain,
      version: "1.0.0",
      manifest: { main: "index.js", license: "MIT" },
      files: { "index.js": `${esModule}exports.double = (n) => n * 2;` },
    });
    await publish({
      name: compiled,
      version: "1.0.0",
      manifest: { main: "index.js", license: "MIT" },
      files: {
        "index.js": `${esModule}exports.default = { double: (n) => n * 2 };`,
      },
    });
    await publish({
      name: nulled,
      version: "1.0.0",
      manifest: { main: "index.js", license: "MIT" },
      files: { "index.js": `${esModule}exports.default = null;` },
    });
    const files = withFiles(appFiles(page, page), {
      "server/points.ts": `import { v } from "@grasp-os/sdk/app";
import { query } from "@server/_generated/server";
import plain from ${JSON.stringify(plain)};
import compiled from ${JSON.stringify(compiled)};
import nulled from ${JSON.stringify(nulled)};

export const doubled = query({
  args: { n: v.number() },
  returns: v.number(),
  handler: async (_ctx, args) =>
    plain.double(compiled.double(args.n)) + (nulled === null ? 0 : 1000),
});
`,
    });
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [page, plain, compiled, nulled]);
    await seal(fixture);
    await makeLive(env, fixture.owner, fixture.app, 1);

    const quadrupled = await calledAs(
      fixture.owner,
      fixture.app,
      { name: "points.doubled", kind: "query" },
      { n: 21 }
    );

    expect(quadrupled).toMatchObject({ ok: true, value: 84 });
  });

  it("are imported from a CommonJS package by name, as a namespace, by default and by import(), each name read off what it exports as it runs, its re-exports included", async () => {
    const [page, server] = [await chart(), await common()];
    const files = withFiles(appFiles(page, page), {
      "server/points.ts": `import { v } from "@grasp-os/sdk/app";
import { query } from "@server/_generated/server";
import maths, { double } from ${JSON.stringify(server)};
import * as all from ${JSON.stringify(server)};

export const doubled = query({
  args: { n: v.number() },
  returns: v.number(),
  handler: async (_ctx, args) => {
    const loaded = await import(${JSON.stringify(server)});
    return double(args.n) + all.triple(args.n) * 100 + maths(args.n) * 10_000 + loaded.double(args.n) * 1_000_000;
  },
});
`,
    });
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [page, server]);
    await seal(fixture);
    await makeLive(env, fixture.owner, fixture.app, 1);

    const called = await calledAs(
      fixture.owner,
      fixture.app,
      { name: "points.doubled", kind: "query" },
      { n: 1 }
    );

    expect(called).toMatchObject({ ok: true, value: 2_010_302 });
  });

  it("add up: a second request adds its package to the App's, and both stay usable", async () => {
    const [page, server] = [await chart(), await maths()];
    const files = appFiles(page, server);
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [page]);
    const second = await approved(fixture, [server]);

    const pages = await buildPages(env, files.files, fixture.app);
    await seal(fixture);
    await makeLive(env, fixture.owner, fixture.app, 1);
    const doubled = await calledAs(
      fixture.owner,
      fixture.app,
      { name: "points.doubled", kind: "query" },
      { n: 21 }
    );

    expect({
      locked: Object.keys(second.lock.direct).toSorted(),
      built: pages.ok,
      doubled,
    }).toMatchObject({
      locked: [page, server].toSorted(),
      built: true,
      doubled: { ok: true, value: 42 },
    });
  });

  it("load one copy of a package two of them depend on, as npm installs it: what one registers in it, the other reads, in a page and on the server", async () => {
    const { grid, gridReact } = await sharingPackages();
    const files = withFiles(appFiles(grid, grid), {
      "server/points.ts": `import { v } from "@grasp-os/sdk/app";
import { query } from "@server/_generated/server";
import { register } from ${JSON.stringify(grid)};
import { isRegistered } from ${JSON.stringify(gridReact)};

export const registered = query({
  args: {},
  returns: v.array(v.number()),
  handler: async () => [register("rows"), Number(isRegistered("rows")), (Reflect.get(globalThis, "storeCopies") as unknown[]).length],
});
`,
      "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { register } from ${JSON.stringify(grid)};
import { isRegistered } from ${JSON.stringify(gridReact)};

export const Route = createFileRoute("/")({
  component: () => <p>{String(register("rows") === 1 && isRegistered("rows"))}</p>,
});
`,
    });
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [grid, gridReact]);

    const pages = await buildPages(env, files.files, fixture.app);
    await seal(fixture);
    await makeLive(env, fixture.owner, fixture.app, 1);
    const called = await calledAs(fixture.owner, fixture.app, {
      name: "points.registered",
      kind: "query",
    });

    expect({
      built: pages.ok,
      // The store's code once, in a chunk both entries import, which the
      // page loads with them.
      copies: await copiesIn(pages, "a copy of the store"),
      loaded: packagesLoaded(pages).length,
      called,
    }).toMatchObject({
      built: true,
      copies: 1,
      loaded: 3,
      called: { ok: true, value: [1, 1, 1] },
    });
  });

  it("load the modules a package's entries share once, an entry imported only for what it does as it loads among them", async () => {
    const name = named("grid-modules");
    await publish({
      name,
      version: "1.0.0",
      manifest: {
        type: "module",
        license: "MIT",
        exports: {
          ".": "./index.js",
          "./register": "./register.js",
          "./rows": "./rows.js",
        },
      },
      files: {
        "store.js":
          'globalThis.storeCopies = [...(globalThis.storeCopies ?? []), "a copy of the store"];\nexport const registered = new Set();',
        "index.js":
          'import { registered } from "./store.js";\nexport const has = (name) => registered.has(name);',
        // Imported for what it does as it loads: it registers.
        "register.js":
          'import { registered } from "./store.js";\nregistered.add("charts");',
        "rows.js":
          'import { registered } from "./store.js";\nexport const rows = () => registered.size;',
      },
    });
    const files = withFiles(appFiles(name, name), {
      "server/points.ts": `import { v } from "@grasp-os/sdk/app";
import { query } from "@server/_generated/server";
import ${JSON.stringify(`${name}/register`)};
import { has } from ${JSON.stringify(name)};
import { rows } from ${JSON.stringify(`${name}/rows`)};

export const registered = query({
  args: {},
  returns: v.array(v.number()),
  handler: async () => [Number(has("charts")), rows(), (Reflect.get(globalThis, "storeCopies") as unknown[]).length],
});
`,
      "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import ${JSON.stringify(`${name}/register`)};
import { has } from ${JSON.stringify(name)};
import { rows } from ${JSON.stringify(`${name}/rows`)};

export const Route = createFileRoute("/")({
  component: () => <p>{String(has("charts") && rows())}</p>,
});
`,
    });
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [name]);

    const pages = await buildPages(env, files.files, fixture.app);
    await seal(fixture);
    await makeLive(env, fixture.owner, fixture.app, 1);
    const called = await calledAs(fixture.owner, fixture.app, {
      name: "points.registered",
      kind: "query",
    });

    expect({
      built: pages.ok,
      copies: await copiesIn(pages, "a copy of the store"),
      called,
    }).toMatchObject({
      built: true,
      copies: 1,
      called: { ok: true, value: [1, 1, 1] },
    });
  });

  it("leave only by a removal the builder approves, and a build still importing a removed one says so", async () => {
    const [page, server] = [await chart(), await maths()];
    const files = appFiles(page, server);
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [page, server]);
    const removal = await resolveDependencies(env, fixture.owner, {
      app: fixture.app,
      purpose: "The points are no longer doubled.",
      dependencies: [],
      remove: [server],
    });
    const before = await inspectAppCode(env, files.files, fixture.app);
    await decideDependency(env, fixture.owner, removal.id, {
      approved: true,
      graphHash: removal.graphHash,
    });

    const pages = await buildPages(env, files.files, fixture.app);
    const code = await inspectAppCode(env, files.files, fixture.app);

    expect({
      removed: removal.removed,
      locked: Object.keys(removal.lock.direct),
      builtBefore: before.ok,
      pages: pages.ok,
      code: code.ok,
      said: saidOf(code).includes(server) && saidOf(code).includes("removed"),
    }).toStrictEqual({
      removed: [server],
      locked: [page],
      builtBefore: true,
      pages: true,
      code: false,
      said: true,
    });
  });

  it("are nothing a page or server code imports until approved: refused at compile, saying to ask for it", async () => {
    const [page, server] = [await chart(), await maths()];
    const files = appFiles(page, server);
    const fixture = await appWith(files, "Charts");

    const pages = await buildPages(env, files.files, fixture.app);
    const code = await inspectAppCode(env, files.files, fixture.app);

    expect({
      pages: saidOf(pages).includes("tools.buildResolveDependencies"),
      server: saidOf(code).includes("tools.buildResolveDependencies"),
    }).toStrictEqual({ pages: true, server: true });
  });

  it("register an App's server code by its own approved packages: the same code inspected for one App is refused for another without them, and for the first once they are revoked", async () => {
    const [page, server] = [await chart(), await maths()];
    const files = appFiles(page, server);
    const first = await appWith(files, "Charts");
    const request = await approved(first, [page, server]);
    const registered = await filesManifest(env, files.files, first.app);
    const other = await appWith(files, "Charts too");
    const theirs = await outcome(filesManifest(env, files.files, other.app));
    // A rescan finds the server's package malware: its approval revoked.
    await reportToOsv(server, "1.0.0", "MAL-2026-50102");
    await rescannedUntil(request.id, rescanDue());
    const revoked = await outcome(filesManifest(env, files.files, first.app));

    expect({
      registered: Object.keys(registered.functions).length > 0,
      theirs,
      revoked,
    }).toStrictEqual({
      registered: true,
      theirs: "version.build_failed",
      revoked: "version.build_failed",
    });
  });

  it("never give a page a React of a package's own", async () => {
    const page = await chart();
    const fixture = await appWith(
      withFiles(appFiles(page, page), {
        "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { renderToString } from ${JSON.stringify(`${page}/server`)};

export const Route = createFileRoute("/")({ component: () => <p>{String(renderToString)}</p> });
`,
      }),
      "Charts"
    );
    await approved(fixture, [page]);

    const pages = await buildPages(
      env,
      withFiles(appFiles(page, page), {
        "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { renderToString } from ${JSON.stringify(`${page}/server`)};

export const Route = createFileRoute("/")({ component: () => <p>{String(renderToString)}</p> });
`,
      }).files,
      fixture.app
    );

    expect({
      built: pages.ok,
      said: saidOf(pages).includes(`${page}/server`),
    }).toStrictEqual({ built: false, said: true });
  });

  it("reach no network from server code: the isolate has none", async () => {
    const [page, server] = [await chart(), await maths()];
    const fixture = await appWith(appFiles(page, server), "Charts");
    await approved(fixture, [page, server]);
    await seal(fixture);
    await makeLive(env, fixture.owner, fixture.app, 1);

    const reached = await calledAs(fixture.owner, fixture.app, {
      name: "points.reached",
      kind: "action",
    });

    expect(reached.ok && reached.value).toContain(
      "not permitted to access the internet"
    );
  });

  it("are built on their last clean scan while it is under six hours old, asking neither malware source: both may be down", async () => {
    const [page, server] = [await chart(), await maths()];
    const files = appFiles(page, server);
    const fixture = await appWith(files, "Charts");
    const request = await approved(fixture, [page, server]);
    await scannedAgo(request.id, 60 * 60 * 1000);

    const built = await whileSourcesDown([page, server], async () => {
      const pages = await buildPages(env, files.files, fixture.app);
      const code = await inspectAppCode(env, files.files, fixture.app);
      return { pages: pages.ok, code: code.ok };
    });

    expect(built).toStrictEqual({ pages: true, code: true });
  });

  it("are refused once their last clean scan is over six hours old, as a security check that couldn't be completed", async () => {
    const [page, server] = [await chart(), await maths()];
    const files = appFiles(page, server);
    const fixture = await appWith(files, "Charts");
    const request = await approved(fixture, [page, server]);
    await buildPages(env, files.files, fixture.app);
    await scannedAgo(request.id, cleanScanMaxAgeMs + 60 * 1000);

    const built = await whileSourcesDown([page, server], async () => {
      const build = await outcome(buildPages(env, files.files, fixture.app));
      const pages = await pagesSaved(fixture.app, files.files);
      return {
        build,
        saved: pages.status,
        packages: pages.packages,
        said: pages.diagnostics.some(({ message }) =>
          message.includes("safety check for code packages is behind")
        ),
      };
    });

    // The draft refused in the packages' words, never kept with its
    // verdict: a scan may catch up.
    expect(built).toStrictEqual({
      build: "package.scan_overdue",
      saved: "failed",
      packages: true,
      said: true,
    });
  });

  it("say why an approved package can't run where the App imports it, as its pages and server code compile", async () => {
    const name = named("nodeish");
    await publish({
      name,
      version: "1.0.0",
      manifest: { type: "module", main: "index.js", license: "MIT" },
      files: {
        "index.js":
          'import { readFileSync } from "fs";\nexport const Bars = () => null;\nexport const double = (n) => n * 2;\nexport const reach = () => readFileSync("x");',
      },
    });
    const files = appFiles(name, name);
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [name]);

    const pages = await buildPages(env, files.files, fixture.app);
    const code = await inspectAppCode(env, files.files, fixture.app);
    const says = "needs Node.js's fs module";

    // The builder's words, quoted: what the package's files said is in them.
    const quoted = "The package builder said:";

    expect({
      pages: saidOf(pages).includes(says) && saidOf(pages).includes(quoted),
      code: saidOf(code).includes(says) && saidOf(code).includes(quoted),
    }).toStrictEqual({ pages: true, code: true });
  });

  it("replaced by a later approval, are still scanned while a kept release bundles them in its pages, and withdrawn once it is swept", async () => {
    const page = await chart();
    const files = pageOnlyFiles(page);
    const fixture = await appWith(files, "Charts");
    const first = await approved(fixture, [page]);
    await seal(fixture, 1);
    await approved(fixture, [await chart()]);
    await commitDefined(
      env,
      fixture.owner,
      fixture.app,
      withFiles(files, {
        "src/routes/index.tsx": `${files.files["src/routes/index.tsx"]}// Again.\n`,
      })
    );
    await seal(fixture, 2);
    // Release 1, the one bundling the replaced graph, held past retention.
    const hold = env.DB.prepare(
      "INSERT INTO sdk_release_pins (app_id, version, holder_kind, holder_id, pinned_at) VALUES (?, 1, 'hold', 'test', ?)"
    ).bind(fixture.app, Date.now());
    await hold.run();
    const statusOf = async () =>
      await env.DB.prepare(
        "SELECT status, malware_checked_at AS scanned FROM dependency_requests WHERE id = ?"
      )
        .bind(first.id)
        .first<{ status: string; scanned: number | null }>();
    const at = rescanDue();

    await rescannedUntil(first.id, at);
    // Another release of the App goes: release 1 still bundles the graph.
    await sweptAway(fixture.app, 2);
    const kept = await statusOf();
    await env.DB.prepare("DELETE FROM sdk_release_pins WHERE app_id = ?")
      .bind(fixture.app)
      .run();
    // One from before graphs were recorded bundles none, so it keeps none:
    // revoked, so it stays.
    await env.DB.prepare(
      `INSERT INTO sdk_release_manifests (app_id, version, manifest_hash, manifest, sealed_at, revoked_at)
       SELECT app_id, 0, manifest_hash, manifest, sealed_at, sealed_at
       FROM sdk_release_manifests WHERE app_id = ? AND version = 1`
    )
      .bind(fixture.app)
      .run();
    await sweptAway(fixture.app, 1);
    const swept = await statusOf();

    expect({
      kept: { status: kept?.status, scanned: kept?.scanned === at.getTime() },
      swept: swept?.status,
    }).toStrictEqual({
      kept: { status: "retired", scanned: true },
      swept: "revoked",
    });
  });

  it("are imported by the App's own tests, which pass as it is published, taking what its server code doesn't: a name, a whole entry and a CommonJS namespace", async () => {
    const [page, date, counts] = [await chart(), await dates(), await common()];
    const files = withFiles(appFiles(page, page), {
      "server/points.ts": `import { v } from "@grasp-os/sdk/app";
import { query } from "@server/_generated/server";
import { format } from ${JSON.stringify(date)};
import { double } from ${JSON.stringify(counts)};

export const doubled = query({
  args: { n: v.number() },
  returns: v.number(),
  handler: async (_ctx, args) => double(args.n) + format(1).length * 0,
});
`,
      "tests/maths.test.ts": `import { appTest } from "@grasp-os/sdk/app/testing";
import { expect } from "vitest";
import { add } from ${JSON.stringify(date)};
import * as adding from ${JSON.stringify(`${date}/add`)};
import * as all from ${JSON.stringify(counts)};
import schema from "../server/schema.ts";

export default appTest(schema, {
  "takes what the server code doesn't": async () => {
    expect([add(1), adding.add(2), all.triple(3), all.default(4)]).toStrictEqual(["added 1", "added 2", 9, 4]);
  },
});
`,
    });
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [page, date, counts]);

    const published = await makeLive(env, fixture.owner, fixture.app, 1);

    expect(published.version).toBe(1);
  });

  it("pass the App's own tests once the package builder is back from a short outage, a minute on, with no explicit ask: the seals between ask it once", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const [page, server, date] = [await chart(), await maths(), await dates()];
    const files = withFiles(appFiles(page, server), {
      "tests/dates.test.ts": `import { appTest } from "@grasp-os/sdk/app/testing";
import { expect } from "vitest";
import { add } from ${JSON.stringify(date)};
import schema from "../server/schema.ts";

export default appTest(schema, {
  "adds": async () => {
    expect(add(1)).toBe("added 1");
  },
});
`,
    });
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [page, server, date]);
    // Another builder, so the tests' packages are built again.
    await setBuilder({
      version: `outage-${crypto.randomUUID()}`,
      build: { status: 503, body: { unavailable: true } },
    });
    const builds = async (): Promise<number> => {
      const { entryBuilds } = await builderAsked({ entry: date });
      return entryBuilds;
    };
    const start = await builds();
    const down = [
      await failure(async () => await seal(fixture)),
      await failure(async () => await seal(fixture)),
    ];
    const askedDown = (await builds()) - start;
    vi.setSystemTime(Date.now() + builderBackoffMs);
    await setBuilder({ build: null });
    const published = await makeLive(env, fixture.owner, fixture.app, 1);

    expect({ down, askedDown, version: published.version }).toStrictEqual({
      down: ["dependency.unchecked", "dependency.unchecked"],
      askedDown: 1,
      version: 1,
    });
  });

  it("pass the App's own tests calling its server code that loads a 7 MiB package, as it is published: the suite and the function it calls each read the package's text only as their isolate starts, neither waiting on the other", async () => {
    const [page, server] = [await chart(), await mathsOf(7 * 1024 * 1024)];
    const files = withFiles(appFiles(page, server), {
      "tests/maths.test.ts": doublingSuite,
    });
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [page, server]);

    const published = await makeLive(env, fixture.owner, fixture.app, 1);

    expect(published.version).toBe(1);
  });

  it("pass the App's own tests once the package builder changed since the version was sealed, its server code and tests loading 5.5 MiB of package files then and 5.6 MiB now: its tests run as they were sealed, with the files they were sealed with", async () => {
    const server = await maths();
    // Every server build answered with files of these sizes, other bytes
    // under each builder.
    await setBuilder({ large: { bytes: 5.5 * 1024 * 1024 } });
    const files = withFiles(appFiles(server, server), {
      "src/routes/index.tsx": showing("const shown = 1;"),
      "server/points.ts": `import { v } from "@grasp-os/sdk/app";
import { query } from "@server/_generated/server";
import size from ${JSON.stringify(server)};

export const doubled = query({
  args: { n: v.number() },
  returns: v.number(),
  handler: async (_ctx, args) => args.n * 2 + (size > 0 ? 0 : 1),
});
`,
      "tests/maths.test.ts": `import { appTest } from "@grasp-os/sdk/app/testing";
import { api } from "@server/_generated/api";
import { expect } from "vitest";
import size from ${JSON.stringify(server)};
import schema from "../server/schema.ts";

export default appTest(schema, {
  "doubles, its package loaded here too": async (t) => {
    const owner = t.withIdentity({ name: "Ada" });
    expect([size > 0, await owner.query(api.points.doubled, { n: 21 })]).toStrictEqual([true, 42]);
  },
});
`,
    });
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [server]);
    await seal(fixture);
    // A release of the platform since, with another package builder.
    await released();
    await setBuilder({
      version: `after-seal-${crypto.randomUUID()}`,
      large: { bytes: Math.round(5.6 * 1024 * 1024) },
    });

    const published = await makeLive(env, fixture.owner, fixture.app, 1);

    expect(published.version).toBe(1);
  });

  it("pass the App's own tests once another version of a package it imports was approved since the version was sealed: its tests run with the package as it was sealed", async () => {
    const page = await chart();
    const server = named("words");
    const wordsOf = async (version: string, word: string): Promise<void> => {
      await publish({
        name: server,
        version,
        manifest: { type: "module", main: "index.js", license: "MIT" },
        files: {
          "index.js": `export const double = (n) => n * 2;\nexport const reach = async () => "";\nexport const word = ${JSON.stringify(word)};`,
        },
      });
    };
    await wordsOf("1.0.0", "sealed");
    const files = withFiles(appFiles(page, server), {
      "tests/words.test.ts": `import { appTest } from "@grasp-os/sdk/app/testing";
import { expect } from "vitest";
import { word } from ${JSON.stringify(server)};
import schema from "../server/schema.ts";

export default appTest(schema, {
  "says the word it was sealed with": async () => {
    expect(word).toBe("sealed");
  },
});
`,
    });
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [page, server]);
    await seal(fixture);
    // Another version of it published and approved since.
    await wordsOf("1.1.0", "approved since");
    await approved(fixture, [page, server]);

    const published = await makeLive(env, fixture.owner, fixture.app, 1);

    expect(published.version).toBe(1);
  });

  it("load in its server code only the package files its own imports reach, none of a package only its tests import", async () => {
    const [page, server, date] = [await chart(), await maths(), await dates()];
    const files = withFiles(appFiles(page, server), {
      "tests/maths.test.ts": `import { appTest } from "@grasp-os/sdk/app/testing";
import { expect } from "vitest";
import { add } from ${JSON.stringify(date)};
import schema from "../server/schema.ts";

export default appTest(schema, {
  "adds": async () => {
    expect(add(1)).toBe("added 1");
  },
});
`,
    });
    const fixture = await appWith(files, "Charts");
    await withTypes(fixture, [page, server, date]);

    const built = await inspectAppCode(env, files.files, fixture.app);
    const loaded = await Promise.all(
      Object.values(built.ok ? built.packages : {}).map(async ({ sha256 }) => {
        const file = await env.FILES.get(packageFileKey(sha256));
        return (await file?.text()) ?? "";
      })
    );

    // The maths package is one module, its entry's file all it reaches.
    expect({
      files: loaded.length,
      maths: loaded.some((text) => text.includes("example.com")),
      dates: loaded.some(
        (text) => text.includes("added ") || text.includes("polyfill kept")
      ),
    }).toStrictEqual({ files: 1, maths: true, dates: false });
  });

  it("seal again once the files its server code loads were lost, its tests importing a package its server code doesn't: the manifest that named them forgotten, the builder asked again, never stuck", async () => {
    const [page, server, date] = [
      await chart(),
      await mathsOf(64 * 1024),
      await dates(),
    ];
    const files = withFiles(appFiles(page, server), {
      "tests/maths.test.ts": `import { appTest } from "@grasp-os/sdk/app/testing";
import { expect } from "vitest";
import { add } from ${JSON.stringify(date)};
import schema from "../server/schema.ts";

export default appTest(schema, {
  "adds": async () => {
    expect(add(1)).toBe("added 1");
  },
});
`,
    });
    const fixture = await appWith(files, "Charts");
    await withTypes(fixture, [page, server, date]);
    const built = await inspectAppCode(env, files.files, fixture.app);
    // Lost where core keeps the builder's files, their manifest still
    // kept: the files of its server code's packages.
    const lost = built.ok ? Object.values(built.packages) : [];
    await Promise.all(
      lost.map(async ({ sha256 }) => {
        await env.FILES.delete(packageFileKey(sha256));
      })
    );
    // Its server code changed where no import is, as its next version:
    // its seal reads them.
    await commitDefined(
      env,
      fixture.owner,
      fixture.app,
      withFiles(files, {
        "server/points.ts": `${files.files["server/points.ts"] ?? ""}\n// Changed.\n`,
      })
    );
    const first = await failure(async () => await seal(fixture, 2));
    const second = await failure(async () => await seal(fixture, 2));

    expect({ lost: lost.length > 0, first, second }).toStrictEqual({
      lost: true,
      first: "dependency.unchecked",
      second: "ok",
    });
  });

  it("recover from a file of their packages found gone one report at a time: reports while the builder is down ask it once a minute, and once it is up one build lands", async () => {
    const [page, server] = [await chart(), await mathsOf(64 * 1024)];
    const files = appFiles(page, server);
    const fixture = await appWith(files, "Charts");
    await withTypes(fixture, [page, server]);
    const before = await previewed(fixture);
    const built = await inspectAppCode(env, files.files, fixture.app);
    const preview = appPreview(env, appIdSchema.parse(fixture.app));
    const asked = async (): Promise<number> => {
      const { entryBuilds } = await builderAsked({ entry: server });
      return entryBuilds;
    };
    // Reports of a file its server code loads gone, as calls in as many
    // isolates make them at once, then the build they start.
    const reported = async (times: number): Promise<void> => {
      await Promise.all(
        Array.from({ length: times }, async () => {
          await preview.packageFilesGone([built.packagesManifest]);
        })
      );
      await preview.prepare();
    };
    await setBuilder({ build: { status: 503, body: "Unavailable." } });
    const down = await asked();
    await reported(3);
    await reported(3);
    const whileDown = (await asked()) - down;
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    let whileUp: number;
    let after: unknown;
    try {
      vi.setSystemTime(Date.now() + builderBackoffMs);
      await setBuilder({ build: null });
      const up = await asked();
      await reported(3);
      whileUp = (await asked()) - up;
      after = await previewed(fixture);
    } finally {
      vi.useRealTimers();
    }

    expect({ before, whileDown, whileUp, after }).toStrictEqual({
      before: { ok: true, value: 42 },
      whileDown: 1,
      whileUp: 1,
      after: { ok: true, value: 42 },
    });
  });

  it("recover from a file their server code loads found gone by calls in a row with one recovery: the manifest forgotten once and the draft built once, each call during that build told the App is still being prepared, the call after it answered", async () => {
    const [page, server] = [await chart(), await mathsOf(64 * 1024)];
    const files = appFiles(page, server);
    const fixture = await appWith(files, "Charts");
    await withTypes(fixture, [page, server]);
    const built = await inspectAppCode(env, files.files, fixture.app);
    // Swept before any call started its server code: the first call reads
    // them.
    await env.FILES.delete(
      Object.values(built.ok ? built.packages : {}).map(({ sha256 }) =>
        packageFileKey(sha256)
      )
    );
    // The deletes of the manifest that named them, and the builds kept.
    const counted = { forgotten: 0, built: 0 };
    const { FILES: kept } = env;
    env.FILES = new Proxy(kept, {
      get: (target, property): unknown => {
        if (property === "delete") {
          return async (...args: Parameters<typeof target.delete>) => {
            counted.forgotten += Number(
              [args[0]].flat().includes(built.packagesManifest ?? "")
            );
            await target.delete(...args);
          };
        }
        const value: unknown = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    // oxlint-disable-next-line typescript/unbound-method -- called with its results below
    const { keep } = PreviewResults.prototype;
    const keeps = vi
      .spyOn(PreviewResults.prototype, "keep")
      .mockImplementation(function keptResult(
        this: PreviewResults<unknown>,
        ...args: Parameters<PreviewResults<unknown>["keep"]>
      ) {
        counted.built += 1;
        keep.apply(this, args);
      });
    onTestFinished(() => {
      keeps.mockRestore();
      env.FILES = kept;
    });
    const calls = await withBuilderHeld(async ({ reached, release }) => {
      const first = callErrorOf(await previewCalled(fixture));
      // The build the first call's recovery began asks the builder for
      // them again, held there: the second call comes as it builds.
      await reached();
      const second = callErrorOf(await previewCalled(fixture));
      await release();
      return { first, second };
    });
    await appPreview(env, fixture.app).prepare();

    expect({
      ...calls,
      ...counted,
      after: await previewed(fixture),
    }).toStrictEqual({
      first: "page.build_slow",
      second: "page.build_slow",
      forgotten: 1,
      built: 1,
      after: { ok: true, value: 42 },
    });
  });

  it("keep running a preview's calls once the files of its packages were swept: its started isolate reads none of them again, nothing built again", async () => {
    const [page, server] = [await chart(), await mathsOf(64 * 1024)];
    const fixture = await appWith(appFiles(page, server), "Charts");
    // Its approval's own build run to its end here: nothing of it lands
    // after.
    await withTypes(fixture, [page, server]);
    const before = await previewed(fixture);
    await packageFilesSwept();
    // Builds that ask for its server code's package alone.
    const { entryBuilds: asked } = await builderAsked({ entry: server });
    const after = await previewed(fixture);
    const { entryBuilds: askedAfter } = await builderAsked({ entry: server });

    expect({ before, after, asked: askedAfter - asked }).toStrictEqual({
      before: { ok: true, value: 42 },
      after: { ok: true, value: 42 },
      asked: 0,
    });
  });

  it("refuse a preview's calls once a package its shown build bundles is revoked as malware", async () => {
    const [page, server] = [await chart(), await maths()];
    const fixture = await appWith(appFiles(page, server), "Charts");
    const request = await approved(fixture, [page, server]);
    await seal(fixture);
    await makeLive(env, fixture.owner, fixture.app, 1);
    const approvedAnswer = await previewed(fixture);
    await reportToOsv(server, "1.0.0", "MAL-2026-50003");
    await rescannedUntil(request.id, rescanDue());
    // The rescan builds the preview again in the background: a call before
    // that let go of the build was refused by its release's check instead
    // (`dependency.revoked`). Its build, joined or after it, lets go.
    await appPreview(env, fixture.app).prepare();

    expect({
      approved: approvedAnswer,
      revoked: await failure(async () => await previewed(fixture)),
    }).toStrictEqual({
      approved: { ok: true, value: 42 },
      // The build that bundles it is let go of, and nothing that bundles
      // it builds in its place: nothing of it runs.
      revoked: "page.build_failed",
    });
  });

  it("let go of a preview's build once a package its server code alone bundles is revoked as malware, as one its pages bundle", async () => {
    const server = await maths();
    const fixture = await appWith(
      withFiles(appFiles(server, server), {
        "src/routes/index.tsx": showing("const shown = 1;"),
      }),
      "Charts"
    );
    const request = await approved(fixture, [server]);
    await seal(fixture);
    await makeLive(env, fixture.owner, fixture.app, 1);
    const approvedAnswer = await previewed(fixture);
    await reportToOsv(server, "1.0.0", "MAL-2026-50004");
    await rescannedUntil(request.id, rescanDue());
    await appPreview(env, fixture.app).prepare();

    expect({
      approved: approvedAnswer,
      revoked: await failure(async () => await previewed(fixture)),
    }).toStrictEqual({
      approved: { ok: true, value: 42 },
      revoked: "page.build_failed",
    });
  });

  it("refuse a mutation's commit once a package its release bundles is revoked as malware while it runs: nothing is written", async () => {
    const [page, server] = [await chart(), await maths()];
    const fixture = await appWith(
      withFiles(appFiles(page, server), {
        "server/points.ts": `import { v } from "@grasp-os/sdk/app";
import { mutation, query } from "@server/_generated/server";
import { double } from ${JSON.stringify(server)};

export const doubled = query({
  args: { n: v.number() },
  returns: v.number(),
  handler: async (_ctx, args) => double(args.n),
});

export const add = mutation({
  args: { n: v.number() },
  returns: v.id("points"),
  handler: async (ctx, args) => await ctx.db.insert("points", { n: double(args.n) }),
});
`,
      }),
      "Charts"
    );
    const request = await approved(fixture, [page, server]);
    await seal(fixture);
    await makeLive(env, fixture.owner, fixture.app, 1);
    // The release verified in this isolate, as on any later call.
    await expect(
      calledAs(
        fixture.owner,
        fixture.app,
        { name: "points.doubled", kind: "query" },
        { n: 1 }
      )
    ).resolves.toStrictEqual({ ok: true, value: 2 });
    // Revoked once the call was admitted and its handler ran: as the gate
    // before its commit (the release, its packages and the roles in one
    // batch) is sent.
    let revoked = 0;
    const { db } = countingRequests(async (statements) => {
      // The gate's batch: whether the release is in force, first, then
      // the roles.
      if (
        statements.length > 1 &&
        statements[0]?.includes("THEN 'dependency'") === true
      ) {
        revoked += 1;
        await reportToOsv(server, "1.0.0", "MAL-2026-50004");
        await rescannedUntil(request.id, rescanDue());
      }
    });
    const added = await callAppFunction(
      { ...env, DB: db },
      fixture.owner,
      fixture.app,
      JSON.stringify({
        reference: { name: "points.add", kind: "mutation" },
        args: { n: 21 },
      }),
      "workflow"
    );
    const written = await runInDurableObject(
      inJurisdiction(env, env.DATA_STORES).getByName(fixture.store),
      (_store, state) =>
        state.storage.sql
          .exec<{ records: number }>(
            "SELECT count(*) AS records FROM sdk_records"
          )
          .one().records
    );

    expect({ added: added.result, written, revoked }).toMatchObject({
      added: { ok: false, error: { code: "dependency.revoked" } },
      written: 0,
      revoked: 1,
    });
  });

  it("are never made current in a version published before they were revoked as malware: refused, nothing of it run, the App's live version unchanged", async () => {
    const [page, server] = [await chart(), await maths()];
    const fixture = await appWith(appFiles(page, server), "Charts");
    const request = await approved(fixture, [page, server]);
    const release = await seal(fixture);
    // Published, as its build passed while its packages were in force.
    await drizzle(env.DB)
      .update(appVersions)
      .set({ publishedManifestHash: release.manifestHash })
      .where(
        and(eq(appVersions.appId, fixture.app), eq(appVersions.version, 1))
      );
    await reportToOsv(server, "1.0.0", "MAL-2026-50005");
    await rescannedUntil(request.id, rescanDue());
    let refused: unknown;
    try {
      await makeLive(env, fixture.owner, fixture.app, 1);
    } catch (error) {
      refused = error instanceof Error ? error.message : error;
    }
    const live = await appKind.currentVersion(env, fixture.app);
    // Never live: a version made live takes its label as it is.
    const [{ label } = { label: "none read" }] = await drizzle(env.DB)
      .select({ label: appVersions.label })
      .from(appVersions)
      .where(
        and(eq(appVersions.appId, fixture.app), eq(appVersions.version, 1))
      );

    expect({ refused, live, label }).toStrictEqual({
      refused: dependencyErrors.create("dependency.revoked").message,
      live: null,
      label: null,
    });
  });

  it("stop a page opened on a version whose package was revoked as malware, a clean version published since: its calls, its files and its live reads refused in plain words, an action it ran under a key not handed over", async () => {
    const [page, server] = [await chart(), await maths()];
    const builder = await signedInApi(idp, "builder");
    const files = withFiles(appFiles(page, server), {
      "server/points.ts": `import { v } from "@grasp-os/sdk/app";
import { action, query } from "@server/_generated/server";
import { double } from ${JSON.stringify(server)};

export const doubled = query({
  args: { n: v.number() },
  returns: v.number(),
  handler: async (_ctx, args) => double(args.n),
});

export const kept = action({
  args: { n: v.number() },
  returns: v.number(),
  handler: async (_ctx, args) => double(args.n),
});
`,
    });
    const fixture = await appWith(files, "Charts", await builder.api.whoami());
    const request = await approved(fixture, [page, server]);
    await seal(fixture);
    await makeLive(env, fixture.owner, fixture.app, 1);
    const framed = await builder.api.pages.open(fixture.app);
    const loaded = await loadFrame(framed);
    const frame: AppFrame = {
      address: framed.frame.address,
      cookie: loaded?.cookie ?? "",
      build: loaded?.build,
    };
    const key = crypto.randomUUID();
    const before = await frameAnswer(frame, {
      name: "points.kept",
      kind: "action",
      key,
    });
    await reportToOsv(server, "1.0.0", "MAL-2026-50006");
    await rescannedUntil(request.id, rescanDue());
    // The live version bundles it: opened, it says why it can't run.
    const opened = await outcome(builder.api.pages.open(fixture.app));
    // A version with no package at all, made live since.
    const { version: clean } = await commitDefined(
      env,
      fixture.owner,
      fixture.app,
      withFiles(files, {
        "server/points.ts": `import { v } from "@grasp-os/sdk/app";
import { action, query } from "@server/_generated/server";

export const doubled = query({
  args: { n: v.number() },
  returns: v.number(),
  handler: async (_ctx, args) => args.n * 2,
});

export const kept = action({
  args: { n: v.number() },
  returns: v.number(),
  handler: async (_ctx, args) => args.n * 2,
});
`,
        "src/routes/index.tsx": showing("const shown = 1;"),
      })
    );
    await seal(fixture, clean);
    await makeLive(env, fixture.owner, fixture.app, clean);
    // Followed live: refused as it is asked, or in its first push.
    const live: string[] = [];
    const { promise: firstPush, resolve: pushed } =
      Promise.withResolvers<null>();
    try {
      await frameWatch(frame, callOf("points.doubled", "query"), (push) => {
        live.push(String(saidBy(push)));
        pushed(null);
      });
      await firstPush;
    } catch (error) {
      live.push(refusalCode(error));
    }
    const [packageFile = ""] = Object.keys(loaded?.packages ?? {});
    const [ownModule = ""] =
      loaded === null
        ? []
        : appModulesOf(loaded).map((name) => {
            // Asked for by the name it is served under.
            const address = loaded.addresses[name] ?? "";
            return loaded.packageMap[address] ?? address;
          });
    // A page opened on the clean version, taking up the action sent
    // under the same key on the one before.
    const cleanFrame = await enteredFrame(
      await builder.api.pages.open(fixture.app)
    );
    // Its modules' checks, passed as it loaded, kept no longer.
    pastModuleChecks();
    const plain = {
      status: 403,
      text: dependencyErrors.create("dependency.revoked").message,
    };

    expect({
      before,
      opened,
      called: await frameAnswer(frame, {
        name: "points.doubled",
        kind: "query",
      }),
      live,
      packageFile: await served(packageFile, frame.cookie),
      ownModule: await served(ownModule, frame.cookie),
      retaken: await frameAnswer(cleanFrame, {
        name: "points.kept",
        kind: "action",
        key,
      }),
      cleanCalled: await frameAnswer(cleanFrame, {
        name: "points.doubled",
        kind: "query",
      }),
    }).toStrictEqual({
      before: 42,
      opened: "dependency.revoked",
      called: "dependency.revoked",
      live: ["dependency.revoked"],
      packageFile: plain,
      ownModule: plain,
      // It ran, so whether it finished is withheld, and why.
      retaken: "submission.outcome_unknown: dependency.revoked",
      cleanCalled: 42,
    });
  });

  it("stop an open page that asks for nothing more once a package its version was built on is revoked as malware: its live query ends, its client fences on the refusal, and the page around it is told to ask about its build", async () => {
    const [page, server] = [await chart(), await maths()];
    const builder = await signedInApi(idp, "builder");
    const fixture = await appWith(
      withFiles(appFiles(page, server), {
        "server/points.ts": `import { v } from "@grasp-os/sdk/app";
import { query } from "@server/_generated/server";
import { double } from ${JSON.stringify(server)};

export const doubled = query({
  args: { n: v.number() },
  returns: v.number(),
  handler: async (_ctx, args) => double(args.n),
});
`,
      }),
      "Charts",
      await builder.api.whoami()
    );
    const request = await approved(fixture, [page, server]);
    await seal(fixture);
    await makeLive(env, fixture.owner, fixture.app, 1);
    const framed = await builder.api.pages.open(fixture.app);
    const loaded = await loadFrame(framed);
    const frame: AppFrame = {
      address: framed.frame.address,
      cookie: loaded?.cookie ?? "",
      build: loaded?.build,
    };
    // The frame's runtime client, counting what it sends core.
    let sent = 0;
    const network = pageTransport(frame);
    const counted: ClientTransport = {
      call: async (asked) => {
        sent += 1;
        return await network.call(asked);
      },
      watch: async (asked, onSnapshot, onLost) => {
        sent += 1;
        return await network.watch(asked, onSnapshot, onLost);
      },
    };
    const client = new GraspClient(counted);
    const shown = reading(client, { name: "points.doubled" }, { n: 21 });
    // The page around the frame, following the App's version.
    const pushes: AppVersionPush[] = [];
    const followed = await builder.api.pages.watchVersion(
      fixture.app,
      (push) => {
        pushes.push(push);
      }
    );
    const looked = (from: number): boolean =>
      pushes
        .slice(from)
        .some((push) => push.type === "current" && push.recheck);
    await eventually(() => {
      expect({ value: shown.now().value, looked: looked(0) }).toStrictEqual({
        value: 42,
        looked: true,
      });
    });
    const [sentBefore, pushedBefore] = [sent, pushes.length];

    await reportToOsv(server, "1.0.0", "MAL-2026-50007");
    await rescannedUntil(request.id, rescanDue());

    await eventually(() => {
      expect({
        fencedBy: clientInternals(client).fencedBy()?.code,
        told: looked(pushedBefore),
      }).toStrictEqual({ fencedBy: "dependency.revoked", told: true });
    });
    expect({
      shows: shown.now().error?.code,
      value: shown.now().value,
      // What the page then asks of the build it runs.
      delivery: await builder.api.pages.delivery(
        fixture.app,
        markedBuild(frame)
      ),
      sent: sent - sentBefore,
    }).toStrictEqual({
      shows: "dependency.revoked",
      value: undefined,
      delivery: "blocked",
      sent: 0,
    });
    shown.stop();
    await followed.release();
  });

  it("tell an App whose release is built on a graph when the graph is revoked again, though only another App's approval had kept it in force", async () => {
    const [page, server] = [await chart(), await maths()];
    const files = appFiles(page, server);
    const recorded = await appWith(files, "Charts");
    const kept = await appWith(files, "Charts");
    const request = await approved(recorded, [page, server]);
    await seal(recorded);
    await makeLive(env, recorded.owner, recorded.app, 1);
    const other = await approved(kept, [page, server]);
    await reportToOsv(server, "1.0.0", "MAL-2026-50008");
    await rescannedUntil(request.id, rescanDue());
    // The other App approves the same graph again (its row copied, in
    // force and due a scan): the release built on it is in force again.
    const columns = await env.DB.prepare(
      "SELECT name FROM pragma_table_info('dependency_requests')"
    ).all<{ name: string }>();
    const names = columns.results.map((column) => column.name);
    const placed: Readonly<Record<string, string>> = {
      id: "?1",
      status: "'approved'",
      ended_at: "NULL",
      ended_reason: "NULL",
      malware_checked_at: "NULL",
      malware_attempted_at: "NULL",
    };
    await env.DB.prepare(
      `INSERT INTO dependency_requests (${names.join(", ")}) SELECT ${names.map((column) => placed[column] ?? column).join(", ")} FROM dependency_requests WHERE id = ?2`
    )
      .bind(crypto.randomUUID(), other.id)
      .run();
    const inForceAgain = await calledAs(
      recorded.owner,
      recorded.app,
      { name: "points.doubled", kind: "query" },
      { n: 21 }
    );
    const { namespace, told } = tellingOf(env.APPS);

    await rescanPackages({ ...env, APPS: namespace }, rescanDue());

    expect({
      sameGraph: request.graphHash === other.graphHash,
      inForceAgain: inForceAgain.ok,
      told: [recorded.app, kept.app].filter((app) => told.has(app)),
    }).toStrictEqual({
      sameGraph: true,
      inForceAgain: true,
      told: [recorded.app, kept.app],
    });
  });

  it("are no longer loaded, built or served once revoked as malware", async () => {
    const [page, server] = [await chart(), await maths()];
    const files = appFiles(page, server);
    const fixture = await appWith(files, "Charts");
    const request = await approved(fixture, [page, server]);
    await seal(fixture);
    await makeLive(env, fixture.owner, fixture.app, 1);
    await reportToOsv(server, "1.0.0", "MAL-2026-50001");
    await rescannedUntil(request.id, rescanDue());

    const called = await calledAs(
      fixture.owner,
      fixture.app,
      { name: "points.doubled", kind: "query" },
      { n: 21 }
    );
    const pages = await buildPages(env, files.files, fixture.app);

    expect({ called, rebuilt: pages.ok }).toMatchObject({
      called: { ok: false, error: { code: "dependency.revoked" } },
      rebuilt: false,
    });
  });
});
