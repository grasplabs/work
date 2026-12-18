import { codeOf, failureText } from "../error-words.ts";
import { samples } from "./company-mail.ts";
import { RefusalError, lookFrom } from "./teammates.ts";
import type {
  Cite,
  Decision,
  DisclosurePolicy,
  Entry,
  Grant,
  Person,
  Playbook,
  Proposal,
  Routine,
  Step,
  Teammate,
  TeammatesPage,
  TeammatesPort,
  TeammatesState,
  TrustMode,
  Waiting,
} from "./teammates.ts";
import { ruleLine } from "./writing.ts";

// The teammates of `/agents-look` as core keeps them: `session.teammates`,
// each call of the page under core's own name. The types say only what the
// page reads of core's answers, as core's contract for them isn't on this
// branch. Nothing is made up here but the emails to test with: where core
// keeps nothing (a look, a directory, an answer to a message), the page is
// told so through `Can`.

type HeldReason =
  | "auto_reply_cap"
  | "contested_fact"
  | "default_asks_first"
  | "evidence_changed"
  | "external_disclosure_policy"
  | "unverified_thread"
  | "workflow_external_write";

interface CoreFact {
  id: string;
  source: string;
  version: number;
  statement: string;
}

interface CoreSlot {
  start: string;
  local: string;
}

interface CoreEvidence {
  citedFacts: readonly CoreFact[];
  calendarSlots: readonly CoreSlot[];
  playbookSkillName: string;
  playbookVersion: number;
}

export interface CoreTeammate {
  id: string;
  name: string;
  handle: string;
  role: string;
  address: string;
  sponsorId: string;
  status: "active" | "erased" | "paused";
  generation: number;
  trustMode: TrustMode;
  trustEligibility: {
    eligible: boolean;
    cleanApprovals: number;
    requiredApprovals: number;
    blockedReason: string | null;
  };
  externalDisclosurePolicy: DisclosurePolicy;
  playbookSkillName: string;
  calendarConnectionIds: readonly string[];
  pendingCount: number;
  canManage: boolean;
}

export interface CoreProposal {
  id: string;
  revision: number;
  generation: number;
  principal: string;
  status:
    | "approved"
    | "dismissed"
    | "failed"
    | "invalidated"
    | "pending"
    | "sending"
    | "sent"
    | "unknown_outcome";
  forcedAsksFirstReason: HeldReason | null;
  threadId: string;
  triggerMessageId: string | null;
  recipient: string;
  subject: string;
  draftBody: string;
  approvedBody: string | null;
  proposalHash: string;
  evidence: CoreEvidence;
  failureCode: string | null;
  createdAt: string;
  decidedBy: string | null;
  canUndo: boolean;
}

export interface CoreMessage {
  id: string;
  direction: "inbound" | "outbound";
  sender: string;
  subject: string;
  body: string;
  messageId: string;
  createdAt: string;
}

export interface CorePlaybook {
  skillName: string;
  version: number;
  text: string;
  updatedAt: string;
}

export interface CoreFollowUp {
  id: string;
  contact: string;
  status: string;
  outcome: string | null;
  waitUntil: string;
}

export interface CoreRehearsal {
  generation: number;
  subject: string;
  draftBody: string;
  evidence: CoreEvidence;
}

export interface CoreWaiting {
  id: string;
  principal: string;
  status: "failed" | "pending" | "sent_autonomously" | "unknown_outcome";
  recipient: string;
  subject: string;
}

interface Page<T> {
  items: readonly T[];
  nextCursor: string | null;
}

/** What the page calls of `session.teammates`. */
export interface CoreTeammates {
  list: () => Promise<readonly CoreTeammate[]>;
  get: (id: string) => Promise<CoreTeammate>;
  create: (input: {
    name: string;
    handle: string;
    role: string;
    sponsorId?: string;
    playbookInstructions?: string;
  }) => Promise<CoreTeammate>;
  update: (input: {
    teammateId: string;
    externalDisclosurePolicy: DisclosurePolicy;
  }) => Promise<unknown>;
  pause: (id: string) => Promise<unknown>;
  resume: (id: string) => Promise<unknown>;
  promoteTrust: (id: string) => Promise<unknown>;
  demoteTrust: (id: string) => Promise<unknown>;
  pendingForSponsor: () => Promise<readonly CoreWaiting[]>;
  approveProposal: (input: {
    teammateId: string;
    proposalId: string;
    generation: number;
    revision: number;
    proposalHash: string;
    editedBody?: string;
    updatePlaybook?: string;
  }) => Promise<unknown>;
  dismissProposal: (decision: Decision) => Promise<unknown>;
  undoProposal: (decision: Decision) => Promise<unknown>;
  retryProposal: (decision: Decision) => Promise<unknown>;
  reconcileUnknownOutcome: (
    decision: Decision & { outcome: "happened" | "not_happened" }
  ) => Promise<unknown>;
  playbook: (id: string) => Promise<CorePlaybook>;
  updatePlaybook: (input: {
    teammateId: string;
    instruction: string;
    replaceBody?: boolean;
    proposalId?: string;
  }) => Promise<unknown>;
  mailbox: (input: {
    teammateId: string;
    limit?: number;
  }) => Promise<Page<{ threadId: string }>>;
  threadMessages: (
    id: string,
    threadId: string
  ) => Promise<readonly CoreMessage[]>;
  history: (input: {
    teammateId: string;
    limit?: number;
  }) => Promise<Page<CoreProposal>>;
  rehearseShadow: (input: {
    teammateId: string;
    contact: string;
    subject: string;
    message: string;
  }) => Promise<CoreRehearsal>;
  startFollowUp: (input: {
    teammateId: string;
    threadId: string;
    contact: string;
    subject: string;
  }) => Promise<unknown>;
  followUps: (id: string) => Promise<readonly CoreFollowUp[]>;
  simulateInbound: (input: {
    teammateId: string;
    kind: "custom";
    from: string;
    subject: string;
    body: string;
  }) => Promise<unknown>;
}

/** Runs one call on core's teammates, over the tab's own connection. */
export type AskCore = <T>(
  ask: (teammates: CoreTeammates) => Promise<T>
) => Promise<T>;

export interface LiveOptions {
  ask: AskCore;
  you: Person;
  company: string;
  /** Who else works here, for a person who may see that. */
  people: readonly Person[];
  /** An admin makes a teammate for a colleague. */
  assignOthers: boolean;
  /** Core lets mail be made up in local development alone. */
  simulate: boolean;
  now?: () => Date;
  /** Calls `run` in `ms`; the returned function calls it off. */
  later?: (run: () => void, ms: number) => () => void;
  visible?: () => boolean;
}

/** Core answers, but has no teammates: this branch's page on a core without them. */
export class NoTeammatesError extends Error {
  override name = "NoTeammatesError";

  constructor() {
    super("This Grasp has no teammates yet.");
  }
}

/** Grasp's own assistant, who has no row among core's teammates. */
export const chiefId = "stephen";

const historyMax = 50;
const threadsMax = 10;
/** While something is on its way, and otherwise. */
const soon = 1500;
const calm = 20_000;

const refuseForNow = (): never => {
  throw new RefusalError("Grasp can’t do this for a teammate yet.");
};

/** What a person reads of core's refusal: its family's own plain words, else the page's. */
const inWords = (error: unknown): RefusalError => {
  if (error instanceof RefusalError) {
    return error;
  }
  if (error instanceof NoTeammatesError) {
    return new RefusalError(error.message, { cause: error });
  }
  return codeOf(error)?.startsWith("teammate.") === true &&
    error instanceof Error
    ? new RefusalError(error.message, { cause: error })
    : new RefusalError(failureText(error), { cause: error });
};

const heldSays: Readonly<Record<HeldReason, string | undefined>> = {
  default_asks_first: undefined,
  auto_reply_cap: "It answered this person several times already.",
  contested_fact: "The Brain holds two answers to this.",
  evidence_changed: "What it rests on changed since it was written.",
  external_disclosure_policy: "You confirm what leaves the company.",
  unverified_thread: "It has never written to this address before.",
  workflow_external_write:
    "A workflow asked for it, and it leaves the company.",
};

const factCite = ({ id, statement, source, version }: CoreFact): Cite => ({
  id,
  kind: "brain",
  says: statement,
  where: "Brain",
  from: `${source}, version ${version}`,
  words: "",
});

const slotCite = ({ start, local }: CoreSlot): Cite => ({
  id: start,
  kind: "calendar",
  says: local,
  where: "Free on Calendar",
  from: "a calendar it was given, free or busy only",
  words: local,
});

const citesOf = (evidence: CoreEvidence): Cite[] => [
  ...evidence.citedFacts.map(factCite),
  ...evidence.calendarSlots.map(slotCite),
];

/** What a draft was written from, as the steps it took. */
const stepsOf = (id: string, at: string, evidence: CoreEvidence): Step[] => {
  const { citedFacts, calendarSlots, playbookSkillName, playbookVersion } =
    evidence;
  const step = (kind: Step["kind"], says: string): Step => ({
    id: `${id}-${kind}`,
    at,
    kind,
    says,
  });
  return [
    step(
      "brain",
      citedFacts.length === 0
        ? "No answer to this yet"
        : citedFacts.map(({ statement }) => statement).join(" · ")
    ),
    ...(calendarSlots.length === 0
      ? []
      : [
          step(
            "calendar",
            `Free ${calendarSlots.map(({ local }) => local).join(", ")}`
          ),
        ]),
    step("playbook", `${playbookSkillName}, version ${playbookVersion}`),
  ];
};

const mailOf = ({ sender, subject, body }: CoreMessage) => ({
  from: sender,
  address: sender,
  subject,
  text: body,
});

const proposalOf = (
  proposal: CoreProposal,
  trigger: CoreMessage | undefined
): Proposal => {
  const { recipient, draftBody, approvedBody, status, failureCode } = proposal;
  return {
    id: proposal.id,
    revision: proposal.revision,
    generation: proposal.generation,
    hash: proposal.proposalHash,
    status: status === "dismissed" ? "aside" : status,
    to: { name: recipient, address: recipient },
    subject: proposal.subject,
    mail: trigger === undefined ? undefined : mailOf(trigger),
    reply: {
      text: draftBody,
      sentences: [],
      cites: citesOf(proposal.evidence),
      fills: {},
    },
    approvedText:
      approvedBody === null || approvedBody === draftBody
        ? undefined
        : approvedBody,
    ...(proposal.decidedBy === null
      ? {}
      : { by: proposal.decidedBy === proposal.principal ? "itself" : "you" }),
    heldBecause:
      proposal.forcedAsksFirstReason === null
        ? undefined
        : heldSays[proposal.forcedAsksFirstReason],
    failure:
      failureCode === "reconciled.not_happened"
        ? "You checked, and it didn’t arrive."
        : "It couldn’t be delivered, so nothing arrived.",
    canUndo: proposal.canUndo,
    rehearsal: false,
  };
};

const playbookFrom = ({
  skillName,
  version,
  text,
  updatedAt,
}: CorePlaybook): Playbook => ({
  name: skillName,
  version,
  rules: text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line, index) => ({
      id: `line-${index}`,
      text: line,
      since: version,
    })),
  history: [{ number: version, at: updatedAt, by: "", changes: [] }],
});

const routineOf = ({
  id,
  contact,
  status,
  outcome,
  waitUntil,
}: CoreFollowUp): Routine => ({
  id,
  name: `Follow up with ${contact}`,
  when:
    outcome === null
      ? `Writes again on ${new Date(waitUntil).toLocaleDateString("en", { weekday: "long", month: "long", day: "numeric" })}, unless they answer`
      : "Done",
  on: outcome === null && status !== "cancelled",
});

const grantsOf = ({
  address,
  calendarConnectionIds,
}: CoreTeammate): Grant[] => [
  {
    id: "brain",
    kind: "brain",
    name: "Company Brain",
    reach: "Reads what everyone in the company may read",
  },
  {
    id: "mail",
    kind: "mail",
    name: address,
    reach: "Reads and answers mail sent to this address",
  },
  ...calendarConnectionIds.map((id, index): Grant => ({
    id,
    kind: "calendar",
    name:
      calendarConnectionIds.length === 1 ? "Calendar" : `Calendar ${index + 1}`,
    reach: "Sees free or busy, never what a meeting is about",
  })),
];

/** What was read of one teammate, beside its row in the list. */
interface DeskRead {
  proposals: readonly CoreProposal[];
  messages: readonly CoreMessage[];
  playbook: CorePlaybook;
  followUps: readonly CoreFollowUp[];
}

const threadOf = (
  { proposals, messages }: DeskRead,
  rehearsed: readonly Entry[]
): Entry[] => {
  const came = new Map(messages.map((message) => [message.messageId, message]));
  return [
    // What went out is in its proposal already.
    ...messages
      .filter(({ direction }) => direction === "inbound")
      .map((message): Entry => ({
        id: message.id,
        at: message.createdAt,
        kind: "mail",
        mail: mailOf(message),
        rehearsal: false,
      })),
    ...proposals.flatMap((proposal): Entry[] => {
      const { id, createdAt: at, evidence, triggerMessageId } = proposal;
      return [
        {
          id: `${id}-checks`,
          at,
          kind: "checks",
          done: true,
          steps: stepsOf(id, at, evidence),
        },
        {
          id,
          at,
          kind: "proposal",
          proposal: proposalOf(
            proposal,
            triggerMessageId === null ? undefined : came.get(triggerMessageId)
          ),
        },
      ];
    }),
    ...rehearsed,
  ].toSorted((a, b) => a.at.localeCompare(b.at));
};

const waitingOf = (all: readonly CoreWaiting[]): Waiting[] =>
  all.flatMap(({ id, principal, status, recipient, subject }) =>
    status === "sent_autonomously"
      ? []
      : [
          {
            teammate: principal,
            proposal: id,
            to: recipient,
            subject,
            status,
          },
        ]
  );

const moodOf = (
  { status, pendingCount }: CoreTeammate,
  desk: DeskRead | undefined
): Teammate["mood"] => {
  if (status === "paused") {
    return "paused";
  }
  if (
    desk?.proposals.some((proposal) =>
      ["approved", "sending"].includes(proposal.status)
    ) === true
  ) {
    return "working";
  }
  return pendingCount > 0 ? "needs_yes" : "watching";
};

const realLater = (run: () => void, ms: number): (() => void) => {
  const timer = setTimeout(run, ms);
  return () => {
    clearTimeout(timer);
  };
};

/** A decision with nothing beside what core takes, which refuses the rest. */
const only = ({ teammateId, proposalId, generation }: Decision) => ({
  teammateId,
  proposalId,
  generation,
});

export const createCoreTeammatesPort = ({
  ask,
  you,
  company,
  people,
  assignOthers,
  simulate,
  now = () => new Date(),
  later = realLater,
  visible = () => document.visibilityState === "visible",
}: LiveOptions): TeammatesPort => {
  const watchers = new Set<() => void>();
  const desks = new Map<string, DeskRead>();
  const failures = new Map<string, string>();
  /** Tests it was given here: core keeps none. */
  const rehearsed = new Map<string, readonly Entry[]>();
  /** The last read begun of each, so an older answer never replaces a newer one. */
  const begun = new Map<string, number>();
  let state: TeammatesState = { status: "loading" };
  let profiles: readonly CoreTeammate[] | undefined;
  let waiting: readonly Waiting[] = [];
  let opened: string | undefined;
  let stop: (() => void) | undefined;
  let made = 0;

  const chief = (): Teammate => ({
    id: chiefId,
    name: "Stephen",
    chief: true,
    look: { shape: "orb", hue: "leaf" },
    role: "Chief of Staff",
    owner: you.id,
    handle: "",
    address: "",
    mood: waiting.length > 0 ? "needs_yes" : "watching",
    line: "Keeps an eye on your Brain, your Home and your teammates",
    waiting: 0,
    trustMode: "asks_first",
    access: { canInspectThread: true, canAct: true, canManage: false },
    desk: { generation: 1, routines: [], grants: [], thread: [] },
  });

  const shown = (profile: CoreTeammate): Teammate => {
    const { id, canManage, trustEligibility, handle } = profile;
    const read = desks.get(id);
    return {
      id,
      name: profile.name,
      chief: false,
      look: lookFrom(handle),
      role: profile.role,
      owner: profile.sponsorId,
      handle,
      address: profile.address,
      mood: moodOf(profile, read),
      line: profile.status === "paused" ? "Paused" : "Watching its mailbox",
      waiting: canManage ? profile.pendingCount : 0,
      trustMode: profile.trustMode,
      access: { canInspectThread: canManage, canAct: canManage, canManage },
      desk:
        read === undefined || !canManage
          ? undefined
          : {
              generation: profile.generation,
              trust: {
                mode: profile.trustMode,
                policy: profile.externalDisclosurePolicy,
                cleanApprovals: trustEligibility.cleanApprovals,
                requiredApprovals: trustEligibility.requiredApprovals,
                eligible: trustEligibility.eligible,
                blocked: trustEligibility.blockedReason ?? undefined,
              },
              playbook: playbookFrom(read.playbook),
              routines: read.followUps.map(routineOf),
              grants: grantsOf(profile),
              thread: threadOf(read, rehearsed.get(id) ?? []),
            },
      deskFailed: failures.get(id),
    };
  };

  const pageOf = (all: readonly CoreTeammate[]): TeammatesPage => {
    const known = new Set([you.id, ...people.map(({ id }) => id)]);
    const sponsors = all.filter(({ sponsorId }) => !known.has(sponsorId));
    return {
      company,
      mailDomain: all[0]?.address.split("@")[1],
      you: you.id,
      people: [
        you,
        ...people.filter(({ id }) => id !== you.id),
        // Someone this person may not look up: that they have one is all there is to say.
        ...[...new Set(sponsors.map(({ sponsorId }) => sponsorId))].map(
          (id) => ({ id, name: "A colleague", role: "" })
        ),
      ],
      teammates: [chief(), ...all.map(shown)],
      waiting,
      listings: [],
      ideas: [],
      samples,
      starters: [],
      can: {
        look: false,
        say: false,
        redraft: false,
        simulate,
        routines: false,
        shadow: false,
        assignOthers,
      },
    };
  };
  const tell = (next: TeammatesState) => {
    state = next;
    for (const changed of watchers) {
      changed();
    }
  };
  const show = () => {
    if (profiles !== undefined) {
      tell({ status: "ready", page: pageOf(profiles) });
    }
  };

  /** Begins a read of `what`; the function it gives says whether it is still the last one. */
  const begin = (what: string): (() => boolean) => {
    const turn = (begun.get(what) ?? 0) + 1;
    begun.set(what, turn);
    return () => begun.get(what) === turn;
  };

  const readAll = async () => {
    const isLast = begin("");
    try {
      const [all, pending] = await Promise.all([
        ask(async (core) => await core.list()),
        ask(async (core) => await core.pendingForSponsor()),
      ]);
      if (isLast()) {
        profiles = all.filter(({ status }) => status !== "erased");
        waiting = waitingOf(pending);
        show();
      }
    } catch (error) {
      const refusal = inWords(error);
      // What was read before stays on the page.
      if (isLast() && profiles === undefined) {
        tell({ status: "failed", why: refusal.message });
      }
      throw refusal;
    }
  };

  const readDesk = async (id: string) => {
    if (profiles?.find((each) => each.id === id)?.canManage !== true) {
      return;
    }
    const isLast = begin(id);
    try {
      const [history, mailbox, playbook, followUps] = await Promise.all([
        ask(
          async (core) =>
            await core.history({ teammateId: id, limit: historyMax })
        ),
        ask(
          async (core) =>
            await core.mailbox({ teammateId: id, limit: threadsMax })
        ),
        ask(async (core) => await core.playbook(id)),
        ask(async (core) => await core.followUps(id)),
      ]);
      const messages = await Promise.all(
        mailbox.items.map(
          async ({ threadId }) =>
            await ask(async (core) => await core.threadMessages(id, threadId))
        )
      );
      if (isLast()) {
        desks.set(id, {
          proposals: history.items,
          messages: messages.flat(),
          playbook,
          followUps,
        });
        failures.delete(id);
        show();
      }
    } catch (error) {
      const refusal = inWords(error);
      if (isLast() && !desks.has(id)) {
        failures.set(id, refusal.message);
        show();
      }
      throw refusal;
    }
  };

  const isMoving = (): boolean =>
    opened !== undefined &&
    (desks
      .get(opened)
      ?.proposals.some(({ status }) =>
        ["approved", "sending"].includes(status)
      ) ??
      false);

  const readAgain = async (next: () => void) => {
    if (visible()) {
      // A read that fails leaves what stands, and the next one tries again.
      await Promise.allSettled([
        readAll(),
        ...(opened === undefined ? [] : [readDesk(opened)]),
      ]);
    }
    next();
  };
  /** Reads again what is on the page, for as long as someone looks at it. */
  const follow = () => {
    stop?.();
    stop = undefined;
    if (watchers.size === 0) {
      return;
    }
    stop = later(
      () => {
        void readAgain(follow);
      },
      isMoving() ? soon : calm
    );
  };

  /**
   * Asks something of core, then reads what came of it. What was asked is
   * done once core says so: a read that fails after it is no refusal.
   */
  const act = async <T>(
    id: string,
    work: (core: CoreTeammates) => Promise<T>
  ): Promise<T> => {
    let came: T;
    try {
      came = await ask(work);
    } catch (error) {
      // It moved on: show the person what it is now, beside why.
      void Promise.allSettled([readAll(), readDesk(id)]);
      throw inWords(error);
    }
    await Promise.allSettled([readAll(), readDesk(id)]);
    follow();
    return came;
  };

  const rawProposal = (id: string, proposal: string): CoreProposal => {
    const found = desks.get(id)?.proposals.find((each) => each.id === proposal);
    if (found === undefined) {
      throw new RefusalError("This draft isn’t here any more.");
    }
    return found;
  };

  return {
    mode: "live",
    state: () => state,
    subscribe: (changed) => {
      watchers.add(changed);
      if (watchers.size === 1) {
        follow();
      }
      return () => {
        watchers.delete(changed);
        if (watchers.size === 0) {
          follow();
        }
      };
    },
    list: async () => {
      if (profiles === undefined) {
        tell({ status: "loading" });
      }
      await readAll();
    },
    get: async (id) => {
      opened = id;
      if (failures.delete(id)) {
        show();
      }
      await readDesk(id);
      follow();
    },
    create: async ({ name, role, handle, instructions, owner }) => {
      const { id } = await act(
        "",
        async (core) =>
          await core.create({
            name,
            role,
            handle,
            ...(owner === you.id ? {} : { sponsorId: owner }),
            ...(instructions.trim() === ""
              ? {}
              : { playbookInstructions: instructions }),
          })
      );
      return id;
    },
    pause: async (id) => {
      await act(id, async (core) => await core.pause(id));
    },
    resume: async (id) => {
      await act(id, async (core) => await core.resume(id));
    },
    promoteTrust: async (id) => {
      await act(id, async (core) => await core.promoteTrust(id));
    },
    demoteTrust: async (id) => {
      await act(id, async (core) => await core.demoteTrust(id));
    },
    setDisclosurePolicy: async ({ teammateId, policy }) => {
      await act(
        teammateId,
        async (core) =>
          await core.update({ teammateId, externalDisclosurePolicy: policy })
      );
    },
    updatePlaybook: async ({ teammateId, proposalId, to }) => {
      await act(teammateId, async (core) => {
        // Core takes no version with the words, so one that moved on is
        // caught here, as near to the write as the page can.
        const { version } = await core.playbook(teammateId);
        if (version !== to.version) {
          throw new RefusalError(
            "Its playbook changed in the meantime. Read it again first."
          );
        }
        await core.updatePlaybook({
          teammateId,
          ...(proposalId === undefined ? {} : { proposalId }),
          ...("text" in to
            ? { instruction: to.text, replaceBody: true }
            : {
                instruction: to.changes
                  .map(({ after }) => ruleLine(after))
                  .join("\n"),
              }),
        });
      });
    },
    approveProposal: async ({ revision, hash, text, lesson, ...decision }) => {
      const { teammateId, proposalId } = decision;
      const { draftBody } = rawProposal(teammateId, proposalId);
      await act(
        teammateId,
        async (core) =>
          await core.approveProposal({
            ...only(decision),
            revision,
            proposalHash: hash,
            ...(text === draftBody ? {} : { editedBody: text }),
            ...(lesson === undefined
              ? {}
              : {
                  updatePlaybook: lesson.changes
                    .map(({ after }) => ruleLine(after))
                    .join("\n"),
                }),
          })
      );
    },
    dismissProposal: async (decision) => {
      await act(
        decision.teammateId,
        async (core) => await core.dismissProposal(only(decision))
      );
    },
    undoProposal: async (decision) => {
      await act(
        decision.teammateId,
        async (core) => await core.undoProposal(only(decision))
      );
    },
    retryProposal: async (decision) => {
      await act(
        decision.teammateId,
        async (core) => await core.retryProposal(only(decision))
      );
    },
    reconcileUnknownOutcome: async ({ outcome, ...decision }) => {
      await act(
        decision.teammateId,
        async (core) =>
          await core.reconcileUnknownOutcome({ ...only(decision), outcome })
      );
    },
    rehearseShadow: async ({ teammateId, mail }) => {
      const came = now().toISOString();
      const answer = await act(
        teammateId,
        async (core) =>
          await core.rehearseShadow({
            teammateId,
            contact: mail.address,
            subject: mail.subject,
            message: mail.text,
          })
      );
      made += 1;
      const id = `test-${made}`;
      const at = now().toISOString();
      rehearsed.set(teammateId, [
        ...(rehearsed.get(teammateId) ?? []),
        { id, at: came, kind: "mail", mail, rehearsal: true },
        {
          id: `${id}-checks`,
          at,
          kind: "checks",
          done: true,
          steps: stepsOf(id, at, answer.evidence),
        },
        {
          id: `${id}-draft`,
          at,
          kind: "proposal",
          proposal: {
            id: `${id}-draft`,
            revision: 1,
            generation: answer.generation,
            hash: id,
            status: "pending",
            to: { name: mail.from || mail.address, address: mail.address },
            subject: answer.subject,
            mail,
            reply: {
              text: answer.draftBody,
              sentences: [],
              cites: citesOf(answer.evidence),
              fills: {},
            },
            canUndo: false,
            rehearsal: true,
          },
        },
      ]);
      show();
    },
    simulateInbound: async ({ teammateId, mail }) => {
      await act(
        teammateId,
        async (core) =>
          await core.simulateInbound({
            teammateId,
            kind: "custom",
            from: mail.address,
            subject: mail.subject,
            body: mail.text,
          })
      );
    },
    startFollowUp: async ({ teammateId, proposalId }) => {
      const { threadId, recipient, subject } = rawProposal(
        teammateId,
        proposalId
      );
      await act(
        teammateId,
        async (core) =>
          await core.startFollowUp({
            teammateId,
            threadId,
            contact: recipient,
            subject,
          })
      );
    },
    listPendingForHome: async () => {
      try {
        return waitingOf(
          await ask(async (core) => await core.pendingForSponsor())
        );
      } catch (error) {
        throw inWords(error);
      }
    },
    // With no answer of its own, what a person tells it is a line of its playbook.
    say: async ({ teammateId, text }) => {
      await act(
        teammateId,
        async (core) =>
          await core.updatePlaybook({ teammateId, instruction: text })
      );
    },
    redraftProposal: async () => {
      await Promise.resolve();
      refuseForNow();
    },
    setRoutine: async () => {
      await Promise.resolve();
      refuseForNow();
    },
    shadow: async () => await Promise.resolve(null),
    addListing: async () => {
      await Promise.resolve();
      return refuseForNow();
    },
  };
};
