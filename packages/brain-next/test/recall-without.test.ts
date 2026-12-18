import type { RecallRequest } from "@grasp-os/brain-next/contract";
import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { findingsWithout, packAcross } from "../src/across.ts";
import { packItemTokens, recallBudgetMax } from "../src/contract.ts";

// What the host withholds of what a store found (a team's claim or drawing
// the onboarding no longer holds standing: core's brain-search.ts
// `toldStanding`), taken out before anything is packed of it
// (`findingsWithout`). The ways it can fail: a word or a phrase only it
// holds still counting as found; it taking room in the budget, so what
// stands is shortened or left out; or, left out by the budget itself, still
// making the pack say it was cut short. Each is compared with the store
// before the withheld sources were added: the pack must be the same.

const reader = { person: "reader", groups: [] };
const store = () => env.BRAIN_STORE.getByName(`person:${reader.person}`);
const add = async (source: string, text: string) =>
  await store().addSource({
    source,
    change: source,
    text,
    access: { kind: "owner", person: reader.person },
  });

/** The sources the host withholds here. */
const gone = (source: string): boolean => source.startsWith("drawing:");

/** The pack of what the store finds for `request`, without what is withheld. */
const packedWithout = async (request: RecallRequest) =>
  packAcross(
    request.question,
    request.budget.tokens,
    findingsWithout(request.question, [await store().find(request)], gone)
  );

/** The pack of everything the store finds, withheld or not. */
const packedWith = async (request: RecallRequest) =>
  packAcross(request.question, request.budget.tokens, [
    await store().find(request),
  ]);

describe("recall without what the host withholds", () => {
  beforeEach(async () => {
    await reset();
  });

  it("says a word or phrase only what is withheld holds not found, as before it was added", async () => {
    await add("upload:kept", "New tickets arrive in Zendesk.");
    const request = {
      question: 'How are tickets opened in "Xenocobalt"?',
      reader,
      budget: { tokens: recallBudgetMax },
    };
    const before = await store().recall(request);
    await add("drawing:gone", "Open the ticket in Xenocobalt.");
    const found = await packedWith(request);
    expect({
      before: before.notFound,
      found: found.notFound,
      without: await packedWithout(request),
    }).toStrictEqual({
      before: ["Xenocobalt", "opened", "xenocobalt"],
      found: [],
      without: before,
    });
  });

  it("spends none of the budget on what is withheld, whether it would have been packed or left out, and says the pack is cut short only as before", async () => {
    await add(
      "upload:kept",
      "Tickets arrive in Zendesk, every one of them, all day long."
    );
    const question = "How do tickets arrive in Zendesk queues?";
    const unlimited = await store().recall({
      question,
      reader,
      budget: { tokens: recallBudgetMax },
    });
    const [kept] = unlimited.items;
    if (kept === undefined) {
      throw new Error("Nothing was found");
    }
    // Room for what stands, whole, and nothing more.
    const request = {
      question,
      reader,
      budget: { tokens: packItemTokens(kept) },
    };
    const before = await store().recall(request);
    // Found after it, by fewer of the question's words, and too long to
    // fit beside it: the budget leaves it out.
    await add("drawing:after", "Zendesk ".padEnd(700, "x"));
    const after = await packedWith(request);
    const afterWithout = await packedWithout(request);
    // Found before it, by every word of the question, and shorter: it
    // takes the room.
    await add("drawing:first", "Tickets arrive in Zendesk queues.");
    const first = await packedWith(request);
    expect({
      before: {
        sources: before.items.map(({ source }) => source),
        whole: before.items.map(({ whole }) => whole),
        truncated: before.truncated,
      },
      after: {
        sources: after.items.map(({ source }) => source),
        truncated: after.truncated,
      },
      first: first.items.map(({ source }) => source),
      afterWithout,
      firstWithout: await packedWithout(request),
    }).toStrictEqual({
      before: { sources: ["upload:kept"], whole: [true], truncated: false },
      after: { sources: ["upload:kept"], truncated: true },
      first: ["drawing:first"],
      afterWithout: before,
      firstWithout: before,
    });
  });
});
