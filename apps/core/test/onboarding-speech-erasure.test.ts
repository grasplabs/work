import { removedLine } from "@grasp-os/shared/interview-links";
import type { InterviewProgress } from "@grasp-os/shared/interview-links";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { platformAi } from "../src/platform-ai.ts";
import { keepLine, storedKeyOf } from "../src/speech-cache.ts";
import { speechModelOf } from "../src/speech.ts";
import type { SpeechAudience } from "../src/speech.ts";
import { adminCommands } from "./admin-command.ts";
import {
  platformElevenLabsKey,
  platformMistralKey,
} from "./connect-providers.ts";
import { mockIdp } from "./idp.ts";
import {
  holdAlarm,
  noRegionsOwed,
  onLink,
  openedFor,
} from "./interview-link.ts";
import type { Device } from "./interview-link.ts";
import { carrying, plan, release } from "./platform-providers.ts";
import {
  signedInApi,
  signedInWithRole,
  unique,
  uniqueLetters,
} from "./sign-in.ts";
import { sayForAdmin, sayOnLink, stillKept } from "./spoken.ts";

// A line the voice is still saying as what it was said for is erased
// (GRA-1897): the page asks for lines ahead, so pressing Delete while
// Stephen speaks lands while the voice works on the next. The store
// noted the line's key as it was asked; the erasure takes the note, and
// the line, kept once the voice answers, is taken out again then. The
// voice (Mistral, behind connect) is the outside system: its answer is
// held until each erasure has landed.
//
// Whatever erases someone's lines takes exactly those out of the cache
// before it answers: lines waiting for anyone else (thousands after a
// staff-list save), however many and wherever their keys sort, never
// stand ahead of them, and stay for the alarm.

const idp = mockIdp();

/** A line no other test says, so the cache and the voice have never seen it. */
const lineOf = (): string => `So ${uniqueLetters()} comes first.`;

/**
 * Asks for `text` to be said (`ask`) with the voice's answer held until
 * `erase` has run, then lets it answer: the request's status, and whether
 * it reached the voice before the erasure.
 */
const sayingWhile = async (
  text: string,
  ask: () => Promise<number>,
  erase: () => Promise<unknown>,
  // An admin's lines are said by ElevenLabs, an interview's by Mistral.
  key: string = platformMistralKey
): Promise<{ status: number; reached: number }> => {
  const held = `voice-${unique()}`;
  await plan(key, [{ release: held }]);
  const saying = ask();
  await expect
    .poll(async () => await carrying(text), { timeout: 10_000 })
    .toHaveLength(1);
  const asked = await carrying(text);
  const reached = asked.length;
  await erase();
  await release(held);
  return { status: await saying, reached };
};

/** Whatever could still find `text`: its audio, a note of it, a key waiting to go. */
const leftOf = async (text: string, audience?: SpeechAudience) => {
  const key = await storedKeyOf(text);
  const rows = await runInDurableObject(
    onboardingStore(env),
    (_instance, state) => ({
      noted: state.storage.sql
        .exec("SELECT who FROM spoken_keys WHERE key = ?", key)
        .toArray().length,
      waiting: state.storage.sql
        .exec("SELECT key FROM forget_lines WHERE key = ?", key)
        .toArray().length,
    })
  );
  return { cached: await stillKept(text, audience), ...rows };
};

const savedSchema = z.object({ version: z.number() });

/** An interview whose first line Stephen says as `text`. */
const interviewSaying = async (text: string) => {
  const { link, person } = await openedFor();
  const progress: InterviewProgress = {
    person: "progress",
    told: true,
    mode: "type",
    lines: [
      { from: "stephen", text },
      { from: "person", text: "It starts with a ticket.", typed: true },
    ],
    facts: [],
    phase: "steps",
    wants: "answer",
    startedAt: Date.now(),
    confirmed: 0,
    adding: false,
    addedAt: 0,
  };
  const saved = await onLink({ action: "save", ...link, version: 0, progress });
  const { version } = savedSchema.parse(await saved.json());
  return { link, person, progress, version };
};

/** The ways an interview's speech is erased while the voice says a line of it. */
const erasures: {
  way: string;
  erase: (
    taken: Awaited<ReturnType<typeof interviewSaying>>
  ) => Promise<unknown>;
}[] = [
  {
    way: "a delete from their link",
    erase: async ({ link }) => await onLink({ action: "delete", ...link }),
  },
  {
    way: "a withdrawal",
    erase: async ({ link }) => await onLink({ action: "withdraw", ...link }),
  },
  {
    way: "a new start Grasp's staff give",
    erase: async ({ person }) => await adminCommands().newStart(person),
  },
  {
    way: "removing the line",
    erase: async ({ link, progress, version }) =>
      await onLink({
        action: "save",
        ...link,
        version,
        progress: {
          ...progress,
          lines: progress.lines.map((line, at) =>
            at === 0 ? removedLine(line) : line
          ),
        },
      }),
  },
];

describe(
  "a line said while what it was said for is erased",
  { timeout: 60_000 },
  () => {
    it.each(erasures)(
      "is not kept after $way, and nothing is left to find it by",
      async ({ erase }) => {
        const text = lineOf();
        const taken = await interviewSaying(text);
        const link: Device = taken.link;

        const said = await sayingWhile(
          text,
          async () => await sayOnLink(link, text),
          async () => await erase(taken)
        );

        expect({ ...said, ...(await leftOf(text)) }).toStrictEqual({
          status: 200,
          reached: 1,
          cached: false,
          noted: 0,
          waiting: 0,
        });
      }
    );

    it("is not kept after the kickoff's deletion, for an admin, and nothing is left to find it by", async () => {
      const store = onboardingStore(env);
      await store.saveKickoff(
        {
          transcript: "We sell boats to the islands, and the ferries run late.",
          fileName: null,
          reading: {
            fields: { business: { text: "Boats", quote: "We sell boats" } },
            ask: {},
            teams: [],
          },
        },
        { type: "system" },
        await store.purgeMark()
      );
      const admin = await signedInWithRole(idp, "admin");
      const text = lineOf();

      const said = await sayingWhile(
        text,
        async () => await sayForAdmin(admin.session, text),
        async () => await store.deleteKickoff({ type: "system" }),
        platformElevenLabsKey
      );

      expect({ ...said, ...(await leftOf(text, "onboarding")) }).toStrictEqual({
        status: 200,
        reached: 1,
        cached: false,
        noted: 0,
        waiting: 0,
      });
    });
  }
);

/**
 * Lines waiting to go for someone else, more than one take-out covers
 * (100 a try, 5 tries), their keys sorted ahead of any line's: what a
 * staff-list save leaves. Returns what takes them out again.
 */
const backlogAhead = async (): Promise<() => Promise<void>> => {
  const run = unique();
  const store = onboardingStore(env);
  await runInDurableObject(store, (_instance, state) => {
    for (const at of Array.from({ length: 100 * 5 + 1 }, (_, index) => index)) {
      state.storage.sql.exec(
        "INSERT INTO forget_lines (key, queued) VALUES (?, NULL)",
        `spoken-lines/0-${run}-${at}`
      );
    }
  });
  return async () => {
    await runInDurableObject(store, (_instance, state) => {
      state.storage.sql.exec(
        "DELETE FROM forget_lines WHERE key LIKE ?",
        `spoken-lines/0-${run}-%`
      );
    });
  };
};

/** The account whose sign-in opened `person`'s link. */
const accountOf = async (person: string): Promise<string> =>
  await runInDurableObject(
    onboardingStore(env),
    (_instance, state) =>
      state.storage.sql
        .exec<{ account: string }>(
          "SELECT user_id AS account FROM links WHERE person = ?",
          person
        )
        .one().account
  );

/** Every way an interview's lines are erased, beside those said while it happens. */
const everyInterviewErasure: typeof erasures = [
  ...erasures,
  {
    way: "a deletion they asked Grasp's staff for",
    erase: async ({ person }) =>
      await onboardingStore(env).deleteOnRequest(person, { type: "system" }),
  },
  {
    way: "their erasure as a person",
    erase: async ({ person }) =>
      await onboardingStore(env).eraseEntries(await accountOf(person), null),
  },
  {
    way: "a staff list without them",
    erase: async () => {
      const store = onboardingStore(env);
      const view = await store.view();
      await store.saveRoster(
        { teams: view.roster?.teams ?? [], people: [] },
        { type: "system" }
      );
    },
  },
  {
    way: "the voice taking out a line said as it was erased",
    erase: async ({ progress }) => {
      await onboardingStore(env).forgetSpoken([
        await storedKeyOf(progress.lines[0]?.text ?? ""),
      ]);
    },
  },
];

describe(
  "a line erased while lines for others wait to go",
  { timeout: 120_000 },
  () => {
    it.each(everyInterviewErasure)(
      "is out of the cache once $way answers",
      async ({ erase }) => {
        // Only the erasure takes lines out here, never the alarm.
        await holdAlarm();
        const text = lineOf();
        const taken = await interviewSaying(text);
        await expect(sayOnLink(taken.link, text)).resolves.toBe(200);
        const settle = await backlogAhead();
        try {
          await erase(taken);
          await expect(stillKept(text)).resolves.toBeFalsy();
        } finally {
          await settle();
        }
      }
    );

    it.each([
      {
        way: "the admin's erasure as a person",
        erase: async (userId: string) => {
          await onboardingStore(env).forgetSpokenForAdmin(userId);
        },
      },
      {
        way: "the kickoff's deletion",
        erase: async () => {
          const store = onboardingStore(env);
          await store.saveKickoff(
            {
              transcript: "We sell boats to the islands.",
              fileName: null,
              reading: {
                fields: { business: { text: "Boats", quote: "We sell boats" } },
                ask: {},
                teams: [],
              },
            },
            { type: "system" },
            await store.purgeMark()
          );
          await store.deleteKickoff({ type: "system" });
        },
      },
    ])(
      "is out of the cache, for an admin, once $way answers",
      async ({ erase }) => {
        await holdAlarm();
        const admin = await signedInWithRole(idp, "admin");
        const text = lineOf();
        await expect(sayForAdmin(admin.session, text)).resolves.toBe(200);
        const settle = await backlogAhead();
        try {
          await erase(admin.userId);
          await expect(stillKept(text, "onboarding")).resolves.toBeFalsy();
        } finally {
          await settle();
        }
      }
    );
  }
);

/** The store's alarm as set now; null for none. */
const alarmSet = async (): Promise<number | null> =>
  await runInDurableObject(
    onboardingStore(env),
    async (_instance, state) => await state.storage.getAlarm()
  );

/**
 * Clears the store's alarm, and the arranging of the Brain's teams the
 * interview's staff list owes, which would set it again half a second on.
 */
const noAlarm = async (): Promise<void> => {
  await noRegionsOwed();
  await runInDurableObject(onboardingStore(env), async (_instance, state) => {
    await state.storage.deleteAlarm();
  });
};

/** The cache, refusing its next delete: it can't be reached a moment. */
const cacheDownOnce = () =>
  vi
    .spyOn(env.FILES, "delete")
    .mockRejectedValueOnce(new Error("The cache can't be reached."));

/**
 * Erases what `text` was said for with the cache down once and no alarm
 * set before: what is left then, whether an alarm was set, and what is
 * left once it ran.
 */
const erasedWithCacheDown = async (
  text: string,
  erase: () => Promise<unknown>,
  audience?: SpeechAudience
) => {
  await expect(stillKept(text, audience)).resolves.toBeTruthy();
  await noAlarm();
  const down = cacheDownOnce();
  try {
    await erase();
  } finally {
    down.mockRestore();
  }
  const stuck = await leftOf(text, audience);
  const armed = (await alarmSet()) !== null;
  const ran = await runDurableObjectAlarm(onboardingStore(env));
  return { stuck, armed, ran, after: await leftOf(text, audience) };
};

/** Nothing left of a line, once the alarm took it out: what each case ends on. */
const takenOutByTheAlarm = {
  stuck: { cached: true, noted: 0, waiting: 1 },
  armed: true,
  ran: true,
  after: { cached: false, noted: 0, waiting: 0 },
};

describe("a line whose take-out fails", { timeout: 60_000 }, () => {
  it("is taken out by the alarm after a line removal", async () => {
    const text = lineOf();
    const taken = await interviewSaying(text);
    await expect(sayOnLink(taken.link, text)).resolves.toBe(200);

    const result = await erasedWithCacheDown(text, async () => {
      await onLink({
        action: "save",
        ...taken.link,
        version: taken.version,
        progress: {
          ...taken.progress,
          lines: taken.progress.lines.map((line, at) =>
            at === 0 ? removedLine(line) : line
          ),
        },
      });
    });

    expect(result).toStrictEqual(takenOutByTheAlarm);
  });

  it("is taken out by the alarm after the kickoff's deletion, for an admin", async () => {
    const store = onboardingStore(env);
    await store.saveKickoff(
      {
        transcript: "We sell boats to the islands, and the ferries run late.",
        fileName: null,
        reading: {
          fields: { business: { text: "Boats", quote: "We sell boats" } },
          ask: {},
          teams: [],
        },
      },
      { type: "system" },
      await store.purgeMark()
    );
    const admin = await signedInWithRole(idp, "admin");
    const text = lineOf();
    await expect(sayForAdmin(admin.session, text)).resolves.toBe(200);

    const result = await erasedWithCacheDown(
      text,
      async () => await store.deleteKickoff({ type: "system" }),
      "onboarding"
    );

    expect(result).toStrictEqual(takenOutByTheAlarm);
  });

  it("is taken out by the alarm after the admin it was said for is erased as a person", async () => {
    const admin = await signedInApi(idp, "admin");
    const person = await signedInApi(idp, "admin");
    const text = lineOf();
    await expect(sayForAdmin(person.session, text)).resolves.toBe(200);
    await admin.api.members.remove(person.userId);

    const result = await erasedWithCacheDown(
      text,
      async () =>
        await admin.api.members.erase(
          person.userId,
          String(person.person.name)
        ),
      "onboarding"
    );

    expect(result).toStrictEqual(takenOutByTheAlarm);
  });

  it("stays queued when it is queued again while a take-out of it is under way", async () => {
    const text = lineOf();
    const taken = await interviewSaying(text);
    await expect(sayOnLink(taken.link, text)).resolves.toBe(200);
    // The staff list behind the interview owes the Brain's teams their
    // arranging, so the store's alarm was set half a second on, and set so
    // again by the take-out: on a slow runner it went off amid the test and
    // took the line out itself. The alarm the test runs is the take-out's
    // own retry.
    await noAlarm();
    const key = await storedKeyOf(text);
    const store = onboardingStore(env);

    // Inside the store: a take-out of the line deletes it from the cache
    // and is held before it answers; meanwhile the voice keeps the line
    // again, as a request under way does, and that request's own
    // take-out can't reach the cache.
    await runInDurableObject(store, async (instance) => {
      const files: R2Bucket = env.FILES;
      const remove = files.delete.bind(files);
      const deleted = Promise.withResolvers<boolean>();
      const answered = Promise.withResolvers<boolean>();
      let calls = 0;
      const cache = vi
        .spyOn(files, "delete")
        .mockImplementation(async (keys) => {
          calls += 1;
          if (calls === 1) {
            await remove(keys);
            deleted.resolve(true);
            await answered.promise;
            return;
          }
          throw new Error("The cache can't be reached.");
        });
      try {
        const first = instance.forgetSpoken([key]);
        await deleted.promise;
        await keepLine(
          env,
          {
            text,
            spoken: text,
            voice: platformAi.speech.voices.stephen,
            model: speechModelOf(),
            language: "en",
          },
          JSON.stringify({ audio: "AAAA", mime: "audio/wav", words: [] })
        );
        await instance.forgetSpoken([key]);
        answered.resolve(true);
        await first;
      } finally {
        cache.mockRestore();
      }
    });
    const stuck = await leftOf(text);
    const ran = await runDurableObjectAlarm(store);

    expect({ stuck, ran, after: await leftOf(text) }).toStrictEqual({
      stuck: { cached: true, noted: 1, waiting: 1 },
      ran: true,
      after: { cached: false, noted: 1, waiting: 0 },
    });
  });

  it("stays queued when a stalled take-out of it ends after the line was taken out, kept and queued anew", async () => {
    const text = lineOf();
    const taken = await interviewSaying(text);
    await expect(sayOnLink(taken.link, text)).resolves.toBe(200);
    // As above: no alarm of the store's own takes the line out amid the
    // take-outs below.
    await noAlarm();
    const key = await storedKeyOf(text);
    const store = onboardingStore(env);
    const keptAgain = async () => {
      await keepLine(
        env,
        {
          text,
          spoken: text,
          voice: platformAi.speech.voices.stephen,
          model: speechModelOf(),
          language: "en",
        },
        JSON.stringify({ audio: "AAAA", mime: "audio/wav", words: [] })
      );
    };

    // Inside the store: take-out A deletes the line from the cache and
    // stalls before it answers. The line is kept again and queued again;
    // take-out C takes it out and its row goes. The line is kept and
    // queued once more; take-out D can't reach the cache. Then A ends: the
    // row D left carries a number A never read, so it stays for A's next
    // try, which takes the line out.
    await runInDurableObject(store, async (instance) => {
      const files: R2Bucket = env.FILES;
      const remove = files.delete.bind(files);
      const deleted = Promise.withResolvers<boolean>();
      const answered = Promise.withResolvers<boolean>();
      let calls = 0;
      const cache = vi
        .spyOn(files, "delete")
        .mockImplementation(async (keys) => {
          calls += 1;
          if (calls === 3) {
            throw new Error("The cache can't be reached.");
          }
          await remove(keys);
          if (calls === 1) {
            deleted.resolve(true);
            await answered.promise;
          }
        });
      try {
        const first = instance.forgetSpoken([key]);
        await deleted.promise;
        await keptAgain();
        await instance.forgetSpoken([key]);
        await keptAgain();
        await instance.forgetSpoken([key]);
        answered.resolve(true);
        await first;
      } finally {
        cache.mockRestore();
      }
    });

    await expect(leftOf(text)).resolves.toStrictEqual({
      cached: false,
      noted: 1,
      waiting: 0,
    });
  });

  it("sets the alarm again for lines left waiting with none set, as an object that went mid-erasure leaves them, once an erasure asks whether any wait", async () => {
    await noAlarm();
    const store = onboardingStore(env);
    const key = `spoken-lines/${unique()}`;
    await runInDurableObject(store, (_instance, state) => {
      state.storage.sql.exec(
        "INSERT INTO forget_lines (key, queued) VALUES (?, NULL)",
        key
      );
    });

    const waiting = await store.linesWaiting();
    const armed = (await alarmSet()) !== null;
    await runDurableObjectAlarm(store);
    const after = await store.linesWaiting();

    expect({ waiting, armed, after }).toStrictEqual({
      waiting: true,
      armed: true,
      after: false,
    });
  });

  it("leaves the alarm set for an erasure's lines past one call's tries, though the lines before them were already gone", async () => {
    await noAlarm();
    const run = unique();
    const store = onboardingStore(env);
    // One erasure queued more than one call's tries cover (100 a try, 5
    // tries): another call took the first 500 out meanwhile, and only the
    // last still waits.
    const keys = Array.from(
      { length: 100 * 5 + 1 },
      (_, at) => `spoken-lines/${run}-${String(at).padStart(3, "0")}`
    );
    const last = keys.at(-1) ?? "";
    await runInDurableObject(store, (_instance, state) => {
      state.storage.sql.exec(
        "INSERT INTO forget_lines (key, queued) VALUES (?, NULL)",
        last
      );
    });

    const gone = await store.forgetLinesNow(keys);
    const armed = (await alarmSet()) !== null;
    await runDurableObjectAlarm(store);
    const waiting = await runInDurableObject(
      store,
      (_instance, state) =>
        state.storage.sql
          .exec("SELECT key FROM forget_lines WHERE key = ?", last)
          .toArray().length
    );

    expect({ gone, armed, waiting }).toStrictEqual({
      gone: 0,
      armed: true,
      waiting: 0,
    });
  });

  it("leaves what one call's tries don't cover to the alarm, until nothing is left", async () => {
    // More lines waiting than one take-out's tries cover: 100 a try, 5 tries.
    const count = 100 * 5 + 1;
    // Before any line is queued: the tests before this one leave the
    // store's alarm set a moment ahead, and fired once the lines were
    // queued, it took them out beside this call.
    await noAlarm();
    const run = unique();
    const texts = Array.from(
      { length: count },
      (_, at) => `Line ${at} of ${run}, waiting to go.`
    );
    const answer = JSON.stringify({ audio: "AAAA", mime: "audio/wav" });
    const keys = await Promise.all(
      texts.map(async (text) => {
        await keepLine(
          env,
          {
            text,
            spoken: text,
            voice: platformAi.speech.voices.stephen,
            model: speechModelOf(),
            language: "en",
          },
          answer
        );
        return await storedKeyOf(text);
      })
    );
    const store = onboardingStore(env);
    await runInDurableObject(store, (_instance, state) => {
      for (const [at, key] of keys.entries()) {
        state.storage.sql.exec(
          "INSERT INTO forget_lines (key, queued) VALUES (?, ?)",
          key,
          at + 1
        );
      }
    });

    const gone = await store.forgetLinesNow();
    const armed = (await alarmSet()) !== null;
    // The alarm, run until it sets itself no more (at most a few times).
    for (const _run of Array.from({ length: 10 })) {
      // oxlint-disable-next-line no-await-in-loop -- one alarm after another
      if (!(await runDurableObjectAlarm(store))) {
        break;
      }
    }
    const waiting = await runInDurableObject(
      store,
      (_instance, state) =>
        state.storage.sql
          .exec<{ n: number }>("SELECT count(*) AS n FROM forget_lines")
          .one().n
    );
    const kept = await Promise.all(
      [texts[0] ?? "", texts.at(-1) ?? ""].map(
        async (text) => await stillKept(text)
      )
    );

    expect({ gone, armed, waiting, kept }).toStrictEqual({
      gone: 500,
      armed: true,
      waiting: 0,
      kept: [false, false],
    });
  });
});
