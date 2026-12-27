import type { AuditActor } from "@grasp-os/shared/audit";
import { log } from "@grasp-os/shared/log";
import { opportunityDeckSchema } from "@grasp-os/shared/opportunity-deck";
import type {
  AdminDeckView,
  OpportunityDeck,
} from "@grasp-os/shared/opportunity-deck";
import { z } from "zod";

// The opportunity deck as the onboarding's store (store.ts) keeps it:
// staff ask for one, the store's alarm puts it together
// (opportunity-deck.ts), and what it was made from being erased, or having
// changed, takes it out of use.

/**
 * The KV keys of the opportunity deck (`@grasp-os/shared/opportunity-deck`):
 * the last one put together, the staff member's ask the alarm owes (by
 * email, since when, the purge mark it began at, and when the alarm began
 * putting it together), why the last attempt was held back, the
 * fingerprint of what the last one was made from (`view`), and how many
 * were asked today. A purge, and any erasure it may rest on, drops all but
 * the count (`forget`).
 */
const deckKey = "opportunity_deck";
const deckOwedKey = "opportunity_deck_owed";
const deckHeldKey = "opportunity_deck_held";
const deckSourcesKey = "opportunity_deck_sources";
const deckAsksKey = "opportunity_deck_asks";

/** The deck's ask, as the alarm owes it (`deckOwedKey`). */
const deckOwedSchema = z.strictObject({
  email: z.string(),
  since: z.string(),
  mark: z.int(),
  /** When the alarm began putting it together; none before it did. */
  started: z.string().nullable().default(null),
});

/** How many decks were asked for on `day` (`deckAsksKey`). */
const deckAsksSchema = z.strictObject({ day: z.string(), count: z.int() });

/**
 * The most decks asked for in a day: each is up to a dozen calls of the
 * map's model on Grasp's key (opportunity-deck.ts), and nothing else
 * bounds how often staff ask.
 */
const decksPerDay = 3;

/**
 * The longest one alarm runs, as Cloudflare cuts an alarm handler off
 * (15 minutes of wall time), and a minute: a deck begun longer ago and not
 * done was cut off, by that or a restart (`next`).
 */
const deckAttemptMs = 16 * 60 * 1000;

/** Why the last deck was held back (`deckHeldKey`). */
const deckHeldSchema = z.strictObject({
  at: z.string(),
  reasons: z.array(z.string()),
});

/** How the deck is put together for a staff member, by email (core's onboarding/opportunity-deck.ts). */
export type DeckMaker = (
  email: string
) => Promise<
  { deck: OpportunityDeck; sources: string } | { heldBack: string[] }
>;

/** What the deck takes from the store it is part of (store.ts). */
export interface DeckHost {
  /** How one is put together; none where the Worker gave the store none. */
  maker: () => DeckMaker | undefined;
  /** The purge mark now: another than at the ask, and what is made isn't kept. */
  purgeMark: () => number;
  /** Notes, in the caller's transaction, that `by` asked for one. */
  noteAsked: (by: AuditActor) => void;
  /** Sends what was noted to the audit log. */
  deliverAudit: () => void;
  /** Sets the alarm for `time` at the latest. */
  alarmBy: (time: number) => Promise<void>;
}

/** The opportunity deck, in the onboarding's object's storage. */
export class OnboardingDeck {
  readonly #storage: DurableObjectStorage;
  readonly #host: DeckHost;

  constructor(storage: DurableObjectStorage, host: DeckHost) {
    this.#storage = storage;
    this.#host = host;
  }

  /**
   * Forgets the opportunity deck, the ask owed and why the last was held
   * back: what it was put together from was erased or taken back (the
   * kickoff, someone's interview or a fact of it, the Brain's teams or a
   * shared document), and must not stay kept though nobody reads it again.
   * Any other change to what it rests on takes it out of use as it is read
   * (`view`). A deck being put together now is kept by nobody (`next`).
   * Staff ask again.
   */
  forget(): void {
    this.#storage.kv.delete(deckKey);
    this.#storage.kv.delete(deckSourcesKey);
    this.#storage.kv.delete(deckOwedKey);
    this.#storage.kv.delete(deckHeldKey);
  }

  /** Keeps why the deck asked for was held back (`deckHeldKey`). */
  #heldBack(reasons: readonly string[]): void {
    this.#storage.kv.put(deckHeldKey, {
      at: new Date().toISOString(),
      reasons: reasons.slice(0, 12).map((one) => one.slice(0, 800)),
    });
  }

  /**
   * Where the opportunity deck stands, as the admin shows it. Given what a
   * deck would be made from now (`sources`, core's opportunity-deck.ts
   * `deckSourcesFor`), the deck kept is shown only when it was made from
   * that: otherwise it is forgotten here, held back as `changed`.
   */
  view(sources?: string): AdminDeckView {
    if (
      sources !== undefined &&
      this.#storage.kv.get(deckKey) !== undefined &&
      this.#storage.kv.get(deckSourcesKey) !== sources
    ) {
      this.#storage.transactionSync(() => {
        this.#storage.kv.delete(deckKey);
        this.#storage.kv.delete(deckSourcesKey);
        this.#heldBack(["changed"]);
      });
    }
    const owed = deckOwedSchema.safeParse(this.#storage.kv.get(deckOwedKey));
    const kept = opportunityDeckSchema.safeParse(this.#storage.kv.get(deckKey));
    const held = deckHeldSchema.safeParse(this.#storage.kv.get(deckHeldKey));
    return {
      making: owed.success ? owed.data.since : null,
      madeAt: kept.success ? kept.data.at : null,
      deck: kept.success ? kept.data : null,
      heldBack: held.success ? held.data : null,
    };
  }

  /**
   * Owes the opportunity deck to the staff member `email`, for the alarm,
   * which puts it together (`next`): an ask while one is owed changes
   * nothing, and one past `decksPerDay` today is held back as
   * `daily_limit`. One audit event.
   */
  async ask(
    email: string,
    by: AuditActor,
    now: string = new Date().toISOString()
  ): Promise<AdminDeckView> {
    if (!deckOwedSchema.safeParse(this.#storage.kv.get(deckOwedKey)).success) {
      const day = now.slice(0, 10);
      const asks = deckAsksSchema.safeParse(this.#storage.kv.get(deckAsksKey));
      const count = asks.success && asks.data.day === day ? asks.data.count : 0;
      if (count >= decksPerDay) {
        this.#heldBack(["daily_limit"]);
        return this.view();
      }
      this.#storage.transactionSync(() => {
        this.#storage.kv.put(deckOwedKey, {
          email,
          since: now,
          mark: this.#host.purgeMark(),
          started: null,
        });
        this.#storage.kv.put(deckAsksKey, { day, count: count + 1 });
        this.#host.noteAsked(by);
      });
      this.#host.deliverAudit();
      await this.#host.alarmBy(Date.now());
    }
    return this.view();
  }

  /**
   * Puts the deck owed together, if one is (`ask`), and keeps it, or why
   * it was held back. Tried once: the ask notes when it began (`started`),
   * so one cut off on its way (an alarm out of time, a
   * restart) is held back as `cut_off` when the next alarm finds it, never
   * put together again on Grasp's key; a failure is held back too. A later
   * alarm is set for when it can't still run, so one cut off is found
   * though nothing else is due. Kept only while nothing was purged or
   * erased since it was asked. Staff ask again.
   */
  async next(): Promise<void> {
    const owed = deckOwedSchema.safeParse(this.#storage.kv.get(deckOwedKey));
    const make = this.#host.maker();
    if (!owed.success || make === undefined) {
      return;
    }
    if (owed.data.started !== null) {
      this.#storage.transactionSync(() => {
        this.#storage.kv.delete(deckOwedKey);
        this.#heldBack(["cut_off"]);
      });
      return;
    }
    const started = new Date().toISOString();
    this.#storage.kv.put(deckOwedKey, { ...owed.data, started });
    await this.#host.alarmBy(Date.parse(started) + deckAttemptMs);
    let outcome: Awaited<ReturnType<DeckMaker>>;
    try {
      outcome = await make(owed.data.email);
    } catch (error) {
      log.error("onboarding.opportunity_deck_failed", {
        error: error instanceof Error ? error.name : "unknown",
      });
      outcome = { heldBack: ["failed"] };
    }
    this.#storage.transactionSync(() => {
      const still = deckOwedSchema.safeParse(this.#storage.kv.get(deckOwedKey));
      if (
        !still.success ||
        still.data.started !== started ||
        still.data.mark !== this.#host.purgeMark()
      ) {
        return;
      }
      this.#storage.kv.delete(deckOwedKey);
      if ("deck" in outcome) {
        this.#storage.kv.put(deckKey, outcome.deck);
        this.#storage.kv.put(deckSourcesKey, outcome.sources);
        this.#storage.kv.delete(deckHeldKey);
      } else {
        this.#heldBack(outcome.heldBack);
      }
    });
  }
}
