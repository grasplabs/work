import { toBase64 } from "@grasp-os/shared/encoding";
import { transcriptionPath } from "@grasp-os/shared/voice";
import type { TranscriptionStart } from "@grasp-os/shared/voice";
import {
  createExecutionContext,
  runInDurableObject,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { sessionRecheckMs } from "../src/session-check.ts";
import type { RealtimeSocket } from "./ai-providers-fake.ts";
import { allEvents, logHead, eventsAfter } from "./audit-events.ts";
import { platformMistralKey } from "./connect-providers.ts";
import { mockIdp } from "./idp.ts";
import { spentMicros } from "./model-usage.ts";
import { closeWhenTestEnds } from "./open-sockets.ts";
import {
  actOnRealtime,
  connectWithoutGraspKeys,
  newestSocket,
  realtimeSockets,
} from "./platform-providers.ts";
import { clientOrigin } from "./sign-in-config.ts";
import {
  keepStaffOut,
  openRpc,
  outcome,
  routed,
  signedIn,
  signedInApi,
  signedInWithRole,
  staffPerson,
  unique,
  whoami,
} from "./sign-in.ts";

// What someone says, written down as they say it, relayed through core
// over a WebSocket on the page's own origin (src/onboarding/
// transcription.ts). Mistral's Voxtral realtime transcription, Grasp's own by
// default (@grasp-os/shared/platform-ai), reached through connect, is the
// outside system: a fake behind connect's fetch that answers the first
// audio of a stretch with a delta, and each commit with a transcript
// (test/ai-providers-fake.ts). Connect, the store and the audit
// log are real. The ways it can fail, tried here (GRA-361, C4 and
// A1):
//
// - A socket for nobody signed in, for a session for an interview alone, for
//   Grasp's staff while the organization keeps them out, from another site,
//   or one that sends audio before its start.
// - One side closing and the other left open, holding the upstream (and
//   its bill) or the page's microphone.
// - Audio kept anywhere: the store, the database, the audit log.
// - Listening on after the member no longer may: removed, or signed out.
// - Sockets opened side by side by one member, each
//   hearing a day's budget; a member hearing more than an admin did, or an
//   admin twice; one member's dictation spending another's budget.
// - Sockets opened and closed with nothing said, each an upstream session
//   and a model call the gateway audits, costing nothing of the day's
//   budget, so a loop of them never runs out.
// - A member's dictation (GRA-1998) audited as the onboarding's, more than
//   once, or as the system's.
// - Listening with a model the gateway or the rules don't let it use
//   (GRA-1064). It is charged to Grasp's own key, never the
//   deployment's.
// - What a page is told up front of whether dictation is set up
//   (`dictationSetUp`) saying something else than a dictation then does:
//   offered where core refuses it, or hidden where core listens, for a
//   member who isn't an admin too; a day's budget spent read as not set
//   up; or the question itself a model call, audited or charged.

const idp = mockIdp();

/** The realtime sockets Mistral's fake took while `run` ran, as they are now. */
interface Upstream {
  opened: RealtimeSocket[];
}

let monthsUsed = 0;

/** A month no other test counts spend in: from 2800, clear of other files. */
const newMonth = (): string => {
  monthsUsed += 1;
  return `${2800 + Math.floor(monthsUsed / 12)}-${String((monthsUsed % 12) + 1).padStart(2, "0")}`;
};

/**
 * What `run` returns with model spend counted in `month`, and the
 * realtime sockets Mistral's fake took meanwhile.
 */
const relaying = async <T>(
  run: () => Promise<T>,
  { month }: { month?: string } = {}
): Promise<{ upstream: Upstream; result: T }> => {
  const before = env.SPEND_MONTH;
  const { length: known } = await realtimeSockets();
  if (month !== undefined) {
    env.SPEND_MONTH = month;
  }
  try {
    const result = await run();
    const sockets = await realtimeSockets();
    return { upstream: { opened: sockets.slice(known) }, result };
  } finally {
    env.SPEND_MONTH = before;
  }
};

/** How the newest realtime socket closed, once it did. */
const upstreamClosed = async (): Promise<number | null> =>
  await vi.waitFor(
    async () => {
      const last = await newestSocket();
      if (last?.closed === null || last === undefined) {
        throw new Error("The upstream is still open");
      }
      return last.closed;
    },
    { timeout: 10_000, interval: 50 }
  );

/** What core sends the page, as these tests read it. */
const messageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("ready"),
    maxSeconds: z.number(),
  }),
  z.object({ type: z.literal("partial"), text: z.string() }),
  z.object({
    type: z.literal("final"),
    text: z.string(),
    words: z.array(
      z.object({ text: z.string(), startMs: z.number(), endMs: z.number() })
    ),
  }),
  z.object({
    type: z.literal("error"),
    code: z.string(),
    message: z.string(),
  }),
]);
type Message = z.infer<typeof messageSchema>;

/** A socket the page opened to the relay, read a message at a time. */
const listen = async (headers: Record<string, string> = {}, coreEnv = env) => {
  // What core does once the socket ends (counting, charging and auditing
  // it) it hands this request's `waitUntil`.
  const ctx = createExecutionContext();
  const response = await routed(
    transcriptionPath,
    { headers: { Upgrade: "websocket", Origin: clientOrigin, ...headers } },
    coreEnv,
    ctx
  );
  const socket = response.webSocket;
  if (!socket) {
    throw new Error(`Expected a WebSocket, got ${response.status}`);
  }
  const received: Message[] = [];
  let read = 0;
  let arrived = Promise.withResolvers<null>();
  const closed = Promise.withResolvers<number>();
  socket.addEventListener("message", (event) => {
    received.push(messageSchema.parse(JSON.parse(String(event.data))));
    arrived.resolve(null);
  });
  socket.addEventListener("close", (event) => {
    closed.resolve(event.code);
    arrived.resolve(null);
  });
  socket.accept();
  closeWhenTestEnds(socket);
  return {
    socket,
    closed: closed.promise,
    /** Sends the first frame. */
    start: (start: TranscriptionStart | Record<string, unknown>) => {
      socket.send(JSON.stringify(start));
    },
    /** The next message core sent; `undefined` once it closed with none left. */
    next: async (): Promise<Message | undefined> => {
      while (read === received.length && socket.readyState === WebSocket.OPEN) {
        arrived = Promise.withResolvers<null>();
        // oxlint-disable-next-line no-await-in-loop -- one message at a time
        await arrived.promise;
      }
      const message = received[read];
      read += 1;
      return message;
    },
    /**
     * Every message not read yet, once the socket closed and core is done
     * with its end, and how it closed. Core ends its side before the page
     * hears the close, then counts, charges and audits it in the
     * background: waited for here, so what it wrote is there to read.
     */
    ended: async () => {
      const code = await closed.promise;
      await waitOnExecutionContext(ctx);
      return { messages: received.slice(read), code };
    },
  };
};

/** A tenth of a second of 16 kHz audio: 3,200 bytes of `fill`. */
const tenthOfASecond = (fill = 7): Uint8Array =>
  new Uint8Array(3200).fill(fill);

/** An error's code and the close code after it. */
const refusalOf = async (page: Awaited<ReturnType<typeof listen>>) => {
  const { messages, code } = await page.ended();
  return {
    errors: messages.map((message) =>
      message.type === "error" ? message.code : message.type
    ),
    code,
  };
};

/** Two seconds of 8 kHz audio: 32,000 bytes, a frame's most. */
const twoSeconds = (): Uint8Array => new Uint8Array(32_000).fill(7);

/** What `seconds` heard cost, in micros: $0.60 an hour. */
const heardMicros = (seconds: number): number =>
  Math.round(((seconds * 0.6) / 3600) * 1e6);

/** What the organization's keys spent in `month`: nothing heard counts there. */
const deploymentSpend = async (month: string) => await spentMicros(month);

/** What Grasp's own key spent in `month`: what was heard counts there. */
const graspSpend = async (month: string) =>
  await spentMicros(month, { credential: "platform" });

/**
 * Holds `seconds` of a member's day as a socket opened elsewhere would, so
 * the next one of theirs holds only what is left.
 */
const holdOfDay = async (userId: string, seconds: number) => {
  await onboardingStore(env).transcriptionOpened({
    who: `user:${userId}:heard`,
    budget: 30 * 60,
    most: seconds,
  });
};

/** A member's start: the session the upgrade carried says who. */
const memberStart = {
  type: "start",
  language: "en",
  sampleRate: 16_000,
} as const;

/** A start whose audio is at 8 kHz. */
const slowStart = { ...memberStart, sampleRate: 8000 } as const;

/** Whether dictation is set up, as the page behind `cookie` is told. */
const dictationSetUp = async (cookie: string, coreEnv = env) => {
  const { core } = await openRpc(cookie, { coreEnv });
  try {
    using session = core.authenticate();
    return await session.dictationSetUp();
  } finally {
    core[Symbol.dispose]();
  }
};

/** The model calls the audit log holds after `head`, oldest first. */
const modelCallsAudited = async (head: number) => {
  const events = await eventsAfter(head);
  return events
    .filter(({ action }) => action === "model.call")
    .map(({ actor, detail }) => ({
      actor,
      purpose: detail?.purpose,
      platform: detail?.platform,
      seconds: detail?.seconds,
    }));
};

/** Bytes as text, so audio written anywhere as text or bytes shows. */
const asText = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    inner instanceof ArrayBuffer ? new TextDecoder().decode(inner) : inner
  );

/** Tables SQLite and the runtime keep for themselves. */
const ownTable = /^(?:_cf|sqlite_|d1_)/u;

/** Everything the onboarding's store and the database hold, as text. */
const everythingStored = async (): Promise<string> => {
  const stored = await runInDurableObject(
    onboardingStore(env),
    (_object, state) =>
      state.storage.sql
        .exec<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table'"
        )
        .toArray()
        .filter(({ name }) => !ownTable.test(name))
        .map(({ name }) =>
          asText(state.storage.sql.exec(`SELECT * FROM "${name}"`).toArray())
        )
        .join("\n")
  );
  const { results } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table'"
  ).all<{ name: string }>();
  const tables = await Promise.all(
    results
      .filter(({ name }) => !ownTable.test(name))
      .map(async ({ name }) => {
        const rows = await env.DB.prepare(`SELECT * FROM "${name}"`).all();
        return asText(rows.results);
      })
  );
  return [stored, ...tables, asText(await allEvents())].join("\n");
};

describe("live transcription relayed through core", { timeout: 60_000 }, () => {
  it("relays a member's audio, resampled for the session, and hears it back as partial and final transcripts", async () => {
    const { session: cookie } = await signedInWithRole(idp, "user");
    const store = onboardingStore(env);
    const { setup } = await store.stephen();
    await store.saveStephen(
      { ...setup, terms: ["Periwinkle"] },
      { type: "system" }
    );

    const { upstream, result } = await relaying(async () => {
      const page = await listen({ cookie });
      page.start({ ...memberStart, language: "nl" });
      const ready = await page.next();
      page.socket.send(tenthOfASecond());
      const partial = await page.next();
      page.socket.send(JSON.stringify({ type: "commit" }));
      // The rest of the stretch, written down once silence followed it.
      const flushed = await page.next();
      const final = await page.next();
      page.socket.close(1000, "Done");
      await page.ended();
      return { ready: ready?.type, partial, flushed, final };
    });

    const [opened] = upstream.opened;
    const session = z
      .object({
        audio_format: z.unknown(),
        language: z.string(),
        target_streaming_delay_ms: z.number(),
      })
      .parse(opened?.session);
    expect({
      ...result,
      path: opened?.path,
      authorization: opened?.authorization,
      format: session.audio_format,
      language: session.language,
      // What to listen out for is the store's: the company's own words.
      keyterms: JSON.stringify(opened?.session).includes("Periwinkle"),
      events: opened?.events,
      // A tenth of a second at 16 kHz, as the session takes it.
      audio: opened?.audioBytes,
      samples: opened?.firstSamples,
    }).toStrictEqual({
      ready: "ready",
      partial: { type: "partial", text: "Hello" },
      flushed: { type: "partial", text: "Hello there" },
      // The session times no words.
      final: { type: "final", text: "Hello there", words: [] },
      path: "/v1/audio/transcriptions/realtime?model=voxtral-mini-transcribe-realtime-3",
      // Grasp's key, which connect added: core sent none.
      authorization: `Bearer ${platformMistralKey}`,
      format: { encoding: "pcm_s16le", sample_rate: 16_000 },
      language: "nl",
      keyterms: true,
      events: ["session.update", "input_audio.append", "input_audio.append"],
      // A tenth of a second, then the silence after the stretch.
      audio: 3198 + 15_360,
      samples: Array.from({ length: 8 }, () => 0x07_07),
    });
  });

  it("answers a commit with nothing said since the last with an empty final, in its place", async () => {
    const { session } = await signedInWithRole(idp, "user");

    const { upstream, result } = await relaying(async () => {
      const page = await listen({ cookie: session });
      page.start(memberStart);
      await page.next();
      page.socket.send(tenthOfASecond());
      await page.next();
      page.socket.send(JSON.stringify({ type: "commit" }));
      // Nothing sent since: nothing to settle.
      page.socket.send(JSON.stringify({ type: "commit" }));
      const flushed = await page.next();
      const finals = [await page.next(), await page.next()];
      page.socket.close(1000, "Done");
      return { flushed, finals };
    });

    expect({
      ...result,
      // The audio, then each commit's silence.
      appended: upstream.opened[0]?.events.filter(
        (type) => type === "input_audio.append"
      ).length,
    }).toStrictEqual({
      flushed: { type: "partial", text: "Hello there" },
      finals: [
        { type: "final", text: "Hello there", words: [] },
        { type: "final", text: "", words: [] },
      ],
      appended: 3,
    });
  });

  it.each([
    ["nobody signed in", "none", "auth.unauthenticated"],
    [
      "a session for an interview alone",
      "interviewOnly",
      "auth.unauthenticated",
    ],
    [
      "Grasp's staff while the organization keeps them out",
      "staff",
      "auth.unauthenticated",
    ],
    ["audio before its start", "audio", "transcription.invalid"],
    ["a start the relay doesn't take", "invalid", "transcription.invalid"],
  ] as const)(
    "refuses a socket for %s, opening nothing upstream",
    async (_, kind, refusal) => {
      const headers: Record<string, string> = {};
      if (kind === "staff") {
        // Signed in, then kept out by the organization's admin.
        headers.cookie = await signedIn(idp, "grasp-staff", staffPerson());
        const { api: admin } = await signedInApi(idp, "admin");
        await keepStaffOut(admin);
      } else if (kind === "interviewOnly") {
        // As signing in for an interview makes one before Grasp's go.
        const member = await signedInWithRole(idp, "user");
        await env.DB.prepare(
          "UPDATE sessions SET interview = 1 WHERE user_id = ?"
        )
          .bind(member.userId)
          .run();
        headers.cookie = member.session;
      } else if (kind !== "none") {
        const member = await signedInWithRole(idp, "user");
        headers.cookie = member.session;
      }

      const { upstream, result } = await relaying(async () => {
        const page = await listen(headers);
        if (kind === "audio") {
          page.socket.send(tenthOfASecond());
        } else if (kind === "invalid") {
          page.start({ ...memberStart, sampleRate: 1234 });
        } else {
          page.start(memberStart);
        }
        return await refusalOf(page);
      });

      expect({ ...result, upstream: upstream.opened.length }).toStrictEqual({
        errors: [refusal],
        code: 1008,
        upstream: 0,
      });
    }
  );

  it.each(["admin", "user"] as const)(
    "opens no socket from another site, even with the session of a member signed in as %s",
    async (role) => {
      const { session } = await signedInWithRole(idp, role);

      const response = await routed(transcriptionPath, {
        headers: {
          Upgrade: "websocket",
          Origin: "https://elsewhere.example",
          cookie: session,
        },
      });

      expect([response.status, response.webSocket]).toStrictEqual([403, null]);
    }
  );

  it.each([
    ["the page leaves", "page", { upstream: 1000, page: 1000, errors: [] }],
    [
      "the upstream ends",
      "upstream",
      { upstream: 1000, page: 1000, errors: [] },
    ],
    [
      "the upstream fails",
      "failed",
      { upstream: 1011, page: 1011, errors: ["transcription.failed"] },
    ],
  ] as const)("closes both sides when %s", async (_, side, closes) => {
    const { session } = await signedInWithRole(idp, "user");

    const { result } = await relaying(async () => {
      const page = await listen({ cookie: session });
      page.start(memberStart);
      await page.next();
      if (side === "page") {
        page.socket.close(1000, "Done");
      } else {
        await actOnRealtime({ close: side === "upstream" ? 1000 : 1011 });
      }
      const [upstreamCode, ended] = await Promise.all([
        upstreamClosed(),
        page.ended(),
      ]);
      return {
        upstream: upstreamCode,
        page: ended.code,
        errors: ended.messages.map((message) =>
          message.type === "error" ? message.code : message.type
        ),
      };
    });

    expect(result).toStrictEqual(closes);
  });

  it.each([
    ["the member is removed", "removed", "auth.unauthenticated"],
    ["the member signs out", "signed_out", "auth.unauthenticated"],
  ] as const)(
    "stops listening, upstream too, once %s while the socket is open",
    async (_, change, refusal) => {
      const { session, userId } = await signedInWithRole(idp, "user");

      const { result } = await relaying(async () => {
        const page = await listen({ cookie: session });
        page.start(memberStart);
        await page.next();
        await env.DB.prepare(
          change === "removed"
            ? "DELETE FROM members WHERE user_id = ?"
            : "DELETE FROM sessions WHERE user_id = ?"
        )
          .bind(userId)
          .run();
        const [ended, upstreamCode] = await Promise.all([
          refusalOf(page),
          upstreamClosed(),
        ]);
        return { ...ended, upstream: upstreamCode };
      });

      expect(result).toStrictEqual({
        errors: [refusal],
        code: 1008,
        upstream: 1000,
      });
    }
  );

  it.each(["user", "builder", "admin"] as const)(
    "relays for a member signed in as %s, audited once as their own dictation, never in the onboarding's name",
    async (role) => {
      const { session, userId } = await signedInWithRole(idp, role);
      const head = await logHead();

      const { result, upstream } = await relaying(async () => {
        const page = await listen({ cookie: session });
        page.start(memberStart);
        const ready = await page.next();
        page.socket.send(tenthOfASecond());
        const partial = await page.next();
        page.socket.close(1000, "Done");
        await page.ended();
        return [ready?.type, partial?.type];
      });

      await expect(modelCallsAudited(head)).resolves.toStrictEqual([
        {
          actor: { type: "person", userId },
          purpose: "chat.dictation",
          platform: "dictation",
          // Whole seconds, rounded up, as the gateway charges.
          seconds: 1,
        },
      ]);
      expect({
        result,
        upstreams: upstream.opened.length,
      }).toStrictEqual({
        result: ["ready", "partial"],
        upstreams: 1,
      });
    }
  );

  it.each(["user", "admin"] as const)(
    "shares one budget of half an hour between the sockets a member signed in as %s opens side by side, their own, and gives back what a socket didn't hear",
    async (role) => {
      const member = await signedInWithRole(idp, role);
      const other = await signedInWithRole(idp, "user");

      const { result } = await relaying(async () => {
        // A day's half hour: two sockets of fifteen minutes.
        const pages = await Promise.all(
          Array.from(
            { length: 2 },
            async () => await listen({ cookie: member.session })
          )
        );
        for (const page of pages) {
          page.start(memberStart);
        }
        const ready = await Promise.all(
          pages.map(async (page) => await page.next())
        );
        const third = await listen({ cookie: member.session });
        third.start(memberStart);
        const spent = await refusalOf(third);
        // Someone else's day is untouched by it.
        const theirs = await listen({ cookie: other.session });
        theirs.start(memberStart);
        const others = await theirs.next();
        // One socket hears a tenth of a second and leaves: the rest is back.
        const [first] = pages;
        first?.socket.send(tenthOfASecond());
        await first?.next();
        first?.socket.close(1000, "Done");
        await first?.ended();
        const page = await listen({ cookie: member.session });
        page.start(memberStart);
        const again = await page.next();
        return {
          ready: ready.map((message) =>
            message?.type === "ready" ? message.maxSeconds : message?.type
          ),
          spent,
          others: others?.type === "ready" ? others.maxSeconds : others?.type,
          again: again?.type === "ready" ? again.maxSeconds : again?.type,
        };
      });

      expect(result).toStrictEqual({
        ready: [900, 900],
        spent: { errors: ["transcription.limited"], code: 1008 },
        others: 900,
        again: 899,
      });
    }
  );

  it("counts each socket a member opens against their day as the gateway charges it, a second at least, until none is left", async () => {
    const { session, userId } = await signedInWithRole(idp, "user");
    // Three seconds left of their day.
    await holdOfDay(userId, 30 * 60 - 3);
    const head = await logHead();

    const { result } = await relaying(async () => {
      const left: (number | string | undefined)[] = [];
      for (let opened = 0; opened < 3; opened += 1) {
        // Opened and closed with nothing said, once the last one's close is counted.
        // oxlint-disable-next-line no-await-in-loop -- one socket after another
        const page = await listen({ cookie: session });
        page.start(memberStart);
        // oxlint-disable-next-line no-await-in-loop -- one socket after another
        const message = await page.next();
        left.push(
          message?.type === "ready" ? message.maxSeconds : message?.type
        );
        page.socket.close(1000, "Done");
        // oxlint-disable-next-line no-await-in-loop -- one socket after another
        await page.ended();
      }
      // Each is a model call of theirs, however little it heard.
      const { length: calls } = await modelCallsAudited(head);
      const fourth = await listen({ cookie: session });
      fourth.start(memberStart);
      return { left, calls, spent: await refusalOf(fourth) };
    });

    expect(result).toStrictEqual({
      left: [3, 2, 1],
      calls: 3,
      spent: { errors: ["transcription.limited"], code: 1008 },
    });
  });

  it.each(["admin", "user"] as const)(
    "tells a member signed in as %s that dictation is set up where core then listens, with no model call made to say so",
    async (role) => {
      const { session } = await signedInWithRole(idp, role);
      const head = await logHead();

      const asked = await relaying(async () => await dictationSetUp(session));
      const events = await eventsAfter(head);
      const modelEvents = events.filter(({ action }) =>
        action.startsWith("model.")
      );
      const listened = await relaying(async () => {
        const page = await listen({ cookie: session });
        page.start(memberStart);
        const ready = await page.next();
        page.socket.close(1000, "Done");
        await page.ended();
        return ready?.type;
      });

      expect({
        setUp: asked.result,
        askedUpstream: asked.upstream.opened.length,
        askedAudited: modelEvents.length,
        heard: listened.result,
      }).toStrictEqual({
        setUp: true,
        askedUpstream: 0,
        askedAudited: 0,
        heard: "ready",
      });
    }
  );

  it("tells a member dictation isn't set up where Grasp has no key to listen with, as a dictation there is refused", async () => {
    const { session } = await signedInWithRole(idp, "user");
    const coreEnv = { ...env, CONNECT: connectWithoutGraspKeys(env.CONNECT) };

    const { upstream, result } = await relaying(async () => {
      const setUp = await dictationSetUp(session, coreEnv);
      const page = await listen({ cookie: session }, coreEnv);
      page.start(memberStart);
      return { setUp, ...(await refusalOf(page)) };
    });

    expect({ ...result, upstream: upstream.opened.length }).toStrictEqual({
      setUp: false,
      errors: ["transcription.unavailable"],
      code: 1011,
      upstream: 0,
    });
  });

  it("still tells a member whose day is spent that dictation is set up", async () => {
    const { session, userId } = await signedInWithRole(idp, "user");
    await holdOfDay(userId, 30 * 60);

    const { result } = await relaying(async () => {
      const page = await listen({ cookie: session });
      page.start(memberStart);
      return {
        ...(await refusalOf(page)),
        setUp: await dictationSetUp(session),
      };
    });

    expect(result).toStrictEqual({
      errors: ["transcription.limited"],
      code: 1008,
      setUp: true,
    });
  });

  it("tells Grasp's staff whether dictation is set up, as it tells an admin", async () => {
    const staff = await signedIn(idp, "grasp-staff", staffPerson());
    const { session: admin } = await signedInWithRole(idp, "admin");

    await expect(outcome(dictationSetUp(staff))).resolves.toBe(
      await outcome(dictationSetUp(admin))
    );
  });

  it("goes on listening for a member whose role changes while the socket is open", async () => {
    const { session, userId } = await signedInWithRole(idp, "admin");

    const { result } = await relaying(async () => {
      const page = await listen({ cookie: session });
      page.start(memberStart);
      const ready = await page.next();
      await env.DB.prepare("UPDATE members SET role = ? WHERE user_id = ?")
        .bind("user", userId)
        .run();
      // Past the next check of who is behind the socket.
      await scheduler.wait(sessionRecheckMs + 1000);
      page.socket.send(tenthOfASecond());
      const partial = await page.next();
      return [ready?.type, partial?.type];
    });

    expect(result).toStrictEqual(["ready", "partial"]);
  });

  it("relays for Grasp's staff as an admin's dictation, on record as theirs, never in the onboarding's name", async () => {
    const session = await signedIn(idp, "grasp-staff", staffPerson());
    const { userId } = await whoami(session);
    const head = await logHead();

    await relaying(async () => {
      const page = await listen({ cookie: session });
      page.start(memberStart);
      await page.next();
      page.socket.send(tenthOfASecond());
      await page.next();
      page.socket.close(1000, "Done");
      return await page.ended();
    });

    await expect(modelCallsAudited(head)).resolves.toStrictEqual([
      {
        actor: { type: "staff", userId },
        purpose: "chat.dictation",
        platform: "dictation",
        seconds: 1,
      },
    ]);
  });

  it("keeps nothing of the audio: not in the store, the database or the audit log", async () => {
    const { session } = await signedInWithRole(idp, "user");
    // Audio that reads as text, so it shows wherever it might be written.
    const sentinel = `Periwinkle abacus ${unique()} `.repeat(40);
    const audio = new TextEncoder().encode(
      sentinel.length % 2 === 0 ? sentinel : `${sentinel} `
    );

    await relaying(async () => {
      const page = await listen({ cookie: session });
      page.start(memberStart);
      await page.next();
      page.socket.send(audio);
      page.socket.send(JSON.stringify({ type: "commit" }));
      await page.next();
      page.socket.close(1000, "Done");
      await page.ended();
    });

    const stored = await everythingStored();
    const marker = sentinel.trim().slice(0, 40);
    expect({
      // What it holds of the session, so the scan reads where it went.
      noted: stored.includes("chat.dictation"),
      kept: [
        marker,
        toBase64(new TextEncoder().encode(marker)).slice(0, 24),
      ].filter((needle) => stored.includes(needle)),
    }).toStrictEqual({ noted: true, kept: [] });
  });

  it("charges transcription to Grasp's own key, never to the deployment's spend", async () => {
    const ada = await signedInWithRole(idp, "user");
    const bo = await signedInWithRole(idp, "user");
    // A minute left of each one's day: each socket holds a minute.
    await holdOfDay(ada.userId, 29 * 60);
    await holdOfDay(bo.userId, 29 * 60);
    const month = newMonth();
    const minute = heardMicros(60);
    const { upstream, result } = await relaying(
      async () => {
        const first = await listen({ cookie: ada.session });
        first.start(slowStart);
        const ready = await first.next();
        // Bo's minute opens beside Ada's.
        const second = await listen({ cookie: bo.session });
        second.start(slowStart);
        const alsoReady = await second.next();
        // Ada talks for her whole minute, and leaves; Bo leaves saying nothing.
        for (let frame = 0; frame < 30; frame += 1) {
          first.socket.send(twoSeconds());
        }
        first.socket.close(1000, "Done");
        await first.ended();
        second.socket.close(1000, "Done");
        await second.ended();
        return {
          ready: ready?.type,
          alsoReady: alsoReady?.type,
          charged: await graspSpend(month),
          deployment: await deploymentSpend(month),
        };
      },
      { month }
    );

    expect({
      ...result,
      upstreams: upstream.opened.length,
    }).toStrictEqual({
      ready: "ready",
      alsoReady: "ready",
      charged: minute,
      deployment: 0,
      upstreams: 2,
    });
  });

  it("listens at Mistral's own host, in the European Union", async () => {
    const { session } = await signedInWithRole(idp, "user");

    const { upstream, result } = await relaying(async () => {
      const page = await listen({ cookie: session });
      page.start(memberStart);
      const ready = await page.next();
      page.socket.close(1000, "Done");
      return ready?.type;
    });

    expect([
      result,
      upstream.opened[0]?.host,
      upstream.opened[0]?.path,
    ]).toStrictEqual([
      "ready",
      "api.mistral.ai",
      "/v1/audio/transcriptions/realtime?model=voxtral-mini-transcribe-realtime-3",
    ]);
  });
});
