import type {
  BrainContestedFact,
  BrainEntityKind,
  BrainEntityListed,
  BrainMemoriesApi,
  BrainMemoryAttribute,
  BrainMemoryOutcome,
  BrainMemoryShown,
  BrainMemoryStore,
} from "@grasp-os/shared/brain-memories";
import type { BrainSourceProducer } from "@grasp-os/shared/brain-sources";

import type { Session } from "../core.ts";

// Demo memories for a dev stack, to look at the Memories page with data
// without a model: memories and the disagreements between them come only
// from the Brain reading sources with a model, and no public call makes
// one without it. Only in `vp run dev` (app-routes.tsx leaves it out of
// every build), and only in a tab that asked for it:
//
//   localStorage.setItem("grasp:memories-demo", "on"); location.reload();
//
// Every `brainMemories` read the tab makes is then answered from the
// entities below, in memory: keeping a side settles it until the tab
// reloads. Removing the key and reloading shows the stack's own again.
// Nothing reaches core's Brain, and a correction, a note of one's own or
// a share is refused with a plain message.

interface DemoMemory {
  id: string;
  attribute: BrainMemoryAttribute;
  statement: string;
  producer?: BrainSourceProducer;
  learned: string;
  yours?: boolean;
  /** Ended, as history, on this day. */
  ended?: string;
}

interface DemoEntity {
  store: BrainMemoryStore;
  id: string;
  kind: BrainEntityKind;
  name: string;
  memories: DemoMemory[];
}

const day = (date: string) => `${date}T09:00:00.000Z`;

// Two or more current memories of one attribute disagree. Seven such
// facts, each of another kind and attribute, one of them the person's own.
const entities: DemoEntity[] = [
  {
    store: "own",
    id: "me",
    kind: "person",
    name: "You",
    memories: [
      {
        id: "own-1",
        attribute: "preference",
        statement: "Prefers meetings before noon.",
        producer: "chat",
        learned: "2026-11-02",
      },
      {
        id: "own-2",
        attribute: "language",
        statement: "Writes to customers in Dutch.",
        producer: "chat",
        learned: "2026-11-04",
      },
    ],
  },
  {
    store: "own",
    id: "own-plan",
    kind: "project",
    name: "Q1 planning",
    memories: [
      {
        id: "own-3",
        attribute: "deadline",
        statement: "The Q1 plan is due on 9 January.",
        producer: "chat",
        learned: "2026-11-20",
        yours: true,
      },
      {
        id: "own-4",
        attribute: "deadline",
        statement: "The Q1 plan is due on 16 January.",
        producer: "capture",
        learned: "2026-12-01",
      },
      {
        id: "own-5",
        attribute: "goal",
        statement: "Agree the hiring budget with finance.",
        producer: "chat",
        learned: "2026-11-20",
      },
    ],
  },
  {
    store: "shared",
    id: "northwind",
    kind: "customer",
    name: "Northwind Traders",
    memories: [
      {
        id: "nw-1",
        attribute: "contract_value",
        statement: "The contract is worth €120,000 a year.",
        producer: "upload",
        learned: "2026-09-12",
      },
      {
        id: "nw-2",
        attribute: "contract_value",
        statement: "The contract is worth €145,000 a year since the renewal.",
        producer: "channel",
        learned: "2026-11-28",
      },
      {
        id: "nw-3",
        attribute: "account_owner",
        statement: "Sanne de Vries owns the account.",
        producer: "roster",
        learned: "2026-10-01",
      },
      {
        id: "nw-4",
        attribute: "industry",
        statement: "Wholesale food distribution.",
        producer: "upload",
        learned: "2026-09-12",
      },
      {
        id: "nw-5",
        attribute: "status",
        statement: "Onboarding.",
        producer: "upload",
        learned: "2026-06-01",
        ended: "2026-09-12",
      },
    ],
  },
  {
    store: "shared",
    id: "fabrikam",
    kind: "customer",
    name: "Fabrikam",
    memories: [
      {
        id: "fb-1",
        attribute: "renewal_date",
        statement: "Renews on 1 March 2027.",
        producer: "upload",
        learned: "2026-08-20",
      },
      {
        id: "fb-2",
        attribute: "renewal_date",
        statement: "Renews on 1 April 2027, after the extension.",
        producer: "capture",
        learned: "2026-12-03",
      },
      {
        id: "fb-3",
        attribute: "complaint",
        statement: "Invoices arrive without a purchase order number.",
        producer: "channel",
        learned: "2026-11-15",
      },
    ],
  },
  {
    store: "shared",
    id: "lars",
    kind: "person",
    name: "Lars Jansen",
    memories: [
      {
        id: "lj-1",
        attribute: "role",
        statement: "Head of operations.",
        producer: "interview",
        learned: "2026-10-10",
      },
      {
        id: "lj-2",
        attribute: "role",
        statement: "Chief operating officer since November.",
        producer: "channel",
        learned: "2026-11-30",
      },
      {
        id: "lj-3",
        attribute: "expertise",
        statement: "Knows the warehouse system best.",
        producer: "interview",
        learned: "2026-10-10",
      },
    ],
  },
  {
    store: "shared",
    id: "contoso",
    kind: "supplier",
    name: "Contoso Logistics",
    memories: [
      {
        id: "cl-1",
        attribute: "price",
        statement: "Charges €4.20 per pallet per day.",
        producer: "upload",
        learned: "2026-07-01",
      },
      {
        id: "cl-2",
        attribute: "price",
        statement: "Charges €4.65 per pallet per day from January.",
        producer: "capture",
        learned: "2026-12-05",
      },
      {
        id: "cl-3",
        attribute: "contact",
        statement: "Planning desk: planning@contoso.example.",
        producer: "upload",
        learned: "2026-07-01",
      },
    ],
  },
  {
    store: "shared",
    id: "close",
    kind: "routine",
    name: "Month-end close",
    memories: [
      {
        id: "mc-1",
        attribute: "frequency",
        statement: "Runs on the last working day of the month.",
        producer: "interview",
        learned: "2026-10-03",
      },
      {
        id: "mc-2",
        attribute: "frequency",
        statement: "Runs on the third working day of the next month.",
        producer: "run",
        learned: "2026-11-06",
      },
      {
        id: "mc-3",
        attribute: "owner",
        statement: "Finance runs it.",
        producer: "interview",
        learned: "2026-10-03",
      },
    ],
  },
  {
    store: "shared",
    id: "crm",
    kind: "tool",
    name: "Pipedrive",
    memories: [
      {
        id: "cr-1",
        attribute: "cost",
        statement: "Costs €49 per seat a month.",
        producer: "upload",
        learned: "2026-05-14",
      },
      {
        id: "cr-2",
        attribute: "cost",
        statement: "Costs €59 per seat a month on the new plan.",
        producer: "channel",
        learned: "2026-11-21",
      },
      {
        id: "cr-3",
        attribute: "used_by",
        statement: "Sales uses it for every deal.",
        producer: "interview",
        learned: "2026-10-10",
      },
    ],
  },
  {
    store: "shared",
    id: "launch",
    kind: "project",
    name: "Webshop relaunch",
    memories: [
      {
        id: "wr-1",
        attribute: "status",
        statement: "In design.",
        producer: "channel",
        learned: "2026-11-01",
      },
      {
        id: "wr-2",
        attribute: "status",
        statement: "In build, design signed off.",
        producer: "capture",
        learned: "2026-12-02",
      },
      {
        id: "wr-3",
        attribute: "lead",
        statement: "Lars Jansen leads it.",
        producer: "channel",
        learned: "2026-11-01",
      },
    ],
  },
  {
    store: "shared",
    id: "glossary",
    kind: "term",
    name: "OTIF",
    memories: [
      {
        id: "tm-1",
        attribute: "definition",
        statement:
          "On time, in full: deliveries that arrive complete on the promised day.",
        producer: "upload",
        learned: "2026-09-01",
      },
    ],
  },
];

/** What the person kept, and the sides that keeping ended, until the tab reloads. */
const kept = new Map<string, string>();

const listed = (entity: DemoEntity): BrainEntityListed => ({
  entity: { store: entity.store, id: entity.id },
  kind: entity.kind,
  name: entity.name,
  unreadable: false,
  borrowed: false,
});

const shown = (entity: DemoEntity, memory: DemoMemory): BrainMemoryShown => {
  const rivals = entity.memories.filter(
    (other) => other.attribute === memory.attribute && other.ended === undefined
  );
  const settledBy = kept.get(`${entity.id}/${memory.attribute}`);
  const ended =
    memory.ended ??
    (settledBy !== undefined && settledBy !== memory.id ? "2026-12-13" : null);
  return {
    store: entity.store,
    id: memory.id,
    about: entity.id,
    attribute: memory.attribute,
    object: null,
    value: null,
    type: "fact",
    statement: memory.statement,
    quote: null,
    source:
      memory.yours === true
        ? null
        : {
            source: {
              producer: memory.producer ?? "upload",
              id: `demo-${memory.id}`,
            },
            version: 1,
          },
    yours: memory.yours ?? false,
    learnedAt: day(memory.learned),
    endedAt: ended === null ? null : day(ended),
    confirmed:
      settledBy === memory.id ? { at: day("2026-12-13"), byYou: true } : null,
    contested:
      settledBy === undefined &&
      rivals.length > 1 &&
      memory.ended === undefined,
    validFrom: null,
    validUntil: null,
  };
};

const find = (id: string) => entities.find((entity) => entity.id === id);

/** Keeps `id` over the sides that say otherwise: `nothing` when nothing contests it. */
const keep = (id: string): BrainMemoryOutcome => {
  const entity = entities.find((each) =>
    each.memories.some((memory) => memory.id === id)
  );
  const chosen = entity?.memories.find((memory) => memory.id === id);
  if (
    entity === undefined ||
    chosen === undefined ||
    !shown(entity, chosen).contested
  ) {
    return "nothing";
  }
  kept.set(`${entity.id}/${chosen.attribute}`, chosen.id);
  return "done";
};

const refused = async (): Promise<never> =>
  await Promise.reject(
    new Error(
      "The demo memories can't be changed. Only keeping a side works here."
    )
  );

const demo = {
  shelf: async (search) => {
    const words = search?.trim().toLowerCase() ?? "";
    const cards = entities
      .filter(
        (entity) =>
          words === "" ||
          entity.name.toLowerCase().includes(words) ||
          entity.memories.some((memory) =>
            memory.statement.toLowerCase().includes(words)
          )
      )
      .map((entity) => {
        const current = entity.memories
          .map((memory) => shown(entity, memory))
          .filter((memory) => memory.endedAt === null);
        return {
          ...listed(entity),
          you: entity.id === "me",
          count: current.length,
          more: false,
          preview: current.slice(0, 3).map((memory) => memory.statement),
          contested: current.some((memory) => memory.contested),
        };
      });
    return await Promise.resolve({ entities: cards, next: null });
  },
  memories: async (ref) => {
    const entity = find(ref.id);
    return await Promise.resolve({
      entity: entity ? listed(entity) : null,
      memories: entity
        ? entity.memories.map((memory) => shown(entity, memory))
        : [],
      next: null,
    });
  },
  contested: async () => {
    const facts: BrainContestedFact[] = entities.flatMap((entity) =>
      [...new Set(entity.memories.map((memory) => memory.attribute))]
        .map((attribute) => ({
          about: listed(entity),
          attribute,
          sides: entity.memories
            .filter((memory) => memory.attribute === attribute)
            .map((memory) => shown(entity, memory))
            .filter((memory) => memory.contested),
          more: false,
        }))
        .filter((fact) => fact.sides.length > 0)
    );
    return await Promise.resolve({ facts, next: null });
  },
  confirm: async ({ memory }) => await Promise.resolve(keep(memory)),
  ownEntity: async () => await Promise.resolve("me"),
  shared: async () => await Promise.resolve({ memories: [], next: null }),
  shareAudiences: async () =>
    await Promise.resolve({ company: true, teams: [] }),
  correct: refused,
  remember: refused,
  forget: refused,
  publish: refused,
  unpublish: refused,
} satisfies BrainMemoriesApi;

/** The person's session, its `brainMemories` the demo's. */
export const withDemo = (session: Session): Session =>
  new Proxy(session, {
    get: (target, key): unknown =>
      key === "brainMemories" ? demo : Reflect.get(target, key),
  });
