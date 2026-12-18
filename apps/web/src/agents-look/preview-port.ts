import { customers, ideas, ready, samples, starters } from "./company-mail.ts";
import type { Customer } from "./company-mail.ts";
import { ago, firstGrants, teammatesAt } from "./company-teammates.ts";
import { company, listings, mailDomain, people, you } from "./company.ts";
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
import { playbookOf, rewritten, ruleOf } from "./playbooks.ts";
import {
  asksAgain,
  closed,
  fenced,
  heldBecause,
  shown,
  waitingIn,
  withProposal,
} from "./preview-state.ts";
import type { Kept } from "./preview-state.ts";
import { RefusalError, handleFrom, handlePattern } from "./teammates.ts";
import type {
  Cite,
  Decision,
  Entry,
  Lesson,
  Mail,
  NewTeammate,
  Playbook,
  Proposal,
  ProposalStatus,
  Reply,
  RuleChange,
  Step,
  TeammatesPage,
  TeammatesPort,
  TeammatesState,
} from "./teammates.ts";
import { learned } from "./writing.ts";

// The teammates of `/agents-look`, answered from memory: gone with the page,
// and nothing of it leaves the browser. It keeps the rules core does: a
// decision names what it was made on, and is refused once that moved on; a
// yes and the lesson it teaches are one change; a thread answers one message
// after another; and one stopped halfway goes no further.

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
/** How long it looks glad. */
const gladFor = 2600;
/** How long a person's own yes can be taken back, and how long one it gave itself. */
const undoFor = { you: 2400, itself: 6000 };
const deliveryTakes = 900;

const refuse = (
  why = "This changed in the meantime. Read it again, then decide."
): never => {
  throw new RefusalError(why);
};

/** An entry before it has its place in a thread. */
type NewEntry = Entry extends infer Each
  ? Each extends Entry
    ? Omit<Each, "at" | "id">
    : never
  : never;

type NewProposal = Pick<
  Proposal,
  "mail" | "rehearsal" | "reply" | "subject" | "to"
>;

const personOf = (id: string) =>
  people.find((person) => person.id === id) ?? refuse();

const writerOf = ({ name, owner, playbook }: Kept): Writer => ({
  name,
  owner: firstNameOf(personOf(owner).name),
  playbook,
});

/** The job a plain sentence asks for; undefined when no recent email shows one. */
const ideaFor = (role: string) =>
  ideas.find(({ owns }) => owns === role) ??
  ideas.find(({ meant }) => speaksOf(role, meant));

/** What a teammate could write in place of `proposal`: the whole, then ever shorter. */
const takesOn = (proposal: Proposal, writer: Writer): Reply[] => {
  const { mail, to, reply } = proposal;
  const customer = customers.find(({ address }) => address === to.address);
  const opens = ready.find((each) => each.opens?.address === to.address)?.opens;
  const take = (brief?: number): Reply | undefined => {
    const by = { ...writer, brief };
    if (mail !== undefined) {
      return answer(mail, by);
    }
    if (customer !== undefined) {
      return followUp(customer, by);
    }
    return opens === undefined ? undefined : firstEmail(opens, by);
  };
  const takes = [take(), take(2), take(1)].filter((each) => each !== undefined);
  if (takes.length > 0) {
    return takes;
  }
  const [greeting = "", first = "", ...rest] = reply.text.split("\n\n");
  return [
    reply,
    { ...reply, text: [greeting, first, rest.at(-1) ?? ""].join("\n\n") },
  ];
};

const redrafted = (proposal: Proposal, writer: Writer): Reply => {
  const takes = takesOn(proposal, writer);
  const now = takes.findLastIndex(({ text }) => text === proposal.reply.text);
  return (
    [...takes.slice(now + 1), ...takes].find(
      ({ text }) => text !== proposal.reply.text
    ) ?? proposal.reply
  );
};

/** `proposal` as a new revision of it, which waits for a yes of its own. */
const renewed = (proposal: Proposal, next: Partial<Proposal>): Proposal => ({
  ...proposal,
  status: "pending",
  revision: proposal.revision + 1,
  hash: `${proposal.id}-${proposal.revision + 1}`,
  by: undefined,
  approvedText: undefined,
  failure: undefined,
  canUndo: false,
  ...next,
});

export const createPreviewPort = (
  clock: PreviewClock = realClock
): TeammatesPort => {
  const opened = clock.now();
  const watchers = new Set<() => void>();
  /** What each thread is answering, one after another. */
  const answering = new Map<string, Promise<void>>();
  /** The yes each draft is going out on, so one taken back and given anew goes out once. */
  const going = new Map<string, string>();
  let made = 0;
  let kept: Kept[] = teammatesAt(opened).map(({ starts, ...seed }) => ({
    ...seed,
    paused: starts === "paused",
    busy: starts === "working",
    glad: false,
    generation: 1,
    stopped: 0,
  }));
  /** The person's own, by the listing it was added from. */
  let added: Readonly<Record<string, string>> = {};

  const own = () => kept.filter(({ owner }) => owner === you);
  const pageNow = (): TeammatesPage => ({
    company,
    mailDomain,
    you,
    people,
    teammates: kept.map(shown),
    waiting: own().flatMap(waitingIn),
    listings: listings.map((listing) => {
      const mine = added[listing.id];
      return mine === undefined ? listing : { ...listing, added: mine };
    }),
    ideas,
    samples,
    starters,
    can: {
      look: true,
      say: true,
      redraft: true,
      simulate: true,
      routines: true,
      shadow: true,
      assignOthers: true,
    },
  });
  let page = pageNow();
  let state: TeammatesState = { status: "ready", page };
  const tell = () => {
    page = pageNow();
    state = { status: "ready", page };
    for (const changed of watchers) {
      changed();
    }
  };

  const one = (id: string): Kept =>
    kept.find((each) => each.id === id) ??
    refuse("This teammate isn’t here any more.");
  const put = (next: Kept) => {
    kept = kept.map((each) => (each.id === next.id ? next : each));
    tell();
  };
  const change = (id: string, next: Partial<Kept>) => {
    put({ ...one(id), ...next });
  };
  const mine = (id: string): Kept => {
    const teammate = one(id);
    return teammate.owner === you
      ? teammate
      : refuse(`Only ${personOf(teammate.owner).name} decides this.`);
  };
  const awake = (id: string): Kept => {
    const teammate = mine(id);
    return teammate.paused
      ? refuse(`${teammate.name} is paused. Wake it up first.`)
      : teammate;
  };

  const nextId = (kind: string): string => {
    made += 1;
    return `${kind}-${made}`;
  };
  const placed = (entry: NewEntry, at = clock.now()): Entry => ({
    ...entry,
    id: nextId("entry"),
    at: at.toISOString(),
  });
  const add = (id: string, ...entries: readonly NewEntry[]) => {
    change(id, {
      thread: [...one(id).thread, ...entries.map((entry) => placed(entry))],
    });
  };
  const says = (id: string, text: string, cites: readonly Cite[] = []) => {
    add(id, { kind: "said", from: "teammate", text, cites });
  };

  const proposalIn = (id: string, proposal: string): Proposal => {
    const found = one(id).thread.find(
      (entry) => entry.kind === "proposal" && entry.proposal.id === proposal
    );
    return found?.kind === "proposal"
      ? found.proposal
      : refuse("This draft isn’t here any more.");
  };
  const revise = (
    id: string,
    proposal: string,
    next: (now: Proposal) => Proposal
  ) => {
    change(id, { thread: withProposal(one(id).thread, proposal, next) });
  };
  /** The draft a decision is on, while it still stands as it was read. */
  const decidedOn = (
    { teammateId, proposalId, generation }: Decision,
    stands: readonly ProposalStatus[]
  ): Proposal => {
    const teammate = mine(teammateId);
    const proposal = proposalIn(teammateId, proposalId);
    return generation === teammate.generation &&
      stands.includes(proposal.status)
      ? proposal
      : refuse();
  };

  /** Has a teammate do something in its thread, after what it is at; `goesOn` tells it to stop. */
  const work = async (
    id: string,
    doing: (goesOn: () => boolean) => Promise<void> | void
  ) => {
    const before = answering.get(id) ?? Promise.resolve();
    const { stopped } = one(id);
    const goesOn = () => one(id).stopped === stopped;
    const run = async () => {
      await before;
      if (!goesOn()) {
        return;
      }
      change(id, { busy: true, glad: false });
      await clock.wait(beat);
      if (goesOn()) {
        await doing(goesOn);
      }
      if (goesOn()) {
        change(id, { busy: false });
      }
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
    steps: readonly Pick<Step, "kind" | "says">[],
    goesOn: () => boolean
  ): Promise<boolean> => {
    const entry = placed({ kind: "checks", steps: [], done: false });
    change(id, { thread: [...one(id).thread, entry] });
    const show = (looked: readonly Step[], done: boolean) => {
      change(id, {
        thread: one(id).thread.map((each) =>
          each.id === entry.id && each.kind === "checks"
            ? { ...each, steps: looked, done }
            : each
        ),
      });
    };
    const looked: Step[] = [];
    for (const step of steps) {
      looked.push({
        ...step,
        id: nextId("step"),
        at: clock.now().toISOString(),
      });
      show([...looked], false);
      // One after another is the point: each is read before the next.
      // oxlint-disable-next-line no-await-in-loop
      await clock.wait(beat);
      if (!goesOn()) {
        return false;
      }
    }
    show(looked, true);
    return true;
  };

  const followed = (id: string): Pick<Step, "kind" | "says"> => {
    const { playbook } = one(id);
    return {
      kind: "playbook",
      says: `${playbook.name}, version ${playbook.version}`,
    };
  };

  /** Sends an approved draft once it can't be taken back any more. */
  const dispatch = async (
    id: string,
    { id: proposal, by = "you" }: Proposal
  ) => {
    const yes = nextId("yes");
    going.set(proposal, yes);
    const stands = (status: ProposalStatus) =>
      going.get(proposal) === yes && proposalIn(id, proposal).status === status;
    await clock.wait(undoFor[by]);
    if (!stands("approved")) {
      return;
    }
    revise(id, proposal, (now) => ({
      ...now,
      status: "sending",
      canUndo: false,
    }));
    await clock.wait(deliveryTakes);
    if (!stands("sending")) {
      return;
    }
    revise(id, proposal, (now) => ({ ...now, status: "sent" }));
    change(id, {
      line: `Wrote to ${firstNameOf(proposalIn(id, proposal).to.name)}`,
    });
    await cheer(id);
  };

  /** Puts a draft in the thread: on its way where its trust allows it, else waiting for a yes. */
  const offer = (
    id: string,
    draft: NewProposal,
    about: { answered: boolean; met: boolean },
    at?: Date
  ) => {
    const teammate = one(id);
    const trusted =
      !draft.rehearsal && teammate.mode === "does_it_then_tells_you";
    const held = trusted
      ? heldBecause(teammate, draft.to.address, about)
      : undefined;
    const goes = trusted && held === undefined;
    const key = nextId("proposal");
    const proposal: Proposal = {
      ...draft,
      id: key,
      revision: 1,
      generation: teammate.generation,
      hash: `${key}-1`,
      status: goes ? "approved" : "pending",
      by: goes ? "itself" : undefined,
      heldBecause: held,
      canUndo: goes,
    };
    change(id, {
      thread: [...teammate.thread, placed({ kind: "proposal", proposal }, at)],
    });
    if (goes) {
      void dispatch(id, proposal);
    }
  };

  /** A playbook with the person's changes, and the entry that says so. */
  const taught = (
    playbook: Playbook,
    { version, changes }: Lesson
  ): { playbook: Playbook; entry: Entry } => {
    if (version !== playbook.version) {
      refuse("Its playbook changed in the meantime. Read it again first.");
    }
    const next = learned(playbook, changes, {
      at: clock.now().toISOString(),
      by: firstNameOf(personOf(you).name),
    });
    return {
      playbook: next,
      entry: placed({ kind: "lesson", version: next.version, changes }),
    };
  };
  const learn = (id: string, changes: readonly RuleChange[]) => {
    const { playbook, thread } = one(id);
    const lesson = taught(playbook, { version: playbook.version, changes });
    change(id, {
      playbook: lesson.playbook,
      thread: [...thread, lesson.entry],
    });
  };

  const writeTo = async (
    id: string,
    customer: Customer,
    goesOn: () => boolean
  ) => {
    const { name, address, subject, cite } = customer;
    const went = await lookAt(
      id,
      [
        { kind: "brain", says: cite.says },
        { kind: "calendar", says: `You are free ${times}` },
        followed(id),
      ],
      goesOn
    );
    if (went) {
      offer(
        id,
        {
          to: { name, address },
          subject,
          reply: followUp(customer, writerOf(one(id))),
          rehearsal: false,
        },
        { answered: true, met: true }
      );
    }
  };

  /** What waits for the person at every teammate of theirs, and what is on today. */
  const briefing = (): string => {
    const all = own();
    const waiting = all.flatMap(waitingIn);
    const kickoff = "The Brightwater kickoff is at 3:00 PM";
    if (waiting.length === 0) {
      return `Nothing waits for you. ${kickoff}, and everything for it is ready.`;
    }
    const names = new Map(all.map(({ id, name }) => [id, name]));
    const lines = waiting.map(({ teammate, to, subject, status }) => {
      const what = {
        pending: "waits for your yes",
        failed: "didn’t go out",
        unknown_outcome: "may not have arrived",
      }[status];
      return `- **${names.get(teammate) ?? ""}**: “${subject}” to ${to} ${what}`;
    });
    const count =
      waiting.length === 1
        ? "One thing needs you"
        : `${waiting.length} things need you`;
    return `${count}:\n\n${lines.join("\n")}\n\n${kickoff}.`;
  };

  /** The Chief of Staff passes a letter on to the teammate that has the customers' mail. */
  const passOn = (from: string, customer: Customer) => {
    const writer = own().find(
      ({ id, paused }) => id === "inbox-triage" && !paused
    );
    if (writer === undefined) {
      says(
        from,
        "Inbox Triage writes to customers, and it is paused. Wake it up, and I pass this on."
      );
      return;
    }
    const what = `Write to ${customer.name}`;
    add(from, { kind: "handoff", way: "to", teammate: writer.id, what });
    add(writer.id, { kind: "handoff", way: "from", teammate: from, what });
    says(from, `${writer.name} writes it, and asks you there if it needs to.`);
    void work(writer.id, async (goesOn) => {
      await writeTo(writer.id, customer, goesOn);
    });
  };

  const answerTo = async (id: string, text: string, goesOn: () => boolean) => {
    const teammate = one(id);
    const chief = teammate.chief ?? false;
    const meant = meantBy(text, teammate.playbook);
    if (meant.kind === "teach") {
      learn(id, [meant.change]);
      says(id, "Got it. I do it this way from now on.");
    } else if (meant.kind === "write") {
      if (chief) {
        passOn(id, meant.customer);
      } else {
        await writeTo(id, meant.customer, goesOn);
      }
    } else if (meant.kind === "ask") {
      says(
        id,
        meant.known.map(({ reply }) => reply).join(" "),
        meant.known.map(({ id: key, says: fact, where, from }) => ({
          id: key,
          kind: "brain",
          says: fact,
          where,
          from,
          words: "",
        }))
      );
    } else if (meant.kind === "thanks") {
      says(id, "Happy to help.");
    } else if (meant.kind === "status") {
      const about =
        waitingIn(teammate).length === 0
          ? "Nothing needs you."
          : "What waits for you is above.";
      says(id, chief ? briefing() : `${teammate.line}. ${about}`);
    } else {
      says(
        id,
        "I don’t know that yet, and I won’t guess. Name a customer to write to, or start with “Always” to teach me something."
      );
    }
  };

  /** Has it answer an email: for real, or as a test. */
  const takeMail = (id: string, mail: Mail, rehearsal: boolean) => {
    const met =
      customers.some(({ address }) => address === mail.address) ||
      awake(id).thread.some(
        (entry) =>
          entry.kind === "mail" &&
          !entry.rehearsal &&
          entry.mail.address === mail.address
      );
    add(id, { kind: "mail", mail, rehearsal });
    void work(id, async (goesOn) => {
      const { known, talks } = findFor(`${mail.subject} ${mail.text}`);
      const went = await lookAt(
        id,
        [
          {
            kind: "brain",
            says:
              known.length === 0
                ? "No answer to this yet"
                : known.map(({ says: fact }) => fact).join(" · "),
          },
          ...(talks
            ? [{ kind: "calendar" as const, says: `You are free ${times}` }]
            : []),
          followed(id),
        ],
        goesOn
      );
      if (!went) {
        return;
      }
      const about = { answered: known.length > 0, met };
      offer(
        id,
        {
          to: { name: mail.from || "A customer", address: mail.address },
          subject: mail.subject,
          mail,
          reply: answer(mail, writerOf(one(id))),
          rehearsal,
        },
        about
      );
      if (rehearsal) {
        const now = one(id);
        const goes =
          now.mode === "does_it_then_tells_you" &&
          heldBecause(now, mail.address, about) === undefined;
        says(
          id,
          goes
            ? "For a real customer I would send this myself, and tell you right after."
            : "For a real customer I would wait here for your yes."
        );
      }
    });
  };

  const hired = (wanted: NewTeammate, hello: string): string => {
    const { name, look, role, owner, handle, instructions } = wanted;
    if (!handlePattern.test(handle)) {
      refuse(
        "An email handle starts with a letter, and has only small letters, digits and dashes."
      );
    }
    if (kept.some((each) => each.handle === handle)) {
      refuse("Another teammate has this email handle. Choose another one.");
    }
    const now = clock.now();
    const id = nextId(handle);
    const idea = ideaFor(role);
    const said = instructions
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "")
      .map((line, index) => ruleOf(`said-1-${index}`, line));
    kept = [
      ...kept,
      {
        id,
        name,
        look,
        role,
        owner,
        handle,
        line: "Ready for its first day",
        paused: false,
        busy: false,
        glad: false,
        generation: 1,
        stopped: 0,
        mode: "asks_first",
        policy: "confirm_each",
        approved: 0,
        playbook: playbookOf(
          `How ${name} works`,
          [
            ...(idea === undefined
              ? []
              : [ruleOf("open", "Open with", idea.opens)]),
            ruleOf("guess", "Never guess. If the Brain doesn’t know, ask."),
            ...said,
            ...(idea === undefined
              ? []
              : [ruleOf("close", "End with", idea.closes)]),
          ],
          { at: () => ago(now, 0), by: firstNameOf(personOf(you).name) }
        ),
        routines: [],
        grants: firstGrants(
          firstNameOf(personOf(owner).name),
          `${handle}@${mailDomain}`
        ),
        thread: [placed({ kind: "said", from: "teammate", text: hello })],
      },
    ];
    tell();
    void cheer(id);
    return id;
  };

  for (const { teammate, minutes, mail, opens } of ready) {
    const writer = writerOf(one(teammate));
    const at = new Date(ago(opened, minutes));
    if (mail !== undefined) {
      const came = placed(
        { kind: "mail", mail, rehearsal: false },
        new Date(ago(opened, minutes + 1))
      );
      change(teammate, { thread: [...one(teammate).thread, came] });
      offer(
        teammate,
        {
          to: { name: mail.from, address: mail.address },
          subject: mail.subject,
          mail,
          reply: answer(mail, writer),
          rehearsal: false,
        },
        { answered: true, met: true },
        at
      );
    } else if (opens !== undefined) {
      offer(
        teammate,
        {
          to: { name: opens.name, address: opens.address },
          subject: opens.subject,
          reply: firstEmail(opens, writer),
          rehearsal: false,
        },
        { answered: true, met: false },
        at
      );
    }
  }

  return {
    mode: "preview",
    state: () => state,
    subscribe: (changed) => {
      watchers.add(changed);
      return () => {
        watchers.delete(changed);
      };
    },
    list: async () => {
      await Promise.resolve();
    },
    get: async (id) => {
      await Promise.resolve();
      one(id);
    },
    create: async (wanted) => {
      await Promise.resolve();
      const first = firstNameOf(personOf(wanted.owner).name);
      const role = wanted.role.replace(/[\s.]+$/u, "");
      return hired(
        wanted,
        `Hi ${first}, I’m awake. My job: ${role}. I ask you before anything goes out.`
      );
    },
    pause: async (id) => {
      await Promise.resolve();
      const teammate = awake(id);
      put(
        fenced(
          { ...teammate, thread: closed(teammate.thread) },
          {
            ...asksAgain(teammate),
            paused: true,
            busy: false,
            glad: false,
            stopped: teammate.stopped + 1,
          }
        )
      );
    },
    resume: async (id) => {
      await Promise.resolve();
      if (mine(id).paused) {
        change(id, { paused: false, line: "Back at work" });
      }
    },
    promoteTrust: async (id) => {
      await Promise.resolve();
      const { desk, name } = shown(awake(id));
      if (desk?.trust?.eligible !== true) {
        refuse(desk?.trust?.blocked ?? `${name} already does this.`);
      }
      change(id, { mode: "does_it_then_tells_you" });
    },
    demoteTrust: async (id) => {
      await Promise.resolve();
      const teammate = mine(id);
      put(fenced(teammate, asksAgain(teammate)));
    },
    setDisclosurePolicy: async ({ teammateId, policy }) => {
      await Promise.resolve();
      const teammate = mine(teammateId);
      if (policy !== teammate.policy) {
        put(fenced(teammate, { policy }));
      }
    },
    updatePlaybook: async ({ teammateId, to }) => {
      await Promise.resolve();
      const { playbook, thread } = mine(teammateId);
      const whole = "text" in to ? rewritten(playbook, to.text) : undefined;
      const lesson = taught(playbook, {
        version: to.version,
        changes: "text" in to ? (whole?.changes ?? []) : to.changes,
      });
      change(teammateId, {
        playbook:
          whole === undefined
            ? lesson.playbook
            : { ...lesson.playbook, rules: whole.rules },
        thread: [...thread, lesson.entry],
      });
    },
    approveProposal: async ({ revision, hash, text, lesson, ...decision }) => {
      await Promise.resolve();
      const id = decision.teammateId;
      const { playbook, thread } = awake(id);
      const proposal = decidedOn(decision, ["pending"]);
      if (
        proposal.rehearsal ||
        proposal.revision !== revision ||
        proposal.hash !== hash
      ) {
        refuse();
      }
      if (text.trim() === "") {
        refuse("Write the reply first.");
      }
      const approved: Proposal = {
        ...proposal,
        status: "approved",
        by: "you",
        approvedText: text === proposal.reply.text ? undefined : text,
        canUndo: true,
      };
      const next = withProposal(thread, proposal.id, () => approved);
      // The yes and what it teaches are one change: both are there, or neither.
      const learns =
        lesson === undefined ? undefined : taught(playbook, lesson);
      change(
        id,
        learns === undefined
          ? { thread: next }
          : { playbook: learns.playbook, thread: [...next, learns.entry] }
      );
      void dispatch(id, approved);
    },
    dismissProposal: async (decision) => {
      await Promise.resolve();
      const { id } = decidedOn(decision, ["pending"]);
      revise(decision.teammateId, id, (now) => ({
        ...now,
        status: "aside",
        canUndo: true,
      }));
    },
    undoProposal: async (decision) => {
      await Promise.resolve();
      const { id } = decidedOn(decision, ["approved", "aside"]);
      revise(decision.teammateId, id, (now) => ({
        ...now,
        status: "pending",
        by: undefined,
        approvedText: undefined,
        canUndo: false,
      }));
    },
    retryProposal: async (decision) => {
      await Promise.resolve();
      awake(decision.teammateId);
      const { id } = decidedOn(decision, ["failed"]);
      revise(decision.teammateId, id, (now) =>
        renewed(now, {
          generation: decision.generation,
          reply: { ...now.reply, text: now.approvedText ?? now.reply.text },
        })
      );
    },
    reconcileUnknownOutcome: async ({ outcome, ...decision }) => {
      await Promise.resolve();
      const { id } = decidedOn(decision, ["unknown_outcome"]);
      revise(decision.teammateId, id, (now) =>
        outcome === "happened"
          ? { ...now, status: "sent" }
          : {
              ...now,
              status: "failed",
              failure: "You checked, and it didn’t arrive.",
            }
      );
    },
    rehearseShadow: async ({ teammateId, mail }) => {
      await Promise.resolve();
      takeMail(teammateId, mail, true);
    },
    simulateInbound: async ({ teammateId, mail }) => {
      await Promise.resolve();
      takeMail(teammateId, mail, false);
    },
    startFollowUp: async ({ teammateId, proposalId }) => {
      await Promise.resolve();
      const { routines } = awake(teammateId);
      const { to } = proposalIn(teammateId, proposalId);
      const id = `follow-up-${proposalId}`;
      if (routines.some((routine) => routine.id === id)) {
        refuse("It already follows up on this one.");
      }
      change(teammateId, {
        routines: [
          ...routines,
          {
            id,
            name: `Follow up with ${firstNameOf(to.name)}`,
            when: "In 4 days, unless they answer before",
            on: true,
          },
        ],
      });
    },
    listPendingForHome: async () => {
      await Promise.resolve();
      return page.waiting;
    },
    say: async ({ teammateId, text }) => {
      await Promise.resolve();
      awake(teammateId);
      add(teammateId, { kind: "said", from: "you", text });
      void work(teammateId, async (goesOn) => {
        await answerTo(teammateId, text, goesOn);
      });
    },
    redraftProposal: async (decision) => {
      const id = decision.teammateId;
      awake(id);
      const asked = decidedOn(decision, ["pending", "invalidated"]);
      await work(id, async (goesOn) => {
        await lookAt(id, [followed(id)], goesOn);
      });
      // Read again: it may have been stopped, or decided on, while it wrote.
      awake(id);
      const proposal = decidedOn(decision, ["pending", "invalidated"]);
      if (proposal.revision !== asked.revision) {
        refuse();
      }
      revise(id, proposal.id, (now) =>
        renewed(now, {
          generation: one(id).generation,
          reply: redrafted(now, writerOf(one(id))),
        })
      );
    },
    setRoutine: async ({ teammateId, routine, on }) => {
      await Promise.resolve();
      const { routines } = mine(teammateId);
      change(teammateId, {
        routines: routines.map((each) =>
          each.id === routine ? { ...each, on } : each
        ),
      });
    },
    shadow: async ({ name, owner, role }) => {
      await Promise.resolve();
      const idea = ideaFor(role);
      if (idea === undefined) {
        return null;
      }
      const { mail, sent, sentAfter, gain } = idea.shadow;
      const writer: Writer = {
        name,
        owner: firstNameOf(personOf(owner).name),
        playbook: { name, version: 1, rules: [], history: [] },
      };
      return { mail, sent, sentAfter, gain, wrote: answer(mail, writer, idea) };
    },
    addListing: async (id) => {
      await Promise.resolve();
      const listing =
        listings.find((each) => each.id === id && added[id] === undefined) ??
        refuse("You already have this one.");
      const by =
        listing.by === you ? "You" : firstNameOf(personOf(listing.by).name);
      const teammate = hired(
        {
          name: listing.name,
          look: listing.look,
          role: listing.line,
          handle: handleFrom(
            listing.name,
            kept.map(({ handle }) => handle)
          ),
          instructions: "",
          owner: you,
        },
        `Hi ${firstNameOf(personOf(you).name)}, nice to meet you. ${by} taught me how to work, and I learn the rest from you. I ask you before anything goes out.`
      );
      added = { ...added, [id]: teammate };
      tell();
      return teammate;
    },
  };
};
