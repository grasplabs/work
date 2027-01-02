import type { Card, Reason } from "@grasp-os/shared/teammates";

import { copyOf, personIn } from "./access.ts";
import type { People, Row } from "./access.ts";
import {
  deliveryOf,
  editOf,
  isLocked,
  mailOf,
  signatureOf,
  signerOf,
} from "./delivery.ts";
import {
  askedIn,
  canRedraft,
  editorGone,
  isClosed,
  iso,
  noSources,
  proofOf,
  stored,
  unwritten,
} from "./draft.ts";
import type { Draft, Gone, Sources } from "./draft.ts";
import type { Proof, Reference, previews } from "./writing.ts";

/** What a card says of a draft that its own row doesn't hold. */
export interface Around {
  previews: typeof previews;
  proof: Proof | null;
  /** What it was written from still holds. */
  fresh: boolean;
  /** How the teammate works is still what it was written by. */
  sameWays: boolean;
  /** What the teammate waits for before it writes on (`Hold`). */
  waitsFor: string | null;
  people: People;
  workflow?: Card["workflow"];
  /** Whom it goes to is outside the company. */
  outside: boolean;
  /** Who it is shown to. */
  user: string;
}
/**
 * `draft` without what was written, for whoever may not read what it was
 * written from. It stays stored, for whoever may.
 */
export const withheld = (draft: Draft, ...why: Reason[]): Draft => ({
  ...draft,
  body: null,
  proof: null,
  reasons: JSON.stringify([
    ...why,
    ...stored<Reason[]>(draft.reasons, "array"),
  ]),
});
/**
 * What reviewers asked to have changed in `draft`, for its card as `user` has
 * it: no word of whoever is `gone`. One of a text that is gone may quote what
 * that rested on, and nobody can say any more who may read that: only whoever
 * wrote it still sees it.
 */
const remarksOf = (
  draft: Draft,
  { people, user }: Pick<Around, "people" | "user">,
  gone: Gone
): Pick<Card, "remarks"> => {
  const remarks = (proofOf(draft)?.asked ?? []).flatMap(
    ({ by, text, textGone }) =>
      text === "" || gone.has(by) || (textGone && by !== user)
        ? []
        : [{ by: personIn(people, by), text }]
  );
  return remarks.length === 0 ? {} : { remarks };
};
/** `draft` without its edit where that goes with an erased editor, and its signature where whoever it is of is `gone`, as the clean-up leaves it. */
export const unedited = (draft: Draft, gone: Gone): Draft => {
  const mail = mailOf(draft);
  if (mail === null) {
    return draft;
  }
  const { edit, signature, ...rest } = mail;
  return {
    ...draft,
    mail: JSON.stringify({
      ...rest,
      ...(editorGone(draft, gone) ? {} : { edit }),
      ...(gone.has(signerOf(draft)) ? {} : { signature }),
    }),
  };
};
const actionsOn = (
  row: Row,
  draft: Draft,
  usable: boolean,
  copied: Card["copied"],
  user: string
) => {
  const actions: Card["actions"] = [];
  if (isLocked(draft)) {
    const state = mailOf(draft)?.state;
    if (state === "queued") {
      actions.push("undoSend");
    }
    if (state === "unknown" && row.owner_id === user) {
      actions.push("resolveSend");
    }
    return actions;
  }
  if (draft.state === "writing") {
    actions.push("dismissDraft");
  }
  if (draft.state === "review") {
    actions.push("dismissDraft");
    if (copied) {
      actions.push("finishDraft");
    }
    if (canRedraft(row, draft)) {
      actions.push("redraft");
      if (usable) {
        actions.push("copyDraft");
        if (draft.failure === null) {
          actions.push("approveSend");
        }
      }
    }
  }
  if (isClosed(draft)) {
    actions.push("undoDraft");
  }
  return actions;
};
const writtenIn = (proof: Proof | null) => {
  const {
    block,
    matches,
    questions,
    uncounted,
    unmatched,
    priceFiles,
    unreadableFiles,
    missing,
    noReplyReason,
    notes = [],
    slots,
    timesUntil,
    mailbox,
  } = { mailbox: undefined, ...(proof ?? unwritten) };
  return {
    block,
    lines: matches,
    questions,
    uncounted,
    unmatched,
    priceFiles,
    unreadableFiles,
    missing,
    noReplyReason,
    notes,
    slots,
    timesUntil,
    mailsRead: (mailbox?.at ?? []).map((at) => new Date(at).toISOString()),
  };
};
export const cardOf = (
  row: Row,
  draft: Draft,
  {
    previews,
    people,
    gone,
    user,
    workflow,
    outside,
    ...around
  }: Around & { gone: Gone },
  files: Reference[],
  from: Sources = noSources
): Card => {
  const proof = draft.proof === null ? null : around.proof;
  const copied = copyOf(draft, people);
  const usable =
    around.fresh && draft.body !== null && proof?.noReplyReason === null;
  const reasons = stored<Reason[]>(draft.reasons, "array");
  if (proof && !around.fresh && !isClosed(draft)) {
    reasons.unshift(around.sameWays ? "changed" : "playbook");
  }
  return {
    teammateId: row.id,
    generation: row.generation,
    draftId: draft.id,
    revision: draft.revision,
    threadId: draft.thread_id,
    state: draft.state,
    to: draft.contact,
    outside,
    subject: draft.subject,
    task: askedIn(draft),
    body: draft.body,
    ...editOf(draft),
    ...deliveryOf(draft, people),
    ...signatureOf(draft),
    ...writtenIn(proof),
    reasons,
    failure: draft.failure,
    // One whose turn came waits for nothing.
    failureCode:
      draft.state === "writing" && draft.lease_until === null
        ? around.waitsFor
        : draft.failure_code,
    requester: personIn(people, draft.author),
    ...(workflow === undefined ? {} : { workflow }),
    requestedAt: iso(draft.created_at),
    ...remarksOf(draft, { people, user }, gone),
    copied,
    settled:
      draft.settled_at === null
        ? null
        : {
            by: personIn(people, draft.decided_by),
            at: iso(draft.settled_at),
          },
    sources: previews(
      { ...from, files },
      proof ?? { cited: [] },
      proof?.pins.length
    ),
    actions: actionsOn(row, draft, usable, copied, user),
    updatedAt: iso(draft.updated_at),
  };
};
