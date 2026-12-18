import { ideas, ready, samples } from "./company-mail.ts";
import { ago, firstGrants, teammatesAt } from "./company-teammates.ts";
import type { Seed } from "./company-teammates.ts";
import { listings, people, you } from "./company.ts";
import {
  answer,
  findFor,
  firstEmail,
  firstNameOf,
  followUp,
  speaksOf,
} from "./drafting.ts";
import type { Writer } from "./drafting.ts";
import { times } from "./knowledge.ts";
import { meantBy } from "./listening.ts";
import { playbookOf, ruleOf } from "./playbooks.ts";
import type {
  Draft,
  Entry,
  Mood,
  NewTeammate,
  Outcome,
  RuleChange,
  Screen,
  Step,
  Teammate,
  TeammatesPage,
  TeammatesPort,
} from "./teammates.ts";
import { learned } from "./writing.ts";

// The teammates of `/agents-look`, answered from memory: gone with the page,
// and nothing of it leaves the browser. It keeps the rules core will: a
// change names what it was decided on, and is refused once that moved on;
// only who a teammate works for changes how it works; a thread answers one
// message after another; and one paused halfway stops there.

/** The clock and the pace of the preview, which a test gives its own. */
export interface PreviewClock {
  now: () => Date;
  wait: (ms: number) => Promise<void>;
}

const realClock: PreviewClock = {
  now: () => new Date(),
  wait: async (ms) => {
    const { promise, resolve } = Promise.withResolvers<null>();
    setTimeout(resolve, ms, null);
    await promise;
  },
};

/** Between two things it looks at, so each can be read. */
const beat = 480;
/** How long it shows it is glad. */
const gladFor = 2600;

const refuse = (): never => {
  throw new Error("teammate.conflict");
};

/** A teammate as the preview keeps it: what its mood follows from, not its mood. */
interface Kept extends Omit<Seed, "starts"> {
  paused: boolean;
  /** At work in the thread, or at its own as the page opened. */
  busy: boolean;
  glad: boolean;
}

/** An entry before it has its place in a thread. */
type NewEntry = Entry extends infer Each
  ? Each extends Entry
    ? Omit<Each, "at" | "id">
    : never
  : never;

const waitingIn = (thread: readonly Entry[]): number =>
  thread.filter(
    (entry) =>
      entry.kind === "approval" &&
      entry.outcome === undefined &&
      !entry.draft.rehearsal
  ).length;

const moodOf = (kept: Kept, waiting: number): Mood => {
  if (kept.paused) {
    return "paused";
  }
  if (kept.glad) {
    return "happy";
  }
  if (kept.busy) {
    return "working";
  }
  return waiting > 0 ? "needs_yes" : "watching";
};

const shown = ({ paused, busy, glad, ...kept }: Kept): Teammate => {
  const waiting = waitingIn(kept.thread);
  return {
    ...kept,
    address: `${kept.id}.acme-4821@graspmail.com`,
    waiting,
    mood: moodOf({ paused, busy, glad, ...kept }, waiting),
  };
};

/** Its screen once what it held for `name` is settled, or held again. */
const screenAfter = (
  screen: Screen,
  name: string,
  outcome: Outcome | undefined
): Screen => {
  if (screen.kind !== "list") {
    return screen;
  }
  const first = firstNameOf(name);
  const said = {
    held: {
      now: `Holding the email to ${first} for your yes`,
      end: "Your yes",
    },
    sent: { now: `Sent the email to ${first}`, end: "Sent" },
    aside: { now: `Set the email to ${first} aside`, end: "Set aside" },
  }[outcome?.kind ?? "held"];
  return {
    ...screen,
    now: said.now,
    rows: screen.rows.map((row) =>
      row.name === name
        ? {
            ...row,
            end: said.end,
            state: outcome === undefined ? "live" : "done",
          }
        : row
    ),
  };
};

const personOf = (id: string) =>
  people.find((person) => person.id === id) ?? refuse();

/** The job a plain sentence asks for; undefined when no recent email shows one. */
const ideaFor = (owns: string) =>
  ideas.find(({ owns: named }) => named === owns) ??
  ideas.find(({ meant }) => speaksOf(owns, meant));

const slugOf = (name: string): string =>
  name
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, "-")
    .replaceAll(/^-|-$/gu, "");

export const createPreviewPort = (
  clock: PreviewClock = realClock
): TeammatesPort => {
  const opened = clock.now();
  const watchers = new Set<(page: TeammatesPage) => void>();
  /** What each thread is answering, one after another. */
  const answering = new Map<string, Promise<void>>();
  let made = 0;
  let kept: Kept[] = teammatesAt(opened).map(({ starts, ...seed }) => ({
    ...seed,
    paused: starts === "paused",
    busy: starts === "working",
    glad: false,
  }));
  /** The person's own, by the listing it was added from. */
  let added: Readonly<Record<string, string>> = {};

  const page = (): TeammatesPage => ({
    you,
    people,
    teammates: kept.map(shown),
    listings: listings.map((listing) => {
      const own = added[listing.id];
      return own === undefined ? listing : { ...listing, added: own };
    }),
    ideas,
    samples,
  });
  const tell = () => {
    const now = page();
    for (const watcher of watchers) {
      watcher(now);
    }
  };

  const one = (id: string): Kept =>
    kept.find((each) => each.id === id) ?? refuse();
  const change = (id: string, next: Partial<Kept>) => {
    kept = kept.map((each) => (each.id === id ? { ...each, ...next } : each));
    tell();
  };
  /** The person's own teammate, as it was when they decided. */
  const decidedOn = (id: string, generation?: number): Kept => {
    const teammate = one(id);
    return teammate.owner === you &&
      (generation ?? teammate.generation) === teammate.generation
      ? teammate
      : refuse();
  };
  const writerOf = ({ name, owner, playbook }: Kept): Writer => ({
    name,
    owner: firstNameOf(personOf(owner).name),
    playbook,
  });

  const put = (id: string, entry: NewEntry, at = clock.now()): string => {
    made += 1;
    const key = `entry-${made}`;
    // SAFETY: a NewEntry is an Entry without its ID and its time, which it is given here.
    change(id, {
      thread: [...one(id).thread, { ...entry, id: key, at: at.toISOString() }],
    });
    return key;
  };
  const says = (
    id: string,
    text: string,
    more: Pick<Extract<NewEntry, { kind: "said" }>, "cites"> = {}
  ) => put(id, { kind: "said", from: "teammate", text, ...more });

  const draftOf = (draft: Omit<Draft, "digest" | "id">): Draft => {
    made += 1;
    return { ...draft, id: `draft-${made}`, digest: `digest-${made}` };
  };

  /** Has a teammate do something in its thread, after what it is at. */
  const work = async (id: string, doing: () => Promise<void> | void) => {
    const before = answering.get(id) ?? Promise.resolve();
    const run = async () => {
      await before;
      if (one(id).paused) {
        return;
      }
      change(id, { busy: true, glad: false });
      await clock.wait(beat);
      await doing();
      change(id, { busy: false });
    };
    const running = run();
    answering.set(id, running);
    await running;
  };

  const cheer = async (id: string) => {
    change(id, { glad: true });
    await clock.wait(gladFor);
    change(id, { glad: false });
  };

  /** Shows what it looks at, one after another; whether it got to the end. */
  const lookAt = async (
    id: string,
    steps: readonly Omit<Step, "id">[]
  ): Promise<boolean> => {
    const entry = put(id, { kind: "steps", steps: [], done: false });
    const show = (shownSteps: readonly Step[], done: boolean) => {
      change(id, {
        thread: one(id).thread.map((each) =>
          each.id === entry && each.kind === "steps"
            ? { ...each, steps: shownSteps, done }
            : each
        ),
      });
    };
    const all = steps.map((step, index) => ({ ...step, id: String(index) }));
    for (const [index] of all.entries()) {
      show(all.slice(0, index + 1), false);
      // One after another is the point: each is read before the next.
      // oxlint-disable-next-line no-await-in-loop
      await clock.wait(beat);
      if (one(id).paused) {
        show(all.slice(0, index + 1), true);
        return false;
      }
    }
    show(all, true);
    return true;
  };

  const followed = (id: string): Omit<Step, "id"> => {
    const { playbook } = one(id);
    return {
      kind: "playbook",
      says: `Followed “${playbook.name}”, version ${playbook.version}`,
    };
  };

  /** Puts a draft in the thread: sent already where its trust allows it, else waiting for a yes. */
  const offer = (id: string, draft: Draft) => {
    const { trust } = one(id);
    const sends = !draft.rehearsal && trust.sends && trust.external;
    put(id, {
      kind: "approval",
      draft,
      ...(sends
        ? {
            outcome: {
              kind: "sent",
              text: draft.reply.text,
              clean: true,
              by: "itself",
            },
          }
        : {}),
    });
    return sends;
  };

  const learn = (id: string, changes: readonly RuleChange[]) => {
    const { playbook } = one(id);
    change(id, {
      playbook: learned(playbook, changes, {
        at: clock.now().toISOString(),
        by: firstNameOf(personOf(you).name),
      }),
    });
    put(id, { kind: "lesson", version: playbook.version + 1, changes });
  };

  const settle = (
    id: string,
    { id: draft, to, rehearsal }: Draft,
    outcome: Outcome | undefined
  ) => {
    change(id, {
      ...(rehearsal
        ? {}
        : { screen: screenAfter(one(id).screen, to.name, outcome) }),
      thread: one(id).thread.map((entry): Entry => {
        if (entry.kind !== "approval" || entry.draft.id !== draft) {
          return entry;
        }
        const { outcome: _, ...rest } = entry;
        return outcome === undefined ? rest : { ...rest, outcome };
      }),
    });
  };

  /** The approval a verdict is on, while it still stands so. */
  const approvalOf = (
    { teammate, draft, digest }: Parameters<TeammatesPort["setAside"]>[0],
    stands?: Outcome["kind"]
  ) => {
    const found = decidedOn(teammate).thread.find(
      (entry) =>
        entry.kind === "approval" &&
        entry.draft.id === draft &&
        entry.draft.digest === digest &&
        entry.outcome?.kind === stands
    );
    return found?.kind === "approval" ? found : refuse();
  };

  const answerTo = async (id: string, text: string) => {
    const teammate = one(id);
    const owner = firstNameOf(personOf(teammate.owner).name);
    const meant = meantBy(text, teammate.playbook);
    const own = teammate.owner === you;
    if (!own && (meant.kind === "teach" || meant.kind === "write")) {
      says(
        id,
        `I work for ${owner}, so only ${owner} decides what I do and what I send. You can add one like me from the directory.`
      );
      return;
    }
    if (meant.kind === "teach") {
      learn(id, [meant.change]);
      says(id, "Got it. I do it this way from now on.");
      return;
    }
    if (meant.kind === "write") {
      const { customer } = meant;
      const went = await lookAt(id, [
        { kind: "brain", says: customer.cite.says },
        { kind: "calendar", says: `You are free ${times}` },
        followed(id),
      ]);
      if (!went) {
        return;
      }
      const sent = offer(
        id,
        draftOf({
          to: { name: customer.name, address: customer.address },
          subject: customer.subject,
          reply: followUp(customer, writerOf(one(id))),
          rehearsal: false,
        })
      );
      says(
        id,
        sent
          ? `Sent to ${firstNameOf(customer.name)}. I tell you as soon as there is an answer.`
          : `Ready for ${firstNameOf(customer.name)}. Shall I send it?`
      );
      return;
    }
    if (meant.kind === "ask") {
      says(id, meant.known.map(({ reply }) => reply).join(" "), {
        cites: meant.known.map(({ id: key, says: fact, where, from }) => ({
          id: key,
          kind: "brain",
          says: fact,
          where,
          from,
          words: "",
        })),
      });
      return;
    }
    if (meant.kind === "thanks") {
      says(id, "Happy to help.");
      return;
    }
    if (meant.kind === "status") {
      const waiting = waitingIn(teammate.thread);
      says(
        id,
        waiting === 0
          ? `${teammate.screen.now}. Nothing needs you.`
          : `${teammate.screen.now}. After that, I go on by myself.`
      );
      return;
    }
    says(
      id,
      "I don’t know that yet, and I won’t guess. Name a customer to write to, or start with “Always” to teach me something."
    );
  };

  const hired = (
    { name, look, owns, owner }: NewTeammate,
    hello: string
  ): string => {
    const now = clock.now();
    made += 1;
    const id = `${slugOf(name)}-${made}`;
    const first = firstNameOf(personOf(owner).name);
    const idea = ideaFor(owns);
    kept = [
      ...kept,
      {
        id,
        name,
        look,
        owns,
        owner,
        primary: false,
        cadence: "active",
        line: "Ready for its first day",
        paused: false,
        busy: false,
        glad: false,
        trust: { sends: false, external: false },
        generation: 1,
        playbook: playbookOf(
          `How ${name} works`,
          [
            ...(idea === undefined
              ? []
              : [ruleOf("open", "Open with", idea.opens)]),
            ruleOf("ask", `Ask ${first} before anything goes out.`),
            ruleOf("guess", "Never guess. If the Brain doesn’t know, ask."),
            ...(idea === undefined
              ? []
              : [ruleOf("close", "End with", idea.closes)]),
          ],
          { at: () => ago(now, 0), by: first }
        ),
        routines: [
          {
            id: "look",
            name: "Morning look",
            when: "Weekdays at 8:00 AM",
            on: true,
          },
        ],
        grants: firstGrants(first),
        runs: [],
        stepOf: [],
        screen: {
          kind: "flow",
          now: "Getting to know Acme",
          steps: [
            { id: "1", name: "Reads the Brain", state: "done" },
            { id: "2", name: "Meets its team", state: "live" },
            { id: "3", name: "Starts its work", state: "next" },
          ],
        },
        thread: [],
      },
    ];
    says(id, hello);
    return id;
  };

  for (const { teammate, minutes, mail, opens } of ready) {
    const writer = writerOf(one(teammate));
    const draft =
      mail === undefined
        ? opens && {
            to: { name: opens.name, address: opens.address },
            subject: opens.subject,
            reply: firstEmail(opens, writer),
            rehearsal: false,
          }
        : {
            to: { name: mail.from, address: mail.address },
            subject: mail.subject,
            mail,
            reply: answer(mail, writer),
            rehearsal: false,
          };
    if (draft !== undefined) {
      put(
        teammate,
        { kind: "approval", draft: draftOf(draft) },
        new Date(ago(opened, minutes))
      );
    }
  }

  return {
    watch: (onPage) => {
      watchers.add(onPage);
      onPage(page());
      return () => {
        watchers.delete(onPage);
      };
    },
    say: async ({ teammate, text }) => {
      if (one(teammate).paused) {
        refuse();
      }
      put(teammate, { kind: "said", from: "you", text });
      await work(teammate, async () => {
        await answerTo(teammate, text);
      });
    },
    test: async ({ teammate: id, mail }) => {
      if (decidedOn(id).paused) {
        refuse();
      }
      put(id, { kind: "mail", mail });
      await work(id, async () => {
        const { known, talks } = findFor(`${mail.subject} ${mail.text}`);
        const went = await lookAt(id, [
          {
            kind: "mail",
            says: `Read ${mail.from === "" ? "the email" : `${firstNameOf(mail.from)}’s email`}`,
          },
          known.length === 0
            ? {
                kind: "brain",
                says: "Looked in the Brain, and found no answer",
                empty: true,
              }
            : {
                kind: "brain",
                says: `Found in the Brain: ${known.map(({ says: fact }) => fact).join(" · ")}`,
              },
          ...(talks
            ? [{ kind: "calendar" as const, says: `You are free ${times}` }]
            : []),
          followed(id),
        ]);
        if (!went) {
          return;
        }
        const { trust } = one(id);
        offer(
          id,
          draftOf({
            to: { name: mail.from || "A customer", address: mail.address },
            subject: mail.subject,
            mail,
            reply: answer(mail, writerOf(one(id))),
            rehearsal: true,
          })
        );
        if (known.length === 0) {
          says(
            id,
            "The Brain has no answer to this, so I don’t make one up. I would ask you first."
          );
        } else {
          says(
            id,
            trust.sends && trust.external
              ? "For a real customer I would send this myself, and tell you right after."
              : "For a real customer I would wait here for your yes."
          );
        }
      });
    },
    approve: async ({ teammate: id, text, lesson, ...verdict }) => {
      const { draft } = approvalOf({ teammate: id, ...verdict });
      const { paused, playbook } = one(id);
      if (
        paused ||
        (lesson !== undefined && lesson.version !== playbook.version)
      ) {
        refuse();
      }
      settle(id, draft, {
        kind: "sent",
        text,
        clean: text === draft.reply.text,
        by: "you",
      });
      if (!draft.rehearsal) {
        change(id, {
          line: `Sent your reply to ${firstNameOf(draft.to.name)}`,
        });
      }
      await work(id, () => {
        if (lesson !== undefined) {
          learn(id, lesson.changes);
        }
        const done = draft.rehearsal
          ? "Good. That was a test, so nothing went out."
          : `Sent. I tell you as soon as ${firstNameOf(draft.to.name)} answers.`;
        says(
          id,
          lesson === undefined
            ? done
            : `${done} And I do it your way from now on.`
        );
      });
      await cheer(id);
    },
    setAside: async (verdict) => {
      await Promise.resolve();
      const { draft } = approvalOf(verdict);
      settle(verdict.teammate, draft, { kind: "aside" });
    },
    reopen: async (verdict) => {
      await Promise.resolve();
      const { draft } = approvalOf(verdict, "aside");
      settle(verdict.teammate, draft, undefined);
    },
    setPaused: async ({ teammate, generation, paused }) => {
      await Promise.resolve();
      decidedOn(teammate, generation);
      change(teammate, {
        paused,
        busy: false,
        glad: false,
        generation: generation + 1,
      });
    },
    setTrust: async ({ teammate, generation, trust }) => {
      await Promise.resolve();
      decidedOn(teammate, generation);
      change(teammate, { trust, generation: generation + 1 });
    },
    setRoutine: async ({ teammate, generation, routine, on }) => {
      await Promise.resolve();
      const { routines } = decidedOn(teammate, generation);
      change(teammate, {
        generation: generation + 1,
        routines: routines.map((each) =>
          each.id === routine ? { ...each, on } : each
        ),
      });
    },
    setPrimary: async (teammate) => {
      await Promise.resolve();
      decidedOn(teammate);
      kept = kept.map((each) =>
        each.owner === you ? { ...each, primary: each.id === teammate } : each
      );
      tell();
    },
    shadow: async ({ name, owner, owns }) => {
      await Promise.resolve();
      const idea = ideaFor(owns);
      if (idea === undefined) {
        return null;
      }
      const { mail, sent, sentAfter, gain } = idea.shadow;
      return {
        mail,
        sent,
        sentAfter,
        gain,
        wrote: answer(
          mail,
          {
            name,
            owner: firstNameOf(personOf(owner).name),
            playbook: { name, version: 1, rules: [], history: [] },
          },
          idea
        ),
      };
    },
    hire: async (wanted) => {
      await Promise.resolve();
      const first = firstNameOf(personOf(wanted.owner).name);
      const id = hired(
        wanted,
        `Hi ${first}, I’m awake. My job: ${wanted.owns.replace(/[\s.]+$/u, "").replace(/^\p{Lu}(?=\p{Ll})/u, (letter) => letter.toLowerCase())}. I ask you before anything goes out.`
      );
      void cheer(id);
      return id;
    },
    add: async (id) => {
      await Promise.resolve();
      const listing =
        listings.find((each) => each.id === id && added[id] === undefined) ??
        refuse();
      const by = firstNameOf(personOf(listing.by).name);
      const mine = hired(
        {
          name: listing.name,
          look: listing.look,
          owns: listing.line,
          owner: you,
        },
        `Hi ${firstNameOf(personOf(you).name)}, nice to meet you. ${listing.by === you ? "You" : by} taught me how to work, and I learn the rest from you. I ask you before anything goes out.`
      );
      added = { ...added, [id]: mine };
      void cheer(mine);
      return mine;
    },
  };
};
