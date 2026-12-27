import type { AuditActor, AuditEntry } from "@grasp-os/shared/audit";
import type { AttachmentEntry } from "@grasp-os/shared/connector-attachments";
import { toHex } from "@grasp-os/shared/encoding";
import {
  hasDraft,
  homeBriefSchema,
  homePreferencesErrors,
  homePreferencesLimits,
  homePreferencesSchema,
  homePreferencesVersionSchema,
  keptHomePreferencesVersionSchema,
  noHomePreferences,
  briefItemIdPattern,
} from "@grasp-os/shared/home-preferences";
import type {
  HomeBrief,
  HomeBriefEntry,
  HomePreferences,
  HomePreferencesView,
} from "@grasp-os/shared/home-preferences";
import type { ConnectionId } from "@grasp-os/shared/ids";
import { log } from "@grasp-os/shared/log";
import type { PageLanguage } from "@grasp-os/shared/page-limits";
import {
  and,
  eq,
  lt,
  lte,
  isNotNull,
  isNull,
  ne,
  not,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { z } from "zod";

import { inList } from "./db/d1.ts";
import {
  homeBriefs,
  homeBriefThreads,
  homeCards,
  homePreferences,
  homeSpend,
  homeSources,
} from "./db/workspace/schema.ts";
import {
  attachmentLifetime,
  pruneAttachments,
  storeAttachment,
  removeAttachments,
  readAttachments,
} from "./home-attachments.ts";
import type { ReplyFiles } from "./home-attachments.ts";
import {
  homeBriefAutoMinIntervalMs,
  homeBriefMailWindowMs,
  homeBriefThreadDecisionSchema,
  homeCardClaimMs,
  homeCardStateOf,
  keptPreparedSchema,
} from "./home-brief-cache.ts";
import type {
  AutoBriefClaim,
  HomeBriefThreadDecision,
  HomeCard,
  HomeFollowUpDone,
  HomeSourceRead,
  KeptPrepared,
} from "./home-brief-cache.ts";
import {
  homeSourceUses,
  homeThreadKeys,
  withoutHomeSources,
} from "./home-sources.ts";

// What is kept of one person's Home, in their own workspace's object
// (workspace.ts), which owns it as it does their routines (routines.ts):
// what they chose for it, the brief and the mail cards prepared from it
// with their attachments, the sources each came from, and what making them
// spent. A call for a person is refused unless the object is theirs and
// their erasure hasn't begun (`Own.personal`). Only `forgetHome` and
// `forgetHomeBrief` still run during it (`Own.object`), and
// `eraseHomeSources` then has nothing to do. Erasing them wipes the whole
// object, this with it (workspace.ts `erasePerson`).

/**
 * How long a run's claim to make a person's Home brief holds: longer than
 * a run may take (home-brief.ts), so only a run that stopped without
 * letting go (its Worker went) leaves one that lapses, and the person can
 * press again then.
 */
export const homeBriefClaimMs = 10 * 60 * 1000;

/** Whether a claim taken at `claimedAt` to make a brief still holds. */
const isMaking = ({ claimedAt }: { claimedAt: Date | null }): boolean =>
  claimedAt !== null && claimedAt.getTime() > Date.now() - homeBriefClaimMs;

/**
 * Which rows of `home_brief_threads` still count at `now`: those written
 * within the mail window, and a mail of the person's own until as long
 * after the day it comes back on (`followUpOn`).
 */
const threadStands = (now: number) => {
  const { updatedAt, entryJson } = homeBriefThreads;
  const cutoff = now - homeBriefMailWindowMs;
  return sql`(${updatedAt} > ${cutoff} OR iif(json_valid(${entryJson}), coalesce(unixepoch(${entryJson} ->> 'followUpOn'), 0), 0) * 1000 > ${cutoff})`;
};

const cardStatesOf = async (brief: HomeBrief) =>
  new Map(
    await Promise.all(
      brief.entries
        .filter((entry) => entry.kind === "reply")
        .map(
          async (entry) => [entry.key, await homeCardStateOf(entry)] as const
        )
    )
  );

/** A part of a person's Home that `forgetHome` deletes. */
type HomePart = "preferences" | "brief";

/**
 * Per-person 256-bit HMAC secret for Home brief item IDs (`#briefItemId`):
 * generated on first use in this person's Workspace KV so `brief:<hex>` IDs
 * stored in D1 `home_item_state` cannot be derived or confirmed by someone
 * who only knows a connection ID and thread/event ID. Wiped on `erasePerson`.
 */
const briefIdSecretKey = "homeBriefIdSecret";

/** The language the person last had Grasp in, for what Home writes to them. */
const homeLanguageKey = "homeLanguage";

/** What the store asks of the person's object, which holds it. */
interface Own {
  /** Refuses unless it is `personId`'s, and not being erased; answers its name. */
  personal: (personId: string) => string;
  /** As `personal`, but not refused while they are being erased. */
  object: (personId: string) => string;
  /** Whether their erasure began. */
  erasing: () => boolean;
  /** Of `sources`, which `personId`'s Home drew on, those erased for good (brain/access.ts). */
  erasedSources: (personId: string, sources: string[]) => Promise<string[]>;
  /** Wakes the object by `time`. */
  alarmBy: (time: number) => Promise<void>;
  /** Keeps an audit event, in the caller's transaction. */
  outbox: (entry: AuditEntry) => void;
  /** Sends the kept audit events on. */
  deliver: () => void;
}

export class HomeStore {
  readonly #env: Env;
  readonly #ctx: DurableObjectState;
  readonly #db;
  readonly #own: Own;

  /** Cached HMAC CryptoKey for deriving this person's opaque brief item IDs. */
  #briefKey: CryptoKey | undefined;

  constructor(env: Env, ctx: DurableObjectState, own: Own) {
    this.#env = env;
    this.#ctx = ctx;
    this.#db = drizzle(ctx.storage);
    this.#own = own;
  }

  /** Forgets what this instance keeps in memory, as the object is wiped. */
  forgetCached(): void {
    this.#briefKey = undefined;
    this.#signatures.clear();
  }

  /**
   * The Home choices kept here and their version: no row before the first
   * save (version 0), which core reads as every connection the person may
   * use (home-choices.ts `homeChoicesOf`). Kept choices that can't be read are
   * refused (`home.preferences_unreadable`, with the version kept, which a
   * save then replaces), never read as other than what was saved.
   */
  #keptHomePreferences(): HomePreferencesView {
    const row = this.#db
      .select()
      .from(homePreferences)
      .where(eq(homePreferences.id, 1))
      .get();
    if (row === undefined) {
      return { preferences: noHomePreferences, version: 0 };
    }
    const version = keptHomePreferencesVersionSchema.safeParse(row.version);
    try {
      const stored: { [K in keyof HomePreferences]: unknown } = {
        enabledConnectionIds: JSON.parse(row.enabledConnectionIds),
        focusRules: JSON.parse(row.focusRules),
        muteRules: JSON.parse(row.muteRules),
      };
      const parsed = homePreferencesSchema.safeParse(stored);
      if (parsed.success && version.success) {
        return { preferences: parsed.data, version: version.data };
      }
    } catch {
      // Refused below.
    }
    log.warn("home.preferences_unread", { workspace: this.#ctx.id.name });
    // The version a save replaces them by, only if it is one: never what
    // else the row holds.
    throw homePreferencesErrors.create(
      "home.preferences_unreadable",
      version.success ? { version: version.data } : undefined
    );
  }

  /**
   * Writes `values` over the choices kept at `version`, compared in the
   * write itself: the insert of a first save (version 0), else the update.
   * Undefined, writing nothing, once another write landed.
   */
  #writePreferences(
    values: Omit<
      typeof homePreferences.$inferInsert,
      "id" | "version" | "updatedAt"
    >,
    version: number
  ): { version: number } | undefined {
    const row = { ...values, version: version + 1, updatedAt: new Date() };
    const [kept] =
      version === 0
        ? this.#db
            .insert(homePreferences)
            .values({ id: 1, ...row })
            .onConflictDoNothing()
            .returning({ version: homePreferences.version })
            .all()
        : this.#db
            .update(homePreferences)
            .set(row)
            .where(
              and(
                eq(homePreferences.id, 1),
                eq(homePreferences.version, version)
              )
            )
            .returning({ version: homePreferences.version })
            .all();
    return kept;
  }

  // Only in this person's live Workspace. Cache empty answers too, but
  // never cache a failed read. Callers check access even on a cache hit.
  readonly #signatures = new Map<
    ConnectionId,
    { expires: number; text: string | null }
  >();

  async homeSignature(
    personId: string,
    connectionId: ConnectionId
  ): Promise<string | null> {
    this.#own.personal(personId);
    const { gmailSignature, requireSignatureRead } =
      await import("./home-calls.ts");
    const now = Date.now();
    const cached = this.#signatures.get(connectionId);
    if (cached && cached.expires > now) {
      if (cached.text !== null) {
        await requireSignatureRead(this.#env, personId, connectionId);
        this.#own.personal(personId);
      }
      return cached.text;
    }
    const text = await gmailSignature(this.#env, personId, connectionId);
    this.#own.personal(personId);
    this.#signatures.set(connectionId, { expires: now + 5 * 60_000, text });
    return text;
  }

  /**
   * What `personId` chose for their Home, as kept (`home_preferences`),
   * and its version (`#keptHomePreferences`). Which connections of these
   * they can still use is the caller's to check (home-rpc.ts).
   */
  homePreferences(personId: string): HomePreferencesView {
    this.#own.personal(personId);
    return this.#keptHomePreferences();
  }

  /** The language `personId` last had Grasp in, if a page has said. */
  homeLanguage(personId: string): PageLanguage | undefined {
    this.#own.personal(personId);
    return this.#ctx.storage.kv.get<PageLanguage>(homeLanguageKey);
  }

  /** Keeps `language` as `personId`'s, or none of it with null: whether that changed anything. */
  keepHomeLanguage(personId: string, language: PageLanguage | null): boolean {
    this.#own.personal(personId);
    const { kv } = this.#ctx.storage;
    if (language === null) {
      return kv.delete(homeLanguageKey);
    }
    if (kv.get(homeLanguageKey) === language) {
      return false;
    }
    kv.put(homeLanguageKey, language);
    return true;
  }

  /**
   * Keeps `preferences` as `personId`'s Home choices if `version` is still
   * the version kept: compared in the write itself, the insert of the
   * first save or the update of a later one, so a window that read them
   * before another saved changes nothing (`home.preferences_changed`).
   * Choices kept that can't be read are replaced by a save that names
   * their version. That each connection is one they can use, and that
   * they are still a member, is the caller's to check (home-rpc.ts).
   *
   * A save that changes which connections Home may read is audited as
   * `by`'s (`home.connections.changed`), in the write's transaction, with
   * how many were added and removed, never the topics, which are the
   * person's own words. One that changes only topics is not: how their
   * own Home looks, which nobody else reads. Before the first save Home
   * read `shown`, the connections core showed them as on (home-choices.ts
   * `homeChoicesOf`): a first save is weighed against those.
   */
  saveHomePreferences(
    personId: string,
    preferences: unknown,
    version: unknown,
    by: AuditActor,
    shown: unknown
  ): HomePreferencesView {
    const workspaceId = this.#own.personal(personId);
    const chosen = homePreferencesSchema.safeParse(preferences);
    const replaces = homePreferencesVersionSchema.safeParse(version);
    const wasShown =
      homePreferencesSchema.shape.enabledConnectionIds.safeParse(shown);
    if (!chosen.success || !replaces.success || !wasShown.success) {
      throw homePreferencesErrors.create("home.invalid_preferences");
    }
    const values = {
      enabledConnectionIds: JSON.stringify(chosen.data.enabledConnectionIds),
      focusRules: JSON.stringify(chosen.data.focusRules),
      muteRules: JSON.stringify(chosen.data.muteRules),
      signature: null,
    };
    const saved = this.#ctx.storage.transactionSync(() => {
      // What Home could read before, for the audit: what it showed them
      // before a first save, none when what was kept can't be read, as
      // none of it was read then.
      let before: readonly string[] = [];
      try {
        const kept = this.#keptHomePreferences();
        before =
          kept.version === 0
            ? wasShown.data
            : kept.preferences.enabledConnectionIds;
      } catch {
        // Unreadable: replaced below, if `version` names it.
      }
      const kept = this.#writePreferences(values, replaces.data);
      if (kept === undefined) {
        return null;
      }
      const now = new Set<string>(chosen.data.enabledConnectionIds);
      const was = new Set<string>(before);
      const added = [...now].filter((id) => !was.has(id)).length;
      const removed = [...was].filter((id) => !now.has(id)).length;
      if (added + removed > 0) {
        this.#own.outbox({
          actor: by,
          action: "home.connections.changed",
          target: { type: "workspace", id: workspaceId },
          detail: { added, removed, enabled: now.size },
        });
      }
      return { audited: added + removed > 0, version: kept.version };
    });
    if (saved === null) {
      throw homePreferencesErrors.create("home.preferences_changed");
    }
    if (saved.audited) {
      this.#own.deliver();
    }
    return { preferences: chosen.data, version: saved.version };
  }

  /**
   * Adds `rule` to `personId`'s "Don't show me" list (`muteRules`) inside
   * one transaction using compare-and-set on the kept version. Case-insensitive
   * duplicates leave preferences unchanged (`added: false`). Refuses once
   * `muteRules` is full (`home.rules_limit_reached`), on an invalid rule
   * (`home.invalid_preferences`), or on unreadable kept preferences
   * (`home.preferences_unreadable`). Before the person's first save
   * (`version === 0`), keeps `shown` as `enabledConnectionIds` so adding a
   * mute rule does not turn off their sources.
   */
  addHomeMuteRule(
    personId: string,
    rule: unknown,
    shown: unknown
  ): { version: number; added: boolean } {
    this.#own.personal(personId);
    const parsedRule =
      homePreferencesSchema.shape.muteRules.element.safeParse(rule);
    const wasShown =
      homePreferencesSchema.shape.enabledConnectionIds.safeParse(shown);
    if (!parsedRule.success || !wasShown.success) {
      throw homePreferencesErrors.create("home.invalid_preferences");
    }
    const addedRule = parsedRule.data;
    const lower = addedRule.toLowerCase();
    return this.#ctx.storage.transactionSync(() => {
      const kept = this.#keptHomePreferences();
      if (
        kept.preferences.muteRules.some((each) => each.toLowerCase() === lower)
      ) {
        return { version: kept.version, added: false };
      }
      if (
        kept.preferences.muteRules.length >=
        homePreferencesLimits.maxRulesPerList
      ) {
        throw homePreferencesErrors.create("home.rules_limit_reached");
      }
      const next: HomePreferences = {
        ...kept.preferences,
        enabledConnectionIds:
          kept.version === 0
            ? wasShown.data
            : kept.preferences.enabledConnectionIds,
        muteRules: [...kept.preferences.muteRules, addedRule],
      };
      const written = this.#writePreferences(
        {
          enabledConnectionIds: JSON.stringify(next.enabledConnectionIds),
          focusRules: JSON.stringify(next.focusRules),
          muteRules: JSON.stringify(next.muteRules),
        },
        kept.version
      );
      if (written === undefined) {
        throw homePreferencesErrors.create("home.preferences_changed");
      }
      return { version: written.version, added: true };
    });
  }

  /**
   * Takes `rule` off `personId`'s "Don't show me" list, in one transaction
   * on the list as it is now, so a rule added or a choice saved since stays.
   * A rule that isn't on it changes nothing.
   */
  removeHomeMuteRule(personId: string, rule: string): void {
    this.#own.personal(personId);
    this.#ctx.storage.transactionSync(() => {
      const { preferences, version } = this.#keptHomePreferences();
      const muteRules = preferences.muteRules.filter((each) => each !== rule);
      if (muteRules.length === preferences.muteRules.length) {
        return;
      }
      this.#db
        .update(homePreferences)
        .set({
          muteRules: JSON.stringify(muteRules),
          version: version + 1,
          updatedAt: new Date(),
        })
        .where(eq(homePreferences.id, 1))
        .run();
    });
  }

  /** Per-person HMAC key kept in this Workspace's KV for opaque brief item IDs. */
  async #briefIdKey(): Promise<CryptoKey> {
    if (this.#briefKey !== undefined) {
      return this.#briefKey;
    }
    let secret = this.#ctx.storage.kv.get<string>(briefIdSecretKey);
    if (typeof secret !== "string" || secret.length !== 64) {
      secret = toHex(crypto.getRandomValues(new Uint8Array(32)));
      this.#ctx.storage.kv.put(briefIdSecretKey, secret);
    }
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    this.#briefKey = key;
    return key;
  }

  /**
   * Truly opaque, stable ID for `entryKey`, keyed by this person's Workspace
   * secret: identical across refreshes and days for the same entry, and
   * unpredictable from `entryKey` alone.
   */
  async #briefItemId(entryKey: string): Promise<string> {
    const key = await this.#briefIdKey();
    const mac = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(entryKey)
    );
    return `brief:${toHex(new Uint8Array(mac))}`;
  }

  /** The item ID of each of the entry `keys` of `personId`'s brief, in their order. */
  async homeItemIds(
    personId: string,
    keys: readonly string[]
  ): Promise<string[]> {
    this.#own.personal(personId);
    return await Promise.all(
      keys.map(async (key) => await this.#briefItemId(key))
    );
  }

  /**
   * `personId`'s kept Home brief together with each entry's per-person HMAC
   * item ID (`brief:<64 hex>`), derived inside their Workspace object so D1
   * `home_item_state` stores only the keyed digest.
   */
  async homeBriefForFeed(personId: string): Promise<{
    brief: HomeBrief | null;
    making: boolean;
    entries: {
      id: string;
      entry: HomeBriefEntry;
      prepared: KeptPrepared | null;
      /** When a run last failed to prepare it by itself. */
      failedAt: Date | null;
      /** Which state of a mail card this is (`homeCardStateOf`); null for a meeting. */
      state: string | null;
    }[];
  }> {
    const kept = await this.homeBrief(personId);
    if (kept.brief === null) {
      return { ...kept, entries: [] };
    }
    const entries = await Promise.all(
      kept.brief.entries.map(async (entry) => {
        const state =
          entry.kind === "reply" ? await homeCardStateOf(entry) : null;
        const { prepared, failedAt } =
          state === null
            ? { prepared: null, failedAt: null }
            : this.#preparedFor(entry.key, state);
        return {
          id: await this.#briefItemId(entry.key),
          entry,
          state,
          prepared,
          failedAt,
        };
      })
    );
    return { ...kept, entries };
  }

  async expireHomeAttachments(now: number): Promise<void> {
    const next = this.#ctx.storage.transactionSync(() =>
      pruneAttachments(this.#ctx.storage.kv, now)
    );
    if (Number.isFinite(next)) {
      await this.#own.alarmBy(next);
    }
  }

  #attachmentDraft(
    personId: string,
    card: Pick<HomeCard, "entry" | "state">,
    revision: string
  ) {
    this.#own.personal(personId);
    const { prepared } = this.#preparedFor(card.entry.key, card.state);
    if (
      prepared?.revision !== revision ||
      !hasDraft(prepared) ||
      prepared.recipients === null
    ) {
      throw homePreferencesErrors.create("home.thread_moved");
    }
  }

  async addHomeAttachment(
    personId: string,
    draft: { itemId: string; revision: string },
    entry: AttachmentEntry,
    bytes: Uint8Array
  ) {
    this.#own.personal(personId);
    const expires = Date.now() + attachmentLifetime;
    await this.#own.alarmBy(expires);
    const [card] = await this.homeCards(personId, [draft.itemId]);
    if (!card) {
      throw homePreferencesErrors.create("home.thread_moved");
    }
    return this.#ctx.storage.transactionSync(() => {
      this.#attachmentDraft(personId, card, draft.revision);
      return storeAttachment(
        this.#ctx.storage.kv,
        draft,
        card.entry.key,
        entry,
        bytes,
        expires
      );
    });
  }

  async homeAttachments(
    personId: string,
    card: HomeCard,
    revision: string,
    ids: string[]
  ): Promise<ReplyFiles> {
    await this.#reconcileHome(personId);
    this.#attachmentDraft(personId, card, revision);
    return readAttachments(
      this.#ctx.storage.kv,
      { itemId: card.itemId, revision },
      ids
    );
  }

  removeHomeAttachments(
    personId: string,
    draft: { itemId: string; revision?: string },
    id?: string
  ): void {
    this.#own.personal(personId);
    this.#ctx.storage.transactionSync(() => {
      removeAttachments(this.#ctx.storage.kv, draft, id);
    });
  }

  /**
   * What is prepared for the card `key` in `state`, whether a run prepares
   * it now, when one last failed to, and its failed sends.
   */
  #preparedFor(
    key: string,
    state: string
  ): Pick<HomeCard, "prepared" | "claimed" | "failedAt" | "attempt"> {
    const row = this.#db
      .select()
      .from(homeCards)
      .where(and(eq(homeCards.cardKey, key), eq(homeCards.state, state)))
      .get();
    if (row === undefined) {
      return { prepared: null, claimed: false, failedAt: null, attempt: 0 };
    }
    let prepared: KeptPrepared | null = null;
    try {
      prepared =
        keptPreparedSchema.safeParse(JSON.parse(row.prepared ?? "null")).data ??
        null;
    } catch {
      // One that can't be read is none: the card is prepared again.
    }
    const claimed =
      row.claimedAt !== null &&
      row.claimedAt.getTime() > Date.now() - homeCardClaimMs;
    return {
      prepared,
      claimed,
      // A run that died let go of nothing: its claim lapsed, and it failed.
      failedAt: claimed ? row.failedAt : (row.claimedAt ?? row.failedAt),
      attempt: row.attempt,
    };
  }

  /**
   * The mail cards of `personId`'s brief that `itemIds` name, in its order,
   * each with what is prepared for it now. Only their own brief's: an ID
   * of none of its mail cards gives nothing.
   */
  async homeCards(
    personId: string,
    itemIds: readonly string[]
  ): Promise<HomeCard[]> {
    this.#own.personal(personId);
    const wanted = new Set(itemIds);
    const { brief } = await this.homeBrief(personId);
    const cards = await Promise.all(
      (brief?.entries ?? []).map(async (entry): Promise<HomeCard[]> => {
        const itemId = await this.#briefItemId(entry.key);
        if (entry.kind !== "reply" || !wanted.has(itemId)) {
          return [];
        }
        const state = await homeCardStateOf(entry);
        return [
          { itemId, entry, state, ...this.#preparedFor(entry.key, state) },
        ];
      })
    );
    return cards.flat();
  }

  /**
   * Takes the claim to prepare `cards` as `claim`: those of them neither
   * prepared for that state nor claimed by a run that still holds it, by
   * key. None while there is no brief, so nothing is written to an object
   * that was emptied.
   */
  async claimHomeCards(
    personId: string,
    claim: string,
    cards: readonly { key: string; state: string }[]
  ): Promise<string[]> {
    const { brief } = await this.homeBrief(personId);
    if (!brief) {
      return [];
    }
    const states = await cardStatesOf(brief);
    const now = Date.now();
    return this.#ctx.storage.transactionSync(() => {
      // Hashing yielded. Never take a stale claim, even if a thread
      // returned with the same stable key under a new generation.
      if (
        JSON.stringify(this.#keptBrief(personId).brief) !==
        JSON.stringify(brief)
      ) {
        return [];
      }
      const taken = { claim, claimedAt: new Date(now), prepared: null };
      return cards
        .filter(({ key, state }) => states.get(key) === state)
        .flatMap(({ key, state }) =>
          this.#db
            .insert(homeCards)
            .values({ cardKey: key, state, ...taken })
            .onConflictDoUpdate({
              target: homeCards.cardKey,
              // A card in another state is another message: its tries and sends start over.
              set: {
                state,
                failedAt: sql`iif(${homeCards.state} = ${state}, ${homeCards.failedAt}, NULL)`,
                attempt: sql`iif(${homeCards.state} = ${state}, ${homeCards.attempt}, 0)`,
                ...taken,
              },
              setWhere: and(
                or(isNull(homeCards.prepared), ne(homeCards.state, state)),
                or(
                  isNull(homeCards.claim),
                  lte(homeCards.claimedAt, new Date(now - homeCardClaimMs))
                )
              ),
            })
            .returning({ key: homeCards.cardKey })
            .all()
            .map((row) => row.key)
        );
    });
  }

  /**
   * Keeps what the run that holds `claim` prepared, by card key, and lets
   * go of the rest of its claim: those it failed to prepare, at `failedAt`,
   * when it ran by itself. Null for one it never got to, which is no failure.
   * Only rows still claimed by it change, so a run
   * whose claim lapsed, or whose person was erased, keeps nothing.
   */
  async keepHomeCards(
    personId: string,
    claim: string,
    prepared: Readonly<Record<string, unknown>>,
    failedAt?: Date
  ): Promise<void> {
    await this.#reconcileHome(personId);
    const kept = Object.entries(prepared).map(
      ([key, each]) =>
        [key, each === null ? null : keptPreparedSchema.parse(each)] as const
    );
    this.#ctx.storage.transactionSync(() => {
      for (const [key, each] of kept) {
        this.#db
          .update(homeCards)
          .set({
            claim: null,
            claimedAt: null,
            ...(each === null
              ? {}
              : { prepared: JSON.stringify(each), failedAt: null }),
          })
          .where(and(eq(homeCards.cardKey, key), eq(homeCards.claim, claim)))
          .run();
      }
      this.#db
        .update(homeCards)
        .set({
          claim: null,
          claimedAt: null,
          ...(failedAt === undefined ? {} : { failedAt }),
        })
        .where(eq(homeCards.claim, claim))
        .run();
    });
  }

  /**
   * Drops the draft `revision` of a card, so it is prepared again: what it
   * said is no longer so. Nothing once another draft stands there.
   */
  dropHomeCard(personId: string, key: string, revision: string): void {
    this.#own.personal(personId);
    this.#ctx.storage.transactionSync(() => {
      const dropped = this.#db
        .update(homeCards)
        .set({ prepared: null })
        .where(
          and(
            eq(homeCards.cardKey, key),
            sql`json_extract(${homeCards.prepared}, '$.revision') = ${revision}`
          )
        )
        .returning({ key: homeCards.cardKey })
        .all();
      if (dropped.length > 0) {
        pruneAttachments(
          this.#ctx.storage.kv,
          Date.now(),
          (cardKey) => cardKey !== key
        );
      }
    });
  }

  /** Counts a send of a card that surely failed, so the next is a new one. */
  failedHomeSend(personId: string, key: string, attempt: number): void {
    this.#own.personal(personId);
    this.#db
      .update(homeCards)
      .set({ attempt: attempt + 1 })
      .where(and(eq(homeCards.cardKey, key), eq(homeCards.attempt, attempt)))
      .run();
  }

  /** Marks follow-up `index` of the card `key` done, while it is still the one at `revision`. */
  finishHomeFollowUp(
    personId: string,
    { key, state, revision, index }: HomeFollowUpDone
  ): void {
    this.#own.personal(personId);
    this.#ctx.storage.transactionSync(() => {
      const { prepared } = this.#preparedFor(key, state);
      const action = prepared?.followUps[index];
      if (prepared?.revision !== revision || action === undefined) {
        return;
      }
      const followUps = prepared.followUps.with(index, {
        ...action,
        done: true,
      });
      this.#db
        .update(homeCards)
        .set({ prepared: JSON.stringify({ ...prepared, followUps }) })
        .where(eq(homeCards.cardKey, key))
        .run();
    });
  }

  /** What `personId`'s Home spent on models on `day`, in millionths of a US dollar. */
  homeSpendOn(personId: string, day: string): number {
    this.#own.personal(personId);
    return (
      this.#db
        .select({ microDollars: homeSpend.microDollars })
        .from(homeSpend)
        .where(eq(homeSpend.day, day))
        .get()?.microDollars ?? 0
    );
  }

  /**
   * Counts `microDollars`, the most a model call of `personId`'s Home can
   * cost, on `day` before it is made, and forgets the days before it:
   * false, counting nothing, once the day's spend reached `limit`, or when
   * this would take it past. Null for a call the person asked for, which no
   * limit stops. The check and the count are one transaction, so calls side
   * by side never pass the limit together. Counts nothing while there is no
   * row of their brief: a run holds one until it ends, and an object that was
   * emptied has none.
   */
  reserveHomeSpend(
    personId: string,
    day: string,
    microDollars: number,
    limit: number | null
  ): boolean {
    this.#own.personal(personId);
    const reserved = z.int().min(0).parse(microDollars);
    return this.#ctx.storage.transactionSync((): boolean => {
      if (
        this.#db.select({ id: homeBriefs.id }).from(homeBriefs).get() ===
        undefined
      ) {
        return limit === null;
      }
      const spent = this.homeSpendOn(personId, day);
      // A model with no list price reserves nothing, and stops there too.
      if (limit !== null && (spent >= limit || spent + reserved > limit)) {
        return false;
      }
      this.#db
        .delete(homeSpend)
        .where(lt(homeSpend.day, day.slice(0, 10)))
        .run();
      this.#db
        .insert(homeSpend)
        .values({ day, microDollars: reserved })
        .onConflictDoUpdate({
          target: homeSpend.day,
          set: { microDollars: sql`${homeSpend.microDollars} + ${reserved}` },
        })
        .run();
      return true;
    });
  }

  /**
   * Puts what a model call of `personId`'s Home did cost in place of what
   * was `reserved` for it on `day`. Nothing once that day is forgotten.
   */
  settleHomeSpend(
    personId: string,
    day: string,
    reserved: number,
    spent: number
  ): void {
    this.#own.personal(personId);
    const more = z.int().min(0).parse(spent) - z.int().min(0).parse(reserved);
    this.#db
      .update(homeSpend)
      .set({ microDollars: sql`max(0, ${homeSpend.microDollars} + ${more})` })
      .where(eq(homeSpend.day, day))
      .run();
  }

  /**
   * The entry in `personId`'s kept Home brief whose per-person HMAC ID is
   * `itemId`, or null when absent. Used to verify ownership before dismissing,
   * snoozing, or building a "Don't show similar" rule on the server.
   */
  async homeBriefEntryById(
    personId: string,
    itemId: string
  ): Promise<HomeBriefEntry | null> {
    this.#own.personal(personId);
    if (!briefItemIdPattern.test(itemId)) {
      return null;
    }
    const { brief } = await this.homeBrief(personId);
    if (brief === null) {
      return null;
    }
    for (const entry of brief.entries) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time, until it is found
      if ((await this.#briefItemId(entry.key)) === itemId) {
        return entry;
      }
    }
    return null;
  }

  /**
   * Whether `personId`'s kept Home brief holds an entry whose opaque ID is
   * `itemId`. Used to ensure a person can only finish, snooze or mute items
   * from their own brief.
   */
  async hasHomeBriefItem(personId: string, itemId: string): Promise<boolean> {
    return (await this.homeBriefEntryById(personId, itemId)) !== null;
  }

  // A restored Workspace can predate an already acknowledged deletion.
  // Check its snapshot before the first Home read on each wake. Other
  // Workspace operations do not depend on the Brain being available.
  #reconciling: Promise<void> | undefined;

  async #reconcileHome(personId: string): Promise<void> {
    this.#own.personal(personId);
    if (this.#reconciling) {
      await this.#reconciling;
      return;
    }
    this.#reconciling = this.#checkHomeSources(personId);
    try {
      await this.#reconciling;
    } catch (error) {
      this.#reconciling = undefined;
      throw error;
    }
  }

  async #checkHomeSources(personId: string): Promise<void> {
    const keys = this.#db
      .selectDistinct({ source: homeSources.source })
      .from(homeSources)
      .all();
    const erased = await this.#own.erasedSources(
      personId,
      keys.map(({ source }) => source)
    );
    this.#own.personal(personId);
    if (erased.length) {
      this.#invalidateHome(personId, inList(homeSources.source, erased));
    }
    if (!keys.length) {
      // The migration dropped untraceable drafts. Their attachment
      // manifests live in KV and have no corresponding card anymore.
      this.#ctx.storage.transactionSync(() => {
        if (
          !this.#db
            .select({ key: homeCards.cardKey })
            .from(homeCards)
            .limit(1)
            .get()
        ) {
          pruneAttachments(this.#ctx.storage.kv, Date.now(), () => false);
        }
      });
    }
  }

  /** Called while sync still owes the deletion. A repeat can only match
   * the same generation, or the same permanently closed connection. */
  eraseHomeSources(
    personId: string,
    erased: { source: string } | { connectionId: string }
  ): void {
    this.#own.object(personId);
    if (this.#own.erasing()) {
      return;
    }
    if ("source" in erased) {
      this.#invalidateHome(personId, eq(homeSources.source, erased.source));
    } else {
      const group = `sync:${erased.connectionId}`;
      this.#invalidateHome(
        personId,
        sql`${homeSources.source} = ${group} OR instr(${homeSources.source}, ${`${group}/`}) = 1`
      );
    }
  }

  #invalidateHome(personId: string, match: SQL): void {
    this.#ctx.storage.transactionSync(() => {
      // Even if there is no cached match, the very first refresh may
      // already have read the item. Publish compares this claim in SQL.
      this.#db
        .update(homeBriefs)
        .set({ claim: null, claimedAt: null })
        .where(isNotNull(homeBriefs.claim))
        .run();
      const removed = this.#db.select().from(homeSources).where(match).all();
      if (!removed.length) {
        return;
      }
      const decisions = removed
        .filter(({ kind }) => kind === "decision")
        .map(({ item }) => item);
      const cards = new Set(
        removed.filter(({ kind }) => kind === "entry").map(({ item }) => item)
      );
      this.#db
        .delete(homeBriefThreads)
        .where(inList(homeBriefThreads.threadKey, decisions))
        .run();
      this.#db
        .delete(homeCards)
        .where(inList(homeCards.cardKey, [...cards]))
        .run();
      pruneAttachments(
        this.#ctx.storage.kv,
        Date.now(),
        (key) => !cards.has(key)
      );
      // One that can't be read may hold what is erased: all of it goes.
      const { brief } = this.#keptBrief(personId);
      this.#db
        .update(homeBriefs)
        .set(
          brief === null
            ? { brief: null, madeBy: null }
            : { brief: JSON.stringify(withoutHomeSources(brief, removed)) }
        )
        .run();
      // Every dependency of what went, so no later brief carries it on.
      this.#db.run(sql`DELETE FROM home_sources WHERE (item, kind) IN (
        SELECT item, kind FROM home_sources WHERE ${match}
      )`);
    });
  }

  /**
   * The brief kept for `personId` (`home_briefs`), none before the first
   * or when what is kept can't be read, and whether a run's claim to make
   * the next one still holds (`homeBriefClaimMs`).
   */
  async homeBrief(personId: string) {
    await this.#reconcileHome(personId);
    return this.#keptBrief(personId);
  }

  /** Whether a brief is being made for `personId` now: the page asks it over and over. */
  makingHomeBrief(personId: string): boolean {
    this.#own.personal(personId);
    const row = this.#db
      .select({ claimedAt: homeBriefs.claimedAt })
      .from(homeBriefs)
      .where(eq(homeBriefs.id, 1))
      .get();
    return row !== undefined && isMaking(row);
  }

  #keptBrief(personId: string): {
    brief: HomeBrief | null;
    making: boolean;
  } {
    this.#own.personal(personId);
    const row = this.#db
      .select()
      .from(homeBriefs)
      .where(eq(homeBriefs.id, 1))
      .get();
    if (row === undefined) {
      return { brief: null, making: false };
    }
    const making = isMaking(row);
    if (row.brief === null) {
      return { brief: null, making };
    }
    try {
      const parsed = homeBriefSchema.safeParse(JSON.parse(row.brief));
      if (parsed.success) {
        return { brief: parsed.data, making };
      }
    } catch {
      // Read as none below.
    }
    // A brief is made again at a press: one that can't be read is none.
    log.warn("home.brief_unread", { workspace: this.#ctx.id.name });
    return { brief: null, making };
  }

  /**
   * Cached per-thread triage decisions (`home_brief_threads`) still within
   * `homeBriefMailWindowMs`: avoids re-sending unchanged mail threads to the
   * model on repeated "Look again" or background auto-refresh runs. Any row
   * that fails validation is skipped silently (treated as a cache miss).
   */
  async homeBriefThreads(personId: string): Promise<HomeBriefThreadDecision[]> {
    await this.#reconcileHome(personId);
    this.#own.personal(personId);
    const rows = this.#db
      .select()
      .from(homeBriefThreads)
      .where(threadStands(Date.now()))
      .all();
    const cached: HomeBriefThreadDecision[] = [];
    for (const row of rows) {
      try {
        const entry: unknown =
          row.verdict === "reply" && row.entryJson !== null
            ? JSON.parse(row.entryJson)
            : null;
        const candidate = {
          threadKey: row.threadKey,
          fingerprint: row.fingerprint,
          verdict: row.verdict,
          entry,
        };
        const parsed = homeBriefThreadDecisionSchema.safeParse(candidate);
        if (parsed.success) {
          cached.push(parsed.data);
        }
      } catch {
        // Corrupt or legacy cache row: treated as a miss.
      }
    }
    return cached;
  }

  /**
   * Takes the claim to make `personId`'s next brief as `claim`, if no
   * other run holds one that still holds: found and taken in the one
   * statement, so of two presses at once only one runs. A claim older
   * than `homeBriefClaimMs` is a run that stopped without letting go (its
   * Worker went), and is taken over. Whether they are still a member is
   * the caller's to check (home-rpc.ts).
   */
  async claimHomeBrief(personId: string, claim: string): Promise<boolean> {
    await this.#reconcileHome(personId);
    const now = Date.now();
    const taken = this.#db
      .insert(homeBriefs)
      .values({ id: 1, claim, claimedAt: new Date(now) })
      .onConflictDoUpdate({
        target: homeBriefs.id,
        set: { claim, claimedAt: new Date(now) },
        setWhere: or(
          isNull(homeBriefs.claim),
          lte(homeBriefs.claimedAt, new Date(now - homeBriefClaimMs))
        ),
      })
      .returning({ id: homeBriefs.id })
      .all();
    return taken.length > 0;
  }

  /**
   * Atomically claims a debounced background auto-refresh of `personId`'s Home
   * brief, returning why it was not claimed so the caller (`home.auto_refresh`)
   * can drop ineligible users or reschedule cooldown/busy users without losing
   * mail that arrived during the cooldown window:
   * - `ineligible`: they never made a Home brief nor saved Home preferences;
   * - `busy`: another run holds a live claim (`retryAt` in one minute);
   * - `cooldown`: within `minIntervalMs` of `auto_refreshed_at` (`retryAt` at
   *   `auto_refreshed_at + minIntervalMs`);
   * - `claimed`: claim taken and `auto_refreshed_at` stamped to `now`.
   * Never blocks manual "Look again" (`claimHomeBrief`).
   */
  async claimAutoHomeBrief(
    personId: string,
    claim: string,
    minIntervalMs: number = homeBriefAutoMinIntervalMs,
    now: number = Date.now()
  ): Promise<AutoBriefClaim> {
    await this.#reconcileHome(personId);
    const claimCutoff = new Date(now - homeBriefClaimMs);
    const autoCutoff = new Date(now - minIntervalMs);
    return this.#ctx.storage.transactionSync((): AutoBriefClaim => {
      const existing = this.#db
        .select({
          claim: homeBriefs.claim,
          claimedAt: homeBriefs.claimedAt,
          autoRefreshedAt: homeBriefs.autoRefreshedAt,
        })
        .from(homeBriefs)
        .where(eq(homeBriefs.id, 1))
        .get();
      if (existing === undefined) {
        const hasPrefs =
          this.#db
            .select({ id: homePreferences.id })
            .from(homePreferences)
            .where(eq(homePreferences.id, 1))
            .get() !== undefined;
        if (!hasPrefs) {
          return { status: "ineligible" };
        }
      }
      if (
        existing?.claim !== null &&
        existing?.claimedAt !== null &&
        existing !== undefined &&
        existing.claimedAt.getTime() > claimCutoff.getTime()
      ) {
        return { status: "busy", retryAt: now + 60_000 };
      }
      if (
        existing?.autoRefreshedAt !== null &&
        existing !== undefined &&
        existing.autoRefreshedAt.getTime() > autoCutoff.getTime()
      ) {
        return {
          status: "cooldown",
          retryAt: existing.autoRefreshedAt.getTime() + minIntervalMs,
        };
      }
      const taken = this.#db
        .insert(homeBriefs)
        .values({
          id: 1,
          claim,
          claimedAt: new Date(now),
          autoRefreshedAt: new Date(now),
        })
        .onConflictDoUpdate({
          target: homeBriefs.id,
          set: {
            claim,
            claimedAt: new Date(now),
            autoRefreshedAt: new Date(now),
          },
          setWhere: and(
            or(
              isNull(homeBriefs.claim),
              lte(homeBriefs.claimedAt, claimCutoff)
            ),
            or(
              isNull(homeBriefs.autoRefreshedAt),
              lte(homeBriefs.autoRefreshedAt, autoCutoff)
            )
          ),
        })
        .returning({ id: homeBriefs.id })
        .all();
      return taken.length > 0
        ? { status: "claimed" }
        : { status: "busy", retryAt: now + 60_000 };
    });
  }

  /**
   * Keeps `brief` as `personId`'s brief in place of the last, persists the
   * run's per-thread triage cache (`threadDecisions`), prunes stale cache rows
   * older than `homeBriefMailWindowMs`, and lets go of the claim, if `claim`
   * is still the claim held and their Home choices are still at `choices`, the
   * version the run read them at: a run whose claim lapsed and was taken over
   * keeps nothing (`lapsed`), and one made for choices saved again since keeps
   * nothing and lets go of its claim (`changed`), both in the one transaction.
   */
  async publishHomeBrief(
    personId: string,
    claim: string,
    brief: unknown,
    choices: unknown,
    threadDecisions: unknown = [],
    reads: HomeSourceRead[] = []
  ): Promise<
    { status: "kept"; itemIds: string[] } | { status: "lapsed" | "changed" }
  > {
    this.#own.personal(personId);
    const parsed = homeBriefSchema.parse(brief);
    const madeFor = homePreferencesVersionSchema.parse(choices);
    const decisions = z
      .array(homeBriefThreadDecisionSchema)
      .parse(threadDecisions);
    await this.#reconcileHome(personId);
    const prior = this.#db
      .select({ source: homeSources.source, item: homeSources.item })
      .from(homeSources)
      .where(
        and(
          eq(homeSources.kind, "decision"),
          inList(homeSources.item, [
            ...parsed.entries.flatMap(homeThreadKeys),
            ...decisions.flatMap(({ threadKey, entry }) =>
              entry ? homeThreadKeys(entry) : [threadKey]
            ),
          ])
        )
      )
      .all();
    const uses = homeSourceUses(parsed, decisions, reads, prior);
    const states = await cardStatesOf(parsed);
    // A restore can also revive a claim from before the first publish.
    // Reject a replay even when the snapshot had no source rows to check.
    const erased = await this.#own.erasedSources(personId, [
      ...new Set(uses.map(({ source }) => source)),
    ]);
    this.#own.personal(personId);
    if (erased.length) {
      this.releaseHomeBrief(personId, claim);
      return { status: "lapsed" };
    }
    const outcome = this.#ctx.storage.transactionSync(
      (): "kept" | "lapsed" | "changed" => {
        let now: number | null = null;
        try {
          now = this.#keptHomePreferences().version;
        } catch {
          // Unreadable: not the choices it was made for.
        }
        if (now !== madeFor) {
          this.#letGo(claim);
          return "changed";
        }
        const kept = this.#db
          .update(homeBriefs)
          .set({
            brief: JSON.stringify(parsed),
            madeBy: claim,
            claim: null,
            claimedAt: null,
          })
          .where(and(eq(homeBriefs.id, 1), eq(homeBriefs.claim, claim)))
          .returning({ id: homeBriefs.id })
          .all();
        if (kept.length === 0) {
          return "lapsed";
        }
        const updatedAt = new Date();
        for (const { threadKey, fingerprint, verdict, entry } of decisions) {
          const values = {
            fingerprint,
            verdict,
            entryJson: entry === null ? null : JSON.stringify(entry),
            updatedAt,
          };
          this.#db
            .insert(homeBriefThreads)
            .values({ threadKey, ...values })
            .onConflictDoUpdate({
              target: homeBriefThreads.threadKey,
              set: values,
            })
            .run();
        }
        this.#db
          .delete(homeBriefThreads)
          .where(not(threadStands(updatedAt.getTime())))
          .run();
        this.#db
          .delete(homeSources)
          .where(
            or(
              ne(homeSources.kind, "decision"),
              inList(
                homeSources.item,
                decisions.map(({ threadKey }) => threadKey)
              ),
              sql`${homeSources.item} NOT IN (SELECT thread_key FROM home_brief_threads)`
            )
          )
          .run();
        this.#db.run(sql`INSERT OR IGNORE INTO home_sources (source, item, kind)
          SELECT value ->> 'source', value ->> 'item', value ->> 'kind' FROM json_each(${JSON.stringify(uses)})`);
        // A new generation can reuse a stable thread key. A prepared
        // reply (or a claim to prepare it) belongs only to its old state.
        this.#db.run(sql`DELETE FROM home_cards WHERE (card_key, state) NOT IN (
          SELECT value ->> 0, value ->> 1 FROM json_each(${JSON.stringify([...states])})
        )`);
        const liveKeys = new Set(
          this.#db
            .select({ key: homeCards.cardKey })
            .from(homeCards)
            .all()
            .map(({ key }) => key)
        );
        pruneAttachments(this.#ctx.storage.kv, Date.now(), (key) =>
          liveKeys.has(key)
        );
        return "kept";
      }
    );
    if (outcome !== "kept") {
      return { status: outcome };
    }
    const itemIds = await Promise.all(
      parsed.entries.map(async (entry) => await this.#briefItemId(entry.key))
    );
    return { status: "kept", itemIds };
  }

  /**
   * Lets go of `claim`, if it is still the claim held, and keeps the last
   * brief as it was: a run that failed. With no brief kept, the row the
   * claim made goes too.
   */
  releaseHomeBrief(personId: string, claim: string): void {
    this.#own.personal(personId);
    this.#ctx.storage.transactionSync(() => {
      this.#letGo(claim);
    });
  }

  /**
   * Lets go of `claim`, as `releaseHomeBrief`, inside the caller's transaction.
   * Preserves `auto_refreshed_at` even when no brief has been published yet, so
   * a failing auto-refresh for a prefs-only user still respects its cooldown.
   */
  #letGo(claim: string): void {
    this.#db
      .delete(homeBriefs)
      .where(
        and(
          eq(homeBriefs.claim, claim),
          isNull(homeBriefs.brief),
          isNull(homeBriefs.autoRefreshedAt)
        )
      )
      .run();
    this.#db
      .update(homeBriefs)
      .set({ claim: null, claimedAt: null })
      .where(eq(homeBriefs.claim, claim))
      .run();
  }

  /**
   * Deletes the brief the run that held `claim` made, if it is still the
   * brief kept, and nothing else: not a brief another run made since, nor
   * a claim one holds. Once core can't read whether `personId`'s erasure
   * was recorded as that run kept it (home-refresh.ts), so they make it again.
   * Only in their own object; refused nowhere else, even while it is being
   * erased.
   */
  forgetHomeBrief(personId: string, claim: string): void {
    this.#own.object(personId);
    this.#ctx.storage.transactionSync(() => {
      const forgotten = this.#db
        .update(homeBriefs)
        .set({ brief: null, madeBy: null })
        .where(eq(homeBriefs.madeBy, claim))
        .returning({ id: homeBriefs.id })
        .all();
      if (forgotten.length > 0) {
        this.#db.delete(homeBriefThreads).run();
        this.#db.delete(homeSources).run();
        this.#db.delete(homeCards).run();
        pruneAttachments(this.#ctx.storage.kv, Date.now(), () => false);
      }
      this.#db
        .delete(homeBriefs)
        .where(
          and(
            isNull(homeBriefs.brief),
            isNull(homeBriefs.claim),
            isNull(homeBriefs.autoRefreshedAt)
          )
        )
        .run();
    });
  }

  /**
   * Deletes what `parts` name of `personId`'s Home: their choices, with the
   * language they have it in, their brief or both. Once core finds their
   * erasure was recorded as it wrote them (home-refresh.ts), so a write
   * that landed after this object was emptied leaves nothing of them. Only
   * in their own object; refused nowhere else, even while it is being
   * erased.
   */
  forgetHome(personId: string, parts: readonly HomePart[]): void {
    this.#own.object(personId);
    const forget = new Set(parts);
    this.#ctx.storage.transactionSync(() => {
      if (forget.has("preferences")) {
        this.#db.delete(homePreferences).run();
        this.#ctx.storage.kv.delete(homeLanguageKey);
      }
      if (forget.has("brief")) {
        this.#db.delete(homeBriefs).run();
        this.#db.delete(homeBriefThreads).run();
        this.#db.delete(homeSources).run();
        this.#db.delete(homeCards).run();
        this.#db.delete(homeSpend).run();
        pruneAttachments(this.#ctx.storage.kv, Date.now(), () => false);
      }
    });
  }
}
