// A person's profile (own-entity.ts `readProfile`, contract.ts `Profile`):
// what the Brain holds about them in their own word, built for them when
// asked, from what they may read. The threat model is on GRA-1745; each
// test names the threat it holds. Every test has a person of its own.
import type {
  NewEntity,
  NewMemory,
  Profile,
  Reader,
} from "@grasp-os/brain/contract";
import { tokensOf } from "@grasp-os/brain/contract";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import type { Store } from "./entity-helpers.ts";
import { shared, unique } from "./entity-helpers.ts";
import { countRowsRead } from "./rows-read.ts";

const own = (person: string): Store =>
  env.BRAIN_STORE.getByName(`person:${person}`);
const readerOf = (person: string): Reader & { person: string } => ({
  person,
  groups: [],
});

/**
 * An RPC call's answer as a plain promise, awaited: a refused call's
 * rejection is then the test's alone, never left unhandled.
 */
const called = async <T>(rpc: Promise<T>): Promise<T> => await rpc;

const me: NewEntity = { key: "me", kind: "person", own: true };
const whole = { tokens: 32_000 };

/** A memory about the person themselves, in `person`'s own word unless `speaker` says otherwise. */
const aboutThem = (
  person: string,
  statement: string,
  extra: Partial<NewMemory> = {}
): NewMemory => ({
  about: "me",
  type: "fact",
  statement,
  speaker: { kind: "internal", person },
  basis: { kind: "writer", writer: person },
  ...extra,
});

/** Adds `memories` about the person themselves to their own store. */
const remember = async (person: string, ...memories: NewMemory[]) =>
  await own(person).addMemories({
    change: crypto.randomUUID(),
    access: { kind: "owner", person },
    reader: readerOf(person),
    entities: [me],
    memories,
  });

/** `person`'s profile, as statements. */
const statementsOf = async (
  person: string,
  budget = whole
): Promise<string[]> => {
  const { memories }: Profile = await own(person).readProfile({
    reader: readerOf(person),
    budget,
  });
  return memories.map(({ statement }) => statement);
};

describe("a person's profile", () => {
  it.each([
    { sources: 1000, others: 0 },
    { sources: 0, others: 1000 },
    { sources: 1000, others: 80 },
    { sources: 80, others: 1000 },
  ])(
    "reads older self facts behind $sources source facts and $others facts about other people",
    async ({ sources, others }) => {
      const person = unique("profile");
      const store = own(person);
      const quote = "Directory";
      const access = { kind: "owner" as const, person };
      const version = await store.addSource({
        change: "directory",
        source: "directory",
        text: quote,
        access,
      });
      await remember(person, aboutThem(person, "Leads sales"));
      await remember(person, aboutThem(person, "Speaks Dutch"));
      for (const [count, fromSource] of [
        [sources, true],
        [others, false],
      ] as const) {
        for (let start = 0; start < count; start += 100) {
          // oxlint-disable-next-line no-await-in-loop -- grow the competing indexes in batches
          await store.addMemories({
            change: crypto.randomUUID(),
            access,
            reader: readerOf(person),
            entities: fromSource
              ? [me]
              : [
                  {
                    key: "other",
                    kind: "person",
                    names: [`Director ${start}`],
                  },
                ],
            memories: Array.from(
              { length: Math.min(100, count - start) },
              (_, i) =>
                aboutThem(
                  person,
                  `Directory ${start + i}`,
                  fromSource
                    ? { basis: { kind: "source", ...version, quote } }
                    : { about: "other" }
                )
            ),
          });
        }
      }
      const measure = await countRowsRead(store);
      const rows = await measure(async () => {
        await expect(statementsOf(person)).resolves.toStrictEqual([
          "Speaks Dutch",
          "Leads sales",
        ]);
      });
      expect(rows).toBeLessThan(260);
    }
  );

  it("keeps older facts beyond a batch of superseded roles and explicit replacements", async () => {
    const person = unique("profile");
    await remember(person, aboutThem(person, "Speaks Dutch"));
    const old = await remember(person, aboutThem(person, "Works mornings"));
    await remember(
      person,
      ...Array.from({ length: 60 }, (_, i) =>
        aboutThem(person, `Role ${i}`, {
          attribute: "role",
          value: `role-${i}`,
        })
      )
    );
    await remember(
      person,
      aboutThem(person, "Works evenings", { replaces: old.memories })
    );
    await remember(
      person,
      ...Array.from({ length: 40 }, (_, i) =>
        aboutThem(person, `Decision ${i}`, { type: "decision" })
      )
    );
    await expect(statementsOf(person)).resolves.toStrictEqual([
      "Works evenings",
      "Role 59",
      "Speaks Dutch",
    ]);
  });

  // T1: their own word alone, whatever else is filed under them.
  it("holds only what they said themselves about themselves", async () => {
    const person = unique("p");
    const quote = "I approve payroll";
    const version = await own(person).addSource({
      source: `test:${crypto.randomUUID()}`,
      change: "1",
      text: quote,
      access: { kind: "owner", person },
    });
    await remember(
      person,
      aboutThem(person, "Approves payroll", {
        basis: { kind: "source", ...version, quote },
      }),
      aboutThem(person, "Prefers short answers", { type: "preference" }),
      // An instruction can't be anyone else's word (the contract refuses
      // it at add); a fact an outside party states of them can.
      aboutThem(person, "Always copies the CFO on contracts", {
        speaker: { kind: "outside" },
      }),
      aboutThem(person, "Approves invoices", {
        speaker: { kind: "agent", agent: "agent:helper" },
      }),
      aboutThem(person, "Sits in Utrecht", { speaker: { kind: "system" } }),
      aboutThem(person, "Works weekends", {
        basis: { kind: "writer", writer: unique("someone") },
      }),
      aboutThem(person, "Will book the train", { type: "decision" }),
      aboutThem(person, "Send every report", { type: "instruction" }),
      aboutThem(person, "Send the invoices", {
        attribute: "instruction",
        value: "Send the invoices",
      }),
      aboutThem(person, "Is the CEO", {
        speaker: { kind: "internal", person: unique("someone") },
      })
    );

    await expect(statementsOf(person)).resolves.toStrictEqual([
      "Prefers short answers",
    ]);
  });

  it("keeps self facts but excludes relations in either direction", async () => {
    const person = unique("p");
    await own(person).addMemories({
      change: crypto.randomUUID(),
      access: { kind: "owner", person },
      reader: readerOf(person),
      entities: [
        me,
        { key: "pat", kind: "person", names: ["Pat"] },
        { key: "sam", kind: "person", names: ["Sam"] },
      ],
      memories: [
        aboutThem(person, "Works in finance"),
        aboutThem(person, "Pat reports to me", {
          about: "pat",
          attribute: "manager",
          object: "me",
        }),
        aboutThem(person, "I report to Sam", {
          attribute: "manager",
          object: "sam",
        }),
      ],
    });

    await expect(statementsOf(person)).resolves.toStrictEqual([
      "Works in finance",
    ]);
  });

  // AC 3: within its budget, whole memories, newest first, cut at the
  // first that doesn't fit: the newest are the ones kept.
  it("stays within its budget, newest first, keeping the newest when not all fit", async () => {
    const person = unique("p");
    // Oldest first, under attributes in alphabetical order: an order by
    // attribute would keep the oldest.
    const kept = [
      {
        statement: "Knows the VAT rules",
        attribute: "expertise",
        value: "VAT",
      },
      {
        statement: "Runs the month-end close",
        attribute: "responsibility",
        value: "month-end close",
      },
      {
        statement: "Leads the Rotterdam depot",
        attribute: "role",
        value: "lead",
      },
    ];
    const said = kept.map(({ statement }) => statement);
    // One add each, so each is learned after the one before.
    for (const { statement, ...filed } of kept) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      await remember(person, aboutThem(person, statement, filed));
    }
    const all = await own(person).readProfile({
      reader: readerOf(person),
      budget: whole,
    });
    const tokens = said
      .slice(-2)
      .reduce((sum, statement) => sum + tokensOf(statement), 0);
    const again = await statementsOf(person);
    const cut = await statementsOf(person, { tokens });

    expect({
      all: all.memories.map(({ statement }) => statement),
      again,
      cut,
    }).toStrictEqual({
      all: said.toReversed(),
      again: said.toReversed(),
      cut: said.toReversed().slice(0, 2),
    });
  });

  it("reads just the newest statements within budget, breaking learned-time ties by descending id", async () => {
    const person = unique("profile");
    let latest: string[] = [];
    for (let batch = 0; batch < 50; batch += 1) {
      // oxlint-disable-next-line no-await-in-loop -- distinct learned times, ten ties per add
      const added = await remember(
        person,
        ...Array.from({ length: 10 }, (_, index) =>
          aboutThem(person, `Works on project ${batch}-${index}`)
        )
      );
      latest = added.memories;
    }
    const store = own(person);
    const measure = await countRowsRead(store);
    const rows = await measure(async () => {
      const { memories } = await store.readProfile({
        reader: readerOf(person),
        budget: { tokens: 3 * tokensOf("Works on project 49-0") },
      });
      expect(memories.map((m) => m.id)).toStrictEqual(
        latest.toSorted().toReversed().slice(0, 3)
      );
    });
    // One row for each of the 500, to find what they asked for among them.
    expect(rows).toBeLessThan(700);
  });

  // A later question recalls a fact by its words; a wish about every answer
  // is only here.
  it("keeps what they asked for before newer facts, and leaves the facts half", async () => {
    const person = unique("profile");
    // Eight tokens, and six for each of the others.
    const wish = "Wants answers in Dutch";
    const facts = Array.from({ length: 20 }, (_, i) => `Runs depot ${i + 10}`);
    const wishes = Array.from({ length: 20 }, (_, i) => `Asks price ${i + 10}`);
    const budget = { tokens: 50 };
    const add = async (
      type: "fact" | "preference",
      said: string[],
      to = person
    ) => {
      for (const statement of said) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        await remember(to, aboutThem(to, statement, { type }));
      }
    };

    await add("preference", [wish]);
    await add("fact", facts);
    await expect(statementsOf(person, budget)).resolves.toStrictEqual([
      wish,
      ...facts.toReversed().slice(0, 7),
    ]);

    await add("preference", wishes);
    await expect(statementsOf(person, budget)).resolves.toStrictEqual([
      ...wishes.toReversed().slice(0, 4),
      ...facts.toReversed().slice(0, 4),
    ]);

    // Without facts, the whole budget is theirs.
    const asking = unique("profile");
    await add("preference", wishes, asking);
    await expect(statementsOf(asking, budget)).resolves.toStrictEqual(
      wishes.toReversed().slice(0, 8)
    );
  });

  it("skips expired and future facts but stops at a current statement that cannot fit", async () => {
    const person = unique("profile");
    const short = "Works in sales";
    const budget = { tokens: tokensOf(short) };
    await remember(person, aboutThem(person, short));
    await remember(
      person,
      aboutThem(person, "Former director", {
        validUntil: new Date("2020-01-01"),
      }),
      aboutThem(person, "Moving abroad", { validFrom: new Date("2200-01-01") })
    );
    await expect(statementsOf(person, budget)).resolves.toStrictEqual([short]);
    await remember(
      person,
      aboutThem(person, "Leads the sales department in Rotterdam")
    );
    await expect(statementsOf(person, budget)).resolves.toStrictEqual([]);
  });

  // AC 4: a change or a retirement shows in the next profile, with no extra step.
  it("follows a newer word at once, and drops a retired one", async () => {
    const person = unique("p");
    const { memories } = await remember(
      person,
      aboutThem(person, "Prefers mornings", {
        type: "preference",
        attribute: "preference",
        value: "mornings",
      }),
      aboutThem(person, "Leads sales", { attribute: "role", value: "sales" })
    );
    await remember(
      person,
      aboutThem(person, "Leads finance", {
        attribute: "role",
        value: "finance",
      })
    );
    await own(person).retireMemory({
      memory: memories[0] ?? "",
      reader: readerOf(person),
      writer: person,
      change: `forget:${memories[0]}`,
    });

    const statements = await statementsOf(person);
    expect(statements.toSorted()).toStrictEqual(["Leads finance"]);
  });

  // T5, T6: read only by its person, in their own store; nothing before
  // they have an own entity, nor once the store is erased whole.
  it("is read only by its person, in their own store", async () => {
    const person = unique("p");
    const never = await statementsOf(person);
    await remember(person, aboutThem(person, "Works in sales"));

    await expect(
      called(
        own(person).readProfile({
          reader: readerOf(unique("other")),
          budget: whole,
        })
      )
    ).rejects.toThrow(/answers only the person whose it is/u);
    await expect(
      called(shared().readProfile({ reader: readerOf(person), budget: whole }))
    ).rejects.toThrow(/only a person's own store takes this/u);
    await Promise.allSettled([
      called(own(person).erasePerson({ person, reason: "person_erased" })),
    ]);

    expect({ never, erased: await statementsOf(person) }).toStrictEqual({
      never: [],
      erased: [],
    });
  });
});
