import { appErrors } from "@grasp-os/shared/apps";
import { draftCheckMaxProblems } from "@grasp-os/shared/drafts";
import { isExpectedError } from "@grasp-os/shared/errors";
import type { AppId } from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { draftOf, saveDraft } from "../src/app-drafted.ts";
import { addMember, removeMember } from "../src/app-members.ts";
import { appSteps } from "../src/app-publish.ts";
import { loadRelease, sealRelease } from "../src/app-releases.ts";
import { activateVersion, appKind, findApp } from "../src/apps.ts";
import type { Acting } from "../src/auth/identity.ts";
import { publish, restoreVersion } from "../src/publish.ts";
import { revokeRelease } from "../src/release-retention.ts";
import { testApp, withFiles } from "./app-definitions.ts";
import type { TestApp, TestSource } from "./app-definitions.ts";
import {
  commitDefined,
  failingDb,
  markPublished,
  racingDb,
  setRole,
} from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { makeLive } from "./live-version.ts";
import { appWith, artifactKey, failure, person } from "./sealed-apps.ts";

// Publishing (app-publish.ts), from its threat model: no path makes code
// current that didn't pass. Each way it could fail, broken on purpose: a
// base that changed, a build or a test that fails, two publishes at once,
// a crash midway, bytes changed in storage, and someone without the right.

/** An App of spec 8's layout answering `greeting`. */
const helloFiles = (greeting = "hello"): TestApp =>
  testApp(
    { tables: {} },
    {
      "server/hello.ts": `import { v } from "@grasp-os/sdk/app";
import { query } from "@server/_generated/server";

export const hello = query({
  args: {},
  returns: v.string(),
  handler: () => ${JSON.stringify(greeting)},
});
`,
    }
  );

/** An App test of `helloFiles` expecting `greeting`. */
const helloTest = (greeting: string): Record<string, string> => ({
  "tests/hello.test.ts": `import { appTest } from "@grasp-os/sdk/app/testing";
import { api } from "@server/_generated/api";
import { expect } from "vitest";
import schema from "../server/schema.ts";

export default appTest(schema, {
  "says ${greeting}": async (t) => {
    const reader = t.withIdentity({ name: "reader" });
    expect(await reader.query(api.hello.hello, {})).toBe(${JSON.stringify(greeting)});
  },
});
`,
});

/** Commits `files` as `app`'s next version, by `by`: its number. */
const committed = async (
  by: Acting & Identity,
  app: AppId,
  files: TestSource
): Promise<number> => {
  const { version } = await commitDefined(env, by, app, files);
  return version;
};

/** `app`'s current version. */
const currentOf = async (app: AppId): Promise<number | null> => {
  const { currentVersion } = await findApp(env, app);
  return currentVersion;
};

/**
 * Whether `version` of `app` names the release its publish tested
 * (`published_manifest_hash`), which is what published means.
 */
const publishedOf = async (app: AppId, version: number): Promise<unknown> => {
  const row = await env.DB.prepare(
    "SELECT published_manifest_hash AS hash FROM app_versions WHERE app_id = ? AND version = ?"
  )
    .bind(app, version)
    .first<{ hash: string | null }>();
  return row === null ? undefined : row.hash !== null;
};

/** The audit entries of `app` that say a publish of it failed: none. */
const failuresAudited = async (app: AppId): Promise<unknown[]> => {
  const events = await allEvents();
  return events.filter(
    ({ action, target }) => target?.id === app && action.includes("fail")
  );
};

/** What the audit log says of publishing `app`: each entry's action and version. */
const publishingOf = async (app: AppId): Promise<unknown[][]> => {
  const events = await allEvents();
  return events
    .filter(
      ({ action, target }) =>
        target?.id === app &&
        [
          "app.release.sealed",
          "app.version.built",
          "version.published",
        ].includes(action)
    )
    .map(({ action, detail }) => [
      action,
      detail?.version,
      ...(typeof detail?.code === "string" ? [detail.code] : []),
    ]);
};

/**
 * Whether the database refuses making `version` of `app` current by hand,
 * as another writer would.
 */
const refusedByHand = async (app: AppId, version: number): Promise<boolean> => {
  const outcome = await failure(
    async () =>
      await env.DB.prepare("UPDATE apps SET current_version = ? WHERE id = ?")
        .bind(version, app)
        .run()
  );
  return outcome.includes("apps are made current from a published version");
};

/** The entries of `publishingOf(app)` whose action is `action`. */
const audited = async (app: AppId, action: string): Promise<unknown[][]> => {
  const entries = await publishingOf(app);
  return entries.filter(([named]) => named === action);
};

/**
 * App `app`, live at version 1, its version 2 built and passed but never
 * made current: its publish's batch failed as it went live.
 */
const builtNotLive = async () => {
  const { owner, app } = await appWith(helloFiles("one"));
  await committed(owner, app, helloFiles("two"));
  await makeLive(env, owner, app, 1);
  await failure(
    async () =>
      await makeLive(
        { ...env, DB: failingDb(/update "apps"/iu) },
        owner,
        app,
        2
      )
  );
  return { owner, app };
};

describe("publishing a version", { timeout: 120_000 }, () => {
  it("seals it, runs its tests, marks it published and makes it current, each audited", async () => {
    const { owner, app } = await appWith(
      withFiles(helloFiles(), {
        ...helloTest("hello"),
      })
    );
    const made = await makeLive(env, owner, app, 1);
    const release = await loadRelease(env, app, 1);
    const events = await allEvents();
    const published = events.find(
      ({ action, target }) =>
        action === "app.version.built" && target?.id === app
    );
    expect({
      current: made.version,
      published: await publishedOf(app, 1),
      audited: await publishingOf(app),
      manifestHash: published?.detail?.manifestHash,
    }).toStrictEqual({
      current: 1,
      published: true,
      audited: [
        ["app.release.sealed", 1],
        ["app.version.built", 1],
        ["version.published", 1],
      ],
      manifestHash: release.manifestHash,
    });
  });

  it("refuses a version whose test fails, marks it failed, and leaves the current one", async () => {
    const { owner, app } = await appWith(
      withFiles(helloFiles(), {
        ...helloTest("hello"),
      })
    );
    await makeLive(env, owner, app, 1);
    const failing = await committed(owner, app, helloTest("goodbye"));
    expect({
      refused: await failure(
        async () => await makeLive(env, owner, app, failing)
      ),
      current: await currentOf(app),
      published: await publishedOf(app, failing),
      byHand: await refusedByHand(app, failing),
      audited: await publishingOf(app),
      failures: await failuresAudited(app),
    }).toStrictEqual({
      refused: "version.tests_failed",
      current: 1,
      published: false,
      byHand: true,
      audited: [
        ["app.release.sealed", 1],
        ["app.version.built", 1],
        ["version.published", 1],
        ["app.release.sealed", 2],
      ],
      failures: [],
    });
  });

  it("refuses a version that doesn't build, and leaves the current one", async () => {
    const { owner, app } = await appWith(helloFiles());
    await makeLive(env, owner, app, 1);
    const broken = await committed(owner, app, {
      "server/hello.ts": `import { v } from "@grasp-os/sdk/app";
import { query } from "@server/_generated/server";

export const hello = query({
  args: {},
  returns: v.string(),
  handler: () => 42,
});
`,
    });
    expect({
      refused: await failure(
        async () => await makeLive(env, owner, app, broken)
      ),
      current: await currentOf(app),
      published: await publishedOf(app, broken),
    }).toStrictEqual({
      refused: "version.build_failed",
      current: 1,
      published: false,
    });
  });

  it("never makes a version current over a base that changed while it was published", async () => {
    const { owner, app } = await appWith(helloFiles("one"));
    await committed(owner, app, helloFiles("two"));
    await committed(owner, app, helloFiles("three"));
    await makeLive(env, owner, app, 1);
    // Version 3 is published and made current after version 2's publish
    // read version 1 as current, just before version 2 is marked.
    const racing = racingDb(async () => {
      await makeLive(env, owner, app, 3);
    }, /^update "app_versions" set "published_manifest_hash"/iu);
    expect({
      refused: await failure(
        async () => await makeLive({ ...env, DB: racing }, owner, app, 2)
      ),
      current: await currentOf(app),
      // Published all the same: a later publish only makes it current.
      published: await publishedOf(app, 2),
    }).toStrictEqual({
      refused: "draft.conflict",
      current: 3,
      published: true,
    });
  });

  it("makes one of two versions published at once over the same base current", async () => {
    const { owner, app } = await appWith(helloFiles("one"));
    await committed(owner, app, helloFiles("two"));
    await committed(owner, app, helloFiles("three"));
    await makeLive(env, owner, app, 1);
    const outcomes = await Promise.all(
      [2, 3].map(
        async (version) =>
          await failure(async () => await makeLive(env, owner, app, version))
      )
    );
    const current = await currentOf(app);
    // The other is refused by the App's store, whose schema the first
    // took (`migration.busy`), or by core, whose current version it took
    // (`app.conflict`), whichever it reaches first.
    const refused = outcomes.find((outcome) => outcome !== "ok") ?? "";
    expect({
      made: outcomes.filter((outcome) => outcome === "ok").length,
      refused: ["draft.conflict", "migration.busy"].includes(refused),
      current: current === 2 || current === 3,
    }).toStrictEqual({ made: 1, refused: true, current: true });
  });

  it("goes on after a crash between sealing and marking, sealing nothing new", async () => {
    const { owner, app } = await appWith(
      withFiles(helloFiles(), {
        ...helloTest("hello"),
      })
    );
    // Sealed, then the publish stopped before its tests.
    const sealed = await sealRelease(env, { app, version: 1, by: owner });
    await expect(refusedByHand(app, 1)).resolves.toBeTruthy();
    const made = await makeLive(env, owner, app, 1);
    const release = await loadRelease(env, app, 1);
    expect({
      current: made.version,
      sameRelease: release.manifestHash === sealed.manifestHash,
      seals: await audited(app, "app.release.sealed"),
    }).toStrictEqual({
      current: 1,
      sameRelease: true,
      seals: [["app.release.sealed", 1]],
    });
  });

  it("goes on after a crash between marking and making current, testing nothing again", async () => {
    const { owner, app } = await appWith(
      withFiles(helloFiles(), {
        ...helloTest("hello"),
      })
    );
    await sealRelease(env, { app, version: 1, by: owner });
    // Marked, then the publish stopped before making it current.
    await markPublished(app, 1);
    const made = await makeLive(env, owner, app, 1);
    expect({
      current: made.version,
      audited: await publishingOf(app),
    }).toStrictEqual({
      current: 1,
      audited: [
        ["app.release.sealed", 1],
        ["version.published", 1],
      ],
    });
  });

  it("refuses a built version whose release changed in storage before it goes live", async () => {
    const { owner, app } = await builtNotLive();
    const first = await loadRelease(env, app, 1);
    const second = await loadRelease(env, app, 2);
    const shared = new Set(first.manifest.artifacts.map((a) => a.sha256));
    const own = second.manifest.artifacts.find(
      ({ path, sha256 }) => path.startsWith("modules/") && !shared.has(sha256)
    );
    const key = await artifactKey(own?.sha256 ?? "");
    const stored = await env.FILES.get(key);
    // The isolate's cache of verified releases is warm from the load above.
    await env.FILES.put(key, `${(await stored?.text()) ?? ""} `);
    expect({
      refused: await failure(async () => await makeLive(env, owner, app, 2)),
      current: await currentOf(app),
    }).toStrictEqual({ refused: "version.artifact_corrupt", current: 1 });
  });

  it("counts a version published only while the release it tested is stored, whoever deleted it", async () => {
    const { owner, app } = await builtNotLive();
    // Deleted past core's sweep: the version's own columns untouched.
    await env.DB.prepare(
      "DELETE FROM sdk_release_manifests WHERE app_id = ? AND version = 2"
    )
      .bind(app)
      .run();
    const hashed = await publishedOf(app, 2);
    const byHand = await refusedByHand(app, 2);
    // Made current with no publish before it: refused before its batch,
    // which the trigger would refuse too.
    const activated = await failure(
      async () => await activateVersion(env, owner, app, 2, 1, null)
    );
    const made = await makeLive(env, owner, app, 2);
    expect({
      hashed,
      byHand,
      activated,
      current: made.version,
      published: await audited(app, "app.version.built"),
    }).toStrictEqual({
      hashed: true,
      byHand: true,
      activated: "version.unpublished",
      current: 2,
      // Sealed anew and tested again before it ran.
      published: [
        ["app.version.built", 1],
        ["app.version.built", 2],
        ["app.version.built", 2],
      ],
    });
  });

  it("refuses a version holding what a release revoked as it went live held, its build passed before the revocation", async () => {
    const { owner, app } = await appWith(helloFiles("one"));
    await makeLive(env, owner, app, 1);
    await makeLive(
      env,
      owner,
      app,
      await committed(owner, app, helloFiles("two"))
    );
    // Version 1's code again, as a checkpoint from before restores it.
    const again = await committed(owner, app, helloFiles("one"));
    const admin = await person("admin");
    // Revoked once the copy is built, as it goes live.
    const racing = racingDb(async () => {
      await revokeRelease(env, admin, { app, version: 1 }, "Leaks data");
    }, /update "apps"/iu);

    expect({
      refused: await failure(
        async () => await makeLive({ ...env, DB: racing }, owner, app, again)
      ),
      current: await currentOf(app),
    }).toStrictEqual({ refused: "version.revoked", current: 2 });
  });

  it("revokes with a version a copy of it made live after the revocation read its releases, audited", async () => {
    const { owner, app } = await appWith(helloFiles("one"));
    await makeLive(env, owner, app, 1);
    await makeLive(
      env,
      owner,
      app,
      await committed(owner, app, helloFiles("two"))
    );
    const copy = await committed(owner, app, helloFiles("one"));
    const admin = await person("admin");
    // The copy sealed and made live just before the revocation writes.
    const racing = racingDb(async () => {
      await makeLive(env, owner, app, copy);
    }, /update "sdk_release_manifests"/iu);

    await revokeRelease(
      { ...env, DB: racing },
      admin,
      { app, version: 1 },
      "Leaks data"
    );
    const events = await allEvents();

    expect({
      live: await currentOf(app),
      loads: await failure(async () => await loadRelease(env, app, copy)),
      audited: events
        .filter(
          ({ action, target }) =>
            action === "app.release.revoked" && target?.id === app
        )
        .map(({ detail }) => Number(detail.version))
        .toSorted((left, right) => left - right),
    }).toStrictEqual({
      live: copy,
      loads: "version.revoked",
      audited: [1, copy],
    });
  });

  it("revokes with a version a copy of it, sealed and never live, and refuses that copy as it goes live", async () => {
    const { owner, app } = await appWith(helloFiles("one"));
    await makeLive(env, owner, app, 1);
    await makeLive(
      env,
      owner,
      app,
      await committed(owner, app, helloFiles("two"))
    );
    const copy = await committed(owner, app, helloFiles("one"));
    await sealRelease(env, { app, version: copy, by: owner });
    const admin = await person("admin");

    await revokeRelease(env, admin, { app, version: 1 }, "Leaks data");

    expect({
      loads: await failure(async () => await loadRelease(env, app, copy)),
      made: await failure(async () => await makeLive(env, owner, app, copy)),
      live: await currentOf(app),
    }).toStrictEqual({
      loads: "version.revoked",
      // Refused as it is built, its code a revoked version's.
      made: "version.content_revoked",
      live: 2,
    });
  });

  it("restores no version holding what a revoked version holds, and leaves the draft as it was", async () => {
    const { owner, app } = await appWith(helloFiles("one"));
    await makeLive(env, owner, app, 1);
    await makeLive(
      env,
      owner,
      app,
      await committed(owner, app, helloFiles("two"))
    );
    // Version 1's code again, committed and never sealed, so its own
    // release is never revoked with version 1's.
    const copy = await committed(owner, app, helloFiles("one"));
    const admin = await person("admin");
    await revokeRelease(env, admin, { app, version: 1 }, "Leaks data");
    const before = await draftOf(env, app);

    const refused = await failure(
      async () =>
        await restoreVersion(env, appKind, owner, app, copy, before.revision)
    );
    const after = await draftOf(env, app);

    expect({
      refused,
      draft: { revision: after.revision, base: after.base },
    }).toStrictEqual({
      refused: "version.content_revoked",
      draft: { revision: before.revision, base: before.base },
    });
  });

  it("records a failure no code names as an unexpected one, and leaves the current version", async () => {
    const { owner, app } = await appWith(helloFiles("one"));
    await makeLive(env, owner, app, 1);
    const next = await committed(owner, app, helloFiles("two"));
    const put = env.FILES.put.bind(env.FILES);
    Reflect.set(env.FILES, "put", async () => {
      await Promise.resolve();
      throw new Error("R2 is unavailable");
    });
    let refused: string;
    try {
      refused = await failure(
        async () => await makeLive(env, owner, app, next)
      );
    } finally {
      Reflect.set(env.FILES, "put", put);
    }
    expect({
      refused,
      current: await currentOf(app),
      published: await publishedOf(app, next),
      failed: await failuresAudited(app),
    }).toStrictEqual({
      refused: "Error: R2 is unavailable",
      current: 1,
      published: false,
      failed: [],
    });
  });

  it("is refused, writing nothing, to someone who no longer builds the App", async () => {
    const { owner, app } = await appWith(helloFiles());
    const other = await person("builder");
    await addMember(env, owner, app, {
      type: "person",
      id: other.userId,
      role: "builder",
    });
    await removeMember(env, owner, app, { type: "person", id: other.userId });
    // Its draft changes nothing over version 1, never live: publishing it
    // would make that version live as it is.
    const { revision } = await draftOf(env, app);
    expect({
      refused: await failure(
        async () => await publish(env, appKind, other, app, revision)
      ),
      current: await currentOf(app),
      published: await publishedOf(app, 1),
      sealed: await failure(async () => await loadRelease(env, app, 1)),
    }).toStrictEqual({
      refused: "app.not_found",
      current: null,
      published: false,
      sealed: "version.not_sealed",
    });
  });

  it("is refused to someone demoted while it builds, and as it goes live", async () => {
    const { owner, app } = await appWith(helloFiles());
    // Their role taken away as `write` lands; their session said builder.
    const refusedAt = async (write: RegExp) => {
      await setRole(owner.userId, "builder");
      const racing = racingDb(async () => {
        await setRole(owner.userId, "user");
      }, write);
      return {
        refused: await failure(
          async () => await makeLive({ ...env, DB: racing }, owner, app, 1)
        ),
        current: await currentOf(app),
      };
    };
    expect({
      built: await refusedAt(/update "app_versions" set "published/iu),
      live: await refusedAt(/update "apps" set "current_version"/iu),
      published: await audited(app, "version.published"),
    }).toStrictEqual({
      // Never live, it is there for its builders alone.
      built: { refused: "app.not_found", current: null },
      live: { refused: "app.not_found", current: null },
      published: [],
    });
  });

  it("refuses a row written already current, new or replacing an App, whoever writes", async () => {
    const { owner, app } = await appWith(helloFiles());
    await makeLive(env, owner, app, 1);
    await committed(owner, app, helloFiles("two"));
    const forged = crypto.randomUUID();
    const inserted = await failure(
      async () =>
        await env.DB.prepare(
          `INSERT INTO apps (id, name, description, owner_id, current_version, created_at)
           SELECT ?, 'Forged', '', owner_id, 1, 0 FROM apps WHERE id = ?`
        )
          .bind(forged, app)
          .run()
    );
    const replaced = await failure(
      async () =>
        await env.DB.prepare(
          `INSERT OR REPLACE INTO apps (id, name, description, owner_id, current_version, created_at)
           SELECT id, name, description, owner_id, 2, created_at FROM apps WHERE id = ?`
        )
          .bind(app)
          .run()
    );
    expect({
      inserted: inserted.includes("apps are made current"),
      replaced: replaced.includes("apps are made current"),
      current: await currentOf(app),
    }).toStrictEqual({ inserted: true, replaced: true, current: 1 });
  });

  it("treats non-outdated expected release errors as not outdated", async () => {
    const { owner, app } = await appWith(helloFiles());
    const unsealed = await appSteps.outdated(env, app, 1);
    await makeLive(env, owner, app, 1);
    const admin = await person("admin");
    await revokeRelease(env, admin, { app, version: 1 }, "Leaks data");
    const revoked = await appSteps.outdated(env, app, 1);

    expect({ unsealed, revoked }).toStrictEqual({
      unsealed: false,
      revoked: false,
    });
  });

  it("caps app.draft_failed problems to draftCheckMaxProblems", async () => {
    const { owner, app } = await appWith(helloFiles());
    const before = await draftOf(env, app);
    const errors = Array.from(
      { length: draftCheckMaxProblems + 5 },
      (_, index) => `export const bad${index}: number = "x";`
    ).join("\n");
    const { revision } = await saveDraft(
      env,
      app,
      before.revision,
      { changes: { "server/broken.ts": errors } },
      { by: owner, detail: {} }
    );

    let caught: unknown;
    try {
      await publish(env, appKind, owner, app, revision);
    } catch (error) {
      caught = error;
    }

    expect({
      code: appErrors.codeOf(caught),
      problems:
        isExpectedError(caught) && Array.isArray(caught.details?.problems)
          ? caught.details.problems.length
          : null,
    }).toStrictEqual({
      code: "app.draft_failed",
      problems: draftCheckMaxProblems,
    });
  });
});
