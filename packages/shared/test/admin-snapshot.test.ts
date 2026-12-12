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
  contract: null,
  members: [],
  integrations: null,
  usage: [],
  ...changes,
});

describe("the admin snapshot as the console reads it", () => {
  it("reads a newer core's answer, dropping what it doesn't know", () => {
    const base = snapshot();
    const newer = snapshot({
      roster: {
        ...base.roster,
        teams: base.roster.teams.map((team) => ({ ...team, colour: "red" })),
        people: base.roster.people.map((one) => ({ ...one, pronouns: "she" })),
      },
      plan: { ...base.plan, rhythm: "weekly" },
      agreements: { ...base.agreements, insurance: true },
      contacts: { sponsor: "Ann" },
      contract: { signed: true },
      integrations: {
        connected: [],
        personal: [],
        needed: [],
        requests: [],
        builds: [{ app: "acme_erp" }],
      },
      usage: [
        {
          day: "2026-10-16",
          use: {
            dreams: {
              "a-model": {
                calls: 1,
                tokensIn: 1,
                kept: 0,
                tokensOut: 1,
                seconds: 0,
              },
            },
          },
        },
      ],
      added: "a field this console doesn't know",
    });

    expect(adminSnapshotSchema.parse(newer)).toStrictEqual(
      adminSnapshotSchema.parse(
        snapshot({
          integrations: {
            connected: [],
            personal: [],
            needed: [],
            requests: [],
          },
          usage: [{ day: "2026-10-16", use: {} }],
        })
      )
    );
  });

  it("drops a purpose it doesn't know whatever that purpose's numbers look like", () => {
    const newer = snapshot({
      usage: [
        {
          day: "2026-10-16",
          use: { dreams: { "a-model": { minutes: 3 } }, wishes: 4 },
        },
      ],
    });

    expect(adminSnapshotSchema.parse(newer)).toStrictEqual(
      adminSnapshotSchema.parse(
        snapshot({ usage: [{ day: "2026-10-16", use: {} }] })
      )
    );
  });

  it("reads an older core's flow, which doesn't say how its Grasp opens, as opening once its admin finishes", () => {
    const { opens: _opens, ...older } = { ...defaultFlow, on: false };
    const read = adminSnapshotSchema.safeParse(
      snapshot({ flow: { flow: older, changed: true } })
    );

    expect(read.data?.flow).toStrictEqual({
      flow: { ...older, opens: "finished" },
      changed: true,
    });
  });

  // Grasp's AI as staff set it: production's admin is deployed apart from
  // the cores, and can be older or newer than the one it reads.
  describe("Grasp's AI", () => {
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

    it("reads an older core's answer, which has none, as nothing chosen there yet", () => {
      const read = adminSnapshotSchema.parse(snapshot());

      expect(read.graspAi).toBeUndefined();
    });

    it("is read by an admin of an earlier release, which doesn't know it, as if it weren't there", () => {
      const older = adminSnapshotSchema.omit({ graspAi: true });

      expect(older.parse(snapshot({ graspAi }))).toStrictEqual(
        older.parse(snapshot())
      );
    });

    it("reads a newer core's, with a provider and fields this admin doesn't know, keeping what it knows", () => {
      const [opus] = graspAi.models;
      const read = adminSnapshotSchema.parse(
        snapshot({
          graspAi: {
            ...graspAi,
            source: "someone_else",
            budgetAlerts: [80, 100],
            models: [
              { ...opus, context: 1_000_000 },
              {
                model: "gemini/gemini-4-pro",
                name: "Gemini 4 Pro",
                provider: "gemini",
                inputUsd: 2,
                outputUsd: 12,
                keyed: false,
                whereItRuns: "Google, United States",
              },
            ],
          },
        })
      );

      expect({
        source: read.graspAi?.source,
        providers: read.graspAi?.models.map(({ provider }) => provider),
        opus: read.graspAi?.models[0],
      }).toStrictEqual({
        source: "someone_else",
        providers: ["anthropic", "gemini"],
        opus,
      });
    });
  });
});
