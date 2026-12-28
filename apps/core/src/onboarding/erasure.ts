import type { AuditActor } from "@grasp-os/shared/audit";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import { normalizedEmail } from "../auth/erased-people.ts";
import {
  askedAbout,
  erasedAddresses,
  leftAddresses,
  links,
  mailOutbox,
  people,
} from "../db/onboarding/schema.ts";

// Erasing a person from the onboarding's list, in its object's SQLite
// (store.ts): their entries lose their addresses, their link closes for
// good, and each address stays out of the list, by its keyed hash, until an
// admin releases it.

/** What an erasure takes from the store it is part of (store.ts). */
export interface ErasureHost {
  /**
   * The keyed hash erasure keeps of `address` (auth/erased-people.ts
   * `emailHashOf`).
   */
  hashOf: (address: string) => Promise<string>;
  /** Whose interview belongs to `account` now, if anyone's. */
  personOfAccount: (account: string) => string | null;
  /** Whoever core erased whose entry is still on the list. */
  erasedPeople: () => Set<string>;
  /**
   * Deletes `person`'s interview, in the caller's transaction: what is to
   * be forgotten after it (`afterForget`).
   */
  deleteInterview: (person: string, now: string) => string[];
  /** Forgets, once a transaction is through, what it no longer keeps. */
  afterForget: (forgetting: readonly string[]) => Promise<void>;
  /** Notes, in the caller's transaction, that `by` released an address. */
  noteReleased: (by: AuditActor) => void;
  /** Sends what was noted to the audit log. */
  deliverAudit: () => void;
}

/** The erasing of people from the list, in the onboarding's object's storage. */
export class OnboardingErasure {
  readonly #storage: DurableObjectStorage;
  readonly #db: DrizzleSqliteDODatabase;
  readonly #host: ErasureHost;

  constructor(
    storage: DurableObjectStorage,
    db: DrizzleSqliteDODatabase,
    host: ErasureHost
  ) {
    this.#storage = storage;
    this.#db = db;
    this.#host = host;
  }

  /**
   * Moves the addresses kept for `from` from entries that left the list
   * (`leftAddresses`) to `to`, the same person's account now, in the
   * caller's transaction: whoever erases `to` finds them.
   */
  moveLeftAddresses(from: string, to: string): void {
    this.#db
      .insert(leftAddresses)
      .select(
        this.#db
          .select({
            userId: sql`${to}`.as("user_id"),
            hash: leftAddresses.hash,
          })
          .from(leftAddresses)
          .where(sql`${leftAddresses.userId} = ${from}`)
      )
      .onConflictDoNothing()
      .run();
    this.#db.delete(leftAddresses).where(eq(leftAddresses.userId, from)).run();
  }

  /**
   * Takes whoever core erases as `account`
   * (organization/erasure/person-erasure.ts) off the list's addresses, in one
   * transaction (GRA-2111): their entries, found by the account their link
   * belongs to (GRA-1790) and, with `hash`, by every address that hashes to it
   * (auth/erased-people.ts `emailHashOf`), whatever the list has since. Their
   * addresses the store still has (`hash`, and those of the entry and link
   * their account holds; not one on an entry taken off the list before,
   * GRA-2194) go from the store: from their entries, from mail to it and from
   * any link's record of having gone to it. Each entry stays, the company's
   * (D5), without its address; its link is closed for good (`links.erased_at`,
   * a closed one made where none went out), its interview goes, and so do its
   * code, what it was asked about and every mail about it, sent or not. An
   * entry whose link another account opened only loses the address: the
   * interview is that account's (GRA-1790). Each address stays out
   * (`erasedAddresses`, under `account`), so no save writes it again
   * until an admin releases it (GRA-2189). One an admin released for this
   * erasure already was released after this attempt began: it writes
   * nothing by it. How many entries it found.
   */
  async eraseEntries(account: string, hash: string | null): Promise<number> {
    // A transaction can't wait on a hash: they are made first, and made
    // again when an address came into the store meanwhile, so the erasure
    // misses nothing written as it hashed.
    const hashes = await this.hashesOf(this.addressesHeld());
    const hashOf = (address: string | null | undefined): string | undefined =>
      address === null || address === undefined
        ? undefined
        : hashes.get(normalizedEmail(address));
    const now = new Date().toISOString();
    const done = this.#storage.transactionSync(() => {
      if (
        this.addressesHeld().some(
          (address) => !hashes.has(normalizedEmail(address))
        )
      ) {
        return null;
      }
      const owned = this.#host.personOfAccount(account);
      const listed = this.#db
        .select({ id: people.id, email: people.email })
        .from(people)
        .all();
      const [ownedLink] = this.#db
        .select({ sentToEmail: links.sentToEmail })
        .from(links)
        .where(eq(links.userId, account))
        .all();
      // With those of entries that left the list after its link was
      // opened (`keepLeftAddresses`): moved into the ones kept out, and
      // gone from where they waited.
      const left = this.#db
        .delete(leftAddresses)
        .where(eq(leftAddresses.userId, account))
        .returning({ hash: leftAddresses.hash })
        .all()
        .map(({ hash: each }) => each);
      const erasing = this.#keepOut(
        [
          hash ?? undefined,
          hashOf(listed.find(({ id }) => id === owned)?.email),
          hashOf(ownedLink?.sentToEmail),
          ...left,
        ].filter((each) => each !== undefined),
        account
      );
      const theirs = (address: string): boolean => {
        const each = hashOf(address);
        return each !== undefined && erasing.has(each);
      };
      let found = 0;
      let closed = 0;
      const forgetting: string[] = [];
      for (const { id, email } of listed) {
        if (id === owned || theirs(email)) {
          found += 1;
          // Their erasure takes their name and job off the entry too; it
          // stays in its team, so the counts stay right. Only here: an
          // entry a save gives an address kept out (`keptOff`) keeps the
          // name the list gave it.
          this.#db
            .update(people)
            .set({ name: "", title: "" })
            .where(eq(people.id, id))
            .run();
          const entry = this.eraseEntry(id, account, now);
          closed += entry.erased === "closed" ? 1 : 0;
          forgetting.push(...entry.forgetting);
        }
      }
      this.#forgetAddresses(theirs);
      if (found > 0 && hash !== null) {
        this.#db
          .update(erasedAddresses)
          .set({ matched: true })
          .where(
            and(
              eq(erasedAddresses.hash, hash),
              eq(erasedAddresses.userId, account)
            )
          )
          .run();
      }
      return { found, closed, forgetting };
    });
    if (done === null) {
      return await this.eraseEntries(account, hash);
    }
    if (done.closed > 0) {
      this.#host.deliverAudit();
      await this.#host.afterForget(done.forgetting);
    }
    return done.found;
  }

  /**
   * Erases entry `person`, in the caller's transaction, for `eraseEntries`
   * or a save that brings an address kept out (`keptOff`): without its
   * address, and, unless an account other than `account` (any, for null)
   * holds its link, that link closed for good (one made closed where none
   * went out), its interview, code, what it was asked about and mail
   * about it gone. Every link on it went to an address of the erased
   * person's: none is released while their erasure's step is still to
   * run (organization/erasure/person-erasure.ts `releaseAddress`). Whether it
   * took only the address, or closed a link that held an interview.
   */
  eraseEntry(
    person: string,
    account: string | null,
    now: string
  ): { erased: "address" | "closed"; forgetting: string[] } {
    const [link] = this.#db
      .select()
      .from(links)
      .where(eq(links.person, person))
      .all();
    this.#db
      .update(people)
      .set({ email: "" })
      .where(eq(people.id, person))
      .run();
    // A link someone else's account opened is theirs (GRA-1790), and so is
    // its interview: only the address that was the erased person's goes.
    if (link !== undefined && link.userId !== null && link.userId !== account) {
      return { erased: "address", forgetting: [] };
    }
    let erased: "address" | "closed" = "address";
    let forgetting: string[] = [];
    if (link === undefined) {
      // No link went out to them: one closed for good, as an erased link
      // is (deleted and erased), so no link, reminder or mail goes.
      this.#db
        .insert(links)
        .values({ person, sentAt: now, deletedAt: now, erasedAt: now })
        .run();
    } else if (link.erasedAt === null) {
      this.#db
        .update(links)
        .set({ userId: null, sentToEmail: null, erasedAt: now })
        .where(eq(links.person, person))
        .run();
      forgetting = this.#host.deleteInterview(person, now);
      erased = "closed";
    }
    this.#db.delete(askedAbout).where(eq(askedAbout.person, person)).run();
    this.#db.delete(mailOutbox).where(eq(mailOutbox.about, person)).run();
    return { erased, forgetting };
  }

  /**
   * For `eraseEntries`, in its transaction: mail to an address that is
   * `theirs`, and any link's record of having gone to one.
   */
  #forgetAddresses(theirs: (address: string) => boolean): void {
    for (const { key, to } of this.#db
      .select({ key: mailOutbox.key, to: mailOutbox.to })
      .from(mailOutbox)
      .all()) {
      if (theirs(to)) {
        this.#db.delete(mailOutbox).where(eq(mailOutbox.key, key)).run();
      }
    }
    for (const { person, sentToEmail } of this.#db
      .select({ person: links.person, sentToEmail: links.sentToEmail })
      .from(links)
      .where(isNotNull(links.sentToEmail))
      .all()) {
      if (sentToEmail !== null && theirs(sentToEmail)) {
        this.#db
          .update(links)
          .set({ sentToEmail: null })
          .where(eq(links.person, person))
          .run();
      }
    }
  }

  /**
   * Keeps the addresses of `person`, an entry leaving the list, under the
   * account that opened its link (`leftAddresses`, GRA-2194), in the
   * caller's transaction, by the hashes made before it: the entry's
   * (`email`, as the list had it) and the one its link went to. Leaving
   * deletes the link, the one tie between them and the account, so an
   * erasure of the account later still finds them (`eraseEntries`). None
   * for a link no account opened: nothing shows whose address it was.
   */
  keepLeftAddresses(
    person: string,
    email: string | undefined,
    hashes: ReadonlyMap<string, string>
  ): void {
    const [link] = this.#db
      .select({ userId: links.userId, sentToEmail: links.sentToEmail })
      .from(links)
      .where(eq(links.person, person))
      .all();
    if (link === undefined || link.userId === null) {
      return;
    }
    for (const address of [email, link.sentToEmail]) {
      const folded = normalizedEmail(address ?? "");
      if (folded === "") {
        continue;
      }
      const hash = hashes.get(folded);
      if (hash === undefined) {
        throw new Error(
          "An address of an entry leaving the list was not hashed"
        );
      }
      this.#db
        .insert(leftAddresses)
        .values({ userId: link.userId, hash })
        .onConflictDoNothing()
        .run();
    }
  }

  /**
   * Keeps out each of `hashes`, the addresses of the person core erases as
   * `userId`, in the caller's transaction (`erasedAddresses`): which of
   * them this attempt erases by. One kept out for them that an admin
   * released was released after this attempt began (a release waits for
   * their erasure's step, organization/erasure/person-erasure.ts
   * `releaseAddress`): it is left released, and nothing is erased by it. One
   * released for someone else is kept out for them now, the address having come
   * to them since.
   */
  #keepOut(hashes: readonly string[], userId: string): Set<string> {
    const erasing = new Set<string>();
    for (const hash of hashes) {
      const [row] = this.#db
        .select()
        .from(erasedAddresses)
        .where(eq(erasedAddresses.hash, hash))
        .all();
      if (row?.released === true && row.userId === userId) {
        continue;
      }
      if (row === undefined || row.released) {
        this.#db
          .insert(erasedAddresses)
          .values({ hash, userId, released: false })
          .onConflictDoUpdate({
            target: erasedAddresses.hash,
            // Kept out for someone else now: whether an entry was found by
            // it was the one before's (`matchedBefore`).
            set: { userId, released: false, matched: false },
          })
          .run();
      }
      erasing.add(hash);
    }
    return erasing;
  }

  /**
   * Whether an erasure of `userId` found an entry on the list by the
   * address that hashes to `hash` (`eraseEntries`): once it did, a later
   * attempt finds none, as that one closed it.
   */
  matchedBefore(hash: string, userId: string): boolean {
    return (
      this.#db
        .select({ hash: erasedAddresses.hash })
        .from(erasedAddresses)
        .where(
          and(
            eq(erasedAddresses.hash, hash),
            eq(erasedAddresses.userId, userId),
            eq(erasedAddresses.matched, true)
          )
        )
        .all().length > 0
    );
  }

  /**
   * Whom the address that hashes to `hash` is kept out for, by their ID
   * (`erasedAddresses`): for core to hold a release of it while their
   * erasure's step is still to finish (organization/erasure/person-erasure.ts).
   * Null when it isn't kept out.
   */
  keptOutFor(hash: string): string | null {
    const [row] = this.#db
      .select({ userId: erasedAddresses.userId })
      .from(erasedAddresses)
      .where(
        and(eq(erasedAddresses.hash, hash), eq(erasedAddresses.released, false))
      )
      .all();
    return row?.userId ?? null;
  }

  /**
   * Lets the address that hashes to `hash` onto the list again, as core
   * asks once an admin released it (organization/erasure/person-erasure.ts
   * `releaseAddress`): kept as released, so an attempt of the erasure it was
   * kept out for still under way writes nothing by it (`#keepOut`). A release
   * waits for that erasure's step, which keeps the hash, so the row is there
   * for every address core releases. Recorded as `by`'s when given: for an
   * address only the store kept out, whose release core's own record
   * doesn't cover. Only while it is still kept out for `of`, the erased
   * person core checked the release against, never for anyone else.
   * Entries an erasure closed stay as they are until an admin takes them
   * off the list. Whether the store kept it out.
   */
  releaseAddress(hash: string, of: string, by: AuditActor | null): boolean {
    const held = this.#storage.transactionSync(() => {
      const released =
        this.#db
          .update(erasedAddresses)
          .set({ released: true })
          .where(
            and(
              eq(erasedAddresses.hash, hash),
              eq(erasedAddresses.released, false),
              eq(erasedAddresses.userId, of)
            )
          )
          .returning({ hash: erasedAddresses.hash })
          .all().length > 0;
      if (released && by !== null) {
        this.#host.noteReleased(by);
      }
      return released;
    });
    if (held && by !== null) {
      this.#host.deliverAudit();
    }
    return held;
  }

  /**
   * Which of `listed` a save writes without an address, in the caller's
   * transaction, by the hashes made before it (`hashesOf`): an entry an
   * erasure closed (`links.erased_at`), whatever address the save brings
   * it (a page opened before the erasure, GRA-2107), and one whose address
   * is kept out and not released (a staff file uploaded again).
   */
  keptOff(
    listed: readonly { id: string; email: string }[],
    hashes: ReadonlyMap<string, string>
  ): Set<string> {
    const closed = this.#host.erasedPeople();
    const kept = new Set(
      this.#db
        .select({ hash: erasedAddresses.hash })
        .from(erasedAddresses)
        .where(eq(erasedAddresses.released, false))
        .all()
        .map(({ hash }) => hash)
    );
    const off = new Set<string>();
    for (const { id, email } of listed) {
      const address = normalizedEmail(email);
      const hash = hashes.get(address);
      if (address !== "" && hash === undefined) {
        throw new Error("An address on the list was not hashed");
      }
      if (closed.has(id) || (hash !== undefined && kept.has(hash))) {
        off.add(id);
      }
    }
    return off;
  }

  /** Every address the store holds: on the list, on links and in mail. */
  addressesHeld(): string[] {
    return [
      ...this.#db
        .select({ email: people.email })
        .from(people)
        .all()
        .map(({ email }) => email),
      ...this.#db
        .select({ sentToEmail: links.sentToEmail })
        .from(links)
        .where(isNotNull(links.sentToEmail))
        .all()
        .flatMap(({ sentToEmail }) =>
          sentToEmail === null ? [] : [sentToEmail]
        ),
      ...this.#db
        .selectDistinct({ to: mailOutbox.to })
        .from(mailOutbox)
        .all()
        .map(({ to }) => to),
    ].filter((address) => normalizedEmail(address) !== "");
  }

  /**
   * The keyed hash erasure keeps of each address in `addresses`
   * (auth/erased-people.ts `emailHashOf`), by the address as it compares them
   * (`normalizedEmail`): made before a transaction, which can't wait on one.
   */
  async hashesOf(addresses: readonly string[]): Promise<Map<string, string>> {
    const folded = new Set(
      addresses.map(normalizedEmail).filter((address) => address !== "")
    );
    return new Map(
      await Promise.all(
        [...folded].map(
          async (address) =>
            [address, await this.#host.hashOf(address)] as const
        )
      )
    );
  }
}
