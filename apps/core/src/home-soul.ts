import type { HomeWriter } from "@grasp-os/shared/home-preferences";
import { teammateActorSchema } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import { cleanTeammateText, teammateErrors } from "@grasp-os/shared/teammates";
import type { Key } from "@grasp-os/shared/teammates";

import type { Evidence } from "./company-evidence.ts";
import type { KeptPrepared, Looked } from "./home-brief-cache.ts";
import { homeSpendLimits, soulsShareOf } from "./home-spend.ts";
import { teammateObject, workspace } from "./platform/durable-objects.ts";
import { personalWorkspaceId } from "./platform/personal-workspace.ts";
import { requireTeammate, refuse } from "./teammate-access.ts";
import { targetOf } from "./teammate-input.ts";
import type { Found } from "./teammate-lookup.ts";

// A reply on a person's Home, written by one of their own Souls: by the
// writer of all its replies (teammate-writing.ts), so a customer gets the
// same answer whether the person carried the mail to it or it came by
// itself. What can go wrong, and what holds it:
//
// - Its owner alone reads what it wrote and what it was asked: the card is
//   theirs, and nothing of it goes to the Soul's object, where a backup reads.
// - It isn't sure: a fact nobody gave, sources that disagree, an app that
//   didn't answer. The card warns of it as the Soul's page does (`HomeWriter`).
//   Home doesn't write instead: it doesn't know what the playbook wants
//   asked first, and would give it away.
// - It gives no reply at all, fails or is too slow: Home writes, as it
//   always did.
// - What an app says is asked for the one address the mail is with, and
//   again before the reply goes out (home-knowledge.ts).
// - What it was told to keep about that address counts here too, and takes
//   the reply along once it is forgotten or erased (home-knowledge.ts).
// - A flood of mail: what these replies may cost on a day is bounded, apart
//   from Home's own calls, which cost a fraction of it and would stop for
//   them. Past it the mail waits for its person to ask for a reply: one
//   Home wrote would stand there without the playbook, and nobody would ask.

/** What one reply is taken to cost before it is known, in millionths of a US dollar: more than nearly any does. */
const reserved = 50_000;

/** The longest a Soul may take: with Home's own call after it, inside a claim (`homeCardClaimMs`). */
const writingMs = 80_000;

/** What a Soul wrote: what to look at first, what it still needs from the person, what the company knows that it was given, what of that and of what it keeps itself it used, and what the reply goes with. */
export interface SoulReply extends Pick<HomeWriter, "notes" | "reasons"> {
  body: string;
  missing: string | null;
  evidence: Evidence[];
  cited: Pick<Evidence, "text" | "title">[];
  restsOn: Pick<KeptPrepared, "looked" | "noted">;
}

/** What is kept of `found`, which `actor` had an app say of `address`. */
const lookedUp = async (
  actor: Looked["actor"],
  address: string,
  { workflow, version, records }: Found
): Promise<Looked> => {
  const { saidIn } = await import("./teammate-lookup.ts");
  const lookup = { workflow, version };
  return { actor, address, lookup, said: await saidIn({ ...lookup, records }) };
};

/**
 * The reply of `person`'s own Soul `key` to `mail`, or null where it isn't
 * one for it to write, or for Home to show. `waits` where nobody asked for
 * it (`ahead`) and it would pass what these replies may cost on `day`.
 */
export const soulReplyTo = async (
  env: Env,
  person: Identity,
  key: Pick<Key, "teammateId" | "generation">,
  mail: { to: string; subject: string; task: string; provenance: string[] },
  { day, ahead }: { day: string; ahead: boolean }
): Promise<SoulReply | "waits" | null> => {
  const { to, subject, task, provenance } = mail;
  const { userId } = person;
  const allowed = async () => {
    const { audience, hash } = await targetOf(env, to, "review");
    if (audience !== "outside") {
      return refuse("changed");
    }
    const row = await requireTeammate(env, userId, key, "owner", "working", {
      parties: { author: null, participant: null, contact_hash: hash },
      acting: true,
    });
    const { teammateId } = key;
    const teammate = teammateObject(env, teammateId);
    const [playbook, noted] = await Promise.all([
      teammate.instructions(userId, key),
      teammate.facts(userId, { teammateId, about: to }),
    ]);
    return row.outside_mail === "review"
      ? { row, playbook, noted }
      : refuse("outside_off");
  };
  const may = await allowed().catch((error: unknown) => {
    if (teammateErrors.codeOf(error) === undefined) {
      throw error;
    }
    log.warn("home.soul_left_out", errorFields(error));
    return null;
  });
  if (may === null) {
    return null;
  }
  const { row, playbook, noted } = may;
  /** Refuses it once the Soul may no longer write it, or not with what it was told. */
  const standing = async () => {
    const now = await allowed();
    if (
      now.playbook !== playbook ||
      now.row.role !== row.role ||
      // Forgotten while it is written.
      noted.some(({ id }) => !now.noted.some((fact) => fact.id === id))
    ) {
      refuse("conflict");
    }
  };
  const own = workspace(env, personalWorkspaceId(userId));
  const share = soulsShareOf(day);
  const limit = ahead ? homeSpendLimits.souls : null;
  if (!(await own.reserveHomeSpend(userId, share, reserved, limit))) {
    return "waits";
  }
  const trigger = teammateActorSchema.parse({
    type: "teammate",
    ownerId: userId,
    teammateId: key.teammateId,
    generation: key.generation,
  });
  const signal = AbortSignal.timeout(writingMs);
  // Whether its model may have been asked: what stops it before that costs nothing.
  let asked = false;
  const { writeDraft } = await import("./teammate-writing.ts");
  const written = await writeDraft(env, {
    reader: userId,
    trigger,
    provenance: [key.teammateId, ...provenance],
    setup: { ...row, outsideMail: row.outside_mail, playbook },
    to,
    // Without the characters nobody sees, as in its drafts: they could hold an order its owner can't read.
    subject: cleanTeammateText(subject),
    task: cleanTeammateText(task),
    audience: "outside",
    files: [],
    noted,
    bookVersion: 0,
    suggestTimes: false,
    sample: false,
    reviewers: [userId],
    lookUp: async (lookup) => {
      const { lookUp } = await import("./teammate-lookup.ts");
      return await lookUp(env, {
        actor: trigger,
        reviewers: [userId],
        address: to,
        lookup,
        signal,
      });
    },
    check: async () => {
      await standing();
      asked = true;
    },
    signal,
  })
    // May they still have it, now that it is written?
    .then(async (made) => {
      await standing();
      return made;
    })
    .catch(async (error: unknown) => {
      log.warn("home.soul_failed", errorFields(error));
      if (!asked) {
        await own.settleHomeSpend(userId, share, reserved, 0);
      }
      return null;
    });
  // Once asked, what it cost isn't known: it keeps its reservation (home-spend.ts).
  if (written === null) {
    return null;
  }
  const { proof, reasons, evidence, cost } = written;
  await own.settleHomeSpend(
    userId,
    share,
    reserved,
    Math.ceil(cost * 1_000_000)
  );
  const { body, missing, notes = [], found } = proof;
  if (body === "") {
    return null;
  }
  return {
    body,
    missing,
    notes,
    reasons: reasons.filter(
      (reason) => reason === "conflict" || reason === "lookup"
    ),
    evidence,
    // As the writer was given them (`sourcesOf`).
    cited: [...evidence, ...noted].filter((_, at) =>
      proof.cited.includes(at + 1)
    ),
    restsOn: {
      looked: found && (await lookedUp(trigger, to, found)),
      noted: proof.noted && {
        teammateId: key.teammateId,
        address: to,
        ids: proof.noted,
      },
    },
  };
};
