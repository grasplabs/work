import type { BrainSignatures } from "./brain-catalog.ts";

export type BrainOperation = keyof BrainSignatures;

// The SDK sees immutable JSON. A request describes what a caller supplies,
// before the host fills in missing values. A result is what came out of
// the validator. Neither the store nor its validators run in App code.
type Immutable<Data> = { readonly [Key in keyof Data]: Immutable<Data[Key]> };
export type BrainInput<Name extends BrainOperation> = Immutable<
  Parameters<BrainSignatures[Name]["input"]["parse"]>[0]
>;
export type BrainOutput<Name extends BrainOperation> = Immutable<
  ReturnType<BrainSignatures[Name]["output"]["parse"]>
>;

/**
 * What to recall. Pass a question of at most 2,000 characters and a budget
 * of 1 to 32,000 tokens. An optional ISO 8601 date-time with offset reads
 * each source as of that millisecond, inclusive. For 14 March 2026 in
 * Amsterdam, pass the day's last millisecond, `2026-03-14T23:59:59.999+01:00`.
 */
export type BrainRecall = BrainInput<"recall">;

/**
 * How recall found a passage: as the question wrote one of its IDs or
 * quoted phrases (`exact`), by its telling words in any form (`words`), by
 * its commonest words alone (`stop words`), which is no answer by itself,
 * or by meaning alone (`meaning`).
 */
export type BrainFound = BrainPackItem["found"];

/**
 * A passage of a pack, cited by its source (what kind of thing added it,
 * `producer`: an upload, a chat, a person's direct message with the
 * assistant in a chat app (`channel`), a run, the company's vision from the
 * onboarding's kickoff, the company's teams from its staff list, or what
 * agents read through a shared connection (`connected`), and its `id`), the
 * source's version and the passage's place in it, from 0: the part that
 * best answers the question, or the whole passage (`whole`).
 */
export type BrainPackItem = BrainPack["items"][number];

/**
 * What answers the question, best first, within the budget: from an App,
 * what everyone in the company may read and, when the App's permission to
 * read the Brain names teams, what those teams may read, of the teams the
 * person the call is for is in; from a workflow, only what everyone in the
 * company may read; from a chat's code, what that person's teams may read
 * in their own chat in Grasp, in a turn they started, unless they chose
 * a company-only chat or are building an App, workflow, agent or connector.
 * In those chats and elsewhere, only what everyone in the company may read.
 * Never anyone's private chats or personal files. Then the parts of the
 * question nothing it may read holds (`notFound`), and whether the budget
 * left out or shortened a passage found (`truncated`).
 */
export type BrainPack = BrainOutput<"recall">;

// Skills, beside recall: an App's action (`ctx.brain.skills`) and a
// workflow's step (`ctx.brain.<alias>.skills`) select and read the same
// skills a chat's code does (the `skills` API): Grasp's own and the
// company's. A skill is guidance; it grants nothing.

/**
 * A skill at one version, as a selection names it, Grasp's own (`grasp`)
 * or the company's (`company`): keep it for the whole task, and read that
 * version.
 */
export type BrainSkill = BrainOutput<"skills.select">["skills"][number];

/** A skill at its version, whole: its `SKILL.md`. */
export type BrainSkillText = BrainOutput<"skills.read">;

// Entities, beside recall: an App's action (`ctx.brain.entities`) and a
// workflow's step (`ctx.brain.<alias>.entities`) read the entities and
// memories everyone in the company may read; an App's action reads what
// its own code remembered too (`ctx.brain.remember`), for someone who
// uses the App.

/** What kind of thing an entity is. */
export type BrainEntityKind = BrainEntity["kind"];

/** An entity, as everyone in the company may see it: its ID, kind and earliest name. */
export type BrainEntity = BrainOutput<"entities.find">["entities"][number];

/** An exact identifier of an entity: an email address, or a reference such as `crm:ACME-1`. */
export type BrainIdentifier = NonNullable<BrainEntitiesFind["identifier"]>;

/**
 * A memory on a card: what it says (`statement`), the attribute it is
 * filed under and its value, when the Brain learned it (ISO 8601), whether
 * a person confirmed it, and whether another current
 * memory says otherwise (`contested`).
 */
export type BrainMemory = BrainCard["notes"][number];

/**
 * A page of an entity's card: its current memories by attribute, its
 * relations to other entities, and its memories under no attribute
 * (`notes`). `next`, while more follow, is the `after` of the next page.
 */
export type BrainCard = NonNullable<BrainOutput<"entities.get">>;

/**
 * A fact an App remembers (`ctx.brain.remember`), in its own name: what
 * it says (`statement`, at most 1,000 characters), the attribute it is
 * filed under and its value (at most 500 characters), and the entity it
 * is about. Pass an entity's `id` (and its `kind`) to file it on an
 * entity the App read from the Brain. Without an `id`, give its `kind`,
 * `names` and exact `identifiers`: an identifier links it only to an
 * entity this App's own memories made, never to one someone else's
 * memories name, and otherwise a new entity is made. A person's
 * `preference` or `instruction` is only ever their own word.
 *
 * Only a person using the App's own page can cause a write. Every table
 * must be readable by the App's users and its sources by everyone in the
 * company. The App reads its memories back for its current users through
 * `entities.get` and `entities.find`. A new value replaces the App's
 * previous one for a single-valued attribute. Multi-valued attributes
 * keep distinct values together. The same access rules apply to
 * `forget`, which takes one of the App's own memory IDs.
 */
export type BrainRemember = BrainInput<"remember">;

/** Entities to find (`entities.find`): of a kind, by a whole name, or by an exact identifier. */
export type BrainEntitiesFind = BrainInput<"entities.find">;

/**
 * `Calls` (each operation's member, by its name) for the operations
 * `Listed`, a dotted one under its group: `entities.get` as
 * `entities.get`, `recall` as itself. None for an operation not listed.
 */
export type BrainMembersOf<Calls, Listed extends keyof Calls & string> = Pick<
  Calls,
  Exclude<Listed, `${string}.${string}`>
> & {
  readonly [
    Group in Listed extends `${infer Prefix}.${string}` ? Prefix : never
  ]: {
    readonly [
      Operation in Extract<
        Listed,
        `${Group}.${string}`
      > as Operation extends `${Group}.${infer Name}` ? Name : never
    ]: Calls[Operation];
  };
};
