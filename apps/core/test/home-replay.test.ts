import type { HomeBrief } from "@grasp-os/shared/home-preferences";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import type { HomeBriefThreadDecision } from "../src/home-brief-cache.ts";
import { makeHomeBrief } from "../src/home-brief.ts";
import { workspace } from "../src/platform/durable-objects.ts";
import { personalWorkspaceId } from "../src/platform/personal-workspace.ts";
import { steeredObjects } from "./agent-chat.ts";
import { homeModel, syncedMail, triaged } from "./home-mail-harness.ts";
import { mailboxes } from "./home-replay-fixtures.ts";
import { mockIdp } from "./idp.ts";
import { connectorConnection } from "./mail-connection.ts";
import { guardNetwork } from "./network-guard.ts";
import { signedInApi } from "./sign-in.ts";
import { storeHomeSkills } from "./stored-skills.ts";
import { connectDb } from "./test-env.ts";

const idp = mockIdp();
guardNetwork();
const start = Date.parse("2027-03-28T07:00:00Z");
/**
 * What each mailbox may cost and get wrong: the actions missed at each of
 * the two refreshes, the triage calls paid for, and the most reads of
 * synced messages over both. `aging` holds more mail than Home takes in,
 * so its misses count what still waits.
 */
const expected = {
  flood: { misses: [0, 0], calls: 1, maxReads: 71 },
  busy: { misses: [0, 0], calls: 1, maxReads: 96 },
  routine: { misses: [0, 0], calls: 0, maxReads: 40 },
  threads: { misses: [0, 0], calls: 1, maxReads: 5 },
  followUp: { misses: [0, 0], calls: 2, maxReads: 3 },
  aging: { misses: [50, 38], calls: 2, maxReads: 96 },
  billing: { misses: [0, 0], calls: 1, maxReads: 9 },
  finance: { misses: [0, 0], calls: 1, maxReads: 9 },
  sales: { misses: [0, 0], calls: 1, maxReads: 10 },
  verkoop: { misses: [0, 0], calls: 1, maxReads: 10 },
} as const;

describe("offline Home replay", () => {
  beforeAll(async () => {
    await storeHomeSkills();
  });

  // A scripted model makes a card for every thread it sees. This measures
  // access, local exclusions and time to triage, independently of model quality.
  it.each(mailboxes)(
    "replays $name through the Home cache",
    { timeout: 60_000 },
    async ({ name, provider, deliveries }) => {
      const person = await signedInApi(idp, "user");
      const actor = await person.api.whoami();
      const account = "owner@acme.test";
      const active = name === "aging" ? 2 : 1;
      const ids = await Promise.all(
        Array.from({ length: name === "busy" ? 8 : active }, async () => {
          const connection = await connectorConnection([], person.userId);
          await connectDb()
            .prepare("UPDATE connections SET account_email = ? WHERE id = ?")
            .bind(account, connection.id)
            .run();
          return connectionIdSchema.parse(connection.id);
        })
      );
      const usable = new Map(
        ids.map((id) => [id, { id, name, account, source: "native", provider }])
      );
      const preferences = {
        enabledConnectionIds: ids,
        focusRules: [],
        muteRules: [],
      };
      const own = workspace(env, personalWorkspaceId(person.userId));
      const claim = crypto.randomUUID();
      await own.claimHomeBrief(person.userId, claim);
      let reads = 0;
      const counted = {
        ...env,
        // SAFETY: count only synced mail reads, forwarding the real call.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        BRAIN_STORE: steeredObjects(env.BRAIN_STORE, {
          readVersion:
            (read) =>
            (...args) => {
              if (JSON.stringify(args).includes("sync")) {
                reads += 1;
              }
              return read(...args);
            },
        }) as Env["BRAIN_STORE"],
      };
      const cache = new Map<string, HomeBriefThreadDecision>();
      let previous: HomeBrief | null = null;
      const model = await homeModel({
        draft: () => ({}),
        triage: (asked) => {
          const locals = [...asked.matchAll(/"id":"(?<local>t\d+)"/gu)].map(
            (match) => match.groups?.local ?? ""
          );
          return {
            cards: locals.map((local) => triaged(local)),
            resolvesCardIds: name === "followUp" ? ["c1"] : [],
          };
        },
      });
      const refresh = async (turn: number) => {
        await Promise.all(
          deliveries.map(async (delivery, index) => {
            if ((delivery.turn ?? 0) !== turn) {
              return;
            }
            const id = ids[delivery.box ?? 0] ?? "";
            const mail = {
              ...delivery,
              thread: delivery.thread ?? `m${index}`,
              ago: turn === 0 ? index + 1 : 0,
            };
            const at = start - mail.ago * 60_000;
            if (delivery.established === true) {
              await syncedMail(person, id, account, {
                id: `prior${index}`,
                at: at - 120_000,
                mail: {
                  ...mail,
                  from: account,
                  to: delivery.from,
                  body: "Earlier proposal",
                },
              });
            }
            await syncedMail(person, id, account, {
              id: `m${index}`,
              at,
              mail,
            });
          })
        );
        const before = model.triages().length;
        const { brief, threadDecisions } = await makeHomeBrief(
          counted,
          actor,
          preferences,
          usable,
          new Date(start + turn * 60_000),
          previous,
          cache,
          { caller: "background" }
        );
        previous = brief;
        for (const decision of threadDecisions) {
          cache.set(decision.threadKey, decision);
        }
        expect(model.triages().length - before).toBeLessThanOrEqual(1);
        return {
          shown: brief.entries.flatMap((entry) =>
            entry.kind === "reply" ? [entry.subject] : []
          ),
          settled: cache.size,
        };
      };
      const first = await refresh(0);
      const next = await refresh(1);
      usable.clear();
      const revoked = await refresh(2);
      const spent = await own.homeSpendOn(person.userId, "2027-03-28");
      await own.releaseHomeBrief(person.userId, claim);
      const actions = deliveries.filter((d) => d.expected === "action");
      const metrics = [first, next].map(({ shown }, turn) => ({
        misses: actions.filter(
          (d) => (d.turn ?? 0) <= turn && !shown.includes(d.subject)
        ).length,
        noise: shown.filter(
          (subject) => !actions.some((d) => d.subject === subject)
        ).length,
      }));
      const { misses, calls, maxReads } = expected[name];
      const required = name === "aging" ? ["Oldest", "Quiet mailbox"] : [];
      const context =
        name === "threads"
          ? ["Can you confirm the delivery?", "out of the office"]
          : [];
      const prompts = model.triages().join(" ");
      expect({
        missing: required.filter((subject) => !first.shown.includes(subject)),
        omitted: context.filter((words) => !prompts.includes(words)),
        revoked: revoked.shown,
        settled: next.settled,
      }).toStrictEqual({
        missing: [],
        omitted: [],
        revoked: [],
        settled: Math.min(
          name === "aging" ? 24 : 96,
          new Set(deliveries.map((d, i) => d.thread ?? i)).size
        ),
      });
      expect(prompts).not.toMatch(/580194|login\.test|token=private/u);
      expect(metrics).toStrictEqual(
        misses.map((n) => ({ misses: n, noise: 0 }))
      );
      expect({
        spent,
        calls: model.triages().length,
        // Counted at all, and no more than allowed: how many when it isn't.
        reads: reads > 0 && reads <= maxReads ? "within" : reads,
      }).toStrictEqual({ spent: 650 * calls, calls, reads: "within" });
    }
  );
});
