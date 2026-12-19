import { defaultFlow } from "@grasp-os/shared/onboarding-flow";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { migrateOnWake } from "../src/db/migrate.ts";
import migrations from "../src/db/onboarding/migrations/migrations.js";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { adminCommands, adminSnapshot } from "./admin-command.ts";
import { mockIdp } from "./idp.ts";
import { signedInApi } from "./sign-in.ts";

// The onboarding's place and choices as a release before the setup lost
// its Pulse, listening, review and open screens kept them
// (0060_retired_onboarding_keys_dropped.sql), read now that core reads
// both strictly. The ways it can fail, tried here:
//
// - A place or choices kept then refused on every read: the admin's
//   onboarding, the gate, the admin's snapshot and setting the flow all
//   failing for the company.
// - What the admin finished, or chose, lost on the way: a screen they
//   finished asked again, a choice forgotten.
// - A row that isn't what the release before wrote changed into one that
//   reads, so nothing says it is broken.

const idp = mockIdp();

/** The migration that drops the retired keys: its place in the journal. */
const retiredKeysDropped = (): number => {
  const entry = migrations.journal.entries.find(
    ({ tag }) => tag === "0060_retired_onboarding_keys_dropped"
  );
  if (entry === undefined) {
    throw new Error("The journal has no migration dropping the retired keys");
  }
  return entry.idx;
};

/**
 * Keeps `place` and `choices` as written on the schema of the release
 * before (every migration before the one that drops the retired keys),
 * then migrates them as the next release's wake does.
 */
const keptThenMigrated = async (place: string | null, choices: string | null) =>
  await runInDurableObject(onboardingStore(env), async (_instance, state) => {
    const { sql } = state.storage;
    await state.storage.deleteAll();
    migrateOnWake(state, {
      journal: {
        entries: migrations.journal.entries.filter(
          ({ idx }) => idx < retiredKeysDropped()
        ),
      },
      migrations: migrations.migrations,
    });
    sql.exec(
      "INSERT INTO onboarding (id, place, choices) VALUES (1, ?, ?)",
      place,
      choices
    );
    migrateOnWake(state, migrations);
    return sql
      .exec<{
        place: string | null;
        choices: string | null;
      }>("SELECT place, choices FROM onboarding WHERE id = 1")
      .one();
  });

/** Whether reading the admin's place is refused. */
const placeRefused = async () =>
  await onboardingStore(env)
    .place()
    .then(() => false)
    .catch(() => true);

describe("an onboarding kept before the setup's screens were retired", () => {
  it("reads, sets its flow and opens as before, with every screen and choice that still exists kept", async () => {
    const kept = await keptThenMigrated(
      JSON.stringify({
        done: [
          "welcome",
          "pulse",
          "ai",
          "company",
          "listening",
          "review",
          "open",
        ],
      }),
      JSON.stringify({
        sources: ["sharepoint", "confluence"],
        sourcesWanted: ["Quillfeather Vault"],
        pulse: "wanted",
        hr: { kind: "platform", name: "Personio" },
      })
    );
    const store = onboardingStore(env);
    const { api } = await signedInApi(idp, "admin");
    // Closed, so whether it is behind the company reads what the admin finished.
    await adminCommands().close();
    const snapshot = await adminSnapshot();
    const set = await adminCommands().setFlow(defaultFlow);

    expect({
      place: await store.place(),
      choices: await store.choices(),
      behind: await api.onboarding.behind(),
      snapshot: snapshot.place,
      set: set.applied,
    }).toStrictEqual({
      place: { done: ["welcome", "ai", "company"] },
      choices: {
        sources: ["sharepoint", "confluence"],
        sourcesWanted: ["Quillfeather Vault"],
        hr: { kind: "platform", name: "Personio" },
      },
      behind: false,
      snapshot: { done: ["welcome", "ai", "company"] },
      set: "now",
    });
    expect(kept).toStrictEqual({
      place: JSON.stringify({ done: ["welcome", "ai", "company"] }),
      choices: JSON.stringify({
        sources: ["sharepoint", "confluence"],
        sourcesWanted: ["Quillfeather Vault"],
        hr: { kind: "platform", name: "Personio" },
      }),
    });
  });

  it("leaves a place or choices it can't read as they are", async () => {
    const notJson = { place: "not json", choices: "{pulse" };
    const notTheirShape = {
      place: JSON.stringify({ done: "listening" }),
      choices: '["pulse"]',
    };
    const first = await keptThenMigrated(notJson.place, notJson.choices);
    const second = await keptThenMigrated(
      notTheirShape.place,
      notTheirShape.choices
    );

    expect([first, second]).toStrictEqual([notJson, notTheirShape]);
  });

  it("leaves a place whose finished screens aren't all names as it is, still refused", async () => {
    const withNull = '{"done": ["welcome", null, "pulse"]}';
    const withTrue = '{"done": [true, "pulse"]}';
    const first = await keptThenMigrated(withNull, null);
    const firstRefused = await placeRefused();
    const second = await keptThenMigrated(withTrue, null);
    const secondRefused = await placeRefused();

    expect([first.place, second.place]).toStrictEqual([withNull, withTrue]);
    expect([firstRefused, secondRefused]).toStrictEqual([true, true]);
  });

  it("keeps a place with only retired screens finished as one with none finished", async () => {
    const kept = await keptThenMigrated(
      JSON.stringify({ done: ["pulse", "listening"] }),
      null
    );

    expect(kept.place).toBe(JSON.stringify({ done: [] }));
    await expect(onboardingStore(env).place()).resolves.toStrictEqual({
      done: [],
    });
  });

  it("leaves no place and no choices as none, and drops a Pulse answer of null alone", async () => {
    const none = await keptThenMigrated(null, null);
    const nullAnswers = await keptThenMigrated(
      null,
      JSON.stringify({ pulse: null, hr: null })
    );

    expect([none, nullAnswers]).toStrictEqual([
      { place: null, choices: null },
      { place: null, choices: JSON.stringify({ hr: null }) },
    ]);
  });
});
