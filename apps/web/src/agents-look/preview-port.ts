import {
  ago,
  asksForTime,
  facts,
  grantsFor,
  jobs,
  mailAt,
  playbookFor,
  samplesAt,
  slots,
  teammatesAt,
  times,
  unknown,
  voices,
  waiting,
} from "./fixtures.ts";
import type { JobSeed, Voice } from "./fixtures.ts";
import type {
  Cite,
  CustomerMail,
  Draft,
  Job,
  Playbook,
  Reply,
  ReceiptEntry,
  Teammate,
  TeammatesPage,
  TeammatesPort,
} from "./teammates.ts";
import { learned, runsOf, write } from "./writing.ts";

// The teammates of `/agents-look`, answered from memory: gone with the page,
// and nothing of it leaves the browser. It keeps the rules core will: a
// change names what it was decided on, and is refused once that moved on.
// Its replies are put together from the Brain's facts, the calendar's free
// times and the teammate's own playbook, so a line taught here is in the
// next reply it writes.

/** Text as its words alone, so a keyword is met at the start of a word. */
const wordsOf = (text: string): string =>
  ` ${text
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;

const speaksOf = (text: string, keywords: readonly string[]): boolean => {
  const words = wordsOf(text);
  return keywords.some((keyword) => words.includes(` ${keyword.trimStart()}`));
};

/** What a reply to `mail` rests on, and whether it offers a talk. */
const findFor = (mail: CustomerMail) => {
  const asked = `${mail.subject} ${mail.text}`;
  return {
    known: facts.filter(({ askedBy }) => speaksOf(asked, askedBy)),
    talks: speaksOf(asked, asksForTime),
  };
};

/** A reply to `mail`, in a teammate's voice and by its playbook. */
const answer = (
  mail: CustomerMail,
  voice: Voice,
  playbook: Playbook
): Reply => {
  const { known, talks } = findFor(mail);
  const first = mail.from.split(" ")[0] ?? "";
  const greeting = {
    key: "greeting",
    about: "the greeting",
    words: first === "" ? "Hi there," : "Hi {first name},",
  };
  const fills = { "first name": first, times: talks ? times : "" };
  if (known.length === 0) {
    return write([[greeting], [unknown], [voice.signature]], playbook, {
      fills,
      cites: [],
    });
  }
  return write(
    [
      [greeting],
      [
        voice.open,
        ...known.map(({ id, about, reply }) => ({
          key: id,
          about,
          words: reply,
        })),
      ],
      talks ? [voice.offer] : [],
      [voice.close],
      [voice.signature],
    ],
    playbook,
    {
      fills,
      cites: [
        ...known.map(({ id, says, where, from, words }): Cite => ({
          id,
          kind: "brain",
          says,
          where,
          from,
          words,
        })),
        ...(talks ? slots : []),
      ],
    }
  );
};

const pageOf = (job: JobSeed): Job => ({
  id: job.id,
  name: job.name,
  ask: job.ask,
  palette: job.palette,
});

const refuse = (): never => {
  throw new Error("teammate.conflict");
};

/** The clock and the pace of the preview, which a test gives its own. */
export interface PreviewClock {
  now: () => Date;
  /** A beat between two things a rehearsal looks at, so each can be read. */
  beat: (signal: AbortSignal) => Promise<void>;
}

const realClock: PreviewClock = {
  now: () => new Date(),
  beat: async (signal) => {
    const { promise, resolve } = Promise.withResolvers<null>();
    const timer = setTimeout(resolve, 420, null);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve(null);
      },
      { once: true }
    );
    await promise;
  },
};

export const createPreviewPort = (
  clock: PreviewClock = realClock
): TeammatesPort => {
  const opened = clock.now();
  let teammates: Teammate[] = teammatesAt(opened);
  const voiceOf = new Map<string, Voice>();
  let made = 0;

  const teammateOf = (id: string): Teammate =>
    teammates.find((each) => each.id === id) ?? refuse();
  const change = (id: string, next: Partial<Teammate>) => {
    teammates = teammates.map((each) =>
      each.id === id ? { ...each, ...next } : each
    );
  };
  const voiceFor = (id: string): Voice => voiceOf.get(id) ?? refuse();

  const draftFor = (
    teammate: Teammate,
    mail: CustomerMail,
    why: string,
    rehearsal: boolean
  ): Draft => {
    made += 1;
    return {
      id: `draft-${made}`,
      digest: `digest-${made}`,
      teammate: teammate.id,
      mail,
      why,
      reply: answer(mail, voiceFor(teammate.id), teammate.playbook),
      rehearsal,
    };
  };

  for (const { teammate, voice } of waiting) {
    const own = voices[voice];
    if (own !== undefined) {
      voiceOf.set(teammate, own);
    }
  }
  let drafts: Draft[] = waiting.map(({ teammate, why, mail }) =>
    draftFor(teammateOf(teammate), mailAt(opened, mail), why, false)
  );
  /** Drafts taken off what waits without an answer, to put back. */
  const aside = new Map<string, Draft>();

  const take = (id: string, digest: string): Draft => {
    const draft = drafts.find((each) => each.id === id);
    if (draft === undefined || draft.digest !== digest) {
      return refuse();
    }
    drafts = drafts.filter((each) => each !== draft);
    return draft;
  };

  const decidedOn = (id: string, generation: number): Teammate => {
    const teammate = teammateOf(id);
    return teammate.generation === generation ? teammate : refuse();
  };

  const page = (): TeammatesPage => ({
    teammates,
    drafts,
    jobs: jobs
      .filter(({ id }) => !teammates.some((each) => each.id === `tm_${id}`))
      .map(pageOf),
    samples: Object.fromEntries(
      teammates.map(({ id }) => [id, samplesAt(clock.now())])
    ),
  });

  return {
    read: async () => await Promise.resolve(page()),
    setPaused: async ({ teammate, generation, paused }) => {
      await Promise.resolve();
      decidedOn(teammate, generation);
      change(teammate, {
        status: paused ? "paused" : "active",
        generation: generation + 1,
      });
    },
    setTrust: async ({ teammate, generation, trust }) => {
      await Promise.resolve();
      decidedOn(teammate, generation);
      change(teammate, { trust, generation: generation + 1 });
    },
    approve: async ({ draft: id, digest, text, to }) => {
      await Promise.resolve();
      const { teammate, mail, reply } = take(id, digest);
      const { record, receipts, sponsor } = teammateOf(teammate);
      const clean = text === reply.text;
      const receipt: ReceiptEntry = {
        id,
        at: clock.now().toISOString(),
        what: `Answered ${mail.from}`,
        outcome: clean ? "Sent as it was written" : "Sent with your changes",
        to: to.join(", "),
        how: `Approved by ${sponsor}`,
        reply: text,
        cites: runsOf(text, reply.cites).flatMap(({ cite }) => cite ?? []),
      };
      change(teammate, {
        record: {
          clean: record.clean + (clean ? 1 : 0),
          edited: record.edited + (clean ? 0 : 1),
        },
        receipts: [receipt, ...receipts],
      });
    },
    setAside: async ({ draft, digest }) => {
      await Promise.resolve();
      aside.set(draft, take(draft, digest));
    },
    reopen: async ({ draft: id, digest }) => {
      await Promise.resolve();
      const draft = aside.get(id);
      if (draft === undefined || draft.digest !== digest) {
        refuse();
        return;
      }
      aside.delete(id);
      drafts = [draft, ...drafts];
    },
    learn: async ({ teammate: id, version, changes }) => {
      await Promise.resolve();
      const { playbook, sponsor } = teammateOf(id);
      if (playbook.version !== version) {
        refuse();
      }
      change(id, {
        playbook: learned(playbook, changes, {
          at: clock.now().toISOString(),
          by: sponsor,
        }),
      });
    },
    shadow: async (ask) => {
      await Promise.resolve();
      const open = jobs.filter(
        ({ id }) => !teammates.some((each) => each.id === `tm_${id}`)
      );
      const job =
        open.find(({ id }) => id === ask) ??
        open.find(({ meant }) => speaksOf(ask, meant));
      const voice = job === undefined ? undefined : voices[job.voice];
      if (job === undefined || voice === undefined) {
        return null;
      }
      const now = clock.now();
      const playbook = playbookFor(
        voice,
        job.playbook,
        job.rules,
        now.toISOString()
      );
      return {
        job: pageOf(job),
        grants: grantsFor(job.mailbox),
        threads: job.threads.map(({ mail: seed, sent, sentAfter, gain }) => {
          const mail = mailAt(now, seed);
          return {
            mail,
            sent,
            sentAfter,
            gain,
            wrote: answer(mail, voice, playbook),
          };
        }),
      };
    },
    hire: async (id) => {
      await Promise.resolve();
      const job = jobs.find((each) => each.id === id) ?? refuse();
      const voice = voices[job.voice] ?? refuse();
      const teammate = `tm_${job.id}`;
      if (teammates.some((each) => each.id === teammate)) {
        refuse();
      }
      const now = clock.now();
      voiceOf.set(teammate, voice);
      teammates = [
        ...teammates,
        {
          id: teammate,
          name: job.name,
          palette: job.palette,
          job: job.does,
          address: job.handle,
          sponsor: "Ruben",
          status: "active",
          trust: "ask_first",
          generation: 1,
          record: { clean: 0, edited: 0 },
          watches: job.watches,
          playbook: playbookFor(voice, job.playbook, job.rules, ago(now, 0)),
          grants: grantsFor(job.mailbox),
          runs: [],
          calledBy: [],
          receipts: [],
        },
      ];
      return teammate;
    },
    rehearse: async function* rehearse({ teammate: id, mail }, signal) {
      const teammate = teammateOf(id);
      const { known, talks } = findFor(mail);
      yield { kind: "read", says: `Read “${mail.subject}”` };
      await clock.beat(signal);
      yield {
        kind: "brain",
        says:
          known.length === 0
            ? "Looked in the Brain, and found no answer"
            : `Found in the Brain: ${known.map(({ says }) => says).join(" · ")}`,
      };
      await clock.beat(signal);
      if (talks) {
        yield { kind: "calendar", says: `Free on your calendar: ${times}` };
        await clock.beat(signal);
      }
      yield {
        kind: "playbook",
        says: `Followed “${teammate.playbook.name}”, version ${teammate.playbook.version}`,
      };
      await clock.beat(signal);
      const asks =
        teammate.trust === "notify"
          ? "It would send this by itself, and tell you right after."
          : "It would wait for your yes, as it asks first.";
      yield {
        kind: "draft",
        draft: draftFor(
          teammate,
          mail,
          known.length === 0
            ? "The Brain has no answer to this yet, so it asks you."
            : asks,
          true
        ),
      };
    },
  };
};
