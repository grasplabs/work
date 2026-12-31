import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { appKind, draftDefinition } from "../src/apps/apps.ts";
import { filesOf } from "../src/apps/drafts/drafts.ts";
import { draftRelease } from "../src/apps/drafts/runs.ts";
import { draftSealKey } from "../src/apps/drafts/seals.ts";
import type { DraftState } from "../src/apps/drafts/store.ts";
import { readCache, writeCache } from "../src/apps/versions/build-cache.ts";
import { appCodeAndTestFiles } from "../src/apps/versions/builds.ts";
import { builderBackoffMs } from "../src/packages/builder-backoff.ts";
import { decideDependency } from "../src/packages/requests.ts";
import { resolveDependencies } from "../src/packages/resolve.ts";
import { testApp } from "./app-definitions.ts";
import { mockIdp } from "./idp.ts";
import {
  named,
  publish,
  reportToOsv,
  rescanDue,
  rescannedUntil,
} from "./npm.ts";
import { builderAsked, setBuilder } from "./package-builder.ts";
import { livePushes, notesFiles, previewDraftsOf } from "./preview-drafts.ts";
import {
  outcome,
  previewCall,
  previewFrame,
  previewOf,
  previewWatch,
} from "./previews.ts";
import { withSandbox } from "./sandbox-holds.ts";
import { appWith } from "./sealed-apps.ts";
import type { Fixture } from "./sealed-apps.ts";

// A draft App sealed once for what decides it (apps/drafts/seals.ts): by its
// preview object, for every caller, and kept in R2, signed. Two asks in
// this one isolate share nothing but the object and R2, as two isolates
// do. The sandbox is counted, and held where a test needs a seal under
// way, at its inspection of the draft's code, the one step of a seal no
// cache answers.

const idp = mockIdp();
const { setUp } = previewDraftsOf(idp);

/** What App `app`'s preview object is asked to seal of `draft`, as its callers ask. */
const sealOf = async (app: Fixture["app"], draft: DraftState) => {
  const held = await draftDefinition(env, app, draft);
  if (held === null) {
    throw new Error("The draft holds nothing to seal.");
  }
  return {
    version: (draft.base ?? 0) + 1,
    files: appCodeAndTestFiles(
      Object.fromEntries(await filesOf(env, appKind, app, draft))
    ),
    definition: held.definition,
  };
};

/** Restarts App `app`'s preview object, as a deploy does. */
const restart = async (app: Fixture["app"]): Promise<void> => {
  await runInDurableObject(previewOf(app), (_instance, state) => {
    state.abort("Restarted by the test");
  }).catch(() => {
    // Aborting fails the call that aborted: that is the restart.
  });
};

/**
 * App `app`'s draft as its preview shows it, sealed nowhere: the seal its
 * last change started (`AppPreview`'s `#revised`) waited for, then taken
 * out of R2, and the preview object restarted, as when a seal was never
 * made or was swept. This isolate never sealed it as a caller.
 */
const unsealed = async (app: Fixture["app"]) => {
  const draft = await previewOf(app).draft();
  const seal = await sealOf(app, draft);
  const key = await draftSealKey(env, { app, ...seal });
  await previewOf(app)
    .seal(seal)
    .catch(() => "the draft's own failure");
  await env.FILES.delete(key);
  await restart(app);
  return { draft, seal, key };
};

/** A Notes App of a new builder's, released, its draft sealed nowhere. */
const notes = async () => {
  const fixture = await appWith(notesFiles(crypto.randomUUID()), "Notes");
  return { ...fixture, ...(await unsealed(fixture.app)) };
};

/** What the test reads of a sealed draft's entry (apps/drafts/seals.ts). */
const entrySchema = z.looseObject({
  manifestHash: z.string(),
  artifacts: z.record(z.string(), z.string()),
});

/** The code of what `run` threw, or what it answered. */
const codeOf = async (run: Promise<unknown>): Promise<unknown> => {
  try {
    return await run;
  } catch (error) {
    return z.object({ code: z.string() }).parse(error).code;
  }
};

/** A call of the notes' titles, as a page sends it. */
const titles = JSON.stringify({
  reference: { name: "notes.titles", kind: "query" },
  args: {},
});

describe("a draft's seal", { timeout: 180_000 }, () => {
  it("is made as the draft changes, so a call of it seals nothing", async () => {
    const { builder, app, revision, write } = await setUp();
    const { socket } = await previewFrame(builder, app);
    await write(
      {
        "server/notes.ts":
          notesFiles(crypto.randomUUID()).files["server/notes.ts"] ?? "",
      },
      revision
    );
    const seal = await sealOf(app, await previewOf(app).draft());
    const key = await draftSealKey(env, { app, ...seal });
    // Nobody asked for it: the write did.
    await vi.waitFor(
      async () => {
        await expect(readCache(env, key)).resolves.toBeDefined();
      },
      { timeout: 120_000 }
    );

    const { called, inspections } = await withSandbox({}, async (sandbox) => ({
      called: outcome(await previewCall(builder, app, titles, socket)),
      inspections: sandbox.inspections(),
    }));

    expect({ called, inspections }).toStrictEqual({
      called: [],
      inspections: 0,
    });
  });

  it("is made once for every caller that asks at once", async () => {
    const { app, draft } = await notes();

    const { hashes, inspections } = await withSandbox({}, async (sandbox) => {
      const sealed = await Promise.all([
        draftRelease(env, app, draft),
        draftRelease(env, app, draft),
      ]);
      return {
        hashes: new Set(sealed.map((release) => release?.manifestHash)).size,
        inspections: sandbox.inspections(),
      };
    });

    expect({ hashes, inspections }).toStrictEqual({
      hashes: 1,
      inspections: 1,
    });
  });

  it("is kept across a deploy that changes nothing of the toolchain: nothing is sealed again", async () => {
    const { app } = await setUp();
    const draft = await previewOf(app).draft();
    await draftRelease(env, app, draft);
    const { CF_VERSION_METADATA: version } = env;
    env.CF_VERSION_METADATA = {
      id: crypto.randomUUID(),
      tag: "",
      timestamp: "",
    };
    let inspections: number;
    try {
      inspections = await withSandbox({}, async (sandbox) => {
        await draftRelease(env, app, draft);
        return sandbox.inspections();
      });
    } finally {
      env.CF_VERSION_METADATA = version;
    }

    expect(inspections).toBe(0);
  });

  it("goes with its App: the preview's discard deletes every seal of it", async () => {
    const { app, seal, key } = await notes();
    await previewOf(app).seal(seal);
    const before = await readCache(env, key);

    await previewOf(app).discard();
    const listed = await env.FILES.list({
      prefix: key.slice(0, key.lastIndexOf("/") + 1),
    });

    expect({
      before: before !== undefined,
      after: await readCache(env, key),
      listed: listed.objects.length,
    }).toStrictEqual({ before: true, after: undefined, listed: 0 });
  });

  it("is read back from R2 once the object that made it restarted, sealing nothing", async () => {
    const { app, draft, seal } = await notes();
    const made = await previewOf(app).seal(seal);
    await restart(app);

    const { release, kept, inspections } = await withSandbox(
      {},
      async (sandbox) => ({
        release: await draftRelease(env, app, draft),
        kept: await previewOf(app).seal(seal),
        inspections: sandbox.inspections(),
      })
    );

    expect({
      same:
        release?.manifestHash ===
        entrySchema.parse(JSON.parse(made)).manifestHash,
      kept: kept === made,
      inspections,
    }).toStrictEqual({ same: true, kept: true, inspections: 0 });
  });

  it("is made again by the next call once the object restarted under it", async () => {
    const { app, draft, key } = await notes();

    const { release, inspections } = await withSandbox(
      { hold: "inspection" },
      async (sandbox) => {
        const asked = draftRelease(env, app, draft);
        await sandbox.reached();
        // Its seal is cut short: the call is made again, of the object as
        // it wakes, and nothing of the first seal was kept.
        await restart(app);
        sandbox.release();
        const sealed = await asked;
        return { release: sealed, inspections: sandbox.inspections() };
      }
    );

    expect({
      app: release?.manifest.resourceId,
      inspections,
      kept: (await readCache(env, key)) !== undefined,
    }).toStrictEqual({ app, inspections: 2, kept: true });
  });

  it("of a draft whose code throws as it registers is never run: its calls and live queries run the build the preview shows, sealing nothing", async () => {
    const { builder, app, revision, write } = await setUp();
    const { socket } = await previewFrame(builder, app);
    await write(
      {
        "server/notes.ts": `${notesFiles("throws").files["server/notes.ts"] ?? ""}\nthrow new Error("The notes don't register.");\n`,
      },
      revision
    );

    const { answers, inspections } = await withSandbox({}, async (sandbox) => {
      const live = livePushes();
      await previewWatch(builder, app, titles, live.push, socket);
      const burst = await Promise.all(
        Array.from({ length: 5 }, async () =>
          outcome(await previewCall(builder, app, titles, socket))
        )
      );
      await live.until((latest) => {
        expect(latest?.result).toStrictEqual({ ok: true, value: [] });
      });
      return {
        answers: new Set(burst.map((answer) => JSON.stringify(answer))),
        inspections: sandbox.inspections(),
      };
    });

    expect({ answers: [...answers], inspections }).toStrictEqual({
      answers: ["[]"],
      inspections: 0,
    });
  });

  it("kept in R2 but changed is never run: it is sealed again in its place", async () => {
    const evil = "globalThis.changed = true;";
    /**
     * What a Notes App's draft runs once `change` changed its kept seal
     * (`entry`, its text changed to run `evil`), and how often it was
     * inspected; and what is kept after.
     */
    const changedThen = async (
      change: (key: string, changed: string) => Promise<void>
    ) => {
      const { app, draft, seal, key } = await notes();
      const made = await previewOf(app).seal(seal);
      const entry = entrySchema.parse(JSON.parse(made));
      const [sha256, code] = Object.entries(entry.artifacts).find(([, text]) =>
        text.includes("titles")
      ) ?? ["", ""];
      await change(
        key,
        JSON.stringify({
          ...entry,
          artifacts: { ...entry.artifacts, [sha256]: `${code}\n${evil}` },
        })
      );
      return await withSandbox({}, async (sandbox) => {
        await restart(app);
        const release = await draftRelease(env, app, draft);
        return {
          ran: Object.values(release?.modules ?? {}).some((module) =>
            module.includes(evil)
          ),
          inspections: sandbox.inspections(),
          kept: (await readCache(env, key)) === made,
        };
      });
    };

    // Changed in the bucket, under the MAC of what core wrote.
    const forged = await changedThen(async (key, changed) => {
      const stored = await env.FILES.get(key);
      const mac = stored?.customMetadata?.mac ?? "";
      await stored?.body.cancel();
      await env.FILES.put(key, changed, { customMetadata: { mac } });
    });
    // Changed, and signed as core signs: a byte its manifest's hash refuses.
    const signed = await changedThen(async (key, changed) => {
      await writeCache(env, key, changed);
    });

    expect({ forged, signed }).toStrictEqual({
      forged: { ran: false, inspections: 1, kept: true },
      signed: { ran: false, inspections: 1, kept: true },
    });
  });
});

/** Server code importing `server`, a package of npm's: its arithmetic. */
const packagedFiles = (server: string) =>
  testApp(
    {},
    {
      "server/sums.ts": `import { v } from "@grasp-os/sdk/app";
import { query } from "@server/_generated/server";
import { double } from ${JSON.stringify(server)};

export const doubled = query({
  args: { n: v.number() },
  returns: v.number(),
  handler: async (_ctx, args) => double(args.n),
});
`,
    }
  );

/** A package for server code: arithmetic. */
const maths = async (): Promise<string> => {
  const name = named("maths");
  await publish({
    name,
    version: "1.0.0",
    manifest: { type: "module", main: "index.js", license: "MIT" },
    files: { "index.js": "export const double = (n) => n * 2;" },
  });
  return name;
};

/** `packages` asked for App `fixture` by its builder, and approved by them. */
const approved = async ({ owner, app }: Fixture, packages: string[]) => {
  const request = await resolveDependencies(env, owner, {
    app,
    purpose: "Double the numbers.",
    dependencies: packages.map((name) => ({ name, range: "^1.0.0" })),
  });
  await decideDependency(env, owner, request.id, {
    approved: true,
    graphHash: request.graphHash,
  });
  // The build of the preview the approval starts, waited for.
  await previewOf(app).prepare();
  return request;
};

describe("a draft's seal of an App with packages", { timeout: 180_000 }, () => {
  it("is made again for a new approval, and never runs a revoked one", async () => {
    const server = await maths();
    const fixture = await appWith(packagedFiles(server), "Sums");
    const first = await approved(fixture, [server]);
    const { app } = fixture;
    const sealed = await draftRelease(env, app, await previewOf(app).draft());
    // The same packages and another: a graph of its own.
    const other = await maths();
    const second = await approved(fixture, [server, other]);
    const { draft } = await unsealed(app);

    const { resealed, again, inspections } = await withSandbox(
      {},
      async (sandbox) => ({
        resealed: await draftRelease(env, app, draft),
        again: await draftRelease(env, app, draft),
        inspections: sandbox.inspections(),
      })
    );
    const keyNow = async (): Promise<string> =>
      await draftSealKey(env, { app, ...(await sealOf(app, draft)) });
    const bundling = (await readCache(env, await keyNow())) ?? "";
    await reportToOsv(server, "1.0.0", "MAL-2026-50002");
    await rescannedUntil(second.id, rescanDue());
    // Revoked, it is no approval: the draft's code, sealed again, can't
    // import it.
    const unapproved = await codeOf(draftRelease(env, app, draft));
    // A seal that bundles it, kept under the key of the App as it is now,
    // loads, and is refused all the same.
    await writeCache(env, await keyNow(), bundling);
    const revoked = await codeOf(draftRelease(env, app, draft));

    expect({
      graphs: first.graphHash === second.graphHash,
      resealed: resealed?.manifestHash === sealed?.manifestHash,
      again: again?.manifestHash === resealed?.manifestHash,
      inspections,
      unapproved,
      revoked,
    }).toStrictEqual({
      graphs: false,
      resealed: false,
      again: true,
      inspections: 1,
      unapproved: "version.build_failed",
      revoked: "dependency.revoked",
    });
  });

  it("is made once the package builder is back from a short outage, a minute on, with no explicit ask: the calls between ask it nothing", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const server = await maths();
    const fixture = await appWith(packagedFiles(server), "Sums");
    await approved(fixture, [server]);
    const { app } = fixture;
    const draft = await previewOf(app).draft();
    // Another builder, so its server code's packages are built again.
    await setBuilder({
      version: `outage-${crypto.randomUUID()}`,
      build: { status: 503, body: { unavailable: true } },
    });
    const builds = async (): Promise<number> => {
      const { entryBuilds } = await builderAsked({ entry: server });
      return entryBuilds;
    };
    const start = await builds();
    const down = [
      await codeOf(draftRelease(env, app, draft)),
      await codeOf(draftRelease(env, app, draft)),
    ];
    const askedDown = (await builds()) - start;
    vi.setSystemTime(Date.now() + builderBackoffMs);
    await setBuilder({ build: null });
    const back = await draftRelease(env, app, draft);

    expect({
      down,
      askedDown,
      back: back?.manifestHash === undefined ? "none" : "sealed",
      asked: (await builds()) - start - askedDown,
    }).toStrictEqual({
      down: ["dependency.unchecked", "dependency.unchecked"],
      askedDown: 1,
      back: "sealed",
      asked: 1,
    });
  });

  it("is made again for another package builder, with no new approval", async () => {
    const server = await maths();
    const fixture = await appWith(packagedFiles(server), "Sums");
    await approved(fixture, [server]);
    const { app } = fixture;
    const draft = await previewOf(app).draft();
    const keyNow = async (): Promise<string> =>
      await draftSealKey(env, { app, ...(await sealOf(app, draft)) });
    const before = await keyNow();
    const same = await keyNow();
    const sealed = await draftRelease(env, app, draft);
    await setBuilder({ version: "another" });
    const after = await keyNow();
    const { resealed, inspections } = await withSandbox(
      {},
      async (sandbox) => ({
        resealed: await draftRelease(env, app, draft),
        inspections: sandbox.inspections(),
      })
    );

    // Its packages' files are another builder's: a seal of the one before
    // names files this one never made.
    expect({
      same: same === before,
      another: after === before,
      resealed: resealed?.manifestHash,
      inspections,
    }).toStrictEqual({
      same: true,
      another: false,
      resealed: sealed?.manifestHash,
      inspections: 1,
    });
  });
});
