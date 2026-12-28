import { appFilesPath } from "@grasp-os/shared/app-file-limits";
import type { AuditEvent } from "@grasp-os/shared/audit";
import { auditExportPath } from "@grasp-os/shared/audit-log";
import { connectionCallbackPath } from "@grasp-os/shared/connections";
import { errorReportPath } from "@grasp-os/shared/error-reports";
import { functionRequestMaxBytes } from "@grasp-os/shared/function-limits";
import { appIdSchema } from "@grasp-os/shared/ids";
import { isRecord } from "@grasp-os/shared/json";
import { appFunctionPath } from "@grasp-os/shared/pages";
import { speechPath, transcriptionPath } from "@grasp-os/shared/voice";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { PageFrameRpc } from "../src/apps/pages/frame-rpc.ts";
import { staffAudited } from "../src/audit/staff-audit.ts";
import { testApp } from "./app-definitions.ts";
import type { TestApp } from "./app-definitions.ts";
import { commitApp } from "./apps.ts";
import { mockIdp } from "./idp.ts";
import { makeLive } from "./live-version.ts";
import { enteredFrame, frameApi, fromOwnFrame } from "./page-frames.ts";
import type { AppFrame } from "./page-frames.ts";
import { clientOrigin } from "./sign-in-config.ts";
import {
  auditedDuring,
  openRpc,
  outcome,
  routed,
  signedIn,
  signedInApi,
  staffPerson,
  whoami,
} from "./sign-in.ts";
import { callWaitMs, sessionMethods, targetMethods } from "./target-methods.ts";

// Every view and action of Grasp's staff is in the client's audit log
// (GRA-1087, its threat model): each ask, over `/rpc` or a route, writes
// one entry the client's admins see, as "(Grasp staff)", naming what was
// asked and never what it holds; a refused ask is on record too. The ways
// it can fail, tried here:
// 1. A surface staff ask, answered or refused, writes no entry.
// 2. A page asking again floods the log, or a view of something else is
//    folded into another's entry.
// 3. An entry repeats what was read: a search's terms, a document's text.
// 4. A person who isn't staff writes staff entries.

const idp = mockIdp();

/** A staff session and its API, on a connection of its own. */
const staffOn = async () => {
  const session = await signedIn(idp, "grasp-staff", staffPerson());
  const { core } = await openRpc(session);
  return { session, api: core.authenticate() };
};

/** The staff entries among `events`. */
const staffViews = (events: readonly AuditEvent[]): AuditEvent[] =>
  events.filter(({ action }) => action === "staff.accessed");

/** The surface each staff entry among `events` names. */
const surfacesOf = (events: readonly AuditEvent[]): unknown[] =>
  staffViews(events).map(({ detail }) => detail.surface);

/** An App whose page writes notes. */
const notesApp: TestApp = testApp(
  {
    tables: {
      notes: {
        fields: { title: "v.string().min(1).max(200)" },
        access: { read: "appMembers", write: "appMembers" },
      },
    },
  },
  {
    "server/notes.ts": `import { v } from "@grasp-os/sdk/app";
import { mutation } from "@server/_generated/server";

export const create = mutation({
  args: { title: v.string().min(1).max(200) },
  returns: v.id("notes"),
  handler: async (ctx, args) => await ctx.db.insert("notes", args),
});
`,
    "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
function Notes() {
  return <p>Notes</p>;
}

export const Route = createFileRoute("/")({ component: Notes });
`,
  }
);

/**
 * A Notes App of the staff member's own on `api`, live, and its frame
 * as their page opened it: an App they may use, so its address answers
 * them.
 */
const ownFrame = async (
  api: Awaited<ReturnType<typeof staffOn>>["api"]
): Promise<{ app: string; frame: AppFrame }> => {
  const { id: app } = await api.apps.create({ name: "Notes" });
  const { version } = await commitApp(api, app, notesApp);
  await makeLive(env, await api.whoami(), app, version);
  return { app, frame: await enteredFrame(await api.pages.open(app)) };
};

/** A text that must never reach the log. */
const secret = `Salary${crypto.randomUUID().slice(0, 8)}`;

describe("Grasp staff's views, audited", () => {
  it("write one entry for each ask, answered or refused, over /rpc or a route, without content", async () => {
    const admin = await signedInApi(idp, "admin");
    const uploadId = crypto.randomUUID();
    const { session, api } = await staffOn();
    const app = crypto.randomUUID();
    const own = await ownFrame(api);
    const reads: [string, () => Promise<unknown>][] = [
      ["chats.search", async () => await api.chats.search(secret)],
      [
        "brainSources.uploadOf",
        async () => await api.brainSources.uploadOf(uploadId),
      ],
      ["chats.list", async () => await api.chats.list()],
      ["decisions.waiting", async () => await api.decisions.waiting()],
      ["audit.search", async () => await api.audit.search()],
      ["workflows.runs", async () => await api.workflows.runs()],
      [
        "audit.export",
        async () =>
          await routed(`${auditExportPath}?format=csv`, {
            headers: { cookie: session },
          }),
      ],
      [
        "app.files",
        async () =>
          await fromOwnFrame(own.frame, `${appFilesPath}/notes/files/f1`),
      ],
      [
        "pages.checkLink",
        async () =>
          await api.pages.checkLink(
            app,
            { artifact: "0".repeat(64), version: 1 },
            "links",
            "https://help.example.com/"
          ),
      ],
      [
        "connections.callback",
        async () =>
          await routed(`${connectionCallbackPath}?state=staff-probe`, {
            headers: { cookie: session },
          }),
      ],
      [
        "error.report",
        async () =>
          await routed(errorReportPath, {
            method: "POST",
            headers: {
              cookie: session,
              origin: clientOrigin,
              "content-type": "application/json",
            },
            body: "{}",
          }),
      ],
      [
        "onboarding.speech",
        async () =>
          await routed(speechPath, {
            method: "POST",
            // From the deployment's own page: a request that names no
            // origin is refused before anything is read.
            headers: {
              "content-type": "application/json",
              cookie: session,
              origin: clientOrigin,
            },
            body: JSON.stringify({ text: "Hello.", language: "en" }),
          }),
      ],
      [
        "onboarding.transcription",
        async () => {
          const response = await routed(transcriptionPath, {
            headers: {
              Upgrade: "websocket",
              Origin: clientOrigin,
              cookie: session,
            },
          });
          const socket = response.webSocket;
          if (socket === null) {
            throw new Error(`Expected a WebSocket, got ${response.status}`);
          }
          const answered = Promise.withResolvers<null>();
          socket.addEventListener("message", () => {
            answered.resolve(null);
          });
          socket.addEventListener("close", () => {
            answered.resolve(null);
          });
          socket.accept();
          // Who listens is read once the page says how it will talk.
          socket.send(
            JSON.stringify({
              type: "start",
              language: "en",
              sampleRate: 16_000,
            })
          );
          await Promise.race([answered.promise, scheduler.wait(callWaitMs)]);
          socket.close();
        },
      ],
      [
        "app.functions.stream",
        async () =>
          await fromOwnFrame(own.frame, `${appFunctionPath}/stream`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({}),
          }),
      ],
    ];
    const written: Record<string, unknown[]> = {};
    const all: AuditEvent[] = [];
    for (const [surface, read] of reads) {
      // oxlint-disable-next-line no-await-in-loop -- one read, then its entries
      const events = await auditedDuring(
        async () => {
          await outcome(read());
        },
        { staffAccesses: true }
      );
      written[surface] = surfacesOf(events);
      all.push(...staffViews(events));
    }
    const seen = await admin.api.audit.search({ action: "staff.accessed" });

    expect(written).toStrictEqual(
      Object.fromEntries(reads.map(([surface]) => [surface, [surface]]))
    );
    expect({
      actors: [...new Set(all.map(({ actor }) => actor.type))],
      upload: all.find(
        ({ detail }) => detail.surface === "brainSources.uploadOf"
      )?.provenance,
      content: JSON.stringify(all).includes(secret),
      // The client's admins read them in their own log.
      visible: all.every(({ id }) =>
        seen.records.some(({ event }) => event?.id === id)
      ),
    }).toStrictEqual({
      actors: ["staff"],
      upload: [uploadId],
      content: false,
      visible: true,
    });
  });

  it("tells one file from another by its bytes, never written out as text, whatever the caller answers for itself", async () => {
    const { api } = await staffOn();
    await api.whoami();
    const chat = crypto.randomUUID();
    const stringified = vi.spyOn(JSON, "stringify");
    onTestFinished(() => {
      stringified.mockRestore();
    });

    const events = await auditedDuring(
      async () => {
        for (const text of ["first", "first", "second"]) {
          const file = {
            name: "notes.txt",
            bytes: new TextEncoder().encode(text),
            // Awaited, the file would be whatever its caller answers.
            // oxlint-disable-next-line unicorn/no-thenable -- what a caller could send
            then: (answer: (file: string) => void) => {
              answer("same");
            },
          };
          // A chat that doesn't exist: refused, after the staff check.
          // oxlint-disable-next-line no-await-in-loop -- consecutive views
          await outcome(api.chats.attachFile(chat, file));
        }
      },
      { staffAccesses: true }
    );

    const holdsBytes = (value: unknown): boolean =>
      value instanceof Uint8Array ||
      (Array.isArray(value) && value.some(holdsBytes)) ||
      (isRecord(value) && Object.values(value).some(holdsBytes));
    expect({
      surfaces: surfacesOf(events),
      asText: stringified.mock.calls.filter(([value]) => holdsBytes(value)),
    }).toStrictEqual({
      surfaces: ["chats.attachFile", "chats.attachFile"],
      asText: [],
    });
  });

  it("audits staff credential submissions without indexing or hashing their fields", async () => {
    const { api } = await staffOn();
    const chatId = crypto.randomUUID();
    const secrets = [crypto.randomUUID(), `sk_${crypto.randomUUID()}`] as const;
    const events = await auditedDuring(
      async () => {
        for (const [id, callId, keyId] of [
          [chatId, "call", secrets[0]],
          [chatId, "call", secrets[1]],
          [crypto.randomUUID(), "call", secrets[0]],
          [chatId, "another-call", secrets[0]],
        ] as const) {
          // Even a refused call reaches the staff check. Changing only the
          // credential must not change its repeat-view hash.
          // oxlint-disable-next-line no-await-in-loop -- consecutive views
          await outcome(
            api.chats.submitSecret(id, callId, "sample-key", {
              keyId,
              clientId: keyId,
            })
          );
        }
      },
      { staffAccesses: true }
    );
    const outbox = await env.DB.prepare("SELECT * FROM audit_outbox").all();
    expect(surfacesOf(events)).toStrictEqual([
      "chats.submitSecret",
      "chats.submitSecret",
      "chats.submitSecret",
    ]);
    for (const credential of secrets) {
      expect(JSON.stringify([events, outbox])).not.toContain(credential);
    }
  });

  it("distinguishes provider submissions by provider alone, including refused changes", async () => {
    const { api } = await staffOn();
    const keys = [crypto.randomUUID(), crypto.randomUUID()];
    const events = await auditedDuring(
      async () => {
        for (const key of keys) {
          // A malformed request with an ID-shaped credential field must
          // reach neither provenance nor the hash, even before validation.
          const request = { provider: "openai", key, clientId: key } as const;
          // oxlint-disable-next-line no-await-in-loop -- consecutive views
          await outcome(api.aiProviders.add(request));
          // oxlint-disable-next-line no-await-in-loop -- consecutive views
          await outcome(api.personalAi.add(request));
        }
        await outcome(api.aiProviders.add({ provider: "anthropic", key: "" }));
      },
      { staffAccesses: true }
    );
    expect(surfacesOf(events)).toStrictEqual([
      "aiProviders.add",
      "personalAi.add",
      "aiProviders.add",
    ]);
    for (const key of keys) {
      expect(JSON.stringify(events)).not.toContain(key);
    }
  });

  it("write a streaming call of an App's functions whose body is past its bound, refused as too large", async () => {
    const { api } = await staffOn();
    const { frame } = await ownFrame(api);
    let status = 0;
    const events = await auditedDuring(
      async () => {
        const response = await fromOwnFrame(
          frame,
          `${appFunctionPath}/stream`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: `{${" ".repeat(functionRequestMaxBytes)}}`,
          }
        );
        ({ status } = response);
        await response.body?.cancel();
      },
      { staffAccesses: true }
    );
    expect({ status, surfaces: surfacesOf(events) }).toStrictEqual({
      status: 413,
      surfaces: ["app.functions.stream"],
    });
  });

  it("write a call of an App's functions over the page's connection, naming the App", async () => {
    const { api } = await staffOn();
    const own = await ownFrame(api);
    const { app } = own;
    const frame = await frameApi(own.frame);
    let answer: unknown;

    const events = await auditedDuring(
      async () => {
        answer = await frame.call(
          JSON.stringify({
            reference: { name: "notes.create", kind: "mutation" },
            args: { title: "Hello" },
          })
        );
      },
      { staffAccesses: true }
    );
    const entry = staffViews(events).find(
      ({ detail }) => detail.surface === "app.functions"
    );

    expect({
      ok: isRecord(answer) && isRecord(answer.result) && answer.result.ok,
      app: entry?.provenance,
      kinds: entry?.detail.kinds,
    }).toStrictEqual({ ok: true, app: [app], kinds: "app" });
  });

  it("write the same view once a window, and every other view apart", async () => {
    const [first, second] = [crypto.randomUUID(), crypto.randomUUID()];
    const { api } = await staffOn();
    await api.whoami();

    const events = await auditedDuring(
      async () => {
        for (let time = 0; time < 5; time += 1) {
          // oxlint-disable-next-line no-await-in-loop -- a page asking again
          await outcome(api.brainSources.uploadOf(first));
        }
        await outcome(api.brainSources.uploadOf(second));
      },
      { staffAccesses: true }
    );

    expect(
      staffViews(events).map(({ detail, provenance }) => [
        detail.surface,
        provenance,
      ])
    ).toStrictEqual([
      ["brainSources.uploadOf", [first]],
      ["brainSources.uploadOf", [second]],
    ]);
  });

  it("name an argument that isn't a platform ID by its kind alone, and tell distinct asks apart", async () => {
    const { api } = await staffOn();
    await api.whoami();
    const asked = [
      // Shaped like an ID, but a query: its kind alone.
      crypto.randomUUID(),
      "salary_review",
      "anna_de_vries",
      `sk_live_${"4eC39HqLyjWDarjtT1zdp7dc".repeat(2)}`,
      `ghp_${"16C7e42F292c6912E7710c838347Ae178B4a".slice(0, 36)}`,
    ];

    const events = await auditedDuring(
      async () => {
        for (const query of asked) {
          // oxlint-disable-next-line no-await-in-loop -- one ask after another
          await outcome(api.chats.search(query));
        }
      },
      { staffAccesses: true }
    );
    const views = staffViews(events);

    expect({
      entries: views.map(({ detail, provenance }) => [
        detail.surface,
        detail.kinds,
        provenance,
      ]),
      leaked: asked.filter((query) => JSON.stringify(views).includes(query)),
    }).toStrictEqual({
      entries: asked.map(() => ["chats.search", "query", []]),
      leaked: [],
    });
  });

  it("never name a roster person's ID on any of the onboarding's methods, only kinds", async () => {
    const { api } = await staffOn();
    await api.whoami();
    const person = crypto.randomUUID();

    const events = await auditedDuring(
      async () => {
        await outcome(api.onboarding.linksTaken([person]));
        await outcome(
          api.onboarding.correctAddress(person, "someone@acme.test")
        );
      },
      { staffAccesses: true }
    );
    const views = staffViews(events);

    expect({
      surfaces: views.map(({ detail }) => detail.surface),
      named: JSON.stringify(views).includes(person),
    }).toStrictEqual({
      surfaces: ["onboarding.linksTaken", "onboarding.correctAddress"],
      named: false,
    });
  });

  it("write the same view asked at once only once, and the same method of two targets apart", async () => {
    const uploadId = crypto.randomUUID();
    const { api } = await staffOn();
    await api.whoami();
    const session = await signedIn(idp, "grasp-staff", staffPerson());
    const staff = await whoami(session);
    const check = staffAudited(env, async () => await Promise.resolve(staff));
    const frames = [crypto.randomUUID(), crypto.randomUUID()].map(
      (app) =>
        new PageFrameRpc({
          env,
          check,
          userId: staff.userId,
          app: appIdSchema.parse(app),
          run: undefined,
          // SAFETY: never reached: the Apps don't exist, so no call goes
          // past its check to follow a query.
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
          queries: {} as never,
        })
    );

    const events = await auditedDuring(
      async () => {
        await Promise.all(
          Array.from(
            { length: 5 },
            async () => await outcome(api.brainSources.uploadOf(uploadId))
          )
        );
        for (const frame of frames) {
          // oxlint-disable-next-line no-await-in-loop -- one frame, then the other
          await outcome(frame.call("{}"));
        }
      },
      { staffAccesses: true }
    );

    expect(
      staffViews(events).map(({ detail }) => detail.surface)
    ).toStrictEqual([
      "brainSources.uploadOf",
      // A call is also an App's functions called (`app.functions`).
      "pageFrame.call",
      "app.functions",
      "pageFrame.call",
      "app.functions",
    ]);
  });

  it("write no staff entry for an admin who isn't staff", async () => {
    const admin = await signedInApi(idp, "admin");

    const events = await auditedDuring(
      async () => {
        await admin.api.brainSources.uploadOf(crypto.randomUUID());
        await admin.api.chats.search("handbook");
        await admin.api.chats.list();
        await routed(`${auditExportPath}?format=csv`, {
          headers: { cookie: admin.session },
        });
      },
      { staffAccesses: true }
    );

    expect(staffViews(events)).toStrictEqual([]);
  });

  it("write an entry for a call of every method of every namespace", async () => {
    const session = await signedIn(idp, "grasp-staff", staffPerson());
    const staff = await whoami(session);
    // Each call on a connection of its own: a namespace that reads
    // through others (`waiting.list`) records their views too, so on one
    // connection a later call of theirs would be a repeat, written once.
    const connection = async () =>
      await sessionMethods(async () => await Promise.resolve(staff));
    const calls = await connection();
    const unaudited: string[] = [];
    const naming: string[] = [];
    let onboarding = 0;
    for (const { name, arity } of calls) {
      // oxlint-disable-next-line no-await-in-loop -- one connection, then its call
      const connected = await connection();
      const call = connected.find((method) => method.name === name)?.call;
      if (call === undefined) {
        throw new Error(`${name} isn't on a new connection`);
      }
      // The onboarding's methods take the roster's people by ID: each is
      // called with an ID in every place, which its entry must never name.
      const id = crypto.randomUUID();
      const isOnboarding = name.startsWith("session.onboarding");
      onboarding += isOnboarding ? 1 : 0;
      const args = isOnboarding ? Array.from({ length: arity }, () => id) : [];
      // oxlint-disable-next-line no-await-in-loop -- one call, then its entry
      const events = await auditedDuring(
        async () => {
          await Promise.race([
            outcome(Promise.resolve().then(() => call(...args))),
            scheduler.wait(callWaitMs),
          ]);
        },
        { staffAccesses: true }
      );
      const method = name.split(".").at(-1) ?? "";
      const views = staffViews(events);
      if (
        !views.some(({ detail }) =>
          String(detail.surface).endsWith(`.${method}`)
        )
      ) {
        unaudited.push(name);
      }
      if (isOnboarding && JSON.stringify(views).includes(id)) {
        naming.push(name);
      }
    }

    expect(calls.length).toBeGreaterThan(100);
    expect(onboarding).toBeGreaterThan(20);
    expect({ unaudited, naming }).toStrictEqual({ unaudited: [], naming: [] });
  });

  it("write an entry for a call of every method of a target a call hands out: a page's frame", async () => {
    const session = await signedIn(idp, "grasp-staff", staffPerson());
    const staff = await whoami(session);
    const frame = new PageFrameRpc({
      env,
      check: staffAudited(env, async () => await Promise.resolve(staff)),
      userId: staff.userId,
      app: appIdSchema.parse(crypto.randomUUID()),
      run: undefined,
      // SAFETY: never reached: every call is checked first, and the App
      // doesn't exist, so none follows a query.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      queries: {} as never,
    });
    // Closing lets go of what the frame follows: it reads and changes
    // nothing of the client's.
    const methods = await targetMethods(frame, "frame");
    const calls = methods.filter(({ name }) => name !== "frame.close");
    const unaudited: string[] = [];
    for (const { name, call } of calls) {
      // oxlint-disable-next-line no-await-in-loop -- one call, then its entry
      const events = await auditedDuring(
        async () => {
          await Promise.race([
            outcome(Promise.resolve().then(call)),
            scheduler.wait(callWaitMs),
          ]);
        },
        { staffAccesses: true }
      );
      const method = name.split(".").at(-1) ?? "";
      if (
        !staffViews(events).some(({ detail }) =>
          String(detail.surface).endsWith(`.${method}`)
        )
      ) {
        unaudited.push(name);
      }
    }

    expect(calls.map(({ name }) => name)).toStrictEqual([
      "frame.call",
      "frame.watchQuery",
    ]);
    expect(unaudited).toStrictEqual([]);
  });
});
