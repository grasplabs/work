import { actorOf } from "@grasp-os/shared/audit";
import {
  attachmentEntrySchema,
  attachmentLimits,
} from "@grasp-os/shared/connector-attachments";
import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import { authErrors, isExpectedError } from "@grasp-os/shared/errors";
import {
  homePreferencesErrors,
  homePreferencesLimits,
  homePreferencesSchema,
  homePreferencesVersionSchema,
  followUpSchema,
  muteSimilarSchema,
  removeMuteRuleSchema,
  homeSignatureSchema,
  noHomePreferences,
  originalEmailSchema,
  prepareCardsSchema,
  rewriteDraftSchema,
  sendReplySchema,
  uploadAttachmentSchema,
  removeAttachmentSchema,
} from "@grasp-os/shared/home-preferences";
import type {
  ChoosableConnection,
  HomeApi,
  HomeBriefEntry,
  HomeMutedSimilar,
  HomePreferencesView,
  OriginalEmail,
  PreparedCards,
} from "@grasp-os/shared/home-preferences";
import type { ConnectionId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  runFileAttachmentName,
  runFileTextTypes,
} from "@grasp-os/shared/run-files";
import { waitingErrors } from "@grasp-os/shared/waiting";
import { drizzle } from "drizzle-orm/d1";
import type { z } from "zod";

import { activeMember as activeMemberCondition } from "./auth/auth.ts";
import { syncPersonalHomeDelta } from "./brain/sync.ts";
import { homeItemState } from "./db/core/schema.ts";
import { insertWhere } from "./db/insert-where.ts";
import { workspace } from "./durable-objects.ts";
import { standing } from "./home-brief.ts";
import {
  homeChoicesOf,
  homeConnectionsOf,
  suiteProductOf,
  usableBy,
} from "./home-choices.ts";
import { prepareCards } from "./home-drafts.ts";
import { originalEmailOf, signatureOf } from "./home-mail-read.ts";
import { refreshHomeBrief, unlessErased } from "./home-refresh.ts";
import { rewriteDraft } from "./home-rewrite.ts";
import { clearReplyFiles, runFollowUp, sendReply } from "./home-send.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";
import { outOfSubrequests } from "./subrequests.ts";
import { runFileTypeShown } from "./workflows/office-files.ts";
import { isRunFileText } from "./workflows/run-files.ts";

// A person's own Home (@grasp-os/shared/home-preferences): what they chose
// it shows and reads, kept in their own Workspace object, never in core's
// database, as nothing of it is read across people. Always the session's
// person's, by the user ID their session check returned: no call names
// whose.
//
// Home is the person's own: it shows and reads only what they connected
// themself, never a shared connection, whose items are the company's
// Brain's, not theirs. Which connections they may choose: an active
// connection of an entry no admin hid (`offeredConnections`) that is
// their own (`ownedBy`, the one rule of whose a connection is, which the
// chat's agent reads by too). Checked when they save and again whenever
// the choices are read; if what it reads can't be read, neither are the
// choices. Until they first save, every one of those is on
// (`homeChoicesOf`); after it, only what they kept, so a connection added
// later stays off until they switch it on. One they kept that is no
// longer theirs to choose stays stored and is left out wherever the
// choices are read: the dialog neither shows it nor sends it back, so
// their next save drops it.

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * Strips all quotation marks (`\p{Pi}`, `\p{Pf}`, ASCII/low/fullwidth/CJK/
 * ornament quotes), angle brackets, backslashes, and control/format characters.
 */
const cleanRuleText = (raw: string): string =>
  raw
    .replaceAll(
      /[\p{Cc}\p{Cf}\p{Pi}\p{Pf}\u2028\u2029"'`\u201A\u201E\u275B-\u2760\u300C-\u300F\u301D-\u301F\uFF02\uFF07\uFF40<>\\]/gu,
      " "
    )
    .replaceAll(/\s+/gu, " ")
    .trim();

/** Slices `text` to at most `maxChars` UTF-16 code units without breaking a grapheme. */
const boundedText = (text: string, maxChars: number): string => {
  let out = "";
  for (const { segment } of graphemes.segment(text)) {
    if (out.length + segment.length > maxChars) {
      break;
    }
    out += segment;
  }
  return out.trimEnd();
};

/**
 * Builds a visible "Don't show me" rule on core from a verified brief entry.
 * Quote marks and control characters are stripped from both title and source
 * name so sender-influenced text cannot break out of the rule phrasing.
 */
const briefMuteRuleOf = (
  entry: HomeBriefEntry,
  sourceName: string | undefined
): string => {
  const tool =
    sourceName === undefined ? "" : boundedText(cleanRuleText(sourceName), 40);
  const suffix = tool.length > 0 ? ` from ${tool}` : "";
  const prefix = "Things like ";
  const room = Math.max(
    0,
    homePreferencesLimits.maxRuleLength - prefix.length - suffix.length - 2
  );
  const title = boundedText(cleanRuleText(entry.text), room);
  if (title.length === 0) {
    return tool.length > 0 ? `Similar items from ${tool}` : "Similar items";
  }
  return `${prefix}“${title}”${suffix}`;
};

/** The connections Home showed as on, of `usable`, before a first save. */
const shownUnsaved = (usable: ReadonlyMap<ConnectionId, unknown>) =>
  homeChoicesOf({ preferences: noHomePreferences, version: 0 }, usable)
    .enabledConnectionIds;

export class HomeRpc extends CoreRpcTarget implements HomeApi {
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  /** `person`'s own Workspace object. */
  #own(person: Identity) {
    return workspace(this.#env, personalWorkspaceId(person.userId));
  }

  async preferences(): Promise<HomePreferencesView> {
    return await withPerson(this.#check, async (person) => {
      // A connection they may no longer choose is left out here, never
      // deleted from what they chose: one signed in to again, or no longer
      // hidden, is theirs to read once more.
      const { choices, version } = await homeConnectionsOf(this.#env, person);
      return { preferences: choices, version };
    });
  }

  async choosable(): Promise<ChoosableConnection[]> {
    return await withPerson(this.#check, async (person) => {
      const usable = await usableBy(this.#env, person);
      return [...usable.values()].map(({ id, name, account }) => ({
        id,
        name,
        account,
      }));
    });
  }

  async setPreferences(
    preferences: z.input<typeof homePreferencesSchema>,
    version: number
  ): Promise<HomePreferencesView> {
    return await withPerson(this.#check, async (person) => {
      const parsed = homePreferencesSchema.safeParse(preferences);
      const replaces = homePreferencesVersionSchema.safeParse(version);
      if (!parsed.success || !replaces.success) {
        throw homePreferencesErrors.create("home.invalid_preferences");
      }
      const chosen = parsed.data.enabledConnectionIds;
      // A first save needs them all: what Home showed them as on, which
      // the audit weighs it against.
      const usable =
        chosen.length > 0 || replaces.data === 0
          ? await usableBy(this.#env, person)
          : new Map<ConnectionId, ChoosableConnection>();
      if (!chosen.every((id) => usable.has(id))) {
        throw homePreferencesErrors.create("home.connection_not_accessible");
      }
      // Read again here, last before the write, not only as the session
      // was read: someone removed or erased since writes nothing.
      if (!(await standing(this.#env, person.userId))) {
        throw authErrors.create("auth.unauthenticated");
      }
      const own = this.#own(person);
      const saved = await own.saveHomePreferences(
        person.userId,
        parsed.data,
        replaces.data,
        actorOf(person),
        shownUnsaved(usable)
      );
      if (saved.version === 1) {
        await this.#checkFirstSave(person);
      }
      return saved;
    });
  }

  async brief(): Promise<{ making: boolean }> {
    return await withPerson(this.#check, async (person) => ({
      making: await this.#own(person).makingHomeBrief(person.userId),
    }));
  }

  async makeBrief(): Promise<void> {
    await withPerson(this.#check, async (person) => {
      // Read again here, not only as the session was: someone removed or
      // erased since makes nothing.
      if (!(await standing(this.#env, person.userId))) {
        throw authErrors.create("auth.unauthenticated");
      }
      const home = await homeConnectionsOf(this.#env, person);
      // A delta can erase a source and fence any outstanding refresh.
      // Claim and read the cache only once those erasures have settled.
      const unread = await syncPersonalHomeDelta(
        this.#env,
        person.userId,
        home.choices.enabledConnectionIds
      );
      const claim = crypto.randomUUID();
      if (!(await this.#own(person).claimHomeBrief(person.userId, claim))) {
        throw homePreferencesErrors.create("home.brief_running");
      }
      let ended;
      try {
        ended = await refreshHomeBrief(this.#env, person, claim, {
          now: new Date(),
          home,
          unread,
        });
      } catch (error) {
        // The socket ran out of subrequests: the platform's own error, for
        // rpc.ts to close the socket on, as nothing more runs on it.
        if (isExpectedError(error) || outOfSubrequests(error)) {
          throw error;
        }
        log.error("home.brief_failed", errorFields(error));
        throw homePreferencesErrors.create("home.brief_failed");
      }
      if (ended !== "kept") {
        throw homePreferencesErrors.create(
          ended === "lapsed" ? "home.brief_running" : "home.preferences_changed"
        );
      }
    });
  }

  async muteSimilar(
    input: z.input<typeof muteSimilarSchema>
  ): Promise<HomeMutedSimilar> {
    return await withPerson(this.#check, async (person) => {
      const parsed = muteSimilarSchema.safeParse(input);
      if (!parsed.success) {
        throw waitingErrors.create("waiting.invalid_item");
      }
      if (!(await standing(this.#env, person.userId))) {
        throw authErrors.create("auth.unauthenticated");
      }
      const own = this.#own(person);
      const entry = await own.homeBriefEntryById(
        person.userId,
        parsed.data.itemId
      );
      if (entry === null) {
        throw waitingErrors.create("waiting.invalid_item");
      }
      if (entry.kind !== "reply") {
        throw homePreferencesErrors.create("home.mute_not_supported");
      }
      const usable = await usableBy(this.#env, person);
      const [cite] = entry.cites;
      const source = cite && usable.get(cite.connectionId);
      const rule = briefMuteRuleOf(
        entry,
        source && (suiteProductOf(entry, source)?.name ?? source.name)
      );
      const muted = await own.addHomeMuteRule(
        person.userId,
        rule,
        shownUnsaved(usable)
      );
      if (muted.added && muted.version === 1) {
        await this.#checkFirstSave(person);
      }
      const now = new Date();
      if (!(await this.#finish(person, parsed.data.itemId, now, "dismissed"))) {
        throw authErrors.create("auth.unauthenticated");
      }
      await clearReplyFiles(this.#env, person.userId, parsed.data.itemId);
      log.info("home.brief_muted", {
        userId: person.userId,
        added: muted.added ? 1 : 0,
      });
      return {
        rule,
        added: muted.added,
        updatedAt: now.toISOString(),
      };
    });
  }

  async removeMuteRule(
    input: z.input<typeof removeMuteRuleSchema>
  ): Promise<void> {
    await withPerson(this.#check, async (person) => {
      const { data } = removeMuteRuleSchema.safeParse(input);
      if (data === undefined) {
        throw homePreferencesErrors.create("home.invalid_preferences");
      }
      await this.#requireStanding(person);
      await this.#own(person).removeHomeMuteRule(person.userId, data.rule);
    });
  }

  async prepareCards(
    input: z.input<typeof prepareCardsSchema>
  ): Promise<PreparedCards> {
    return await withPerson(this.#check, async (person) => {
      const { data } = prepareCardsSchema.safeParse(input);
      if (data === undefined) {
        throw waitingErrors.create("waiting.invalid_item");
      }
      await this.#requireStanding(person);
      return await prepareCards(this.#env, person, data);
    });
  }

  async originalEmail(
    input: z.input<typeof originalEmailSchema>
  ): Promise<OriginalEmail> {
    return await withPerson(this.#check, async (person) => {
      const { data } = originalEmailSchema.safeParse(input);
      if (data === undefined) {
        throw waitingErrors.create("waiting.invalid_item");
      }
      await this.#requireStanding(person);
      return await originalEmailOf(this.#env, person, data);
    });
  }

  async signature(
    input: z.input<typeof homeSignatureSchema>
  ): Promise<string | null> {
    return await withPerson(this.#check, async (person) => {
      const { data } = homeSignatureSchema.safeParse(input);
      if (data === undefined) {
        throw waitingErrors.create("waiting.invalid_item");
      }
      await this.#requireStanding(person);
      return await signatureOf(this.#env, person, data.itemId);
    });
  }

  async uploadAttachment(
    input: z.input<typeof uploadAttachmentSchema>
  ): ReturnType<HomeApi["uploadAttachment"]> {
    return await withPerson(this.#check, async (person) => {
      const { data } = uploadAttachmentSchema.safeParse(input);
      if (!data) {
        throw homePreferencesErrors.create("home.invalid_attachment");
      }
      const { itemId, revision, bytes, type, name } = data;
      if (bytes.byteLength > attachmentLimits.fileBytes) {
        throw homePreferencesErrors.create("home.attachment_limit");
      }
      await this.#requireStanding(person);
      const shown = await runFileTypeShown(bytes, type);
      if (
        !shown ||
        shown !== type ||
        (runFileTextTypes.has(shown) && !isRunFileText(bytes))
      ) {
        throw homePreferencesErrors.create("home.invalid_attachment");
      }
      const entry = attachmentEntrySchema.safeParse({
        name: runFileAttachmentName(name, shown),
        type: shown,
        size: bytes.byteLength,
        sha256: await sha256HexOfBytes(bytes),
      });
      if (!entry.success) {
        throw homePreferencesErrors.create("home.invalid_attachment");
      }
      const uploaded = await this.#own(person).addHomeAttachment(
        person.userId,
        { itemId, revision },
        entry.data,
        bytes
      );
      await unlessErased(this.#env, person.userId, async (fresh) => {
        await fresh.removeHomeAttachments(
          person.userId,
          { itemId, revision },
          uploaded.attachmentId
        );
      });
      return { attachmentId: uploaded.attachmentId, name: uploaded.name };
    });
  }

  async removeAttachment(
    input: z.input<typeof removeAttachmentSchema>
  ): Promise<void> {
    await withPerson(this.#check, async (person) => {
      const { data } = removeAttachmentSchema.safeParse(input);
      if (!data) {
        throw homePreferencesErrors.create("home.attachment_missing");
      }
      await this.#requireStanding(person);
      const { itemId, revision, attachmentId } = data;
      await this.#own(person).removeHomeAttachments(
        person.userId,
        { itemId, revision },
        attachmentId
      );
    });
  }

  async rewriteDraft(
    input: z.input<typeof rewriteDraftSchema>
  ): ReturnType<HomeApi["rewriteDraft"]> {
    return await withPerson(this.#check, async (person) => {
      const { data } = rewriteDraftSchema.safeParse(input);
      if (data === undefined) {
        throw homePreferencesErrors.create("home.invalid_rewrite");
      }
      await this.#requireStanding(person);
      return await rewriteDraft(this.#env, person, data);
    });
  }

  async sendReply(
    input: z.input<typeof sendReplySchema>
  ): Promise<{ updatedAt: string }> {
    return await withPerson(this.#check, async (person) => {
      const { data, error: refused } = sendReplySchema.safeParse(input);
      if (data === undefined) {
        throw homePreferencesErrors.create(
          refused.issues.every(({ path }) => path[0] === "recipients")
            ? "home.invalid_recipients"
            : "home.invalid_reply"
        );
      }
      await this.#requireStanding(person);
      await sendReply(this.#env, person, data);
      const now = new Date();
      try {
        await this.#finish(person, data.itemId, now, "sent");
      } catch (error) {
        // It was sent: saying otherwise would have them send it again.
        log.warn("home.sent_card_kept", errorFields(error));
      }
      return { updatedAt: now.toISOString() };
    });
  }

  async followUp(input: z.input<typeof followUpSchema>): Promise<void> {
    await withPerson(this.#check, async (person) => {
      const { data } = followUpSchema.safeParse(input);
      if (data === undefined) {
        throw waitingErrors.create("waiting.invalid_item");
      }
      await this.#requireStanding(person);
      await runFollowUp(this.#env, person, data);
    });
  }

  /**
   * Deletes the choices `userId` just saved for the first time if they are
   * erased, or if that can't be read.
   *
   * Their object can't read D1, so what is left between the last read of
   * whether they stand and its write is closed here. Someone removed
   * meanwhile keeps a row nobody reads, as they can't sign in, which their
   * erasure wipes with their object. An erasure is recorded before it
   * empties their object (person-erasure.ts): a save that landed before that
   * goes with the wipe, one that landed during it was refused (`#erasing`).
   * After it, only a first save writes (version 1, an insert): a later one
   * updates the row at the version it names, which an emptied object doesn't
   * hold, or a row a first save inserted after the wipe, whose own check
   * here deletes the row. A check before the write can't take its place: the
   * erasure may be recorded, and their object emptied, between it and the
   * write. What can go is this call's own save and, as the row goes whole, a
   * save another window made on top of it during the check, which that window
   * finds gone when it opens them again; never choices kept before this one.
   * Undone, they are back to never saved, which Home reads as every
   * connection they may use, whatever this save chose: so the call fails in
   * words that say nothing was kept (`home.preferences_not_kept`), and the
   * dialog, which keeps what they chose on a refused save, lets them save it
   * again. Its audit event, if it changed what Home reads, stays: the save
   * did happen, by them.
   */
  async #checkFirstSave({ userId }: Identity): Promise<void> {
    try {
      await unlessErased(this.#env, userId, async (own) => {
        await own.forgetHome(userId, ["preferences"]);
      });
    } catch (error) {
      if (isExpectedError(error)) {
        throw error;
      }
      log.warn("home.preferences_check_failed", errorFields(error));
      throw homePreferencesErrors.create("home.preferences_not_kept");
    }
  }

  /** Refuses someone removed or erased since the session was read. */
  async #requireStanding({ userId }: Identity): Promise<void> {
    if (!(await standing(this.#env, userId))) {
      throw authErrors.create("auth.unauthenticated");
    }
  }

  /** Marks `itemId` done for `person`: whether they are a member, so it was. */
  async #finish(
    { userId }: Identity,
    itemId: string,
    now: Date,
    status: "dismissed" | "sent"
  ): Promise<boolean> {
    const state = {
      status,
      snoozeUntil: null,
      updatedAt: now,
    } as const;
    const written = await insertWhere(
      drizzle(this.#env.DB),
      homeItemState,
      { userId, itemId, ...state },
      activeMemberCondition(this.#env, userId)
    ).onConflictDoUpdate({
      target: [homeItemState.userId, homeItemState.itemId],
      set: state,
    });
    return written.meta.changes > 0;
  }
}
