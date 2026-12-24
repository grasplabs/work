import { describe, expect, it } from "vite-plus/test";

import { mockIdp } from "./idp.ts";
import { fullScan, planOf, recordedQueries } from "./query-plans.ts";
import { refusal, signedInApi } from "./sign-in.ts";

const idp = mockIdp();

/** Signing people in can be slow on CI. */
const slow = { timeout: 60_000 };

describe("notifications", slow, () => {
  it("refuse marking read what no list showed", async () => {
    const owner = await signedInApi(idp, "builder");
    await expect(
      Promise.all([
        refusal(owner.api.notifications.markRead([], "yesterday")),
        refusal(
          owner.api.notifications.markRead(
            Array.from({ length: 51 }, () => crypto.randomUUID()),
            new Date().toISOString()
          )
        ),
      ])
    ).resolves.toMatchObject([
      { code: "notification.invalid" },
      { code: "notification.invalid" },
    ]);
  });

  it("are listed and read by the person's own index, with no sort of their own", async () => {
    const owner = await signedInApi(idp, "builder");
    const queries = await recordedQueries(async () => {
      await owner.api.notifications.list();
      await owner.api.notifications.list({
        at: new Date().toISOString(),
        id: crypto.randomUUID(),
      });
      await owner.api.notifications.markRead(
        [crypto.randomUUID()],
        new Date().toISOString()
      );
    });
    const plans = await Promise.all(
      queries
        .filter(({ query }) => query.includes('"notifications"'))
        .map(async (recorded) => await planOf(recorded))
    );

    expect(plans).not.toStrictEqual([]);
    expect(
      plans.filter(
        (plan) =>
          !plan.some((step) => /SEARCH notifications USING/u.test(step)) ||
          plan.some((step) => fullScan.test(step))
      )
    ).toStrictEqual([]);
    // The set of distinct senders may use a temporary index, ordering never.
    expect(
      plans.flat().filter((step) => step.includes("TEMP B-TREE FOR ORDER"))
    ).toStrictEqual([]);
  });
});
