import { STARTING_ORG_RULES } from "@grasp-os/shared/admin/onboarding-admin";
import { describe, expect, it } from "vite-plus/test";

import { adminSnapshotSchema } from "../src/admin-snapshot.ts";
import { defaultFlow } from "../src/onboarding-flow.ts";

const now = "2026-10-17T09:00:00.000Z";

/** A snapshot as a core of this release sends it, with `changes` made. */
const snapshot = (changes: Record<string, unknown> = {}) => ({
  now,
  company: {
    name: "Acme",
    timeZone: "Europe/Amsterdam",
    signInDomains: ["acme.test"],
    signIn: ["microsoft"],
    admins: [],
  },
  contacts: null,
  roster: {
    teams: [{ id: "sales", name: "Sales", lead: null, does: "", off: false }],
    people: [
      {
        id: "lea",
        name: "Lea Lund",
        email: "",
        team: "sales",
        title: "",
        away: false,
      },
    ],
  },
  plan: { start: "2026-10-16", days: 14 },
  agreements: { processing: true, assessment: true, council: "none" },
  agreed: true,
  paused: false,
  told: true,
  mapped: [],
  links: [],
  interviews: [],
  works: { works: [], rules: STARTING_ORG_RULES, counted: [] },
  setup: {
    setup: { languages: [], limits: [], terms: [] },
    changed: false,
    suggested: { languages: [], limits: [], terms: [] },
  },
  kickoff: null,
  gate: {
    open: false,
    closedSince: null,
    threshold: 70,
    known: 0,
    ready: false,
    over: false,
    openedAt: null,
  },
  flow: { flow: defaultFlow, changed: false },
  place: { done: [] },
  contract: null,
  members: [],
  integrations: null,
  asked: [],
  suggested: [],
  usage: [],
  stephen: null,
  reviews: null,
  graspAi: null,
  ...changes,
});

/** Whether the admin reads `answer` as a core's snapshot. */
const read = (answer: unknown): boolean =>
  adminSnapshotSchema.safeParse(answer).success;

describe("the admin snapshot as the console reads it", () => {
  it("reads a core's answer, dropping what this schema doesn't name", () => {
    const base = snapshot();
    const more = snapshot({
      roster: {
        ...base.roster,
        teams: base.roster.teams.map((team) => ({ ...team, colour: "red" })),
        people: base.roster.people.map((one) => ({ ...one, pronouns: "she" })),
      },
      plan: { ...base.plan, rhythm: "weekly" },
      agreements: { ...base.agreements, insurance: true },
      integrations: {
        connected: [],
        personal: [],
        needed: [],
        requests: [],
        builds: [{ app: "acme_erp" }],
      },
      added: "a field this console doesn't know",
    });

    expect(adminSnapshotSchema.parse(more)).toStrictEqual(
      adminSnapshotSchema.parse(
        snapshot({
          integrations: {
            connected: [],
            personal: [],
            needed: [],
            requests: [],
          },
        })
      )
    );
  });

  it("refuses an answer of an older core, which lacks what this release sends or says it otherwise", () => {
    const { opens: _opens, ...flowWithoutOpens } = {
      ...defaultFlow,
      on: false,
    };
    const without = (field: string) =>
      Object.fromEntries(
        Object.entries(snapshot()).filter(([key]) => key !== field)
      );

    expect({
      current: read(snapshot()),
      withoutFlow: read(without("flow")),
      withoutPlace: read(without("place")),
      withoutAsked: read(without("asked")),
      withoutStephen: read(without("stephen")),
      withoutReviews: read(without("reviews")),
      withoutGraspAi: read(without("graspAi")),
      flowWithoutOpens: read(
        snapshot({ flow: { flow: flowWithoutOpens, changed: true } })
      ),
      // Read as strictly under a purpose it doesn't know as under one it does.
      unknownPurposeUnread: read(
        snapshot({
          usage: [
            {
              day: "2026-10-16",
              use: { dreams: { "a-model": { minutes: 3 } } },
            },
          ],
        })
      ),
      removedSource: read(
        snapshot({
          integrations: {
            connected: [
              {
                source: "composio",
                provider: "gmail",
                state: "works",
                hidden: false,
                connectedBy: null,
                connectedAt: now,
                account: null,
              },
            ],
            personal: [],
            needed: [],
            requests: [],
          },
        })
      ),
      contactsHeld: read(snapshot({ contacts: { sponsor: "Ann" } })),
    }).toStrictEqual({
      current: true,
      withoutFlow: false,
      withoutPlace: false,
      withoutAsked: false,
      withoutStephen: false,
      withoutReviews: false,
      withoutGraspAi: false,
      flowWithoutOpens: false,
      unknownPurposeUnread: false,
      removedSource: false,
      contactsHeld: false,
    });
  });

  it("reads the servers a core says the company suggested by name, address and time alone, none from a core older than the release that sends them, and null while connect didn't answer", () => {
    const server = {
      name: "Issues",
      address: "https://mcp.example.com/mcp",
      suggestedAt: now,
    };
    const { suggested: _suggested, ...older } = snapshot();

    expect({
      read: adminSnapshotSchema.parse(
        snapshot({ suggested: [{ ...server, suggestedBy: "u-ann" }] })
      ).suggested,
      older: adminSnapshotSchema.parse(older).suggested,
      unread: adminSnapshotSchema.parse(snapshot({ suggested: null }))
        .suggested,
    }).toStrictEqual({ read: [server], older: [], unread: null });
  });

  it("reads a newer core's use under a purpose it doesn't know apart, naming it, and adds nothing of it to what it knows", () => {
    const took = { calls: 2, tokensIn: 10, kept: 0, tokensOut: 5, seconds: 0 };
    const parsed = adminSnapshotSchema.parse(
      snapshot({
        usage: [
          {
            day: "2026-10-16",
            use: { reading: { "a-model": took }, dreams: { "a-model": took } },
          },
          { day: "2026-10-17", use: { reading: { "a-model": took } } },
        ],
      })
    );

    expect(parsed.usage).toStrictEqual([
      {
        day: "2026-10-16",
        use: { reading: { "a-model": took } },
        leftOut: ["dreams"],
      },
      { day: "2026-10-17", use: { reading: { "a-model": took } } },
    ]);
  });

  it("reads a newer core's Grasp's AI, with a provider and a source this admin doesn't know, as their ids", () => {
    const graspAi = {
      source: "someone_else",
      chosen: null,
      model: null,
      defaultModel: null,
      limitUsd: 250,
      limitChosen: false,
      spentUsd: 0,
      models: [
        {
          model: "kugel/one",
          name: "Kugel One",
          provider: "kugel",
          inputUsd: 1,
          outputUsd: 2,
          keyed: false,
          whereItRuns: "Kugel, EU",
        },
      ],
    };

    expect(
      adminSnapshotSchema.parse(snapshot({ graspAi })).graspAi
    ).toStrictEqual(graspAi);
  });

  it("reads Grasp's AI as staff set it, and null while its core couldn't read Grasp's keys there", () => {
    const graspAi = {
      source: "grasp",
      chosen: "anthropic/claude-opus-5-5",
      model: "anthropic/claude-opus-5-5",
      defaultModel: "anthropic/claude-sonnet-5-5",
      limitUsd: 250,
      limitChosen: true,
      spentUsd: 12.5,
      models: [
        {
          model: "anthropic/claude-opus-5-5",
          name: "Claude Opus 5.5",
          provider: "anthropic",
          inputUsd: 4,
          outputUsd: 20,
          keyed: true,
          whereItRuns: "Anthropic, United States",
        },
      ],
    };

    expect({
      set: adminSnapshotSchema.parse(snapshot({ graspAi })).graspAi,
      unread: adminSnapshotSchema.parse(snapshot()).graspAi,
    }).toStrictEqual({ set: graspAi, unread: null });
  });
});
