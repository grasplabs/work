// Threat model: one strong team match can drag incidental material into a
// chat, even from the same version. A discarded match mustn't answer a
// term, displace company evidence, outlive access or split a disagreement.
// The company scope itself can never grant a group the reader doesn't hold.
import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import type { FindRequest } from "../src/contract.ts";
import {
  exactCandidatesMax,
  recallBudgetMax,
  recallLimit,
  vectorModelNameOf,
} from "../src/contract.ts";
import { packAcross } from "../src/recall-across-stores.ts";
import { hubRelationsMax } from "../src/recall-memories.ts";
import {
  audience,
  fact,
  readerOf,
  remember,
  shared,
} from "./entity-helpers.ts";
import { recallFrom } from "./recalls.ts";
import { countRowsRead } from "./rows-read.ts";
import { putVectorsIn } from "./vectors-in.ts";

const reader = readerOf("reader", "company", "team");
const budget = { tokens: recallBudgetMax };
const companyGroups = ["company"];
const automaticPack = async (request: FindRequest) =>
  packAcross(request.question, request.budget.tokens, [
    await shared().find(request),
  ]);

const add = async (source: string, text: string, group = "team") =>
  await shared().addSource({
    source,
    text,
    change: crypto.randomUUID(),
    access: audience(group),
  });

const namesakes = async (group: string, name: string, statement: string) => {
  const people = Array.from({ length: recallLimit }, (_, index) => ({
    key: `p${index}`,
    kind: "person" as const,
    names: [name],
    identifiers: [
      {
        type: "email" as const,
        value: `${crypto.randomUUID()}@example.test`,
      },
    ],
  }));
  const result = await remember(
    audience(group),
    people,
    people.map(({ key }) => fact(key, statement))
  );
  return Object.values(result.entities);
};

describe("automatic shared recall", () => {
  beforeEach(async () => {
    await reset();
  });

  it.each(["company", "team"])(
    "projects a %s identity link separately for each audience",
    async (group) => {
      const people = ["Linden", "Redwood"].map((key) => ({
        key,
        names: [key],
        kind: "person" as const,
        identifiers: [{ type: "email" as const, value: `${key}@example.test` }],
      }));
      const first = await remember(audience("company"), people, [
        fact("Linden", "Orders"),
        fact("Redwood", "Shipping"),
      ]);
      await remember(
        audience(group),
        [
          {
            key: "both",
            kind: "person",
            identifiers: people.flatMap((p) => p.identifiers),
          },
        ],
        [fact("both", "Directory")],
        reader
      );
      const request = { question: "Redwood", reader, budget, companyGroups };
      const found = await shared().find(request);
      const open = await shared().find({
        ...request,
        reader: readerOf("reader", "company"),
      });
      const publicFacts = (hits: typeof found.memories.entities) =>
        hits
          .filter((hit) => first.memories.includes(hit.id))
          .toSorted((a, b) => a.statement.localeCompare(b.statement))
          .map((hit) => [hit.statement, hit.about]);
      expect(publicFacts(found.memories.entities)).toStrictEqual(
        publicFacts(open.memories.entities)
      );
      expect(publicFacts(found.memories.entities)).toHaveLength(
        group === "team" ? 1 : 2
      );
    }
  );

  it("keeps company paths independent of a team-only open field on the named card", async () => {
    const { entities, memories } = await remember(
      audience("company"),
      [
        { key: "a", kind: "vessel", names: ["Aurora"] },
        { key: "b", kind: "vessel", names: ["Celeste"] },
      ],
      [
        fact("a", "Sister ship.", { object: "b" }),
        fact("b", "Baltic.", { attribute: "operating_area", value: "Baltic" }),
        fact("a", "Docked."),
      ]
    );
    const request = {
      question: "What is Aurora’s operating area?",
      reader,
      budget,
      companyGroups,
    };
    const publicPaths = async () => {
      const found = await shared().find(request);
      return found.memories.entities
        .filter((hit) => found.restrictedMemories?.has(hit.id) !== true)
        .map(({ id, priority, bridge }) => ({ id, priority, bridge }));
    };
    const before = await publicPaths();
    expect(before.map(({ id }) => id)).toContain(memories[0]);
    await remember(
      audience("team"),
      [{ key: "a", id: entities.a, kind: "vessel" }],
      [
        fact("a", "Pacific.", {
          attribute: "operating_area",
          value: "Pacific",
        }),
      ],
      reader
    );
    await expect(publicPaths()).resolves.toStrictEqual(before);
  });

  it("keeps a company answer when an older team card shares its name", async () => {
    const site = [
      { key: "site", kind: "customer" as const, names: ["Harbor Supplies"] },
    ];
    await remember(audience("team"), site, [fact("site", "Earlier")]);
    const later = await remember(audience("company"), site, [
      fact("site", "Open"),
    ]);
    const pack = await automaticPack({
      question: "Harbor Supplies",
      reader,
      budget,
      companyGroups,
    });
    expect(pack.memories).toContainEqual(
      expect.objectContaining({ statement: "Open", about: later.entities.site })
    );
  });

  it("keeps the context of both sides of a company dispute on a team-linked card", async () => {
    const email = { type: "email" as const, value: "linden@example.test" };
    const ref = { type: "ref" as const, value: "crm:redwood" };
    await remember(
      audience("company"),
      [{ key: "p", kind: "person", identifiers: [email] }],
      [fact("p", "Directory")]
    );
    const one = await add("one", "Earlier report: cobalt manager.", "company");
    const two = await add("two", "Later report: director.", "company");
    const person = { key: "p", kind: "person" as const, identifiers: [ref] };
    await remember(
      audience("company"),
      [person],
      [
        fact("p", "Cobalt manager", {
          attribute: "role",
          value: "manager",
          basis: { kind: "source", ...one, quote: "cobalt manager" },
        }),
      ]
    );
    await remember(
      audience("company"),
      [person],
      [
        fact("p", "Director", {
          attribute: "role",
          value: "director",
          basis: { kind: "source", ...two, quote: "director" },
        }),
      ]
    );
    await remember(
      audience("team"),
      [{ ...person, identifiers: [email, ref] }],
      [fact("p", "Directory link")],
      reader
    );
    const found = await shared().find({
      reader,
      budget,
      companyGroups,
      question: "cobalt",
    });
    expect(found.memories.words[0]?.context?.text).toContain("Earlier report");
    expect(found.memories.rivals[0]?.context?.text).toContain("Later report");
    expect(found.memories.rivals[0]?.about).toBe(
      found.memories.words[0]?.about
    );
  });

  it.each(["lowercase", "capitalized"])(
    "uses company prose to judge a name despite %s team prose",
    async (direction) => {
      await remember(
        audience("company"),
        [{ key: "p", kind: "person", names: ["Will", "Drift"] }],
        [fact("p", "Dispatch")]
      );
      if (direction === "capitalized") {
        await add("one", "Boats drift slowly.", "company");
        await add("two", "Clouds drift away.", "company");
      }
      await Promise.all(
        ["a", "b", "c"].map(
          async (source) =>
            await add(
              source,
              direction === "lowercase"
                ? "Boats drift slowly and will return."
                : "Ask Drift tomorrow."
            )
        )
      );
      const request = {
        reader,
        budget,
        companyGroups,
        only: "memories" as const,
      };
      const found = await shared().find({
        ...request,
        question: "review drift",
      });
      expect(found.memories.entities.map((hit) => hit.statement)).toStrictEqual(
        direction === "lowercase" ? ["Dispatch"] : []
      );
      const will = await shared().find({
        ...request,
        question: "Who is Will?",
      });
      expect(will.memories.entities[0]?.statement).toBe("Dispatch");
    }
  );

  it.each([
    { count: 0, attribute: "responsibility", writer: "directory" },
    {
      count: hubRelationsMax,
      attribute: "responsibility",
      writer: "directory",
    },
    { count: 0, attribute: "role", writer: "writer" },
    { count: 0, attribute: "role", writer: "directory" },
  ])(
    "judges a company owner's role with a team $attribute from $writer and $count team relations",
    async ({ count, attribute, writer }) => {
      const first = await remember(
        audience("company"),
        [
          { key: "site", kind: "customer", names: ["Drift"] },
          { key: "owner", kind: "person", names: ["Ada"] },
        ],
        [
          fact("site", "Assigned", {
            attribute: "account_owner",
            object: "owner",
          }),
          fact("owner", "Director", { attribute: "role", value: "Director" }),
        ]
      );
      const site = {
        key: "site",
        kind: "customer" as const,
        id: first.entities.site ?? "",
      };
      await remember(
        audience("company"),
        [site],
        Array.from({ length: recallLimit }, (_, i) =>
          fact("site", `Note ${i}`)
        ),
        reader
      );
      await remember(
        audience("team"),
        [site, { key: "team", kind: "customer", names: ["Drift"] }],
        [fact("site", "Confidential"), fact("team", "Team directory")],
        reader
      );
      const others = Array.from({ length: count }, (_, i) => ({
        key: `s${i}`,
        kind: "supplier" as const,
        names: [`Depot ${i}`],
      }));
      await remember(
        audience("team"),
        [
          { key: "owner", kind: "person", id: first.entities.owner ?? "" },
          ...others,
        ],
        [
          fact(
            "owner",
            "Secret Ops Lead",
            { attribute, value: "Secret Ops Lead" },
            writer
          ),
          ...others.map(({ key }) =>
            fact("owner", `Manages ${key}`, { attribute: "owns", object: key })
          ),
        ],
        reader
      );
      await add("boats", "Boats drift slowly.");
      await add("clouds", "Clouds drift away.");
      const found = await shared().find({
        reader,
        budget,
        companyGroups,
        links: "shared",
        question: "review drift account owner role",
      });
      const [bridge] = first.memories;
      expect(
        found.memories.entities.filter((hit) => hit.attribute === "role")
      ).toMatchObject(
        attribute === "role"
          ? []
          : [{ statement: "Director", bridge, about: first.entities.owner }]
      );
      expect(
        found.memories.rivals.filter((hit) => hit.attribute === "role")
      ).toStrictEqual([]);
      expect(found.memories.entities.map((hit) => hit.statement)).not.toContain(
        "Confidential"
      );
      expect(found.memories.entities.map((hit) => hit.statement)).not.toContain(
        "Secret Ops Lead"
      );
      expect(found.subjects.map((subject) => subject.entity)).toStrictEqual([
        first.entities.site,
      ]);
    }
  );

  it.each(["unrelated", "writer", "directory"])(
    "keeps a deferred company witness on its card and checks the team report from %s",
    async (writer) => {
      const customers = ["Anchor", "Drift"].map((name) => ({
        key: "customer",
        kind: "customer" as const,
        names: [name],
        identifiers: [
          { type: "email" as const, value: `${name}@example.test` },
        ],
      }));
      const team = await remember(audience("team"), customers.slice(0, 1), [
        fact("customer", "Internal"),
      ]);
      const company = await remember(audience("company"), customers.slice(1), [
        fact("customer", "Open", { attribute: "status", value: "open" }),
      ]);
      await remember(
        audience("team"),
        [
          {
            key: "both",
            kind: "customer",
            identifiers: customers.flatMap((customer) => customer.identifiers),
          },
        ],
        [fact("both", "Directory")],
        reader
      );
      await add("boats", "Boats drift slowly.");
      await add("clouds", "Clouds drift away.");
      const request = {
        reader,
        budget,
        links: "shared" as const,
        question: "review drift",
      };
      const named = await shared().find({
        ...request,
        question: "review DRIFT",
      });
      expect(named.subjects[0]?.entity).toBe(team.entities.customer);
      const automatic = { ...request, companyGroups };
      const found = await shared().find(automatic);
      expect(found.subjects).toMatchObject([
        {
          entity: company.entities.customer,
          evidence: { about: company.entities.customer },
        },
      ]);

      // A personal correction still needs its counterpart when newer
      // reports consume every ranked slot on this card.
      await remember(
        audience("company"),
        [
          {
            key: "customer",
            kind: "customer",
            id: company.entities.customer ?? "",
          },
        ],
        Array.from({ length: recallLimit }, (_, index) =>
          fact("customer", `Note ${index}`)
        ),
        readerOf("reader", "company")
      );
      const crowded = await shared().find(automatic);
      expect(crowded.memories.rivals.map((hit) => hit.statement)).toContain(
        "Open"
      );

      // Enough newer namesakes defer this witness to the personal pass.
      const cards = Array.from({ length: recallLimit + 1 }, (_, i) => ({
        key: `other${i}`,
        kind: "customer" as const,
        names: ["Drift"],
        identifiers: [
          { type: "email" as const, value: `other${i}@example.test` },
        ],
      }));
      await remember(
        audience("company"),
        cards,
        cards.map(({ key }) => fact(key, "Unrelated"))
      );
      // A team correction or dispute on the linked card can invalidate
      // the status without invalidating the company's name witness.
      if (writer !== "unrelated") {
        await remember(
          audience("team"),
          [
            {
              key: "customer",
              kind: "customer",
              id: team.entities.customer ?? "",
            },
          ],
          [
            fact(
              "customer",
              "Closed",
              { attribute: "status", value: "closed" },
              writer
            ),
          ],
          reader
        );
      }
      const { otherSubjects } = await shared().find(automatic);
      const id = company.entities.customer ?? "";
      const memory = otherSubjects?.witnesses.get(id);
      if (!otherSubjects || memory === undefined) {
        throw new Error("Missing deferred company witness");
      }
      const extra = await shared().counterparts({
        reader,
        companyGroups,
        at: otherSubjects.at,
        companyOnly: [...otherSubjects.companyOnly],
        subjects: [[id, memory]],
      });
      expect(extra.subjects).toStrictEqual(found.subjects);
      expect(extra.rivals.map((hit) => hit.statement)).toStrictEqual(
        writer === "unrelated" ? ["Open"] : []
      );
    }
  );

  it("defers excess company names when both audiences fill their word and entity ranks", async () => {
    await add("boats", "Boats drift slowly.");
    await add("clouds", "Clouds drift away.");
    const open = [
      ...(await namesakes("company", "Drift", "Copper")),
      ...(await namesakes("company", "Drift", "Directory")),
    ];
    const direct = [
      ...(await namesakes("team", "Harbor", "Copper delivery")),
      ...(await namesakes("team", "Harbor", "Internal")),
    ];
    const found = await shared().find({
      reader,
      companyGroups,
      budget,
      links: "shared",
      question: "review drift Harbor copper delivery",
    });
    const ranked = found.subjects.map(({ entity }) => entity);
    expect(ranked).toHaveLength(3 * recallLimit);
    const deferred = [...(found.otherSubjects?.witnesses.keys() ?? [])];
    expect([...ranked, ...deferred].toSorted()).toStrictEqual(
      [...open, ...direct].toSorted()
    );
    expect(deferred).toHaveLength(recallLimit);
    expect(found.otherSubjects?.companyOnly).toStrictEqual(new Set(deferred));
  });

  it("ranks the requested team attribute and its bridge before newer notes", async () => {
    const site = { key: "site", kind: "customer" as const, names: ["Harbor"] };
    const first = await remember(
      audience("team"),
      [site, { key: "owner", kind: "person", names: ["Ada"] }],
      [
        fact("site", "Assigned", {
          attribute: "account_owner",
          object: "owner",
        }),
        fact("owner", "Director", { attribute: "role", value: "Director" }),
      ]
    );
    await remember(
      audience("team"),
      [{ ...site, id: first.entities.site ?? "" }],
      Array.from({ length: recallLimit + 5 }, (_, i) =>
        fact("site", `Note ${i}`)
      ),
      reader
    );
    const pack = await automaticPack({
      question: "What is the role of the account owner for Harbor?",
      reader,
      budget,
      companyGroups,
    });
    expect(pack.memories.map((hit) => hit.statement)).toStrictEqual(
      expect.arrayContaining(["Assigned", "Director"])
    );
  });

  it("keeps the company projection of a neighbour reached through an open relation", async () => {
    const people = ["Linden", "Redwood"].map((key) => ({
      key,
      kind: "person" as const,
      names: [key],
      identifiers: [{ type: "email" as const, value: `${key}@example.test` }],
    }));
    const first = await remember(
      audience("company"),
      [...people, { key: "site", kind: "customer", names: ["Harbor"] }],
      [
        fact("Linden", "Other"),
        fact("site", "Assigned", {
          attribute: "account_owner",
          object: "Redwood",
        }),
        fact("Redwood", "Dispatch"),
      ]
    );
    await remember(
      audience("team"),
      [
        {
          key: "both",
          kind: "person",
          identifiers: people.flatMap((p) => p.identifiers),
        },
      ],
      [fact("both", "Directory")],
      reader
    );
    const pack = await automaticPack({
      question: "Harbor",
      reader,
      budget,
      companyGroups,
    });
    expect(
      pack.memories.map((hit) => [hit.statement, hit.about])
    ).toStrictEqual([
      ["Assigned", first.entities.site],
      ["Dispatch", first.entities.Redwood],
    ]);
  });

  it("keeps the same open meaning shortlist with a wider reader search", async () => {
    const model = { name: "test", build: "1" };
    const size = recallLimit + 5;
    const archive = await add(
      "archive",
      Array.from({ length: size }, (_, i) =>
        `Inventory ${i} `.padEnd(650, "x")
      ).join("\n\n"),
      "company"
    );
    const team = await add("team", "Dispatch");
    await putVectorsIn(shared(), {
      model: { name: vectorModelNameOf(model), centre: [0, 0] },
      vectors: [
        ...Array.from({ length: size }, (_, position) => ({
          chunk: { ...archive, position },
          vector: [0.8, 0.6],
        })),
        { chunk: { ...team, position: 0 }, vector: [1, 0] },
      ],
    });
    const request = {
      reader,
      budget,
      question: "catalogue",
      meaning: { model, vector: [1, 0], floor: 0.35 },
    };
    const company = await shared().find({
      ...request,
      reader: readerOf("reader", "company"),
    });
    const automatic = await shared().find({ ...request, companyGroups });
    expect(company.meaning).toHaveLength(recallLimit);
    expect(
      automatic.meaning.filter((hit) => hit.source === "archive")
    ).toStrictEqual(company.meaning);
  });

  it.each(["Harbor", "cobalt quartz"])(
    "retains a company memory for %s after a full page of team reports is removed",
    async (question) => {
      const first = await remember(
        audience("company"),
        [{ key: "site", kind: "customer", names: ["Harbor"] }],
        [fact("site", "Cobalt quartz delivery")]
      );
      const notes = Array.from(
        { length: recallLimit + 5 },
        (_, i) => `Cobalt quartz note ${i}.`
      );
      const source = await add("checked:reports", notes.join(" "));
      await remember(
        audience("team"),
        [{ key: "site", kind: "customer", id: first.entities.site ?? "" }],
        notes.map((quote) =>
          fact("site", quote, { basis: { kind: "source", ...source, quote } })
        ),
        reader
      );
      const request = {
        question,
        reader,
        budget,
        companyGroups,
        only: "memories" as const,
        checked: ["checked:"],
      };
      await shared().removeSources({ sources: ["checked:reports"] });
      const left = [await shared().find(request)];
      expect(
        packAcross(question, budget.tokens, left).memories.map(
          (hit) => hit.statement
        )
      ).toStrictEqual(["Cobalt quartz delivery"]);
    }
  );

  it("keeps an independent strong vector match on an otherwise ambiguous day", async () => {
    const model = { name: "test", build: "1" };
    const version = await add("calendar", "Warehouse audit on 14 March 2027.");
    await putVectorsIn(shared(), {
      model: { name: vectorModelNameOf(model), centre: [0, 0] },
      vectors: [{ chunk: { ...version, position: 0 }, vector: [1, 0] }],
    });
    const pack = await automaticPack({
      question: "Inspect supplies on 14 March 2027",
      reader,
      budget,
      companyGroups,
      meaning: { model, vector: [1, 0], floor: 0.35 },
    });
    expect(pack.items.map((hit) => hit.source)).toStrictEqual(["calendar"]);
  });

  it("ignores a removed source when narrowing a day lookup", async () => {
    await add("dispatch", "Quartz delivery on 2027-03-14.");
    await Promise.all(
      [15, 16, 17, 18].map(
        async (day) => await add(`other${day}`, `Workshop on 2027-03-${day}.`)
      )
    );
    await add("checked:calendar", "Happening on 2027-03-14.");
    const request = {
      question: "What is happening on 14 March 2027?",
      reader,
      budget,
      companyGroups,
      checked: ["checked:"],
    };
    await shared().removeSources({ sources: ["checked:calendar"] });
    const left = [await shared().find(request)];
    expect(
      packAcross(request.question, budget.tokens, left).items.map(
        (hit) => hit.source
      )
    ).toStrictEqual(["dispatch"]);
  });

  it("keeps evidence per chunk and counts checked terms only while their source stands", async () => {
    const question = "Which depot handles cobalt quartz marble and garnet?";
    const request = { question, reader, budget, checked: ["drawing:"] };
    await add(
      "upload:depot",
      "The cobalt depot ".padEnd(700, "x") +
        ".\n\nQuartz samples are arriving.".padEnd(700, "x")
    );
    await add("upload:other", "Marble arrived yesterday.");
    await add("drawing:open", "Garnet shipment.", "company");
    const explicit = await recallFrom(shared(), request);
    expect(explicit.items.map(({ source }) => source).toSorted()).toStrictEqual(
      ["drawing:open", "upload:depot", "upload:depot", "upload:other"]
    );
    const found = await shared().find({ ...request, companyGroups });
    const pack = packAcross(question, budget.tokens, [found]);
    expect(
      pack.items.map(({ source, position }) => [source, position])
    ).toStrictEqual([
      ["upload:depot", 0],
      ["drawing:open", 0],
    ]);
    expect(pack.notFound).toStrictEqual(["handles", "quartz", "marble"]);
    const revoked = await automaticPack({
      ...request,
      reader: readerOf("reader", "company"),
      companyGroups: ["company", "team"],
    });
    expect({
      missing: revoked.notFound,
      sources: revoked.items.map(({ source }) => source),
    }).toStrictEqual({
      missing: ["depot", "handles", "cobalt", "quartz", "marble"],
      sources: ["drawing:open"],
    });
    await shared().removeSources({ sources: ["drawing:open"] });
    const left = await automaticPack({ ...request, companyGroups });
    expect({
      missing: left.notFound,
      sources: left.items.map(({ source }) => source),
    }).toStrictEqual({
      missing: [...pack.notFound, "garnet"],
      sources: ["upload:depot"],
    });
  });

  it("counts a removed company term only when the team text is packed", async () => {
    await add("drawing:open", "Garnet shipment.", "company");
    await add("manifest", "Cobalt garnet warehouse.");
    const request = {
      question: "cobalt garnet",
      reader,
      budget,
      companyGroups,
      checked: ["drawing:"],
    };
    await shared().removeSources({ sources: ["drawing:open"] });
    const kept = [await shared().find(request)];
    expect(packAcross(request.question, 1, kept).notFound).toStrictEqual([
      "cobalt",
      "garnet",
    ]);
    expect(
      packAcross(request.question, budget.tokens, kept).notFound
    ).toStrictEqual([]);
  });

  it("keeps the company cap after removing a team phrase", async () => {
    await add(
      "guide",
      Array.from({ length: exactCandidatesMax }, (_, i) =>
        `garnet cobalt ${i} `.padEnd(650, "x")
      ).join("\n\n"),
      "company"
    );
    await add("drawing:past", "garnet cobalt ".padEnd(750, "x"), "company");
    await add("drawing:team", "cobalt garnet");
    const request = {
      question: '"cobalt garnet"',
      reader,
      budget,
      companyGroups,
      checked: ["drawing:"],
    };
    await shared().removeSources({ sources: ["drawing:team"] });
    const kept = [await shared().find(request)];
    expect(packAcross(request.question, 1, kept).notFound).toStrictEqual([]);
  });

  it("keeps related evidence in the audience of the direct answer", async () => {
    await add("answer", "Harbor deliveries arrive at the office.");
    await add("detail", "Cinnamon arrives at the office.");
    await add("other", "Cinnamon buns for the office.", "other");
    const pack = await automaticPack({
      question: "harbor deliveries cinnamon",
      reader: readerOf("reader", "company", "team", "other"),
      budget,
      companyGroups,
    });
    expect(pack.items.map(({ source }) => source).toSorted()).toStrictEqual([
      "answer",
      "detail",
    ]);
  });

  it("allows a stable semantic answer to support a related detail", async () => {
    const model = { name: "test", build: "1" };
    const version = await add("manifest", "Spices arrive at the warehouse.");
    await putVectorsIn(shared(), {
      model: { name: vectorModelNameOf(model), centre: [0, 0] },
      vectors: [{ chunk: { ...version, position: 0 }, vector: [1, 0] }],
    });
    await add("detail", "Cinnamon arrives at the warehouse.");
    const pack = await automaticPack({
      question: "harbor deliveries cinnamon",
      reader,
      budget,
      companyGroups,
      meaning: { model, vector: [1, 0], floor: 0.35 },
    });
    expect(pack.items.map(({ source }) => source).toSorted()).toStrictEqual([
      "detail",
      "manifest",
    ]);
  });

  it("uses the first stable company answer for both literal and inflected pairs", async () => {
    await add("guide", "Dover deliveries", "company");
    await add("lead", "Dover harbor deliveries");
    await add("other", "Dover delivery notes.");
    await add("same", "Dover deliveries today.");
    const pack = await automaticPack({
      question: "Dover harbor deliveries",
      reader,
      budget,
      companyGroups,
    });
    expect(pack.items.map(({ source }) => source).toSorted()).toStrictEqual([
      "guide",
      "lead",
    ]);
  });

  it("corroborates a concise answer without admitting a long incidental match for the same public terms", async () => {
    const model = { name: "test", build: "1" };
    await add("guide", "Dover deliveries", "company");
    const direct = await add("answer", "Dover receives deliveries.");
    const incidental = await add(
      "notes",
      "Dover deliveries. Warehouse training, induction and orientation materials."
    );
    await putVectorsIn(shared(), {
      model: { name: vectorModelNameOf(model), centre: [0, 0] },
      vectors: [
        { chunk: { ...direct, position: 0 }, vector: [0.4, 0.9] },
        { chunk: { ...incidental, position: 0 }, vector: [0.45, 0.89] },
      ],
    });
    const pack = await automaticPack({
      question: "Dover harbor deliveries",
      reader,
      budget,
      companyGroups,
      meaning: { model, vector: [1, 0], floor: 0.35 },
    });
    expect(pack.items.map((item) => item.source).toSorted()).toStrictEqual([
      "answer",
      "guide",
    ]);
  });

  it("can corroborate a covered pair just as it can a single term", async () => {
    await add("guide", "Dover deliveries", "company");
    await add("lead", "Harbor deliveries through Eastgate.");
    await add("detail", "Dover deliveries through Eastgate today.");
    const pack = await automaticPack({
      question: "Dover harbor deliveries",
      reader,
      budget,
      companyGroups,
    });
    expect(pack.items.map(({ source }) => source).toSorted()).toStrictEqual([
      "detail",
      "guide",
      "lead",
    ]);
  });

  it("requires more than incidental stop words around a single subject", async () => {
    await add("guide", "The rate expires annually.", "company");
    await add("pest", "The rat is gone.");
    await add(
      "log",
      "The latest entry is complete. A rate change was proposed."
    );
    await add("answer", "The rate is fixed.");
    const pack = await automaticPack({
      question: "What is the rate?",
      reader,
      budget,
      companyGroups,
    });
    expect(pack.items.map(({ source }) => source).toSorted()).toStrictEqual([
      "answer",
      "guide",
    ]);
  });

  it("uses a day with a subject, or on its own when only a date was asked", async () => {
    await add("rota", "Office party on 14 March.");
    await add("note", "Berlin office.");
    await add("memo", "Invoices due 14/03/2026.");
    await add("flight", "Berlin 14/03/2026.");
    await add("reference", "A12 on 14 March.");
    const request = { reader, budget, companyGroups };
    const mixed = await automaticPack({
      ...request,
      question: "Book a flight to Berlin on 14 March with A12",
    });
    expect(mixed.items.map(({ source }) => source).toSorted()).toStrictEqual([
      "flight",
      "reference",
    ]);
    const day = await automaticPack({ ...request, question: "14 March" });
    expect(day.items.map(({ source }) => source).toSorted()).toStrictEqual([
      "flight",
      "memo",
      "reference",
      "rota",
    ]);
  });

  it("uses a verified phrase outside the word list only in the same audience", async () => {
    // All-stop quoted phrase never enters the telling words list.
    await add("phrase", "To be or not to be at the warehouse");
    await add("detail", "Cinnamon arrives at the warehouse");
    await add("other", "Cinnamon leaves the warehouse", "other");
    const request = {
      question: '"to be or not to be" cinnamon pepper',
      reader: readerOf("reader", "company", "team", "other"),
      budget,
      companyGroups,
    };
    const found = await shared().find(request);
    expect(found.words.map((hit) => hit.source)).toStrictEqual(["detail"]);
    expect(found.exact.map((hit) => hit.source)).toStrictEqual(["phrase"]);
    const checked = await shared().find({ ...request, checked: ["phrase"] });
    expect(checked.words).toStrictEqual([]);
    await add("phrase", "To be or not to be at the warehouse", "company");
    const open = await shared().find(request);
    expect(open.words).toStrictEqual([]);
  });

  it("does not promote a hidden term below an open first page", async () => {
    await add(
      "guide",
      Array.from({ length: recallLimit }, (_, index) =>
        `cobalt garnet ${index} `.padEnd(650, "x")
      ).join("\n\n"),
      "company"
    );
    await add("private", "quartz");
    const request = {
      question: "cobalt garnet quartz",
      reader,
      budget,
      companyGroups,
    };
    const pack = await automaticPack(request);
    expect(pack.notFound).toStrictEqual(["quartz"]);
  });

  it("looks up a specific day without letting it support a separate subject", async () => {
    await add("calendar", "Warehouse audit on 14 March 2027.");
    await add("note", "Happening near the warehouse.");
    const request = { reader, budget, companyGroups };
    const day = await automaticPack({
      ...request,
      question: "What is on 2027-03-14?",
    });
    expect(day.items.map(({ source }) => source)).toStrictEqual(["calendar"]);
    const event = await automaticPack({
      ...request,
      question: "What is happening on 2027-03-14?",
    });
    expect(event.items).toStrictEqual([]);
    const audit = await automaticPack({
      ...request,
      question: "What audit is on 2027-03-14?",
    });
    expect(audit.items.map(({ source }) => source)).toStrictEqual(["calendar"]);
    const trip = await automaticPack({
      ...request,
      question: "Book a flight to Berlin on 14 March 2027",
    });
    expect(trip.items).toStrictEqual([]);
  });

  it("never promotes a weak hit across teams even with two shared terms", async () => {
    await add("answer", "Harbor deliveries via Eastgate warehouse.");
    await add("detail", "Cinnamon arrives at the Eastgate warehouse.", "other");
    await add("staff", "Cinnamon at the warehouses.", "other");
    const pack = await automaticPack({
      question: "harbor deliveries cinnamon",
      reader: readerOf("reader", "company", "team", "other"),
      budget,
      companyGroups,
    });
    expect(pack.items.map(({ source }) => source).toSorted()).toStrictEqual([
      "answer",
    ]);
  });

  it("uses a separate shared subject once and only from a source that stands", async () => {
    const question = "Which harbor handles saffron and cinnamon?";
    const request = { question, reader, budget, companyGroups };
    await add("manifest", "Saffron reaches the harbor through the warehouse.");
    await add("delivery", "Cinnamon arrives at the warehouse by bicycle.");
    await add("club", "Cinnamon buns for the bicycle club.");
    await add("drawing:map", "The harbor handles cinnamon. Consult the map.");
    const sources = async (checked: string[]) => {
      const pack = await automaticPack({ ...request, checked });
      return pack.items.map(({ source }) => source).toSorted();
    };
    await expect(sources(["drawing:"])).resolves.toStrictEqual([
      "delivery",
      "drawing:map",
      "manifest",
    ]);
    await expect(sources(["manifest", "drawing:"])).resolves.toStrictEqual([
      "drawing:map",
      "manifest",
    ]);
  });

  it.each([
    ["because", "Quartz"],
    ["porque", "Quartz"],
    ["delivery", "Late"],
    ["shifts", "Late"],
  ])(
    "keeps %s from corroborating an incidental match",
    async (overlap, subject) => {
      await add("manifest", `Harbor deliveries shift ${overlap}.`);
      await add("incidental", `${subject} ${overlap}.`);
      const pack = await automaticPack({
        question: "Harbor deliveries shift quartz",
        reader,
        budget,
        companyGroups,
      });
      expect(pack.items.map(({ source }) => source)).toStrictEqual([
        "manifest",
      ]);
    }
  );

  it("compares phrasing per hit when the one telling word appears in company policy", async () => {
    await add("policy", "The badge expires annually.", "company");
    await add("answer", "The badge is in reception.");
    await add("incidental", "The badge artwork is approved.");
    await add("short", "Badge: reception.");
    const pack = await automaticPack({
      question: "Where is the badge?",
      reader,
      budget,
      companyGroups,
    });
    expect(pack.items.map(({ source }) => source).toSorted()).toStrictEqual([
      "answer",
      "policy",
      "short",
    ]);
  });

  it.each([
    "Badges: reception.",
    "The box for the badges is in reception.",
    "Badges\nCollect your badge from reception.",
  ])("recognizes an inflected subject in %s", async (text) => {
    await add("policy", "The badge expires annually.", "company");
    await add("answer", text);
    await add("incidental", "The badges received artwork approval.");
    const pack = await automaticPack({
      question: "Where is the badge?",
      reader,
      budget,
      companyGroups,
    });
    expect(pack.items.map(({ source }) => source).toSorted()).toStrictEqual([
      "answer",
      "policy",
    ]);
  });

  it("keeps the same company lead when the host withdraws a higher match", async () => {
    const request = {
      question: "Dover harbor deliveries",
      reader,
      budget,
      companyGroups,
      checked: ["drawing:"],
    };
    await add("guide", "Dover harbor", "company");
    await add("rota", "Staff meet at Dover harbor.");
    const before = await automaticPack(request);
    await add("drawing:map", "Dover harbor deliveries");
    await shared().removeSources({ sources: ["drawing:map"] });
    const after = [await shared().find(request)];
    expect(packAcross(request.question, budget.tokens, after)).toStrictEqual(
      before
    );
  });

  it.each([
    ["delivery", "deliveries"],
    ["verify", "verified"],
    ["sturen", "gestuurd"],
    ["sturen", "stuurde"],
    ["maken", "gemaakt"],
    ["betalen", "betaalde"],
    ["aanvragen", "aangevraagd"],
    ["leveren", "leveringen"],
    ["uur", "uren"],
    ["straat", "straten"],
    ["factuur", "facturen"],
    ["trainer", "getraind"],
    ["telefoongesprek", "telefoongesprekken"],
  ])(
    "recognizes %s and %s in either direction in a partial match",
    async (one, other) => {
      await add("first", `Cobalt ${one}`);
      await add("second", `Garnet ${other}`);
      for (const [question, source] of [
        [`Cobalt ${other} quartz`, "first"],
        [`Garnet ${one} quartz`, "second"],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- check each direction independently
        const pack = await automaticPack({
          question,
          reader,
          budget,
          companyGroups,
        });
        expect(pack.items.map((item) => item.source)).toStrictEqual([source]);
      }
    }
  );

  it("retains company and personal phrase coverage past the restricted candidate limit", async () => {
    const request = {
      question: '"cobalt garnet" "marble quartz"',
      reader,
      budget: { tokens: 1 },
    };
    await add(
      "team",
      Array.from({ length: exactCandidatesMax }, (_, index) =>
        `cobalt garnet marble quartz ${index} `.padEnd(650, "x")
      ).join("\n\n")
    );
    await add("guide", "cobalt garnet ".padEnd(750, "x"), "company");
    const own = env.BRAIN_STORE.getByName("person:reader");
    await own.addSource({
      source: "personal",
      text: "marble quartz ".padEnd(750, "x"),
      access: { kind: "owner", person: "reader" },
      change: "add",
    });
    const found = await shared().find({ ...request, companyGroups });
    expect(packAcross(request.question, 1, [found]).notFound).toStrictEqual([
      "marble quartz",
      "marble",
      "quartz",
    ]);
    const pack = packAcross(request.question, 1, [
      found,
      await own.find(request),
    ]);
    expect(pack.items).toStrictEqual([]);
    expect(pack.notFound).toStrictEqual([]);
  });

  it("keeps a direct team answer behind a page of incidental word matches", async () => {
    await add("guide", "Badge guidelines for visiting contractors.", "company");
    await add("desk", "Badge: reception.");
    await Promise.all(
      Array.from(
        { length: recallLimit },
        async (_, index) => await add(`ink-${index}`, `Badge ink ${index}`)
      )
    );
    const request = { question: "Where is the badge?", reader, budget };
    const explicit = await shared().find(request);
    expect(explicit.words).toHaveLength(recallLimit);
    expect(
      explicit.words.every((hit) => hit.source.startsWith("ink-"))
    ).toBeTruthy();
    const automatic = await automaticPack({ ...request, companyGroups });
    expect(automatic.items.map((hit) => hit.source)).toStrictEqual([
      "desk",
      "guide",
    ]);
  });

  it("keeps company answers in score order behind a page of weak team vectors", async () => {
    const model = { name: "test", build: "1" };
    const page = 256;
    const archive = await add(
      "archive",
      Array.from({ length: page }, (_, index) =>
        `Inventory ${index} `.padEnd(650, "x")
      ).join("\n\n")
    );
    const desk = await add("desk", "Collect passes at reception.", "company");
    const office = await add("office", "Visitor passes upstairs.", "company");
    await putVectorsIn(shared(), {
      model: { name: vectorModelNameOf(model), centre: [0, 0] },
      vectors: Array.from({ length: page }, (_, position) => ({
        chunk: { ...archive, position },
        vector: [0.45, 0.89],
      })),
    });
    await putVectorsIn(shared(), {
      model: { name: vectorModelNameOf(model), centre: [0, 0] },
      vectors: [
        { chunk: { ...desk, position: 0 }, vector: [0.4, 0.9] },
        { chunk: { ...office, position: 0 }, vector: [0.38, 0.92] },
      ],
    });
    const request = {
      question: "Badge",
      reader,
      budget,
      meaning: { model, vector: [1, 0], floor: 0.35 },
    };
    const explicit = await shared().find(request);
    expect(explicit.meaning).toHaveLength(recallLimit);
    expect(
      explicit.meaning.every(
        (hit) => hit.source === "archive" && hit.score < 0.5
      )
    ).toBeTruthy();
    const automatic = await shared().find({ ...request, companyGroups });
    expect(automatic.meaning.map((hit) => hit.source)).toStrictEqual([
      "desk",
      "office",
    ]);
    const open = await shared().find({
      ...request,
      companyGroups: ["company", "team"],
    });
    expect(open.meaning.slice(0, recallLimit)).toStrictEqual(explicit.meaning);
  });

  it("weighs a vector candidate's literal evidence outside the words list", async () => {
    const model = { name: "test", build: "1" };
    await add(
      "archive",
      Array.from({ length: recallLimit }, (_, index) =>
        `cobalt quartz garnet ${index} `.padEnd(650, "x")
      ).join("\n\n")
    );
    const version = await add("current", "Cobalt quartz.");
    await putVectorsIn(shared(), {
      model: { name: vectorModelNameOf(model), centre: [0, 0] },
      vectors: [{ chunk: { ...version, position: 0 }, vector: [0.4, 0.9] }],
    });
    const request = {
      question: "cobalt quartz garnet",
      reader,
      budget,
      companyGroups,
      meaning: { model, vector: [1, 0], floor: 0.35 },
    };
    const found = await shared().find(request);
    expect(
      found.words.slice(0, recallLimit).every((hit) => hit.source === "archive")
    ).toBeTruthy();
    expect(
      packAcross(request.question, budget.tokens, [found]).items
    ).toContainEqual(
      expect.objectContaining({ source: "current", found: "meaning" })
    );
  });

  it("reads a weak company memory at the moment asked while respecting later retirement", async () => {
    const added = await remember(
      audience("company"),
      [{ key: "port", kind: "customer", names: ["Linden"] }],
      [fact("port", "Cobalt arrives tomorrow")]
    );
    const request = {
      question: "cobalt quartz",
      reader,
      budget,
      companyGroups,
    };
    const before = await shared().find(request);
    const asOf = before.memories.words[0]?.learnedAt;
    await shared().retireMemory({
      memory: added.memories[0] ?? "",
      reader: readerOf("writer", "company"),
      writer: "writer",
      change: "retire",
    });
    const current = await automaticPack(request);
    const historical = await automaticPack({ ...request, asOf });
    expect(current.memories).toStrictEqual([]);
    expect(historical.memories.map(({ statement }) => statement)).toStrictEqual(
      ["Cobalt arrives tomorrow"]
    );
  });

  it.each(["retired", "new"])(
    "ranks confirmations at the cutoff with a %s team rival",
    async (rival) => {
      const ada = { person: "ada", groups: ["company", "team"] };
      const first = await remember(
        audience("company"),
        [{ key: "site", kind: "customer", names: ["Linden"] }],
        [fact("site", "Delivery open", { attribute: "status", value: "open" })]
      );
      const site = {
        key: "site",
        kind: "customer" as const,
        id: first.entities.site ?? "",
      };
      const other = await remember(
        audience(rival === "retired" ? "team" : "company"),
        [site],
        [
          fact(
            "site",
            "Closed",
            { attribute: "status", value: "closed" },
            "other"
          ),
        ],
        ada
      );
      const memory = first.memories[0] ?? "";
      await shared().confirmMemory({ memory, reader: ada });
      if (rival === "retired") {
        // Only Ada sees what her confirmation was made over.
        await shared().retireMemory({
          memory: other.memories[0] ?? "",
          writer: "other",
          reader: readerOf("other", "company", "team"),
          change: "withdraw",
        });
      }
      await remember(
        audience("company"),
        [site],
        Array.from({ length: recallLimit }, (_, index) =>
          fact("site", `Delivery ${index}`)
        ),
        ada
      );
      if (rival === "new") {
        // Only Ada sees the rival which invalidates the confirmation.
        await remember(
          audience("team"),
          [site],
          [
            fact(
              "site",
              "Pending",
              { attribute: "status", value: "pending" },
              "team"
            ),
          ],
          ada
        );
      }
      const request = { question: "Linden delivery", budget };
      const open = await shared().find({
        ...request,
        reader: readerOf("ada", "company"),
      });
      const explicit = await shared().find({ ...request, reader: ada });
      const automatic = await shared().find({
        ...request,
        reader: ada,
        companyGroups,
      });
      const [preferred, displaced] =
        rival === "retired" ? [explicit, open] : [open, explicit];
      expect(preferred.memories.entities[0]?.id).toBe(memory);
      expect(displaced.memories.entities.map(({ id }) => id)).not.toContain(
        memory
      );
      expect(automatic.memories.entities.slice(0, recallLimit)).toStrictEqual(
        explicit.memories.entities
      );
      if (rival === "new") {
        return;
      }
      expect(automatic.restrictedConfirmations).toContain(memory);
      for (const way of ["entities", "words"] as const) {
        expect(open.memories[way]).toHaveLength(recallLimit);
        expect(automatic.memories[way].map((hit) => hit.id)).toStrictEqual([
          memory,
          ...open.memories[way].map((hit) => hit.id),
        ]);
      }
    }
  );

  it("follows only open relations and keeps company relations at a reader's hub", async () => {
    const first = await remember(
      audience("company"),
      [
        { key: "person", kind: "person", names: ["Linden"] },
        { key: "site", kind: "supplier", names: ["Harbor"] },
        { key: "other", kind: "supplier", names: ["Wharf"] },
      ],
      [
        fact("person", "Manages orders", { attribute: "owns", object: "site" }),
        fact("site", "Delivery tomorrow"),
        fact("other", "Inventory pending"),
      ]
    );
    const person = {
      key: "person",
      kind: "person" as const,
      id: first.entities.person ?? "",
    };
    await remember(
      audience("team"),
      [
        person,
        { key: "other", kind: "supplier", id: first.entities.other ?? "" },
      ],
      [
        fact("person", "Manages inventory", {
          attribute: "owns",
          object: "other",
        }),
      ],
      reader
    );
    const request = { question: "Linden", reader, budget, companyGroups };
    const answers = async () => {
      const found = await shared().find(request);
      return found.memories.entities.map(({ statement }) => statement);
    };
    await expect(answers()).resolves.toStrictEqual([
      "Manages inventory",
      "Manages orders",
      "Delivery tomorrow",
    ]);
    const others = Array.from({ length: hubRelationsMax - 1 }, (_, i) => ({
      key: `s${i}`,
      kind: "supplier" as const,
      names: [`Depot ${i}`],
    }));
    await remember(
      audience("team"),
      [person, ...others],
      others.map(({ key }) =>
        fact("person", `Manages ${key}`, { attribute: "owns", object: key })
      ),
      reader
    );
    await expect(answers()).resolves.toStrictEqual([
      "Manages orders",
      "Delivery tomorrow",
    ]);
    const open = await shared().find({
      ...request,
      reader: readerOf("reader", "company"),
    });
    expect(
      open.memories.entities.map(({ statement }) => statement)
    ).toStrictEqual(["Manages orders", "Delivery tomorrow"]);
  });

  it("keeps a date plus one subject from lending support to unrelated details", async () => {
    await add("calendar", "Berlin warehouse audit on 14 March 2027.");
    await add("note", "Lunch near the warehouse.");
    const pack = await automaticPack({
      question: "Berlin lunch on 14 March 2027",
      reader,
      budget,
      companyGroups,
    });
    expect(pack.items.map(({ source }) => source)).toStrictEqual(["calendar"]);
  });

  it.each(["writer", "rival"])(
    "fills both cutoffs behind weak matches from %s",
    async (writer) => {
      const first = await remember(
        audience("company"),
        [
          { key: "person", kind: "person", names: ["Linden"] },
          { key: "site", kind: "supplier", names: ["Harbor"] },
        ],
        [
          fact("person", "Manages orders", {
            attribute: "owns",
            object: "site",
          }),
          fact("site", "Copper delivery"),
          fact("site", "Copper closes", {
            attribute: "status",
            value: "closed",
          }),
        ]
      );
      await remember(
        audience("team"),
        [{ key: "site", kind: "supplier", id: first.entities.site ?? "" }],
        [
          fact(
            "site",
            "Copper opens",
            { attribute: "status", value: "open" },
            writer
          ),
          ...Array.from({ length: recallLimit }, (_, index) =>
            fact("site", `Copper inventory ${index}`)
          ),
        ],
        reader
      );
      const request = { question: "Linden copper", reader, budget };
      const explicit = await shared().find(request);
      expect(explicit.memories.words).toHaveLength(recallLimit);
      expect(explicit.memories.entities).toHaveLength(recallLimit);
      const found = await shared().find({ ...request, companyGroups });
      expect(
        found.memories.words.map(({ statement }) => statement)
      ).toStrictEqual(["Copper delivery"]);
      expect(
        found.memories.entities.map(({ statement }) => statement)
      ).toStrictEqual(["Manages orders", "Copper delivery"]);
      expect(found.memories.rivals).toStrictEqual([]);
    }
  );

  it.each([
    "What is the weather on 14 March 2027?",
    "Weather on 2027-03-14",
    "Lunch 2027-03-14",
    "Weather on 2027-03-14?",
    "Book Berlin flight on 14 March 2027?",
    "Book Berlin flight on 14 March 2027",
    '"to be" 14 March 2027',
  ])("requires more than a day for %s", async (question) => {
    await add("payroll", "Salary review on 14 March 2027.");
    await add("audit", "Warehouse audit on 14 March 2027.");
    await add("account", "Password expires on: 14 March 2027.");
    const pack = await automaticPack({
      question,
      reader,
      budget,
      companyGroups,
    });
    expect(pack.items).toStrictEqual([]);
  });

  it("verifies the same IDs and individual days in passages and memories", async () => {
    const statements = [
      "A12 is broken.",
      "PO-24-15 is delayed.",
      "PO contains 24 items in 15 crates.",
      "Audit on 14 March 2027.",
      "Audit on 2027-03-15.",
      "Delivery on 14 March 2027.",
    ];
    await Promise.all(
      statements.map(async (statement) => await add(statement, statement))
    );
    await remember(
      audience("team"),
      [{ key: "site", kind: "supplier", names: ["Harbor"] }],
      statements.map((statement) => fact("site", statement)),
      reader
    );
    await Promise.all(
      (
        [
          ["A12 status", statements.slice(0, 1)],
          ["PO-24-15 status", statements.slice(1, 2)],
          ["Audit on 2027-03-14 and 2027-03-15", statements.slice(3, 5)],
        ] as const
      ).map(async ([question, expected]) => {
        const found = await shared().find({
          question,
          reader,
          budget,
          companyGroups,
        });
        expect(
          found.memories.words.map((hit) => hit.statement).toSorted()
        ).toStrictEqual(expected.toSorted());
        expect(
          packAcross(question, budget.tokens, [found])
            .items.map((hit) => hit.text)
            .toSorted()
        ).toStrictEqual(expected.toSorted());
      })
    );
  });

  it("uses a discriminating day for broad requests and narrows it to a named subject", async () => {
    await add("dispatch", "Quartz delivery on 2027-03-14.");
    await add("audit", "Saffron audit on 2027-03-14.");
    await Promise.all(
      [15, 16, 17, 18].map(
        async (day) => await add(`other${day}`, `Workshop on 2027-03-${day}.`)
      )
    );
    const request = { reader, budget, companyGroups };
    const sources = async (question: string) => {
      const pack = await automaticPack({ ...request, question });
      return pack.items.map((item) => item.source).toSorted();
    };
    await expect(
      sources("What is happening on 14 March 2027?")
    ).resolves.toStrictEqual(["audit", "dispatch"]);
    await expect(
      sources("What is happening with saffron on 14 March 2027?")
    ).resolves.toStrictEqual(["audit"]);
  });

  it("counts a date only once in restricted memory evidence", async () => {
    const payroll = "Salary review on 14 March 2027.";
    const forecast = "Weather summary for 14 March 2027.";
    const report = "Weather summary for the region.";
    await remember(
      audience("team"),
      [{ key: "site", kind: "supplier", names: ["Harbor"] }],
      [payroll, forecast, report, "Weather in 2027."].map((statement) =>
        fact("site", statement)
      ),
      reader
    );
    const request = { reader, budget, only: "memories" as const };
    const statements = async (question: string) => {
      const found = await shared().find({
        ...request,
        question,
        companyGroups,
      });
      return found.memories.words.map(({ statement }) => statement).toSorted();
    };
    const question = "What is the weather on 14 March 2027?";
    const explicit = await shared().find({ ...request, question });
    expect(explicit.memories.words.map(({ statement }) => statement)).toContain(
      payroll
    );
    await expect(statements(question)).resolves.toStrictEqual([forecast]);
    await expect(statements("14 March 2027")).resolves.toStrictEqual([
      payroll,
      forecast,
    ]);
    await expect(
      statements("Weather summary on 14 March 2027")
    ).resolves.toStrictEqual([report, forecast].toSorted());
    await expect(statements("Weather summary")).resolves.toStrictEqual(
      [report, forecast].toSorted()
    );
  });

  it("shows both owners without walking through a team dispute", async () => {
    const first = await remember(
      audience("company"),
      [
        { key: "tool", kind: "tool", names: ["Linden"] },
        { key: "a", kind: "person", names: ["Ada"] },
      ],
      [
        fact("tool", "First owner", { attribute: "owner", object: "a" }),
        fact("a", "Manages dispatch"),
      ]
    );
    await remember(
      audience("team"),
      [
        { key: "tool", kind: "tool", id: first.entities.tool ?? "" },
        { key: "b", kind: "person", names: ["Bea"] },
      ],
      [
        fact(
          "tool",
          "Second owner",
          { attribute: "owner", object: "b" },
          "other"
        ),
        fact("tool", "Stored upstairs"),
      ],
      reader
    );
    const found = await shared().find({
      reader,
      budget,
      question: "Linden",
      companyGroups,
    });
    expect(
      found.memories.entities.map(({ statement }) => statement).toSorted()
    ).toStrictEqual(["First owner", "Second owner", "Stored upstairs"]);
  });

  it("does not rank a company fact through a team alias alone", async () => {
    const entity = {
      key: "site",
      kind: "customer" as const,
      names: ["Linden"],
    };
    const { entities } = await remember(
      audience("company"),
      [entity],
      [fact("site", "Copper closes", { attribute: "status", value: "closed" })]
    );
    await remember(
      audience("team"),
      [{ ...entity, id: entities.site ?? "", names: ["Redwood"] }],
      [fact("site", "Delivery tomorrow")],
      reader
    );
    const request = {
      question: "Redwood",
      reader,
      budget,
      links: "shared" as const,
    };
    const pack = await automaticPack({ ...request, companyGroups });
    const explicit = await recallFrom(shared(), request);
    expect(pack.memories.map(({ statement }) => statement)).toStrictEqual([
      "Delivery tomorrow",
    ]);
    expect(explicit.memories).toHaveLength(2);
  });

  it("bounds the extra reads for automatic coverage independently of unrelated sources", async () => {
    await add("manifest", "Cobalt quartz");
    await add("guide", "Cobalt", "company");
    const rows = await countRowsRead(shared());
    const request = {
      question: "cobalt quartz",
      reader,
      budget,
      mode: "automatic" as const,
    };
    const cost = async () => ({
      reader: await rows(async () => await shared().find(request)),
      automatic: await rows(
        async () => await shared().find({ ...request, companyGroups })
      ),
    });
    const before = await cost();
    await add(
      "unrelated",
      Array.from({ length: 100 }, (_, i) =>
        `Unrelated ${i} `.padEnd(650, "x")
      ).join("\n\n")
    );
    const after = await cost();
    expect(before.reader).toBeGreaterThan(0);
    expect(after.automatic).toBeLessThanOrEqual(after.reader * 2);
    expect(after.automatic - after.reader).toBeLessThanOrEqual(
      before.automatic - before.reader
    );
  });

  it("keeps phrasing alone within one audience as the supporting text gets stronger", async () => {
    const question = "Are the labels readable?";
    const direct = "Labels are barely readable at dispatch. Call dispatch.";
    const detail = "Labels on parcels for dispatch. Check parcels.";
    const request = {
      question,
      reader: readerOf("reader", "company", "team", "other"),
      budget,
      companyGroups,
    };
    await add("guide", direct);
    await add("orders", detail);
    await add(
      "locations",
      "The parcels are at dispatch. Collect parcels from dispatch.",
      "other"
    );
    await add(
      "payroll",
      "The dispatch salaries are changing. Dispatch salaries rose.",
      "other"
    );
    const sources = async () => {
      const pack = await automaticPack(request);
      return pack.items.map(({ source }) => source).toSorted();
    };
    await expect(sources()).resolves.toStrictEqual(["guide", "orders"]);
    await add(
      "guide",
      `${direct.padEnd(700, "x")}\n\n${detail.padEnd(700, "x")}`
    );
    const expected = ["guide", "guide", "orders"];
    await expect(sources()).resolves.toStrictEqual(expected);
    const stronger = `Readable ${detail}`;
    await add(
      "guide",
      `${direct.padEnd(700, "x")}\n\n${stronger.padEnd(700, "x")}`
    );
    await expect(sources()).resolves.toStrictEqual(expected);
  });

  it("keeps stop-only passages out even with a repeated subject", async () => {
    const question = "Are the labels readable?";
    await add(
      "problem",
      "Labels are barely readable at dispatch. Call dispatch."
    );
    await add(
      "resolution",
      "The dispatch printers are fixed. Restart dispatch printing."
    );
    await add("other", "The drivers are waiting for dispatch.");
    await add(
      "payroll",
      "The dispatch salaries are under review. Dispatch pay is changing.",
      "other"
    );
    const pack = await automaticPack({
      question,
      reader: readerOf("reader", "company", "team", "other"),
      budget,
      companyGroups,
    });
    expect(pack.items.map(({ source }) => source).toSorted()).toStrictEqual([
      "problem",
    ]);
  });

  it("keeps the team answer that adds evidence beyond a public place and day", async () => {
    const question = "Where are deliveries to Dover on Monday?";
    await add("guide", "Where are taxis to Dover on Monday?", "company");
    await add("rota", "Dover staff meet Monday.");
    await add("freight", "Dover deliveries arrive at the east gate.");
    const pack = await automaticPack({
      question,
      reader,
      budget,
      companyGroups,
    });
    expect(pack.items.map(({ source }) => source).toSorted()).toStrictEqual([
      "freight",
      "guide",
    ]);
    const explicit = await recallFrom(shared(), { question, reader, budget });
    expect(explicit.items.map(({ source }) => source).toSorted()).toStrictEqual(
      ["freight", "guide", "rota"]
    );
  });

  it("distinguishes a visible root in an inflection from an incidental stem", async () => {
    await add("training", "De trainer ontvangt de lassers om negen uur.");
    await add("closure", "De werkplaats sluit twee weken.");
    const request = { reader, budget, companyGroups };
    const training = await automaticPack({
      ...request,
      question: "Wanneer worden lassers getraind?",
    });
    expect(training.items.map(({ source }) => source)).toStrictEqual([
      "training",
    ]);
    const weekend = await automaticPack({
      ...request,
      question: "Wie opent de werkplaats dit weekend?",
    });
    expect(weekend.items).toStrictEqual([]);
    expect(weekend.notFound).toStrictEqual(["opent", "werkplaats", "weekend"]);
  });

  it("counts a restricted reference only if packed and preserves company coverage outside the budget", async () => {
    await add("reference", "A12");
    await add("shared", "B34", "company");
    const request = { question: "A12 B34", reader, companyGroups };
    const small = await automaticPack({ ...request, budget: { tokens: 1 } });
    expect(small.items).toStrictEqual([]);
    expect(small.notFound).toStrictEqual(["A12"]);
    const full = await automaticPack({ ...request, budget });
    expect(full.notFound).toStrictEqual([]);
    expect(full.items.map(({ source }) => source).toSorted()).toStrictEqual([
      "reference",
      "shared",
    ]);
  });

  it("keeps the exact reference and a close paraphrase without admitting unrelated vector or stop word matches", async () => {
    const model = { name: "test", build: "1" };
    const request = {
      question: "Where is A12 stored in the depot?",
      reader,
      budget,
      meaning: { model, vector: [1, 0], floor: 0.35 },
    };
    await add("reference", "A12");
    await add("incidental", "The note is in the box.");
    for (const [source, vector] of [
      ["close", [1, 0]],
      ["weak", [0.4, 0.9]],
      ["mixed", [0.4, 0.9]],
      ["open", [0.4, 0.9]],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- put each vector on its own chunk
      const version = await add(
        source,
        source === "mixed" ? "Depot notes" : "Storage location",
        source === "open" ? "company" : "team"
      );
      // oxlint-disable-next-line no-await-in-loop -- install in source order
      await putVectorsIn(shared(), {
        model: { name: vectorModelNameOf(model), centre: [0, 0] },
        vectors: [{ chunk: { ...version, position: 0 }, vector: [...vector] }],
      });
    }
    const automatic = await automaticPack({ ...request, companyGroups });
    expect(
      automatic.items.map(({ source }) => source).toSorted()
    ).toStrictEqual(["close", "open", "reference"]);
    const explicit = await recallFrom(shared(), request);
    expect(explicit.items.map(({ source }) => source).toSorted()).toStrictEqual(
      ["close", "incidental", "mixed", "open", "reference", "weak"]
    );
  });

  it("completes a strong dispute from the weak side's own source without ranking another weak fact", async () => {
    const entity = {
      key: "site",
      kind: "customer" as const,
      names: ["Linden"],
    };
    const one = await add("minutes", "Copper depot opens", "company");
    const other = await add("amendment", "Copper closes");
    const { entities } = await remember(
      audience("company"),
      [entity],
      [
        fact("site", "Copper depot opens", {
          attribute: "status",
          value: "open",
          basis: { kind: "source", ...one, quote: "Copper depot opens" },
        }),
      ]
    );
    await remember(
      audience("team"),
      [{ ...entity, id: entities.site ?? "" }],
      [
        fact("site", "Copper closes", {
          attribute: "status",
          value: "closed",
          basis: { kind: "source", ...other, quote: "Copper closes" },
        }),
        fact("site", "Copper delivery tomorrow"),
      ],
      reader
    );
    const request = { question: "Copper depot", reader, budget, companyGroups };
    const pack = await automaticPack(request);
    expect(pack.contested).toHaveLength(1);
    expect(
      pack.memories.map(({ source, contested }) => [source, contested])
    ).toStrictEqual(
      expect.arrayContaining([
        [one, true],
        [other, true],
      ])
    );
    expect(pack.memories).toHaveLength(2);
    const weak = await automaticPack({
      ...request,
      question: "Copper shipments",
    });
    expect(weak.memories).toStrictEqual([]);
    const named = await automaticPack({ ...request, question: "Linden" });
    expect(named.memories).toHaveLength(3);
  });
});
