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
  HomeBriefView,
  HomeMutedSimilar,
  HomePreferencesView,
  OriginalEmail,
  PreparedCards,
} from "@grasp-os/shared/home-preferences";
import { connectionIdSchema } from "@grasp-os/shared/ids";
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
import { syncPersonalHomeDelta } from "./brain-sync.ts";
import { offeredConnections, personOf } from "./connections.ts";
import { homeItemState } from "./db/core/schema.ts";
import { holds } from "./db/d1.ts";
import { insertWhere } from "./db/insert-where.ts";
import { workspace } from "./durable-objects.ts";
import {
  erasedSql,
  makeHomeBrief,
  missingRestores,
  recoverMail,
  recoveredEntry,
  pruneBriefStates,
  standing,
} from "./home-brief.ts";
import { homeChoicesOf, usableBy } from "./home-choices.ts";
import { prepareCards } from "./home-drafts.ts";
import { originalEmailOf, signatureOf } from "./home-mail-read.ts";
import { rewriteDraft } from "./home-rewrite.ts";
import { clearReplyFiles, runFollowUp, sendReply } from "./home-send.ts";
import { modelSettings } from "./models.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";
import { outOfSubrequests } from "./subrequests.ts";
import { ownedBy } from "./ungranted-reads.ts";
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
// longer theirs to choose (a shared one, kept before Home was theirs
// alone) stays stored and is left out wherever the choices are read: the
// dialog neither shows it nor sends it back, so their next save drops it.

/** `person`'s own Workspace object. */
const ownOf = (env: Env, person: Identity) =>
  workspace(env, personalWorkspaceId(person.userId));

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

/** Product-specific label for `entry` on a native suite, else the connection's name. */
const muteSourceNameOf = (
  entry: HomeBriefEntry,
  connection: { source: string; provider: string; name: string } | undefined
): string | undefined => {
  if (connection === undefined) {
    return undefined;
  }
  if (connection.source === "native" && connection.provider === "google") {
    return entry.kind === "meeting" ? "Google Calendar" : "Gmail";
  }
  if (connection.source === "native" && connection.provider === "microsoft") {
    return entry.kind === "meeting" ? "Outlook Calendar" : "Outlook";
  }
  return connection.name;
};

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
    return ownOf(this.#env, person);
  }

  async filtered() {
    return await withPerson(this.#check, async (person) => {
      const receipts = await this.#own(person).filteredHomeMail(person.userId);
      const items = await recoverMail(this.#env, person, receipts, new Date());
      return items.map(({ receipt: { filter }, sender, subject }) => ({
        id: filter.id,
        sender,
        subject,
        at: filter.at,
        reason: filter.reason,
      }));
    });
  }

  async #recover(person: Identity, id: string) {
    const own = this.#own(person);
    const [cached, choices] = await Promise.all([
      own.filteredHomeMail(person.userId),
      own.homePreferences(person.userId),
    ]);
    const receipt = cached.find((item) => item.filter.id === id);
    const entry = receipt && (await recoveredEntry(this.#env, person, receipt));
    if (
      entry?.mailUrl === undefined ||
      entry.mailUrl === null ||
      !(await standing(this.#env, person.userId))
    ) {
      throw homePreferencesErrors.create("home.filtered_unavailable");
    }
    return { entry, url: entry.mailUrl, version: choices.version };
  }

  async openFiltered(id: string) {
    return await withPerson(this.#check, async (person) => {
      const { url } = await this.#recover(person, id);
      return url;
    });
  }

  async restoreFiltered(id: string) {
    await withPerson(this.#check, async (person) => {
      const { entry, version } = await this.#recover(person, id);
      await this.#own(person).restoreHomeMail(
        person.userId,
        id,
        entry,
        version
      );
    });
  }

  async preferences(): Promise<HomePreferencesView> {
    return await withPerson(this.#check, async (person) => {
      const [kept, usable] = await Promise.all([
        this.#own(person).homePreferences(person.userId),
        usableBy(this.#env, person),
      ]);
      const choices = homeChoicesOf(kept, usable);
      return {
        version: kept.version,
        preferences: {
          ...choices,
          // A connection they may no longer choose is left out here, never
          // deleted from what they chose: one signed in to again, or no
          // longer hidden, is theirs to read once more. A shared one kept
          // before Home was theirs alone never is: the dialog doesn't
          // show it or send it back, so their next save drops it.
          enabledConnectionIds: choices.enabledConnectionIds.filter((id) =>
            usable.has(id)
          ),
        },
      };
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
          : new Map<string, ChoosableConnection>();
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
        homeChoicesOf({ preferences: noHomePreferences, version: 0 }, usable)
          .enabledConnectionIds
      );
      // The object can't read D1, so what is left between the read above
      // and its write is closed here. Someone removed meanwhile keeps a
      // row nobody reads, as they can't sign in, which their erasure
      // wipes with their object. An erasure is recorded before it empties
      // their object (person-erasure.ts): a save that landed before that
      // goes with the wipe, one that landed during it was refused
      // (`#erasing`). After it, only a first save writes (version 1, an
      // insert): a later one updates the row at the version it names,
      // which an emptied object doesn't hold, or a row a first save
      // inserted after the wipe, whose own check here deletes the row.
      // So only a first save is checked, and deleted if the person is
      // erased or that can't be read. A check before the write can't
      // take its place: the erasure may be recorded, and their object
      // emptied, between it and the write. What can go is this call's own
      // save and, as the row goes whole, a save another window made on
      // top of it during the check, which that window finds gone when it
      // opens them again; never choices kept before this one. Undone,
      // they are back to never saved, which Home reads as every
      // connection they may use, whatever this save chose: so the call
      // fails in words that say nothing was kept
      // (`home.preferences_not_kept`), and the dialog, which keeps what
      // they chose on a refused save, lets them save it again. Its audit
      // event, if it changed what Home reads, stays: the save did happen,
      // by them.
      if (saved.version !== 1) {
        return saved;
      }
      try {
        await this.#unlessErased(person, async (fresh) => {
          await fresh.forgetHome(person.userId, ["preferences"]);
        });
      } catch (error) {
        if (isExpectedError(error)) {
          throw error;
        }
        log.warn("home.preferences_check_failed", errorFields(error));
        throw homePreferencesErrors.create("home.preferences_not_kept");
      }
      return saved;
    });
  }

  async #visibleBrief(person: Identity) {
    const { brief, making, restored } = await this.#own(person).homeBrief(
      person.userId
    );
    if (brief && restored) {
      const missing = await missingRestores(
        this.#env,
        person,
        brief.entries,
        restored
      );
      brief.entries = brief.entries.filter((entry) => !missing.has(entry.key));
    }
    return { brief, making };
  }

  async brief(): Promise<HomeBriefView> {
    return await withPerson(this.#check, async (person) => {
      const [kept, settings] = await Promise.all([
        this.#visibleBrief(person),
        modelSettings(this.#env),
      ]);
      return { ...kept, canMake: settings.models.length > 0 };
    });
  }

  async makeBrief(): Promise<HomeBriefView> {
    return await withPerson(this.#check, async (person) => {
      // Read again here, not only as the session was: someone removed or
      // erased since makes nothing.
      if (!(await standing(this.#env, person.userId))) {
        throw authErrors.create("auth.unauthenticated");
      }
      const own = this.#own(person);
      const [kept, usable] = await Promise.all([
        own.homePreferences(person.userId),
        usableBy(this.#env, person),
      ]);
      const claim = crypto.randomUUID();
      if (!(await own.claimHomeBrief(person.userId, claim))) {
        throw homePreferencesErrors.create("home.brief_running");
      }
      const choices = homeChoicesOf(kept, usable);
      const enabledIds = choices.enabledConnectionIds.filter((id) =>
        usable.has(id)
      );
      let published:
        | { status: "kept"; itemIds: string[] }
        | { status: "lapsed" | "changed" };
      try {
        // Read after claiming so a restore before the claim cannot be lost.
        const [priorBrief, cached] = await Promise.all([
          own.homeBrief(person.userId),
          own.homeBriefThreads(person.userId),
        ]);
        const cachedMap = new Map(
          cached.map((decision) => [decision.threadKey, decision])
        );
        // Pull any freshly arrived mail or calendar items right away before
        // building the brief; strictly non-fatal if connect is slow or
        // limited: the brief then says which couldn't be.
        const unread = await syncPersonalHomeDelta(
          this.#env,
          person.userId,
          enabledIds
        );
        const { brief, threadDecisions } = await makeHomeBrief(
          this.#env,
          person,
          choices,
          usable,
          new Date(),
          priorBrief.brief,
          cachedMap,
          { unread }
        );
        published = await own.publishHomeBrief(
          person.userId,
          claim,
          brief,
          kept.version,
          threadDecisions
        );
      } catch (error) {
        // The last brief stays; the claim goes, so they can press again.
        try {
          await this.#own(person).releaseHomeBrief(person.userId, claim);
        } catch (error_) {
          log.warn("home.brief_release_failed", errorFields(error_));
        }
        // An erasure that emptied their object meanwhile may be why it
        // failed: then nothing of their Home is left, as below. Unread,
        // a brief this run published before its answer was lost goes
        // (`forgetHomeBrief` takes only its own); the run's own failure is
        // what they are told either way but for an erasure.
        try {
          await this.#unlessErased(person, async (fresh) => {
            await fresh.forgetHomeBrief(person.userId, claim);
          });
        } catch (error_) {
          if (isExpectedError(error_)) {
            throw error_;
          }
          log.warn("home.brief_check_failed", errorFields(error_));
        }
        // The socket ran out of subrequests: the platform's own error, for
        // rpc.ts to close the socket on, as nothing more runs on it.
        if (isExpectedError(error) || outOfSubrequests(error)) {
          throw error;
        }
        log.error("home.brief_failed", errorFields(error));
        throw homePreferencesErrors.create("home.brief_failed");
      }
      // An erasure recorded while the brief was made emptied their object
      // first, and a claim taken after it made the row the brief went
      // into: checked here as for a first save of their choices.
      await this.#unlessErased(person, async (fresh) => {
        await fresh.forgetHomeBrief(person.userId, claim);
      });
      if (published.status === "lapsed") {
        // Their claim lapsed and another run took it: that run's brief is
        // the one kept.
        throw homePreferencesErrors.create("home.brief_running");
      }
      if (published.status !== "kept") {
        // They saved their choices again while it was made: a brief for
        // the choices before is not theirs now, and the last stays.
        throw homePreferencesErrors.create("home.preferences_changed");
      }
      // Workspace now holds the new brief; prune aged D1 state rows for brief
      // items no longer in it, keeping recent dismissals and active entries.
      await pruneBriefStates(this.#env, person.userId, published.itemIds);
      return { ...(await this.#visibleBrief(person)), canMake: true };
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
      const offered = await offeredConnections(
        this.#env,
        await personOf(this.#env, person)
      );
      const ownConnections = offered.filter((connection) =>
        ownedBy(connection, person.userId)
      );
      const sourceConnection = ownConnections.find(
        (connection) => connection.id === entry.cites[0]?.connectionId
      );
      const rule = briefMuteRuleOf(
        entry,
        muteSourceNameOf(entry, sourceConnection)
      );
      let shown: string[] = [];
      try {
        const current = await own.homePreferences(person.userId);
        if (current.version === 0) {
          shown = ownConnections
            .flatMap((connection) => {
              const id = connectionIdSchema.safeParse(connection.id);
              return id.success ? [id.data] : [];
            })
            .slice(0, homePreferencesLimits.maxConnections);
        }
      } catch (error) {
        if (
          !isExpectedError(error) ||
          error.code !== "home.preferences_unreadable"
        ) {
          throw error;
        }
      }
      const muted = await own.addHomeMuteRule(person.userId, rule, shown);
      if (muted.added && muted.version === 1) {
        try {
          await this.#unlessErased(person, async (fresh) => {
            await fresh.forgetHome(person.userId, ["preferences"]);
          });
        } catch (error) {
          if (isExpectedError(error)) {
            throw error;
          }
          log.warn("home.preferences_check_failed", errorFields(error));
          throw homePreferencesErrors.create("home.preferences_not_kept");
        }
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
        preferences: muted.preferences,
        version: muted.version,
        added: muted.added,
        updatedAt: now.toISOString(),
      };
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
      await this.#unlessErased(person, async (fresh) => {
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

  /**
   * Fails unless `person` is shown not erased: if their erasure is
   * recorded, everything of their Home goes; if that can't be read, what
   * this call wrote goes (`forgetWrote`), and only that, for them to do it
   * again. Through a new stub, as the call's own may have broken.
   */
  async #unlessErased(
    person: Identity,
    forgetWrote: (own: ReturnType<typeof ownOf>) => Promise<void>
  ) {
    let erased: boolean | undefined;
    try {
      erased = await holds(this.#env, erasedSql(person.userId));
    } finally {
      if (erased === true) {
        await this.#own(person).forgetHome(person.userId, [
          "preferences",
          "brief",
        ]);
      } else if (erased === undefined) {
        await forgetWrote(this.#own(person));
      }
    }
    if (erased) {
      throw authErrors.create("auth.unauthenticated");
    }
  }
}
