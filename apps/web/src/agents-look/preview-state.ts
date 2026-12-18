import type { Seed } from "./company-teammates.ts";
import { company, mailDomain, you } from "./company.ts";
import type {
  Entry,
  Mood,
  Proposal,
  Teammate,
  Trust,
  Waiting,
} from "./teammates.ts";

// A teammate as the preview keeps it, and what follows from that: how it
// looks, what it has earned, what waits, and what a change of its settings
// makes void. The rules are core's (`AgentOffice`). Pure.

/** What is kept: never what can be worked out from the rest. */
export interface Kept extends Omit<Seed, "starts"> {
  paused: boolean;
  /** At work in the thread, or at its own as the page opened. */
  busy: boolean;
  glad: boolean;
  generation: number;
  /** How often it was stopped: work begun before the last time goes no further. */
  stopped: number;
}

/** Drafts a person approves unchanged before it may send by itself: core's rule. */
const requiredApprovals = 3;

const proposalsIn = (thread: readonly Entry[]): Proposal[] =>
  thread.flatMap((entry) =>
    entry.kind === "proposal" ? [entry.proposal] : []
  );

/** `thread` with one of its proposals changed. */
export const withProposal = (
  thread: readonly Entry[],
  id: string,
  next: (proposal: Proposal) => Proposal
): Entry[] =>
  thread.map((entry) =>
    entry.kind === "proposal" && entry.proposal.id === id
      ? { ...entry, proposal: next(entry.proposal) }
      : entry
  );

export const isOutside = (address: string): boolean =>
  !address.endsWith(`@${mailDomain}`);

/** What it has earned, from the drafts of this generation alone. */
const trustOf = (kept: Kept): Trust => {
  const { mode, policy, paused, generation, thread, approved } = kept;
  const decided = proposalsIn(thread).filter(
    (proposal) => !proposal.rehearsal && proposal.generation === generation
  );
  const lastNo = decided.findLastIndex(({ status }) => status === "aside");
  const clean = decided
    .slice(lastNo + 1)
    .filter(
      ({ status, by, approvedText }) =>
        by === "you" &&
        approvedText === undefined &&
        ["approved", "sending", "sent"].includes(status)
    ).length;
  const cleanApprovals = clean + (lastNo === -1 ? approved : 0);
  const left = requiredApprovals - cleanApprovals;
  const blocked = () => {
    if (paused) {
      return "Wake it up first.";
    }
    if (lastNo !== -1) {
      return "You set a draft aside, so it keeps asking first for now.";
    }
    return left > 0
      ? `Approve ${left} more ${left === 1 ? "draft" : "drafts"} unchanged, and it can.`
      : undefined;
  };
  const stands = mode === "asks_first" ? blocked() : undefined;
  return {
    mode,
    policy,
    cleanApprovals,
    requiredApprovals,
    eligible: mode === "asks_first" && stands === undefined,
    blocked: stands,
  };
};

/** Why a draft asks although its writer may send by itself; undefined when it goes out. */
export const heldBecause = (
  { thread, policy }: Kept,
  address: string,
  { answered, met }: { answered: boolean; met: boolean }
): string | undefined => {
  if (!answered) {
    return "The Brain has no answer to this yet.";
  }
  if (!isOutside(address)) {
    return undefined;
  }
  if (policy === "confirm_each") {
    return `You confirm every email that leaves ${company}.`;
  }
  if (policy === "never_external") {
    return `It never sends outside ${company} by itself.`;
  }
  const known =
    met ||
    proposalsIn(thread).some(
      ({ status, to, rehearsal }) =>
        status === "sent" && to.address === address && !rehearsal
    );
  return known ? undefined : "It has never written to this address before.";
};

const needsPerson = (
  { generation }: Kept,
  proposal: Proposal
): Waiting["status"] | undefined => {
  if (proposal.rehearsal) {
    return undefined;
  }
  if (proposal.status === "unknown_outcome") {
    return proposal.status;
  }
  return proposal.generation === generation &&
    (proposal.status === "pending" || proposal.status === "failed")
    ? proposal.status
    : undefined;
};

/** What waits for its owner. */
export const waitingIn = (kept: Kept): Waiting[] =>
  proposalsIn(kept.thread).flatMap((proposal) => {
    const status = needsPerson(kept, proposal);
    return status === undefined
      ? []
      : [
          {
            teammate: kept.id,
            proposal: proposal.id,
            to: proposal.to.name,
            subject: proposal.subject,
            status,
          },
        ];
  });

const moodOf = ({ paused, glad, busy }: Kept, waiting: number): Mood => {
  if (paused) {
    return "paused";
  }
  if (glad) {
    return "happy";
  }
  if (busy) {
    return "working";
  }
  return waiting > 0 ? "needs_yes" : "watching";
};

/** A teammate as the person looking is given it: its desk only where it lets them in. */
export const shown = (kept: Kept): Teammate => {
  const { id, name, look, role, owner, handle, mode, line, paused } = kept;
  const own = owner === you;
  const canInspectThread = own || (kept.readers?.includes(you) ?? false);
  const waiting = own ? waitingIn(kept).length : 0;
  const chief = kept.chief ?? false;
  return {
    id,
    name,
    chief,
    look,
    role,
    owner,
    handle,
    address: `${handle}@${mailDomain}`,
    mood: moodOf(kept, waiting),
    line: paused ? "Paused" : line,
    waiting,
    trustMode: mode,
    access: { canInspectThread, canAct: own, canManage: own },
    desk: canInspectThread
      ? {
          generation: kept.generation,
          trust: chief ? undefined : trustOf(kept),
          playbook: kept.playbook,
          routines: kept.routines,
          grants: kept.grants,
          thread: kept.thread,
        }
      : undefined,
  };
};

/**
 * What a change of its settings does: a new generation, in which nothing is
 * earned yet and what waited or was about to go out is void.
 */
export const fenced = (kept: Kept, next: Partial<Kept>): Kept => ({
  ...kept,
  generation: kept.generation + 1,
  approved: 0,
  thread: kept.thread.map((entry): Entry =>
    entry.kind === "proposal" &&
    !entry.proposal.rehearsal &&
    (entry.proposal.status === "pending" ||
      entry.proposal.status === "approved")
      ? {
          ...entry,
          proposal: {
            ...entry.proposal,
            status: "invalidated",
            canUndo: false,
          },
        }
      : entry
  ),
  ...next,
});

/** It asks first again, and confirms what leaves the company. */
export const asksAgain = ({ policy }: Kept): Pick<Kept, "mode" | "policy"> => ({
  mode: "asks_first",
  policy: policy === "known_thread_allowed" ? "confirm_each" : policy,
});

/** `thread` with whatever it was looking at closed, as it stopped there. */
export const closed = (thread: readonly Entry[]): Entry[] =>
  thread.map((entry) =>
    entry.kind === "checks" && !entry.done ? { ...entry, done: true } : entry
  );
