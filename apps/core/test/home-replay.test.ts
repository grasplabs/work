import type { HomeBrief } from "@grasp-os/shared/home-preferences";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import type { HomeBriefThreadDecision } from "../src/home-brief-cache.ts";
import { makeHomeBrief } from "../src/home-brief.ts";
import { homeModel, syncedMail, triaged } from "./home-mail-harness.ts";
import type { Delivery } from "./home-replay-fixtures.ts";
import { mailboxes } from "./home-replay-fixtures.ts";
import { mockIdp } from "./idp.ts";
import { connectorConnection } from "./mail-connection.ts";
import { guardNetwork } from "./network-guard.ts";
import { signedInApi } from "./sign-in.ts";
import { storeHomeSkills } from "./stored-skills.ts";

const idp = mockIdp();
guardNetwork();
const start = Date.parse("2027-03-28T07:00:00Z");
// Frozen first and second refresh counts from running this same workerd
// harness on 218858a22. Replay only the old branches exercised by this
// corpus (single latest delivery, no calendar or filing overrides).
const priorCounts: Record<string, number[]> = {
  flood: [0, 1],
  billing: [0, 0],
  finance: [0, 0],
  sales: [4, 4],
  verkoop: [4, 4],
};
const priorReplay = (deliveries: readonly Delivery[]) => {
  const cache = new Set<Delivery>();
  const shown: string[] = [];
  return [0, 1].map(() => {
    let remaining = 12;
    for (const mail of deliveries
      .filter((item) => !cache.has(item))
      .slice(0, 24)) {
      if (remaining === 0) {
        break;
      }
      cache.add(mail);
      if (
        (mail.established !== true &&
          /^(?:no-reply|notifications)@/iu.test(mail.from)) ||
        /^(?:thanks!|bedankt|ok|top)$/iu.test(mail.body)
      ) {
        continue;
      }
      shown.push(mail.subject);
      remaining -= 1;
    }
    return {
      shown: [...shown],
      pending: cache.size < deliveries.length,
      settled: cache.size,
    };
  });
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
      const connection = await connectorConnection([], person.userId);
      const id = connectionIdSchema.parse(connection.id);
      const account = "owner@acme.test";
      const usable = new Map([
        [id, { id, name, account, source: "native", provider }],
      ]);
      const preferences = {
        enabledConnectionIds: [id],
        focusRules: [],
        muteRules: [],
      };
      const cache = new Map<string, HomeBriefThreadDecision>();
      let previous: HomeBrief | null = null;
      const model = await homeModel({
        draft: () => ({}),
        triage: (asked) => {
          const ids = [...asked.matchAll(/"id":"(?<local>t\d+)"/gu)].map(
            (match) => match.groups?.local ?? ""
          );
          return { cards: ids.map((local) => triaged(local)) };
        },
      });
      await Promise.all(
        deliveries.map(async (delivery, index) => {
          const mail = { ...delivery, thread: `m${index}`, ago: index + 1 };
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
          await syncedMail(person, id, account, { id: mail.thread, at, mail });
        })
      );
      const refresh = async (turn: number) => {
        const before = model.triages().length;
        const { brief, threadDecisions } = await makeHomeBrief(
          env,
          actor,
          preferences,
          usable,
          new Date(start + turn * 60_000),
          previous,
          cache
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
          pending: brief.sources.some((source) => source.more),
          settled: cache.size,
        };
      };
      const first = await refresh(0);
      const next = await refresh(1);
      usable.clear();
      const revoked = await refresh(2);
      const actions = deliveries
        .filter((d) => d.expected === "action")
        .map((d) => d.subject);
      const expected = {
        shown: actions,
        pending: false,
        settled: deliveries.length,
      };
      const baseline = priorReplay(deliveries);
      expect({
        first,
        next,
        revoked: revoked.shown,
        calls: model.triages().length,
      }).toStrictEqual({
        first: expected,
        next: expected,
        revoked: [],
        calls: 1,
      });
      expect(baseline.map((turn) => turn.shown.length)).toStrictEqual(
        priorCounts[name]
      );
      const improvement =
        name === "flood"
          ? 1
          : deliveries.filter((mail) => mail.from === "no-reply@service.test")
              .length;
      expect(first.shown.length - (baseline[0]?.shown.length ?? 0)).toBe(
        improvement
      );
      expect(model.triages().join(" ")).not.toMatch(/580194|login\.test/u);
    }
  );
});
