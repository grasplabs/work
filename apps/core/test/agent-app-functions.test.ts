import { agentErrors } from "@grasp-os/shared/agent";
import { appErrors } from "@grasp-os/shared/apps";
import { functionRequestMaxBytes } from "@grasp-os/shared/function-limits";
import { functionErrors } from "@grasp-os/shared/functions";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { callAppFunction } from "../src/apps/functions/functions.ts";
import { loadRelease } from "../src/apps/versions/releases.ts";
import type { Release } from "../src/apps/versions/releases.ts";
import { withheldResult } from "../src/chat/assistant/agent.ts";
import {
  callsInto,
  chatOf,
  codeResults,
  codeStep,
  says,
  returnedOf,
} from "./agent-chat.ts";
import { testApp } from "./app-definitions.ts";
import type { TestApp } from "./app-definitions.ts";
import { commitApp, endEarlierChatGrants, requestGranted } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { functionRuns } from "./function-runs.ts";
import { mockIdp } from "./idp.ts";
import { makeLive } from "./live-version.ts";
import { signedInApi } from "./sign-in.ts";

// `tools.appsCall` in a chat's code: the chat's agent calling a public
// function of an App's sealed release, for its person. Starts from the
// ways it can fail: the agent calls without a permission of its own, or
// writes with one that only reads; the request reaches core as anything
// but a stream bounded before it is parsed.

const idp = mockIdp();

const files: TestApp = testApp(
  {
    tables: {
      notes: {
        fields: { title: "v.string().min(1).max(200)" },
        access: { read: "appMembers", write: "appMembers" },
      },
    },
  },
  {
    "server/notes.ts": `import { KnownError, v } from "@grasp-os/sdk/app";
import { action, mutation, query } from "@server/_generated/server";

export const create = mutation({
  args: { title: v.string().min(1).max(200) },
  returns: v.id("notes"),
  handler: async (ctx, args) => await ctx.db.insert("notes", args),
});

/** Fails with the first note's title: an App's failure carries its data. */
export const failWithFirst = query({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const [first] = await ctx.db.query("notes").take(1);
    throw new KnownError("note.first", first?.title ?? "No notes.");
  },
});

export const titles = query({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) => (await ctx.db.query("notes").take(100)).map((note) => note.title),
});

/**
 * Says it has started (a "started" note, committed at once), waits until
 * a "go" note appears, then writes: the test acts between the two.
 */
export const holdThenCreate = action({
  args: { title: v.string().min(1).max(200) },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.runMutation(create, { title: "started" });
    for (let polls = 0; polls < 50; polls += 1) {
      const seen = await ctx.runQuery(titles, {});
      if (seen.includes("go")) {
        await ctx.runMutation(create, args);
        return null;
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return null;
  },
});
`,
  }
);

/** The call of `path` with `input`, as the chat's code writes it. */
const callOf = (release: Release, path: string, input: unknown): string =>
  JSON.stringify({
    reference: { name: path, kind: release.app.functions[path]?.kind },
    args: input,
  });

/**
 * Code that makes each call in turn: its result, or the refusal's text,
 * all a script hears of a refused call.
 */
const tryEach = (calls: Record<string, string>): string =>
  `const tried = async (call) => { try { return (await call()).result; } catch (error) { return error.message; } };
    const parsed = (text) => JSON.parse(text);
    const results = {};
    ${Object.entries(calls)
      .map(
        ([name, call]) =>
          `results[${JSON.stringify(name)}] = await tried(async () => ${call});`
      )
      .join("\n    ")}
    return results;`;

/** How a script hears the agent refused for want of a permission. */
const deniedText = permissionErrors.create("permission.denied").message;

/** A builder's Notes App, activated, and the release that runs. */
const notesApp = async (existing?: Awaited<ReturnType<typeof signedInApi>>) => {
  const builder = existing ?? (await signedInApi(idp, "builder"));
  const { id } = await builder.api.apps.create({ name: "Notes" });
  const { version } = await commitApp(builder.api, id, files);
  await makeLive(env, await builder.api.whoami(), id, version);
  return { builder, app: id, release: await loadRelease(env, id, version) };
};

const returnedSchema = z.record(z.string(), z.unknown());

/** What the chat's code returned. */
const returned = async (chat: Awaited<ReturnType<typeof chatOf>>) => {
  const [result] = await codeResults(chat.stub, chat.chat.id);
  return returnedSchema.parse(returnedOf(result?.text));
};

/** Asks a chat of the builder's to run `code`, with the agent granted `actions` on the App. */
type Chat = Awaited<ReturnType<typeof chatOf>>;

interface RunOptions {
  /** While the chat's turn runs, given the grants' IDs, the App's first. */
  during?: (chat: Chat, grants: string[]) => Promise<void>;
  /** Whose chat it is: the builder's unless another is given. */
  personId?: string;
  /** More of the agent's grants, each made by the builder. */
  alsoGrant?: {
    object: { type: "app"; appId: string };
    actions: ("read" | "write")[];
    binding: string;
  }[];
  /**
   * The turn may stop with `agent.history_revoked`: `during` takes away
   * something it read, and whether the turn's next model request comes
   * before or after that is a race. Either way the test's checks hold.
   */
  mayStop?: boolean;
}

/** Asks a chat of the builder's to run `code`, with the agent granted `actions` on the App. */
const runIn = async (
  { builder, app }: Awaited<ReturnType<typeof notesApp>>,
  code: string,
  actions: ("read" | "write")[],
  { during, personId, alsoGrant = [], mayStop = false }: RunOptions = {}
) => {
  const chat = await chatOf(
    personId ?? builder.userId,
    codeStep(code),
    says("Done.")
  );
  const requests = [
    ...(actions.length > 0
      ? [
          {
            object: { type: "app" as const, appId: app },
            actions,
            binding: "NOTES",
          },
        ]
      : []),
    ...alsoGrant,
  ];
  if (actions.length === 0) {
    // Granted nothing on the App: nor what an earlier test of the file
    // granted the same assistant under its binding.
    await endEarlierChatGrants({ subject: chat.agent, binding: "NOTES" });
  }
  const grants = await Promise.all(
    requests.map(
      async (request) =>
        await requestGranted(idp, builder, { subject: chat.agent, ...request })
    )
  );
  let entered: string[] = [];
  const asked = async (): Promise<void> => {
    try {
      // Each call into the chat's own object through a stub as it runs.
      entered = await callsInto(chat.id, chat.chat.id, async () => {
        await chat.ask("Use the Notes App.");
      });
    } catch (error) {
      if (!mayStop || agentErrors.codeOf(error) !== "agent.history_revoked") {
        throw error;
      }
    }
  };
  await Promise.all([asked(), during?.(chat, grants)]);
  return { chat, entered, returned: async () => await returned(chat) };
};

const run = async (
  notes: Awaited<ReturnType<typeof notesApp>>,
  code: string,
  actions: ("read" | "write")[]
) => {
  const { returned: result } = await runIn(notes, code, actions);
  return await result();
};

/** The App's notes, as its builder's page would read them. */
const titlesOf = async ({
  builder,
  app,
  release,
}: Awaited<ReturnType<typeof notesApp>>): Promise<unknown> => {
  const { result } = await callAppFunction(
    env,
    { userId: builder.userId, role: "builder", teams: [] },
    app,
    callOf(release, "notes.titles", {}),
    "workflow"
  );
  return result;
};

/** Writes a note as the App's builder, from outside the chat. */
const noteAs = async (
  { builder, app, release }: Awaited<ReturnType<typeof notesApp>>,
  title: string
): Promise<void> => {
  await callAppFunction(
    env,
    { userId: builder.userId, role: "builder", teams: [] },
    app,
    callOf(release, "notes.create", { title }),
    "workflow"
  );
};

/** Waits until the App holds a note titled `title`. */
const untilNoted = async (
  notes: Awaited<ReturnType<typeof notesApp>>,
  title: string
): Promise<void> => {
  await vi.waitFor(
    async () => {
      const result = await titlesOf(notes);
      const titles = z.object({ value: z.array(z.string()) }).safeParse(result);
      expect(titles.success && titles.data.value.includes(title)).toBeTruthy();
    },
    { timeout: 10_000, interval: 100 }
  );
};

/** Waits until the chat's one App call has been recorded: it has ended. */
const settled = async (chat: Chat): Promise<void> => {
  await vi.waitFor(
    async () => {
      // oxlint-disable-next-line no-use-before-define -- defined below, called later
      await expect(appCalls(chat)).resolves.toHaveLength(1);
    },
    { timeout: 20_000, interval: 100 }
  );
};

/** The `apps.call` audit events of the chat's agent, in that chat. */
const appCalls = async (chat: Chat) => {
  const events = await allEvents();
  return events
    .filter(
      ({ actor, action, detail }) =>
        action === "agent.call" &&
        detail.method === "apps.call" &&
        detail.chat === chat.chat.id &&
        actor.type === "agent" &&
        actor.agentId === chat.agent.agentId
    )
    .map(({ detail }) => ({ outcome: detail.outcome, reason: detail.reason }));
};

describe(
  "a chat's code calling an App's functions",
  { timeout: 120_000 },
  () => {
    it("runs each call as Code Mode's, as the line each run writes names it", async () => {
      const notes = await notesApp();
      const app = JSON.stringify(notes.app);
      const titles = JSON.stringify(callOf(notes.release, "notes.titles", {}));

      const ran = await functionRuns(
        async () =>
          await run(
            notes,
            tryEach({
              titles: `tools.appsCall({ app: ${app}, request: parsed(${titles}) })`,
            }),
            ["read"]
          )
      );

      expect(ran).toContainEqual({
        origin: "code_mode",
        kind: "query",
        depth: 0,
      });
    });

    it("reads with a read permission, and writes only with a write permission", async () => {
      const notes = await notesApp();
      const app = JSON.stringify(notes.app);
      const create = JSON.stringify(
        callOf(notes.release, "notes.create", { title: "From the agent" })
      );
      const titles = JSON.stringify(callOf(notes.release, "notes.titles", {}));
      // The create, named a query so a read permission would let it by.
      const disguised = JSON.stringify(
        JSON.stringify({
          reference: { name: "notes.create", kind: "query" },
          args: { title: "Disguised" },
        })
      );
      const calls = {
        create: `tools.appsCall({ app: ${app}, request: parsed(${create}) })`,
        titles: `tools.appsCall({ app: ${app}, request: parsed(${titles}) })`,
      };

      const reading = await run(
        notes,
        tryEach({
          ...calls,
          disguised: `tools.appsCall({ app: ${app}, request: parsed(${disguised}) })`,
        }),
        ["read"]
      );
      expect(reading.titles).toStrictEqual({ ok: true, value: [] });
      expect(reading.create).toBe(deniedText);
      expect(
        z
          .object({ error: z.object({ code: z.string() }) })
          .parse(reading.disguised).error.code
      ).toBe("function.kind_mismatch");

      const wrote = await runIn(notes, tryEach(calls), ["read", "write"]);
      const writing = await wrote.returned();
      expect(writing.create).toMatchObject({ ok: true });
      expect({
        titles: writing.titles,
        // Its calls of the App, its audit and what it read, all kept in
        // the chat's own object in process: none entered it through a stub.
        entered: wrote.entered,
      }).toStrictEqual({
        titles: { ok: true, value: ["From the agent"] },
        entered: ["send"],
      });
    });

    it("calls nothing without a permission of the agent's own", async () => {
      const notes = await notesApp();
      const app = JSON.stringify(notes.app);
      const titles = JSON.stringify(callOf(notes.release, "notes.titles", {}));
      const result = await run(
        notes,
        tryEach({
          titles: `tools.appsCall({ app: ${app}, request: parsed(${titles}) })`,
        }),
        []
      );
      expect(result.titles).toBe(deniedText);
    });

    it("refuses the next step of a running call once its write grant is revoked", async () => {
      const notes = await notesApp();
      const app = JSON.stringify(notes.app);
      const held = JSON.stringify(
        callOf(notes.release, "notes.holdThenCreate", { title: "Too late" })
      );
      const admin = await signedInApi(idp, "admin");
      const { chat } = await runIn(
        notes,
        tryEach({
          held: `tools.appsCall({ app: ${app}, request: parsed(${held}) })`,
        }),
        ["read", "write"],
        {
          mayStop: true,
          during: async (_chat, [grant]) => {
            await untilNoted(notes, "started");
            await admin.api.permissions.revoke(grant ?? "");
            await noteAs(notes, "go");
          },
        }
      );
      // Once the call is recorded, the action ended: it never got to its
      // write.
      await settled(chat);
      await expect(titlesOf(notes)).resolves.toStrictEqual({
        ok: true,
        value: ["started", "go"],
      });
    });

    it("refuses the next step of a running call once its code run closes, its grant still held", async () => {
      const notes = await notesApp();
      const other = await notesApp(notes.builder);
      const app = JSON.stringify(notes.app);
      const held = JSON.stringify(
        callOf(notes.release, "notes.holdThenCreate", { title: "Too late" })
      );
      const admin = await signedInApi(idp, "admin");
      const { chat } = await runIn(
        notes,
        tryEach({
          held: `tools.appsCall({ app: ${app}, request: parsed(${held}) })`,
        }),
        ["read", "write"],
        {
          mayStop: true,
          alsoGrant: [
            {
              object: { type: "app", appId: other.app },
              actions: ["read"],
              binding: "OTHER",
            },
          ],
          // Another of the agent's grants revoked closes the run
          // (chat/assistant/scope.ts); the App's write grant stays.
          during: async (_chat, [, otherGrant]) => {
            await untilNoted(notes, "started");
            await admin.api.permissions.revoke(otherGrant ?? "");
            await noteAs(notes, "go");
          },
        }
      );
      await settled(chat);
      await expect(titlesOf(notes)).resolves.toStrictEqual({
        ok: true,
        value: ["started", "go"],
      });
    });

    it("refuses a write to an App its person has no role in", async () => {
      const notes = await notesApp();
      const stranger = await signedInApi(idp, "builder");
      const app = JSON.stringify(notes.app);
      const create = JSON.stringify(
        callOf(notes.release, "notes.create", { title: "Stranger" })
      );
      const { returned: result } = await runIn(
        notes,
        tryEach({
          create: `tools.appsCall({ app: ${app}, request: parsed(${create}) })`,
        }),
        ["read", "write"],
        { personId: stranger.userId }
      );
      await expect(result()).resolves.toMatchObject({
        create: appErrors.create("app.not_found").message,
      });
      await expect(titlesOf(notes)).resolves.toStrictEqual({
        ok: true,
        value: [],
      });
    });

    it("audits a call refused as data as refused, with its code", async () => {
      const notes = await notesApp();
      const app = JSON.stringify(notes.app);
      const invalid = JSON.stringify(
        callOf(notes.release, "notes.create", { title: "" })
      );
      const { chat, returned: result } = await runIn(
        notes,
        tryEach({
          invalid: `tools.appsCall({ app: ${app}, request: parsed(${invalid}) })`,
        }),
        ["read", "write"]
      );
      await expect(result()).resolves.toMatchObject({
        invalid: { ok: false, error: { code: "contract.invalid_args" } },
      });
      await expect(appCalls(chat)).resolves.toStrictEqual([
        { outcome: "refused", reason: "contract.invalid_args" },
      ]);
    });

    it("audits a call refused for want of a permission", async () => {
      const notes = await notesApp();
      const app = JSON.stringify(notes.app);
      const denied = await runIn(
        notes,
        tryEach({
          titles: `tools.appsCall({ app: ${app}, request: parsed(${JSON.stringify(callOf(notes.release, "notes.titles", {}))}) })`,
        }),
        []
      );
      await expect(denied.returned()).resolves.toMatchObject({
        titles: deniedText,
      });
      await expect(appCalls(denied.chat)).resolves.toStrictEqual([
        { outcome: "refused", reason: "permission.denied" },
      ]);
    });

    it("takes the request as a call object, no larger than a request may be", async () => {
      const notes = await notesApp();
      const app = JSON.stringify(notes.app);
      const titles = callOf(notes.release, "notes.titles", {});
      const padded = JSON.stringify(
        callOf(notes.release, "notes.titles", {
          pad: " ".repeat(functionRequestMaxBytes),
        })
      );
      const result = await run(
        notes,
        tryEach({
          text: `tools.appsCall({ app: ${app}, request: ${JSON.stringify(titles)} })`,
          padded: `tools.appsCall({ app: ${app}, request: parsed(${padded}) })`,
        }),
        ["read", "write"]
      );
      expect(result).toStrictEqual({
        text: "appsCall refused its input:\n- /request: expected object, got string",
        padded: functionErrors.create("contract.input_too_large").message,
      });
    });

    it("lets the model answer a call refused before the App ran, though the person can't open the App", async () => {
      const notes = await notesApp();
      const outsider = await signedInApi(idp, "user");
      const titles = JSON.stringify(callOf(notes.release, "notes.titles", {}));
      const chat = await chatOf(
        outsider.userId,
        codeStep(
          `return (await tools.appsCall({ app: ${JSON.stringify(notes.app)}, request: JSON.parse(${titles}) })).result;`
        ),
        says("That App isn't one you can open.")
      );
      await requestGranted(idp, notes.builder, {
        subject: chat.agent,
        object: { type: "app", appId: notes.app },
        actions: ["read"],
        binding: "NOTES",
      });

      await chat.ask("What's in the Notes App?");

      // The refusal reached the model, which answered: the turn didn't
      // stop on a read that handed nothing over.
      const [, after] = chat.provider.requests;
      const sent = JSON.stringify(after?.body);
      expect({
        requests: chat.provider.requests.length,
        refusal: sent.includes("app.not_found"),
        withheld: sent.includes(withheldResult),
        stopped: JSON.stringify(
          await codeResults(chat.stub, chat.chat.id)
        ).includes("agent.history_revoked"),
      }).toStrictEqual({
        requests: 2,
        refusal: true,
        withheld: false,
        stopped: false,
      });
    });

    it("withholds an App's earlier failure from the model once the agent loses the App: the App ran, and its failure may carry its data", async () => {
      const notes = await notesApp();
      const secret = `CANARY-${crypto.randomUUID().slice(0, 8)}`;
      await noteAs(notes, secret);
      const fails = JSON.stringify(
        callOf(notes.release, "notes.failWithFirst", {})
      );
      const chat = await chatOf(
        notes.builder.userId,
        codeStep(
          `return (await tools.appsCall({ app: ${JSON.stringify(notes.app)}, request: JSON.parse(${fails}) })).result;`
        ),
        says("It failed."),
        says("I can't see it any more.")
      );
      const grant = await requestGranted(idp, notes.builder, {
        subject: chat.agent,
        object: { type: "app", appId: notes.app },
        actions: ["read"],
        binding: "NOTES",
      });
      await chat.ask("What's in the Notes App?");
      const admin = await signedInApi(idp, "admin");
      await admin.api.permissions.revoke(grant);
      await chat.ask("And now?");

      expect(
        chat.provider.requests.map(({ body }) => {
          const sent = JSON.stringify(body);
          return {
            secret: sent.includes(secret),
            withheld: sent.includes(withheldResult),
          };
        })
      ).toStrictEqual([
        { secret: false, withheld: false },
        { secret: true, withheld: false },
        { secret: false, withheld: true },
      ]);
    });

    it("withholds an App's earlier answer from the model once the agent loses what the call needed, though it may still write", async () => {
      const notes = await notesApp();
      const secret = `CANARY-${crypto.randomUUID().slice(0, 8)}`;
      await noteAs(notes, secret);
      const titles = JSON.stringify(callOf(notes.release, "notes.titles", {}));
      const chat = await chatOf(
        notes.builder.userId,
        codeStep(
          `return (await tools.appsCall({ app: ${JSON.stringify(notes.app)}, request: JSON.parse(${titles}) })).result;`
        ),
        says(`The App holds ${secret}.`),
        says("I can't see it any more.")
      );
      const grant = await requestGranted(idp, notes.builder, {
        subject: chat.agent,
        object: { type: "app", appId: notes.app },
        actions: ["read"],
        binding: "NOTES",
      });
      // Writing doesn't let it read: the query needed `read`.
      await requestGranted(idp, notes.builder, {
        subject: chat.agent,
        object: { type: "app", appId: notes.app },
        actions: ["write"],
        binding: "NOTES_WRITE",
      });
      await chat.ask("What's in the Notes App?");
      const admin = await signedInApi(idp, "admin");
      await admin.api.permissions.revoke(grant);
      await chat.ask("And now?");

      // The answer reached the model while the agent held the App, and no
      // request after the revocation carries it.
      expect(
        chat.provider.requests.map(({ body }) => {
          const sent = JSON.stringify(body);
          return {
            secret: sent.includes(secret),
            withheld: sent.includes(withheldResult),
          };
        })
      ).toStrictEqual([
        { secret: false, withheld: false },
        { secret: true, withheld: false },
        { secret: false, withheld: true },
      ]);
    });
  }
);
