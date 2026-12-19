import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { findingsWithout, packAcross } from "../src/across.ts";
import { recallLimit } from "../src/contract.ts";

const reader = { person: "reader", groups: ["team:planning"] };
const shared = () => env.BRAIN_STORE.getByName("brain");
const own = () => env.BRAIN_STORE.getByName("person:reader");
const request = (question: string) => ({
  question,
  reader,
  mode: "automatic" as const,
  budget: { tokens: 3000 },
});

const add = async (source: string, text: string, group = "team:planning") =>
  await shared().addSource({
    source,
    text,
    change: source,
    access: { kind: "audience", group },
  });

// Counting hidden hits would let a reader infer a term's presence from
// the order of two public answers, even if the hidden text never leaked.
describe("automatic passage recall", () => {
  beforeEach(async () => {
    await reset();
  });

  it("counts a readable chunk once across indexes and never counts another team's hits", async () => {
    await add("dock", "Dock.");
    await add("bay", "Dock in the bay.");
    await add("crane", "Crane at the north entrance.");
    const asked = request("crane dock");
    const before = await shared().find(asked);
    expect(before.automatic?.counts).toStrictEqual([1, 2]);
    const packed = await shared().recall(asked);
    expect(packed.items[0]?.source).toBe("crane");
    await add("hidden", "Crane. ".repeat(600), "team:other");
    const after = await shared().find(asked);
    expect(after.automatic).toStrictEqual(before.automatic);
    await expect(shared().recall(asked)).resolves.toStrictEqual(packed);
  });

  it("prefers the folded word over a shorter stem collision and leaves stop-only hits to search", async () => {
    await add("verbatim", "RATE changes every month.");
    await add("stem", "The rat.");
    await add("stop", "The invoice.");
    const asked = request("the rate");
    const automatic = await shared().recall(asked);
    expect(automatic.items.map((item) => item.source)).toStrictEqual([
      "verbatim",
      "stem",
    ]);
    const explicit = await shared().recall({ ...asked, mode: undefined });
    expect(explicit.items.map((item) => item.source)).toStrictEqual([
      "stem",
      "verbatim",
      "stop",
    ]);
  });

  it("merges frequencies before cutting an equal-coverage tie across stores", async () => {
    for (let i = 0; i < recallLimit; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- preserve the source order
      await add(`dock-${i}`, "Dock.");
    }
    await add("crane", "Crane.");
    const asked = request("dock crane");
    const sharedHits = await shared().find(asked);
    expect(
      packAcross(asked.question, 3000, [sharedHits]).items[0]?.source
    ).toBe("crane");
    const text = Array.from({ length: recallLimit + 1 }, (_, i) =>
      `Crane ${i}.`.padEnd(650, "x")
    ).join("\n\n");
    await own().addSource({
      source: "personal",
      text,
      change: "personal",
      access: { kind: "owner", person: "reader" },
    });
    const personal = await own().find(asked);
    const split = packAcross(asked.question, 3000, [sharedHits, personal]);
    expect(split.items[0]?.text).toBe("Dock.");
    await add("personal", text);
    await expect(shared().recall(asked)).resolves.toStrictEqual(split);
  });

  it("removes a checked source's contribution when the host withholds it", async () => {
    await add("dock", "Dock.");
    await add("crane", "Crane.");
    const asked = { ...request("dock crane"), checked: ["drawing:"] };
    const before = await shared().recall(asked);
    await add("drawing:gone", "Dock.");
    const finding = await shared().find(asked);
    expect(packAcross(asked.question, 3000, [finding]).items[0]?.source).toBe(
      "crane"
    );
    expect(
      packAcross(
        asked.question,
        3000,
        findingsWithout(asked, [finding], () => true)
      )
    ).toStrictEqual(before);
  });

  it("keeps an exact hit below the automatic fusion floor and removes a lone weak hit", async () => {
    await add("leader", "Harbor crane. Sunset dock.");
    await add("exact", "Sunset dock.");
    await add("weak", "Crane.");
    const asked = request('"Harbor crane" "Sunset dock"');
    const automatic = await shared().recall(asked);
    const explicit = await shared().recall({ ...asked, mode: undefined });
    expect(automatic.items.map((item) => item.source)).toStrictEqual([
      "leader",
      "exact",
    ]);
    expect(explicit.items.map((item) => item.source)).toStrictEqual([
      "leader",
      "exact",
      "weak",
    ]);
  });

  it("leaves lower-ranked passages as cited excerpts when the budget could fit them all", async () => {
    for (let i = 0; i < recallLimit; i += 1) {
      // oxlint-disable-next-line no-await-in-loop -- preserve the source order
      await add(`dock-${i}`, `Dock ${i}. Other business followed.`);
    }
    const asked = request("dock");
    const { items } = await shared().recall(asked);
    expect(items).toHaveLength(recallLimit);
    expect(items[0]?.whole).toBeTruthy();
    expect(items.at(-1)?.text).toMatch(/^Dock \d\.$/u);
    expect(items.at(-1)).toMatchObject({
      whole: false,
      position: 0,
      version: 1,
    });
    const explicit = await shared().recall({ ...asked, mode: undefined });
    expect(explicit.items.every((item) => item.whole)).toBeTruthy();
  });
});
