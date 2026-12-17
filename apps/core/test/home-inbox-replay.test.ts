import type { HomeBrief } from "@grasp-os/shared/home-preferences";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { workspace } from "../src/durable-objects.ts";
import type { HomeBriefThreadDecision } from "../src/home-brief-cache.ts";
import { makeHomeBrief } from "../src/home-brief.ts";
import {
  decisionBatches,
  decisionSpend,
  readDecision,
} from "../src/home-decision.ts";
import { shadowPolicy } from "../src/home-shadow.ts";
import type { ShadowCandidate } from "../src/home-shadow.ts";
import { personalWorkspaceId } from "../src/personal-workspace.ts";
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
// Measured with this corpus against origin/main dcab9b8ea. Counts are
// missed actions at each snapshot, visible noise, triage calls and synced
// message reads over both refreshes. The two capacity-limited snapshots
// count waiting actions too.
const baseline = {
  offers: [0, 0, 4, 1, 5],
  aanbod: [0, 0, 4, 1, 5],
  flood: [0, 0, 0, 1, 1],
  busy: [1, 1, 0, 0, 0],
  routine: [0, 0, 0, 0, 0],
  threads: [2, 2, 0, 1, 1],
  followUp: [0, 1, 0, 2, 3],
  aging: [50, 38, 0, 2, 24],
  billing: [9, 9, 0, 0, 0],
  finance: [9, 9, 0, 0, 0],
  sales: [0, 0, 0, 1, 10],
  verkoop: [0, 0, 0, 1, 10],
} as const;
// Isolated scripted Decision 2 responses, driven only by minimized text.
// The scripted triager produces one independent card per thread, so
// omitting exactly those sources projects its answer without a second
// mailbox scan or counting a deferred item as suppressed.
const scripted = (candidates: ShadowCandidate[]) => {
  const eligible = candidates.flatMap((candidate) => candidate ?? []);
  const batches = decisionBatches({
    items: eligible.map(({ evidence }) => evidence),
    policy: shadowPolicy,
  });
  let cost = 0;
  const filtered = batches.flatMap((batch) => {
    const offer = /free trial package|gratis proefpakket/iu.test(batch.state);
    const yes = { type: "boolean", probability: 0.99 };
    const no = { type: "boolean", probability: 0.01 };
    const result = readDecision(batch, shadowPolicy, {
      response: {
        modelId: "gemini-decision-2",
        body: { usage: { total_tokens: 250 } },
      },
      usage: { inputTokens: 250, outputTokens: 0, totalTokens: 250 },
      answers: {
        action: offer ? no : yes,
        consequence: no,
        update: no,
        routine: offer ? yes : no,
      },
    });
    cost +=
      decisionSpend(result.usage.inputTokens, result.usage.outputTokens) ??
      Number.NaN;
    return result.filtered.flatMap(
      (index) => eligible[index]?.provenance ?? []
    );
  });
  return { filtered, cost, calls: batches.length };
};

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
      const filtered = new Set<string>();
      let decisionCalls = 0;
      let decisionCost = 0;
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
        const shadow: ShadowCandidate[] = [];
        const { brief, threadDecisions } = await makeHomeBrief(
          counted,
          actor,
          preferences,
          usable,
          new Date(start + turn * 60_000),
          previous,
          cache,
          { caller: "background", shadow: { candidates: shadow } }
        );
        const scoring = scripted(shadow);
        decisionCalls += scoring.calls;
        decisionCost += scoring.cost;
        for (const key of scoring.filtered) {
          filtered.add(key);
        }
        previous = brief;
        for (const decision of threadDecisions) {
          cache.set(decision.threadKey, decision);
        }
        expect(model.triages().length - before).toBeLessThanOrEqual(1);
        return {
          variant3: brief.entries.flatMap((entry) =>
            entry.kind === "reply" &&
            !entry.cites.some(({ key }) => filtered.has(key))
              ? [entry.subject]
              : []
          ),
          shown: brief.entries.flatMap((entry) =>
            entry.kind === "reply" ? [entry.subject] : []
          ),
          pending: brief.sources.some((source) => source.more),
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
      const measure = (variant: "shown" | "variant3") =>
        [first, next].map((snapshot, turn) => {
          const shown = snapshot[variant];
          return {
            misses: actions.filter(
              (d) => (d.turn ?? 0) <= turn && !shown.includes(d.subject)
            ).length,
            noise: shown.filter(
              (subject) => !actions.some((d) => d.subject === subject)
            ).length,
          };
        });
      const metrics = measure("shown");
      const third = measure("variant3");
      const [oldFirst, oldNext, noise, oldCalls, oldReads] = baseline[name];
      const extraCalls = ["busy", "billing", "finance"].includes(name) ? 1 : 0;
      const extraReads = {
        offers: 0,
        aanbod: 0,
        flood: 70,
        busy: 96,
        routine: 40,
        threads: 4,
        followUp: 0,
        aging: 72,
        billing: 9,
        finance: 9,
        sales: 0,
        verkoop: 0,
      };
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
        pending: next.pending,
        settled: next.settled,
      }).toStrictEqual({
        missing: [],
        omitted: [],
        revoked: [],
        pending: name === "aging" || name === "busy",
        settled: Math.min(
          name === "aging" ? 24 : 96,
          new Set(deliveries.map((d, i) => d.thread ?? i)).size
        ),
      });
      expect(prompts).not.toMatch(/580194|login\.test|token=private/u);
      // Compare on both snapshots, including the stress backlog. A filter
      // earns credit only for a labeled quiet delivery actually suppressed.
      const misses = name === "aging" ? [oldFirst, oldNext] : [0, 0];
      expect(metrics).toStrictEqual(misses.map((n) => ({ misses: n, noise })));
      expect(third).toStrictEqual(misses.map((n) => ({ misses: n, noise: 0 })));
      const safe = deliveries.filter(
        (delivery, index) =>
          delivery.expected === "quiet" &&
          filtered.has(`sync:${ids[delivery.box ?? 0]}/1/m${index}`)
      );
      const scores: Record<string, number> = {
        offers: 5,
        aanbod: 5,
        aging: 2,
        flood: 1,
      };
      const count = scores[name] ?? 0;
      expect({
        safe: safe.length,
        filtered: filtered.size,
        decisionCalls,
        decisionCost,
        spent,
        extraCalls: model.triages().length - oldCalls,
        extraReads: reads - oldReads,
      }).toStrictEqual({
        safe: noise,
        filtered: noise,
        decisionCalls: count,
        decisionCost: 25 * count,
        spent: 650 * (oldCalls + extraCalls),
        extraCalls,
        extraReads: extraReads[name],
      });
    }
  );
});
