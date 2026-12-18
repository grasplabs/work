import type {
  Anchor,
  DocumentSummary,
  Fact,
  Folder,
  Library,
  LibraryDocument,
  LibraryRef,
  LibraryScope,
  Page,
  SearchHit,
} from "./contract.ts";

interface Collection {
  root: Folder;
  folder: Folder;
  hero: string;
  detail: string;
  related: string;
  producer?: string;
}

const anchors: Anchor[] = [
  { x: 0.32, y: 0.29 },
  { x: 0.71, y: 0.32 },
  { x: 0.47, y: 0.73 },
  { x: 0.17, y: 0.62 },
  { x: 0.81, y: 0.65 },
  { x: 0.51, y: 0.49 },
];

const section = (
  id: string,
  title: string,
  x: number,
  y: number,
  rows: [string, string, number, string, string, string, string?][]
): Collection[] => {
  const root: Folder = {
    kind: "folder",
    id,
    title,
    anchor: { x, y },
    count: rows.reduce((sum, row) => sum + row[2], 0),
  };
  return rows.map(
    ([key, label, count, hero, detail, related, producer], index) => ({
      root,
      folder: {
        kind: "folder",
        id: key,
        title: label,
        count,
        anchor: anchors[index] ?? root.anchor,
      },
      hero,
      detail,
      related,
      producer,
    })
  );
};

const agreement = "Brightwater pays within 30 days of the invoice date.";
const pilot =
  "The Rotterdam pilot starts with two dispatch desks on 12 January.";
const training =
  "Dispatch requested a second training session before the pilot.";
const company = [
  ...section("company", "Company", 0.57, 0.58, [
    [
      "acme",
      "Acme BV",
      4200,
      "Acme BV",
      "We build customs software for freight forwarders in Rotterdam and Antwerp.",
      "strategy vision mission business headquarters",
    ],
    [
      "handbook",
      "Handbook",
      1800,
      "Working at Acme",
      "Teams publish their weekly decisions on Thursday afternoon.",
      "onboarding policies people leave",
    ],
    [
      "strategy",
      "Strategy",
      2000,
      "Annual priorities",
      "Reduce duplicate declarations by sharing one shipment record across borders.",
      "goals targets leadership objectives",
    ],
  ]),
  ...section("teams", "Teams", 0.74, 0.23, [
    [
      "sales",
      "Sales",
      5200,
      "Sales",
      "Mila leads renewals and new accounts across the Benelux.",
      "pipeline quotes revenue deals",
    ],
    [
      "operations",
      "Operations",
      4600,
      "Operations",
      "The duty manager reviews overnight clearance holds at 08:30.",
      "customs escalations support incidents",
    ],
    [
      "engineering",
      "Engineering",
      6100,
      "Engineering",
      "Two rotating crews own the portal and declaration API.",
      "software developers deployments code",
    ],
    [
      "finance",
      "Finance",
      4100,
      "Finance",
      "Close the previous month by the third working day.",
      "billing invoice payments expenses",
    ],
  ]),
  ...section("customers", "Customers", 0.18, 0.54, [
    [
      "brightwater",
      "Brightwater",
      16_200,
      "Brightwater",
      "Brightwater moves refrigerated cargo through Rotterdam. Mila owns the renewal.",
      "invoice terms payments billing contract",
    ],
    [
      "noordkade",
      "Noordkade Customs",
      14_000,
      "Noordkade Customs",
      "The Antwerp desk needs a daily export of open declarations.",
      "broker logistics export declarations",
    ],
    [
      "haven",
      "Haven Logistics",
      10_000,
      "Haven Logistics",
      "Send release notices to the night shift before the first sailing.",
      "shipping transport",
    ],
    [
      "meridian",
      "Meridian Cargo",
      8000,
      "Meridian Cargo",
      "The air freight trial covers the Schiphol warehouse.",
      "aviation imports",
    ],
  ]),
  ...section("projects", "Projects", 0.41, 0.2, [
    [
      "portal",
      "Portal Roadmap",
      10_500,
      "Portal Roadmap",
      "Replace emailed status updates with one live clearance timeline.",
      "launch beta release pilot",
    ],
    [
      "pricing",
      "Q1 Pricing",
      7500,
      "Q1 Pricing",
      "Keep the base subscription flat and test a volume discount above 500 shipments.",
      "cost rates discounts fees",
    ],
    [
      "migration",
      "Ledger Migration",
      6000,
      "Ledger Migration",
      "Reconcile the opening balances before switching over the invoice feed.",
      "finance cutover",
    ],
  ]),
  ...section("playbooks", "Playbooks", 0.44, 0.83, [
    [
      "quotes",
      "Quoting",
      400,
      "Quote Follow-Up",
      "Draft a check-in two working days after an unanswered quote.",
      "sales proposals reminders deals",
    ],
    [
      "intake",
      "Intake",
      300,
      "Customer Intake",
      "Confirm the legal name and customs registration before opening an account.",
      "onboarding sales",
    ],
    [
      "handover",
      "Handover",
      300,
      "Shift Handover",
      "List blocked shipments and name the next person responsible for each.",
      "operations support",
    ],
  ]),
  ...section("sources", "Sources", 0.84, 0.58, [
    [
      "gmail",
      "Gmail",
      221_800,
      "Brightwater renewal terms",
      agreement,
      "email correspondence inbox",
      "gmail",
    ],
    [
      "drive",
      "Drive",
      137_000,
      "Portal pilot brief",
      pilot,
      "files roadmap google documents",
      "drive",
    ],
    [
      "meetings",
      "Meetings",
      40_000,
      "Rotterdam planning call",
      training,
      "calendar transcript notes",
      "calendar",
    ],
  ]),
];

const personal = section("private", "Only you", 0.5, 0.5, [
  [
    "notes",
    "Personal notes",
    24,
    "Mentoring journal",
    "Ask Nora how she prepared for her first board meeting.",
    "coaching private",
  ],
  [
    "uploads",
    "Private uploads",
    12,
    "Workshop reflections",
    "Practice presenting the opening slide without notes.",
    "presentation private",
  ],
]);

const stores: Record<LibraryScope, Promise<Collection[]>> = {
  company: Promise.resolve(company),
  personal: Promise.resolve(personal),
};
const roots = (collections: Collection[]) => [
  ...new Set(collections.map((c) => c.root)),
];
const topics = [
  "Account review",
  "Decision log",
  "Delivery plan",
  "Field notes",
  "Monthly update",
  "Next steps",
] as const;
const unavailable = (): never => {
  throw new Error("This library item is unavailable.");
};
const at = (c: Collection, index: number): DocumentSummary => {
  const { root, folder, hero, producer } = c;
  const id = `${folder.id}/${index}`;
  const own = root.id === "private";
  const topic = topics[(index - 1) % topics.length];
  const title =
    index === 0
      ? hero
      : `${topic} · ${folder.title} ${String(index).padStart(6, "0")}`;
  let ref: LibraryRef = { kind: "document", id };
  if (producer !== undefined) {
    ref = { kind: "source", producer, id };
  } else if (index === 0 && root.id === "playbooks") {
    ref = { kind: "skill", scope: "company", name: folder.id };
  } else if (index === 0 && root.id === "company") {
    ref = { kind: "workspace", id };
  } else if (index === 0 && !own) {
    ref = { kind: "entity", store: "shared", id };
  }
  const editor = index % 2 === 1 ? "Noor de Wit" : "Mila Vos";
  const author = producer === undefined ? editor : folder.title;
  const audience =
    ref.kind === "entity" || ref.kind === "source"
      ? "Shown for you"
      : "Everyone at Acme";
  return {
    kind: "item",
    title,
    ref,
    author: own ? "You" : author,
    audience: own ? "Only you" : audience,
    updatedAt: new Date(
      Date.UTC(2026, 11, 18, 9) - index * 600_000
    ).toISOString(),
  };
};

const resolve = (collections: Collection[], ref: LibraryRef) => {
  const id = ref.kind === "skill" ? `${ref.name}/0` : ref.id;
  const [key, number] = id.split("/");
  const c =
    collections.find((entry) => entry.folder.id === key) ?? unavailable();
  const index = Number(number);
  if (
    !Number.isInteger(index) ||
    index < 0 ||
    index >= c.folder.count ||
    id !== `${key}/${index}`
  ) {
    return unavailable();
  }
  const summary = at(c, index);
  const expected = summary.ref;
  if (
    expected.kind !== ref.kind ||
    (ref.kind === "source" &&
      (expected.kind !== "source" || ref.producer !== expected.producer)) ||
    (ref.kind === "entity" &&
      (expected.kind !== "entity" || ref.store !== expected.store)) ||
    (ref.kind === "skill" &&
      (expected.kind !== "skill" ||
        ref.scope !== expected.scope ||
        ref.name !== expected.name))
  ) {
    return unavailable();
  }
  return { c, summary, index };
};

const writer = (text: string, author?: string): Fact => ({
  text,
  evidence: {
    kind: "writer",
    badge: author === undefined ? "Shared fact" : `Said by ${author}`,
  },
});
const citation = (
  producer: string,
  quote: string,
  folder = producer
): Fact => ({
  text: quote,
  evidence: {
    kind: "citation",
    ref: { kind: "source", producer, id: `${folder}/0` },
    title: company.find((c) => c.folder.id === folder)?.hero ?? unavailable(),
    version: "2",
    quote,
  },
});
const agreements: Record<string, string> = {
  acme: "Keep a person responsible for every customs filing. Our software prepares the declaration and a licensed broker signs it.",
  handbook:
    "Pair new starters with a buddy from a different team for their first four weeks.",
  strategy:
    "Measure progress by the share of repeat shipments cleared without retyping an address.",
  sales:
    "Record the agreed volume and renewal date before sending a proposal to Finance.",
  operations:
    "Call the terminal directly if refrigerated cargo has been on hold for more than two hours.",
  engineering:
    "Release changes to the declaration API on Tuesdays, after a replay against last week’s anonymized shipments.",
  finance:
    "Match adjustments to the original invoice and include the shipment number on each credit note.",
  brightwater: "Route changes to the contract through Finance.",
  noordkade:
    "Deliver the export by 06:00 local time. Each row must include the broker reference and last clearance event.",
  haven:
    "Notify the shift lead by phone if the sailing time changes after 22:00.",
  meridian:
    "Compare the first fifty air waybills with the warehouse register before adding a second location.",
  portal:
    "Show a customer only the shipments they filed, and keep the emailed updates running until both desks have switched.",
  pricing:
    "Finance will compare the proposed tiers with the last quarter of invoices before Sales sends renewal letters.",
  migration:
    "Run both ledgers for one full close and ask Noor to sign off on the reconciliation.",
};

const excerpt = (c: Collection, index: number) => {
  if (index === 0 || c.producer === undefined) {
    return c.detail;
  }
  const notes = [
    "Check the declared volume against last month’s shipment report.",
    "The customs desk will use the broker reference as the shipment key.",
    "The first delivery window opens at 06:30 in Rotterdam.",
    "The night shift asked for a short summary of unresolved holds.",
    "Clearance times improved after the dispatch desk joined the morning review.",
    "Confirm the new cut-off time with both terminals.",
  ];
  return notes[(index - 1) % topics.length] ?? unavailable();
};
const compose = (
  c: Collection,
  summary: DocumentSummary,
  index: number
): LibraryDocument => {
  const { ref, title, updatedAt } = summary;
  const detail = index === 0 ? c.detail : `${title}\n\n${excerpt(c, index)}`;
  const versions = (text: string, previous: string) => [
    { version: "2", updatedAt, text },
    {
      version: "1",
      updatedAt: new Date(Date.parse(updatedAt) - 86_400_000).toISOString(),
      text: previous,
    },
  ];
  if (ref.kind === "source") {
    return {
      ...summary,
      kind: "source",
      capabilities: ["download"],
      provenance: {
        producer: ref.producer,
        origin: `${c.folder.title} / ${title}`,
      },
      versions: versions(detail, `Draft — ${title}`),
    };
  }
  if (ref.kind === "skill") {
    return {
      ...summary,
      kind: "playbook",
      filename: "SKILL.md",
      capabilities: ["download", "retire"],
      versions: versions(
        `---
name: ${ref.name}
description: ${c.detail}
---

# ${title}

1. Check the latest conversation and account owner.
2. ${c.detail}
3. Leave the draft for the owner to approve.`,
        `# ${title}

${c.detail}`
      ),
      usedBy:
        c.folder.id === "quotes"
          ? [
              {
                kind: "teammate",
                title: "Sales Follow-Up",
                href: "/agents/sales-follow-up",
              },
              {
                kind: "workflow",
                title: "Open quote reminders",
                href: "/workflows/quote-reminders",
              },
            ]
          : [],
    };
  }
  if (ref.kind === "document") {
    return {
      ...summary,
      kind: "written",
      capabilities:
        c.root.id === "private" ? ["download", "edit", "erase"] : ["download"],
      markdown: `# ${title}

${c.detail}

## Next steps

${c.root.id === "private" ? "Capture what worked after the next session." : `Review this with ${summary.author} and record the decision in the weekly update.`}`,
    };
  }
  const disputed = c.folder.id === "brightwater";
  const cited: Record<string, Fact[]> = {
    brightwater: [citation("drive", pilot)],
    portal: [
      citation("drive", pilot),
      citation("calendar", training, "meetings"),
    ],
  };
  const upcoming = cited[c.folder.id];
  return {
    ...summary,
    kind: "living",
    capabilities: [],
    sections: [
      { heading: "Overview", facts: [writer(c.detail)] },
      {
        heading: "Working agreements",
        facts: [
          writer(agreements[c.folder.id] ?? unavailable(), summary.author),
        ],
      },
      ...(upcoming ? [{ heading: "Coming up", facts: upcoming }] : []),
    ],
    disagreements: disputed
      ? [
          {
            alternatives: [
              citation("gmail", agreement),
              writer(
                "Brightwater has 45 days to pay under the renewal.",
                "Noor de Wit"
              ),
            ],
            review: { label: "Review in Home", href: "/inbox" },
          },
        ]
      : [],
  };
};

// A run is one arithmetic progression of document numbers. Sorting and
// ranking move runs, so even the last page costs only one page of records.
interface Run {
  c: Collection;
  first: number;
  step: number;
  count: number;
  rank: number;
}
const runs = (c: Collection): Run[] => [
  { c, first: 0, step: 1, count: 1, rank: 0 },
  ...topics.map((_, i) => ({
    c,
    first: i + 1,
    step: topics.length,
    count: Math.ceil((c.folder.count - i - 1) / topics.length),
    rank: 0,
  })),
];
const page = <T>(
  key: string,
  cursor: string | null | undefined,
  total: number,
  get: (offset: number) => T
): Page<T> => {
  const offset =
    cursor === null || cursor === undefined ? 0 : Number(cursor.split(":")[0]);
  if (
    cursor !== null &&
    cursor !== undefined &&
    (!Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset >= total ||
      cursor !== `${offset}:${key}`)
  ) {
    return unavailable();
  }
  const end = Math.min(total, offset + 80);
  return {
    total,
    items: Array.from({ length: end - offset }, (_, i) => get(offset + i)),
    nextCursor: end < total ? `${end}:${key}` : null,
  };
};
const fromRuns = <T>(
  key: string,
  cursor: string | null | undefined,
  ordered: Run[],
  get: (run: Run, index: number) => T
) => {
  const total = ordered.reduce((n, r) => n + r.count, 0);
  let start = 0;
  let position = 0;
  return page(key, cursor, total, (offset) => {
    for (; position < ordered.length; position += 1) {
      const run = ordered[position] ?? unavailable();
      if (offset < start + run.count) {
        return get(run, run.first + (offset - start) * run.step);
      }
      start += run.count;
    }
    return unavailable();
  });
};

// The synthetic semantic index groups related vocabulary with each topic.
// Numeric suffixes narrow the progression directly, including partial prefixes.
const ranked = (collections: Collection[], query: string, mode: string) => {
  const digits = / (?<suffix>\d{1,6})$/u.exec(query)?.groups?.suffix;
  const words = (
    digits === undefined ? query : query.slice(0, -digits.length - 1)
  ).split(/\s+/u);
  const hits: Run[] = [];
  for (const c of collections) {
    for (const run of runs(c)) {
      const sample = at(c, run.first).title.toLowerCase();
      const stem = run.first === 0 ? sample : sample.slice(0, -6);
      if (digits !== undefined && run.first !== 0) {
        const scale = 10 ** (6 - digits.length);
        const lower = Number(digits) * scale;
        const upper = Math.min(c.folder.count, lower + scale);
        run.first +=
          Math.max(0, Math.ceil((lower - run.first) / run.step)) * run.step;
        if (run.first >= upper) {
          continue;
        }
        run.count = Math.ceil((upper - run.first) / run.step);
      }
      const prefix = at(c, run.first).title.toLowerCase().startsWith(query);
      const context = [
        stem,
        c.root.title,
        c.folder.title,
        excerpt(c, run.first),
        c.related,
      ]
        .join(" ")
        .toLowerCase();
      const related =
        words.every((word) => context.includes(word)) &&
        (digits === undefined || run.first !== 0);
      if (prefix && mode !== "semantic") {
        run.rank = 0;
      } else if (related && mode !== "prefix") {
        run.rank = words.every((word) => stem.includes(word)) ? 1 : 2;
      } else {
        continue;
      }
      hits.push(run);
    }
  }
  return hits.toSorted(
    (a, b) => a.rank - b.rank || Number(a.first !== 0) - Number(b.first !== 0)
  );
};

export const synthetic500k: Library = {
  roots: async (scope) => structuredClone(roots(await stores[scope])),
  children: async (scope, parentId, cursor, sort = "updated") => {
    const collections = await stores[scope];
    const key = JSON.stringify([scope, parentId, sort]);
    const folders = collections
      .filter((c) => c.root.id === parentId)
      .map((c) => c.folder);
    if (folders.length) {
      if (sort === "name") {
        folders.sort((a, b) => a.title.localeCompare(b.title, "en"));
      }
      return page(key, cursor, folders.length, (i) =>
        structuredClone(folders[i] ?? unavailable())
      );
    }
    const c =
      collections.find((entry) => entry.folder.id === parentId) ??
      unavailable();
    if (sort === "updated") {
      return page(key, cursor, c.folder.count, (index) => at(c, index));
    }
    const ordered = runs(c).toSorted((a, b) =>
      at(c, a.first).title.localeCompare(at(c, b.first).title, "en")
    );
    return fromRuns(key, cursor, ordered, (_, index) => at(c, index));
  },
  path: async (scope, target) => {
    const collections = await stores[scope];
    if (typeof target === "string") {
      const top = roots(collections).find((each) => each.id === target);
      if (top) {
        return [structuredClone(top)];
      }
      const { root, folder } =
        collections.find((c) => c.folder.id === target) ?? unavailable();
      return structuredClone([root, folder]);
    }
    const { c } = resolve(collections, target);
    return structuredClone([c.root, c.folder]);
  },
  read: async (scope, ref) => {
    const { c, index, summary } = resolve(await stores[scope], ref);
    return compose(c, summary, index);
  },
  search: async (scope, query, requestedMode, cursor) => {
    const mode = requestedMode ?? "all";
    const q = query.trim().toLowerCase();
    return fromRuns<SearchHit>(
      JSON.stringify([scope, q, mode]),
      cursor,
      ranked(await stores[scope], q, mode),
      ({ c, rank }, index) => ({
        ...at(c, index),
        match: rank === 0 ? "prefix" : "semantic",
        snippet: excerpt(c, index),
        path: structuredClone([c.root, c.folder]),
      })
    );
  },
  terrain: async (scope, regionId, lod, revision) => {
    const current = `${scope}-1`;
    if (revision !== undefined && revision !== current) {
      return unavailable();
    }
    const collections = await stores[scope];
    if (lod === 2) {
      const c =
        collections.find((entry) => entry.folder.id === regionId) ??
        unavailable();
      return {
        revision: current,
        lod,
        peaks: anchors.slice(0, c.folder.count).map((anchor, i) => {
          const { ref, title } = at(c, i);
          return {
            id: `${c.folder.id}/${i}`,
            title: topics[i - 1] ?? title,
            ref,
            count: 1,
            height: 1,
            anchor: { ...anchor },
          };
        }),
      };
    }
    const folders =
      lod === 0 && regionId === null
        ? roots(collections)
        : collections
            .filter((c) => lod === 1 && c.root.id === regionId)
            .map((c) => c.folder);
    if (!folders.length) {
      return unavailable();
    }
    const max = Math.log1p(Math.max(...folders.map((f) => f.count)));
    return {
      revision: current,
      lod,
      peaks: folders.map(({ id, title, count, anchor }) => ({
        id,
        title,
        count,
        anchor: { ...anchor },
        height: Math.log1p(count) / max,
      })),
    };
  },
};
