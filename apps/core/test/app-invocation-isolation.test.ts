import type { FunctionResult } from "@grasp-os/shared/functions";
import {
  appIdSchema,
  chatIdSchema,
  workspaceIdSchema,
} from "@grasp-os/shared/ids";
import type { Json } from "@grasp-os/shared/json";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, it, vi } from "vite-plus/test";

import { callAppFunction, callPageFunction } from "../src/app-functions.ts";
import type { Release } from "../src/app-releases.ts";
import { appMembers, teamMembers, teams } from "../src/db/core/schema.ts";
import { withFiles } from "./app-definitions.ts";
import { commitDefined, release as released } from "./apps.ts";
import { mockIdp } from "./idp.ts";
import { isolationFiles } from "./isolation-app.ts";
import { makeLive } from "./live-version.ts";
import { chatWithDraft, outcome, previewCall, requestFor } from "./previews.ts";
import { appWith, person, seal } from "./sealed-apps.ts";
import type { Fixture } from "./sealed-apps.ts";
import { signedInApi } from "./sign-in.ts";

// What App code keeps of one person's call never reaches another
// person's call, nor a call made for them with other authority (GRA-383,
// GRA-387), through the real Loader. On Cloudflare the Loader keeps one
// isolate per release for a person's own calls from their page, under
// their access as admitted, so those may share module state; an agent's,
// a workflow's or a confirmed held call runs fresh, as a mutation does;
// every channel stops working when its call ends. These calls run as on
// Cloudflare (`RUNTIME_PROFILE`), where it applies; anywhere else every
// call runs fresh. Below on a page's calls and on the App's preview of its
// draft (draft-runs.ts), across two people who build it. A call cut short
// at its deadline is app-functions.test.ts's ("a call past its deadline").
//
// That a channel refuses every use once its invocation ended
// (`function.ended`) is function-host.test.ts's, where the host's channel
// is reached directly.

type Sealed = Fixture & { release: Release };
type Caller = Fixture["owner"];

/** Core's env as on Cloudflare, where a person's own calls keep an isolate. */
const onCloudflare: Env = { ...env, RUNTIME_PROFILE: "cloudflare" };

/** The App, sealed and current, used by its builder and by `others`. */
const sealedApp = async (): Promise<Sealed & { other: Caller }> => {
  const fixture = await appWith(isolationFiles);
  const release = await seal(fixture);
  await makeLive(env, fixture.owner, fixture.app, 1);
  const other = await person("user");
  await drizzle(env.DB).insert(appMembers).values({
    appId: fixture.app,
    memberType: "person",
    memberId: other.userId,
    role: "user",
    addedBy: fixture.owner.userId,
    addedAt: new Date(),
  });
  return { ...fixture, release, other };
};

/**
 * Core's env on Cloudflare, its Loader counting the isolates it starts:
 * the Loader asks for an isolate's code only when it starts one.
 */
const countingStarts = (): { env: Env; started: () => number } => {
  let starts = 0;
  const loader: WorkerLoader = {
    get: (name, getCode) =>
      env.LOADER.get(name, async () => {
        starts += 1;
        return await getCode();
      }),
    load: (code) => {
      starts += 1;
      return env.LOADER.load(code);
    },
  };
  return { env: { ...onCloudflare, LOADER: loader }, started: () => starts };
};

/** The request a page sends for `path` of the App. */
const requestOf = ({ release }: Sealed, path: string, input: Json): string =>
  JSON.stringify({
    reference: { name: path, kind: release.app.functions[path]?.kind },
    args: input,
  });

/** Calls `path` of the App from `by`'s page: their own direct call. */
const call = async (
  sealed: Sealed,
  by: Caller,
  path: string,
  input: Json = {},
  coreEnv: Env = onCloudflare
): Promise<FunctionResult> => {
  const { result } = await callPageFunction(
    coreEnv,
    by,
    sealed.app,
    requestOf(sealed, path, input),
    Date.now() + 30_000
  );
  return result;
};

/** Calls `path` of the App as the agent of a chat of `by`'s. */
const agentCall = async (
  sealed: Sealed,
  by: Caller,
  path: string,
  coreEnv: Env = onCloudflare
): Promise<FunctionResult> => {
  const { result } = await callAppFunction(
    coreEnv,
    by,
    sealed.app,
    requestOf(sealed, path, {}),
    undefined,
    undefined,
    undefined,
    {
      agentId: "agent-stand-in",
      workspaceId: workspaceIdSchema.parse(crypto.randomUUID()),
      chatId: chatIdSchema.parse(crypto.randomUUID()),
    }
  );
  return result;
};

describe("an invocation's authority", { timeout: 120_000 }, () => {
  it("never reaches another person's call held open alongside it", async () => {
    const isolated = await sealedApp();
    const held = call(isolated, isolated.owner, "notes.hold");
    // A has kept its channel and is still running once its note shows.
    await vi.waitFor(
      async () => {
        await expect(
          call(isolated, isolated.owner, "notes.titles")
        ).resolves.toStrictEqual({ ok: true, value: ["A holding"] });
      },
      { timeout: 10_000, interval: 100 }
    );
    // B calls while A holds, A's channel kept in A's module state.
    const used = await call(isolated, isolated.other, "notes.useKept");
    expect(used).toStrictEqual({ ok: true, value: "nothing kept" });
    // Only now is A let go.
    await call(isolated, isolated.owner, "notes.create", { title: "release" });
    await expect(held).resolves.toStrictEqual({ ok: true, value: null });
    await expect(
      call(isolated, isolated.owner, "notes.titles")
    ).resolves.toStrictEqual({
      ok: true,
      value: ["A holding", "release"],
    });
  });

  it("refuses a channel kept from the person's own call, alongside it or past it, and writes nothing", async () => {
    const isolated = await sealedApp();
    const held = call(isolated, isolated.owner, "notes.hold");
    await vi.waitFor(
      async () => {
        await expect(
          call(isolated, isolated.owner, "notes.titles")
        ).resolves.toStrictEqual({ ok: true, value: ["A holding"] });
      },
      { timeout: 10_000, interval: 100 }
    );
    // The same person, the same isolate: A's channel is in its module
    // state, and this call is another request.
    const alongside = await call(isolated, isolated.owner, "notes.useKept");
    await call(isolated, isolated.owner, "notes.create", { title: "release" });
    await held;
    const past = await call(isolated, isolated.owner, "notes.useKept");
    const titles = await call(isolated, isolated.owner, "notes.titles");

    expect({ alongside: alongside.ok, past: past.ok, titles }).toStrictEqual({
      alongside: false,
      past: false,
      titles: { ok: true, value: ["A holding", "release"] },
    });
  });

  it("ends with its call: work scheduled past it writes nothing", async () => {
    const isolated = await sealedApp();
    await expect(
      call(isolated, isolated.owner, "notes.keepAfter")
    ).resolves.toStrictEqual({
      ok: true,
      value: null,
    });
    await scheduler.wait(1000);
    await expect(
      call(isolated, isolated.owner, "notes.titles")
    ).resolves.toStrictEqual({
      ok: true,
      value: [],
    });
  });

  it("leaves nothing of one person's for another person, and a person's own for their next call", async () => {
    const isolated = await sealedApp();
    await expect(
      call(isolated, isolated.owner, "notes.poison")
    ).resolves.toStrictEqual({
      ok: true,
      value: null,
    });

    const theirs = await call(isolated, isolated.other, "notes.probe");
    const own = await call(isolated, isolated.owner, "notes.probe");

    expect({ theirs, own }).toStrictEqual({
      theirs: { ok: true, value: ["clean", "clean", "clean"] },
      own: {
        ok: true,
        value: [
          "by the first caller",
          "by the first caller",
          "by the first caller",
        ],
      },
    });
  });

  it("leaves nothing an agent's call kept for the person's own later action", async () => {
    const isolated = await sealedApp();
    const { env: counting, started } = countingStarts();

    // The agent of the person's chat, which may have read what only they
    // may: its query keeps what it can in module state.
    const kept = await agentCall(
      isolated,
      isolated.owner,
      "notes.poison",
      counting
    );
    const afterAgent = started();
    // The person's own page, whose action could write it out.
    const reported = await call(
      isolated,
      isolated.owner,
      "notes.report",
      {},
      counting
    );

    expect({
      kept,
      reported,
      starts: { agent: afterAgent, person: started() - afterAgent },
    }).toStrictEqual({
      kept: { ok: true, value: null },
      reported: { ok: true, value: ["clean", "clean", "clean"] },
      starts: { agent: 1, person: 1 },
    });
  });

  it("runs one person's calls of a version in one isolate, another person's and another version's in others", async () => {
    const isolated = await sealedApp();
    const { env: counting, started } = countingStarts();
    const counted = async (by: Caller): Promise<FunctionResult> =>
      await call(isolated, by, "notes.counted", {}, counting);

    const first = await counted(isolated.owner);
    const afterFirst = started();
    const second = await counted(isolated.owner);
    const afterSecond = started();
    const theirs = await counted(isolated.other);
    const afterTheirs = started();
    // At once: one isolate serves both, each call counted once.
    const together = await Promise.all([
      counted(isolated.owner),
      counted(isolated.owner),
    ]);
    const afterTogether = started();
    await commitDefined(
      env,
      isolated.owner,
      isolated.app,
      withFiles(isolationFiles, {
        "server/notes.ts": `${isolationFiles.files["server/notes.ts"] ?? ""}\n// Version 2.\n`,
      })
    );
    await seal(isolated, 2);
    await makeLive(env, isolated.owner, isolated.app, 2);
    const next = await counted(isolated.owner);

    expect({
      first,
      second,
      theirs,
      together: together
        .map((result) => (result.ok ? Number(result.value) : 0))
        .toSorted((a, b) => a - b),
      next,
      starts: {
        first: afterFirst,
        second: afterSecond - afterFirst,
        theirs: afterTheirs - afterSecond,
        together: afterTogether - afterTheirs,
        next: started() - afterTogether,
      },
    }).toStrictEqual({
      first: { ok: true, value: 1 },
      second: { ok: true, value: 2 },
      theirs: { ok: true, value: 1 },
      together: [3, 4],
      next: { ok: true, value: 1 },
      starts: { first: 1, second: 0, theirs: 1, together: 0, next: 1 },
    });
  });

  it("starts a person's next call in another isolate once they are a guest", async () => {
    const isolated = await sealedApp();
    const { env: counting, started } = countingStarts();
    const counted = async (by: Caller): Promise<FunctionResult> =>
      await call(isolated, by, "notes.counted", {}, counting);

    const member = [
      await counted(isolated.other),
      await counted(isolated.other),
    ];
    const beforeGuest = started();
    // The same person, under the same ID, now someone outside the company.
    const guest = await counted({ ...isolated.other, guest: true });

    expect({
      member,
      guest,
      starts: { member: beforeGuest, guest: started() - beforeGuest },
    }).toStrictEqual({
      member: [
        { ok: true, value: 1 },
        { ok: true, value: 2 },
      ],
      guest: { ok: true, value: 1 },
      starts: { member: 1, guest: 1 },
    });
  });

  it("starts a person's next call in another isolate once they left a team", async () => {
    const isolated = await sealedApp();
    const { env: counting, started } = countingStarts();
    const db = drizzle(env.DB);
    const team = crypto.randomUUID();
    await db.insert(teams).values({
      id: team,
      name: "Sales",
      organizationId: "organization",
      createdAt: new Date(),
    });
    const membership = crypto.randomUUID();
    await db.insert(teamMembers).values({
      id: membership,
      teamId: team,
      userId: isolated.other.userId,
      createdAt: new Date(),
    });
    const counted = async (): Promise<FunctionResult> =>
      await call(isolated, isolated.other, "notes.counted", {}, counting);

    const inTeam = [await counted(), await counted()];
    const beforeLeaving = started();
    await db.delete(teamMembers).where(eq(teamMembers.id, membership));
    const left = await counted();

    expect({
      inTeam,
      left,
      starts: { inTeam: beforeLeaving, left: started() - beforeLeaving },
    }).toStrictEqual({
      inTeam: [
        { ok: true, value: 1 },
        { ok: true, value: 2 },
      ],
      left: { ok: true, value: 1 },
      starts: { inTeam: 1, left: 1 },
    });
  });
});

const idp = mockIdp();

describe(
  "an invocation's authority in a draft's preview",
  { timeout: 180_000 },
  () => {
    it("never reaches another person's call of the App's preview, held open alongside it, nor writes past its call, nor leaves anything for another person", async () => {
      const owner = await signedInApi(idp, "builder");
      const { id } = await owner.api.apps.create({ name: "Isolation" });
      const app = appIdSchema.parse(id);
      await released(owner, app, isolationFiles);
      const other = await signedInApi(idp, "builder");
      await owner.api.apps.members.add(app, {
        type: "person",
        id: other.userId,
        role: "builder",
      });
      // With a page, which its preview opens, and its lease with it.
      const drafted = {
        "server/notes.ts": `${isolationFiles.files["server/notes.ts"] ?? ""}\n// Drafted.\n`,
        "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/")({ component: () => <p>Notes</p> });
`,
      };
      // One draft, which both build, its preview on one store of test
      // data: each person's calls are invocations of their own all the same.
      const { revision } = await chatWithDraft(owner, app, drafted);
      type Drafter = typeof owner;
      const previewed = async (
        by: Drafter,
        path: string,
        input: Json = {}
      ): Promise<unknown> =>
        outcome(
          await previewCall(
            by,
            app,
            await requestFor({ app, revision }, path, input)
          )
        );

      const held = previewed(owner, "notes.hold");
      await vi.waitFor(
        async () => {
          await expect(previewed(owner, "notes.titles")).resolves.toStrictEqual(
            ["A holding"]
          );
        },
        { timeout: 10_000, interval: 100 }
      );
      // The other person's preview calls while A holds, A's channel kept in
      // module state.
      const used = await previewed(other, "notes.useKept");
      const theirs = await previewed(other, "notes.titles");
      await previewed(owner, "notes.create", { title: "release" });
      const unheld = await held;
      const kept = await previewed(other, "notes.keepAfter");
      await scheduler.wait(1000);
      const after = await previewed(other, "notes.titles");
      await previewed(owner, "notes.poison");
      const probed = await previewed(other, "notes.probe");

      expect({
        used,
        theirs,
        released: unheld,
        kept,
        after,
        probed,
      }).toStrictEqual({
        used: "nothing kept",
        // The test data they share: A's note, held, and nothing of A's
        // channel.
        theirs: ["A holding"],
        released: null,
        kept: null,
        // Nothing the kept work would have written.
        after: ["A holding", "release"],
        probed: ["clean", "clean", "clean"],
      });
    });
  }
);
