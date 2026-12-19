import type { RecallRequest } from "@grasp-os/brain/contract";
import { reset } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { findingsWithout, packAcross } from "../src/across.ts";
import {
  exactCandidatesMax,
  packItemTokens,
  recallBudgetMax,
  recallLimit,
} from "../src/contract.ts";
import { countRowsRead } from "./rows-read.ts";

// What the host withholds of what a store found (a team's claim or drawing
// the onboarding no longer holds standing: core's brain-search.ts
// `toldStanding`), taken out before anything is packed of it
// (`findingsWithout`). The ways it can fail: a word or a phrase only it
// holds still counting as found; it taking room in the budget, so what
// stands is shortened or left out; or, left out by the budget itself, still
// making the pack say it was cut short; a word only it holds counting as
// found though it ranks past every list a store gives, or a phrase only
// it takes past the exact way's cap. Each is compared with the store
// before the withheld sources were added: the pack must be the same. And
// what stands of the sources the host checks still counts as found past
// the lists, as it did before the host checked them; a phrase that
// sources the host doesn't check take past the cap alone stays capped
// whatever it withholds; and the sources it checks cost a recall nothing
// of theirs the reader doesn't find: neither their old versions nor those
// the reader may not read are read.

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

/** The sources the host checks: those it may withhold. */
const checked = ["drawing:"];

/** The pack of what the store finds for `request`, without what is withheld. */
const packedWithout = async (
  request: RecallRequest & { checked: readonly string[] }
) =>
  packAcross(
    request.question,
    request.budget.tokens,
    findingsWithout(request, [await store().find(request)], gone)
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
      checked,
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
      checked,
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

  it("says a word only a withheld passage past the words list holds not found, and one only a standing passage there holds found", async () => {
    // Ten passages holding every word of the question but its last two,
    // ranked first: the words list, whole.
    for (let index = 0; index < recallLimit; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one source at a time
      await add(
        `upload:${index}`,
        `Tickets arrive in Zendesk queues ${index}.`
      );
    }
    const question =
      "Do tickets arrive in Zendesk queues from Xenocobalt or Quokka?";
    const request = {
      question,
      reader,
      budget: { tokens: recallBudgetMax },
      checked,
    };
    // A source the host doesn't check, past the list: its word is found.
    await add("upload:past", "Quokka tickets.");
    const before = await store().recall(request);
    // The eleventh passage the words find, past the list, the only one
    // holding its word.
    await add("drawing:past", "Xenocobalt tickets.");
    const found = await store().find(request);
    const standing = await packedWith(request);
    const unchecked = await packedWith({
      question,
      reader,
      budget: request.budget,
    });
    expect({
      before: before.notFound,
      listed: found.words.map(({ source }) => source).includes("drawing:past"),
      standing: standing.notFound,
      unchecked: unchecked.notFound,
      without: await packedWithout(request),
    }).toStrictEqual({
      before: ["xenocobalt"],
      listed: false,
      // Standing, it counts as found past the list, as when nothing is checked.
      standing: [],
      unchecked: [],
      without: before,
    });
  });

  it("says a phrase not found when only a withheld candidate past the exact way's cap made it capped", async () => {
    // As many candidates as the exact way checks, each holding the
    // phrase's words apart, never the phrase.
    await add(
      "upload:candidates",
      Array.from({ length: exactCandidatesMax }, (_, index) =>
        `tickets of the zendesk ${index} `.padEnd(650, "x")
      ).join("\n\n")
    );
    const request = {
      question: 'Are "Zendesk tickets" queued?',
      reader,
      budget: { tokens: recallBudgetMax },
      checked,
    };
    const before = await store().recall(request);
    // One older version ranks just past the cap, even with shorter text.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(0) });
    try {
      await add("drawing:past", "tickets of the zendesk");
    } finally {
      vi.useRealTimers();
    }
    const standing = await packedWith(request);
    expect({
      before: before.notFound,
      standing: standing.notFound,
      without: await packedWithout(request),
    }).toStrictEqual({
      before: ["Zendesk tickets", "queued"],
      // Capped, so never said not found.
      standing: ["queued"],
      without: before,
    });
  });

  it("keeps a phrase capped that unchecked candidates alone take past the exact way's cap, though a withheld one ranks first", async () => {
    // One more candidate than the exact way checks, each holding the
    // phrase's words apart, never the phrase.
    await add(
      "upload:candidates",
      Array.from({ length: exactCandidatesMax + 1 }, (_, index) =>
        `tickets of the zendesk ${index} `.padEnd(650, "x")
      ).join("\n\n")
    );
    const request = {
      question: 'Are "Zendesk tickets" queued?',
      reader,
      budget: { tokens: recallBudgetMax },
      checked,
    };
    const before = await store().recall(request);
    // Shorter than all of them: the first candidate.
    await add("drawing:first", "tickets of the zendesk");
    const without = await packedWithout(request);
    expect({
      before: before.notFound,
      without: without.notFound,
    }).toStrictEqual({
      // Capped, so never said not found.
      before: ["queued"],
      without: ["queued"],
    });
  });

  it("reads no row more for a recall of the sources the host checks however many of their versions it can't read the store holds", async () => {
    await reset();
    const shared = env.BRAIN_STORE.getByName("brain");
    const rowsReadBy = await countRowsRead(shared);
    const teamReader = { person: "reader", groups: ["team:reader"] };
    const addTo = async (source: string, text: string, group: string) =>
      await shared.addSource({
        source,
        change: crypto.randomUUID(),
        text,
        access: { kind: "audience", group },
      });
    await addTo("upload:kept", "Tickets arrive in Zendesk.", "team:reader");
    await addTo("drawing:mine", "Open the ticket in Zendesk.", "team:reader");
    const request = {
      question: 'Do tickets arrive in "Zendesk tickets" queues?',
      reader: teamReader,
      budget: { tokens: recallBudgetMax },
      checked: ["claim:", "drawing:"],
    };
    const { checked: _all, ...unchecked } = request;
    /** The rows a recall reads with the sources checked, and without. */
    const read = async () => ({
      checked: await rowsReadBy(async () => await shared.find(request)),
      unchecked: await rowsReadBy(async () => await shared.find(unchecked)),
    });
    const alone = await read();
    // Claims and drawings of another team, and old versions of the
    // reader's own drawing, none holding a word of the question.
    for (let index = 0; index < 100; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one add at a time
      await addTo(
        `claim:other-${index}`,
        `Waters plant ${index}.`,
        "team:other"
      );
      // oxlint-disable-next-line no-await-in-loop -- one add at a time
      await addTo(
        `drawing:other-${index}`,
        `Feeds fish ${index}.`,
        "team:other"
      );
    }
    for (let index = 0; index < 50; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one version at a time
      await addTo("drawing:mine", `Sorted the mail ${index}.`, "team:reader");
    }
    await addTo("drawing:mine", "Open the ticket in Zendesk.", "team:reader");
    const beside = await read();
    // What checking costs stays what it cost alone.
    expect(beside.checked - beside.unchecked).toBe(
      alone.checked - alone.unchecked
    );
  });
});
