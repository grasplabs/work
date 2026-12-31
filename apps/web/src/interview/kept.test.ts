// @vitest-environment happy-dom
import type {
  InterviewApproval,
  InterviewProgress,
  InterviewSave,
  InterviewSaved,
  InterviewSession,
} from "@grasp-os/shared/interview-links";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import {
  afterEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { leaveInterview } from "./api.ts";
import {
  approveWhenKept,
  beforeLeave,
  forgetInterview,
  holdInterview,
  holdSession,
  keepNow,
  keptSoFar,
  onRefusedForGood,
  onTaken,
  progressNow,
  releaseInterview,
  update,
  useSaveState,
} from "./kept.ts";
import { freshProgress, reopened, withLine, withoutLine } from "./progress.ts";
import {
  coreFailing,
  dropped,
  hashingAtOnce,
  reachFakeInterview,
  refusedWith,
} from "./test-interview.ts";

// What the interview page keeps in core (kept.ts), against core's
// interview faked over the tab's connection (test-interview.ts): a change
// made while a save is on its way is never lost when the page goes,
// whether or not that save landed.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** What the page asked core to do: save what it holds, or approve the facts read back. */
interface Sent {
  readonly action: "save" | "approve";
  /** The save sent; none for an approval. */
  readonly body: InterviewSave | undefined;
}

/** The page a save named, by its id. */
const pageOf = (sent: Sent | undefined): unknown => sent?.body?.page?.id;

/** Where saving stands, as the page reads it. */
const SaveStateProbe = () => useSaveState().state;

/** Where saving stands as the page shows it, read as the test goes. */
const saveStateShown = (): (() => string) => {
  const host = document.createElement("output");
  document.body.append(host);
  const root = createRoot(host);
  act(() => {
    root.render(createElement(SaveStateProbe));
  });
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    host.remove();
  });
  return () => host.textContent ?? "";
};

const savedSchema = z.object({
  version: z.number(),
  progress: z.unknown(),
  page: z.object({ id: z.string(), save: z.number() }),
});

/** What core answers a save or an approval with: its value, or what it throws. */
type Answer = InterviewSaved | InterviewApproval | Error;

/**
 * Core's interview, noting each save the page sends and answering none:
 * every one is still on its way, or its answer never reaches the page.
 */
const noAnswers = (): Sent[] => {
  const sent: Sent[] = [];
  const { promise: never } = Promise.withResolvers<never>();
  reachFakeInterview({
    save: async (save) => {
      sent.push({ action: "save", body: save });
      return await never;
    },
  });
  return sent;
};

/**
 * Core's interview faked, keeping the copy as core does (store.ts
 * `goesOnFromKept`): a save goes on from the version it keeps, or from
 * what an earlier save of the same page kept, which nothing moved since.
 * Each call lands when the test says (`land`), in any order, with what
 * core answers or what the test gives, or never reaches core (`lose`).
 */
const fakeCore = (version: number, progress: InterviewProgress) => {
  const core: {
    version: number;
    progress: unknown;
    page: string | null;
    save: number | null;
    savedVersion: number | null;
  } = { version, progress, page: null, save: null, savedVersion: null };
  const sent: (Sent & {
    land: (answer?: Answer) => void;
    lose: () => void;
  })[] = [];
  /** A call that lands when the test says, answered as `kept` does unless the test gives the answer. */
  const asked = async <T>(
    action: Sent["action"],
    body: InterviewSave | undefined,
    kept: () => T
  ): Promise<T> => {
    const { promise, resolve, reject } = Promise.withResolvers<T>();
    sent.push({
      action,
      body,
      land: (answer) => {
        if (answer instanceof Error) {
          reject(answer);
          return;
        }
        // SAFETY: the test gives what core answers this call with.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        resolve(answer === undefined ? kept() : (answer as T));
      },
      lose: () => {
        reject(dropped());
      },
    });
    return await promise;
  };
  const { farewells } = reachFakeInterview({
    approve: async () =>
      await asked<InterviewApproval>("approve", undefined, () => ({
        approved: true,
        receipt: "receipt",
        at: "now",
      })),
    save: async (save) =>
      await asked<InterviewSaved>("save", save, () => {
        const saved = savedSchema.parse(save);
        const goesOn =
          saved.version === core.version ||
          (saved.page.id === core.page &&
            core.save !== null &&
            saved.page.save > core.save &&
            core.savedVersion === core.version);
        if (!goesOn) {
          return {
            saved: false,
            version: core.version,
            // SAFETY: what an earlier save kept, or the copy core started with.
            // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
            progress: core.progress as InterviewProgress,
          };
        }
        core.version += 1;
        core.progress = saved.progress;
        core.page = saved.page.id;
        core.save = saved.page.save;
        core.savedVersion = core.version;
        return { saved: true, version: core.version };
      }),
  });
  /** Another tab keeps its copy. */
  const otherTab = (theirs: InterviewProgress): void => {
    core.version += 1;
    core.progress = theirs;
    core.page = "another tab";
    core.save = 1;
    core.savedVersion = core.version;
  };
  return { core, sent, otherTab, farewells };
};

/** Hides the page, as a phone does when they switch apps; or shows it again. */
const shownAs = (state: DocumentVisibilityState): void => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(state);
  document.dispatchEvent(new Event("visibilitychange"));
};

/** An interview with one line of theirs, to remove. */
const said: InterviewProgress = {
  ...freshProgress,
  person: "progress",
  told: true,
  mode: "type",
  lines: [
    { from: "stephen", text: "What starts one?" },
    { from: "person", text: "A ticket from Ria.", typed: true },
  ],
};

/** The same, with two facts they agreed to, to approve. */
const agreed: InterviewProgress = {
  ...said,
  phase: "readback",
  facts: [
    {
      id: "f1",
      tag: "step",
      text: "You check the ticket.",
      record: "Check the ticket.",
      agreed: true,
    },
    {
      id: "f2",
      tag: "system",
      text: "It lands in Zendesk.",
      record: "Tickets land in Zendesk.",
      agreed: true,
    },
  ],
};

/** What core opens the interview with, its place aside. */
const session: InterviewSession = {
  state: "open",
  name: "Oli",
  team: "Ops",
  lead: null,
  kind: "own",
  closes: "2026-12-31",
  closed: false,
  reminds: true,
  readOnly: false,
  progress: null,
  feedback: null,
  version: 0,
  withdrawn: false,
  removing: false,
};

/** Where the interview stands once the page opened it as core gives it. */
const opensAt = (
  progress: InterviewProgress
): Pick<InterviewProgress, "person" | "phase"> => {
  holdSession({ ...session, version: 3, progress });
  const { person, phase } = progressNow();
  return { person, phase };
};

/** Until the page sent `count` requests: an approval hashes its facts first, on the platform's own time. */
const sentCount = async (
  sent: readonly unknown[],
  count: number
): Promise<void> => {
  await vi.waitFor(() => {
    if (sent.length < count) {
      throw new Error(`${sent.length} of ${count} sent`);
    }
  });
};

/**
 * The browser's hashing (`crypto.subtle.digest`, what an approval hashes
 * its facts with) held until the test lets it go: then every hash it
 * holds answers at once, in the test's own time. Undone with the test's
 * spies.
 */
const hashingHeld = () => {
  const gate = Promise.withResolvers<boolean>();
  vi.spyOn(crypto.subtle, "digest").mockImplementation(async () => {
    await gate.promise;
    return new ArrayBuffer(32);
  });
  return {
    goes: async (): Promise<void> => {
      gate.resolve(true);
      await vi.advanceTimersByTimeAsync(0);
    },
  };
};

/** What the page asked core to do, in order. */
const actions = (sent: readonly Sent[]): unknown[] =>
  sent.map(({ action }) => action);

/** The page goes (closed, reloaded, or kept for Back), or is brought back. */
const pageHides = (): void => {
  window.dispatchEvent(new Event("pagehide"));
};
const pageShows = (): void => {
  window.dispatchEvent(new Event("pageshow"));
};

describe("what the interview page keeps", () => {
  afterEach(() => {
    releaseInterview();
    leaveInterview();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("sends a change made while a save is on its way, as the page goes, on from that save", async () => {
    vi.useFakeTimers();
    // Core takes the first save, but its answer never reaches the page.
    const sent = noAnswers();
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });

    update((now) => ({ ...now, phase: "readback" }));
    await vi.advanceTimersByTimeAsync(1000);
    // Their line removed while that save is on its way, kept at once.
    update((now) => withoutLine(now, 1));
    keepNow();
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);

    const [first, last] = sent;
    expect({
      sent: sent.length,
      first: { version: first?.body?.version, page: first?.body?.page },
      last: {
        version: last?.body?.version,
        page: last?.body?.page,
        removed: JSON.stringify(last?.body?.progress).includes(
          '"removed":true'
        ),
      },
    }).toStrictEqual({
      sent: 2,
      first: { version: 3, page: { id: pageOf(first), save: 1 } },
      last: {
        version: 3,
        page: { id: pageOf(first), save: 2 },
        removed: true,
      },
    });
  });

  it("saves at once when the page is hidden, the normal way, and takes the answer", async () => {
    vi.useFakeTimers();
    const { core, sent } = fakeCore(3, said);
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });
    const shown = saveStateShown();
    update((now) => withoutLine(now, 1));
    // Hidden before the change is due: a phone may discard it any moment.
    shownAs("hidden");
    await vi.advanceTimersByTimeAsync(0);
    sent.at(0)?.land();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect({
      sends: sent.length,
      kept: JSON.stringify(core.progress) === JSON.stringify(progressNow()),
      shown: shown(),
    }).toStrictEqual({ sends: 1, kept: true, shown: "saved" });
  });

  it("sends a change made while a save is on its way after that save, as the page is hidden", async () => {
    vi.useFakeTimers();
    const { core, sent } = fakeCore(3, said);
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });
    update((now) => ({ ...now, phase: "readback" }));
    await vi.advanceTimersByTimeAsync(1000);
    // Their line removed while that save is on its way, then the tab goes to the background.
    update((now) => withoutLine(now, 1));
    shownAs("hidden");
    await vi.advanceTimersByTimeAsync(0);
    const whileOnItsWay = sent.length;
    sent.at(0)?.land();
    await vi.advanceTimersByTimeAsync(1000);
    sent.at(1)?.land();
    await vi.advanceTimersByTimeAsync(0);
    expect({
      whileOnItsWay,
      sends: sent.length,
      kept: JSON.stringify(core.progress) === JSON.stringify(progressNow()),
    }).toStrictEqual({ whileOnItsWay: 1, sends: 2, kept: true });
  });

  it("keeps saving what is said in a hidden tab, as a voice interview goes on there", async () => {
    vi.useFakeTimers();
    const { core, sent } = fakeCore(3, said);
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });
    shownAs("hidden");
    for (const phase of ["steps", "readback"] as const) {
      update((now) => ({ ...now, phase }));
      // oxlint-disable-next-line no-await-in-loop -- one line after another
      await vi.advanceTimersByTimeAsync(1000);
      sent.at(-1)?.land();
      // oxlint-disable-next-line no-await-in-loop -- one line after another
      await vi.advanceTimersByTimeAsync(0);
    }
    expect({
      sends: sent.length,
      kept: JSON.stringify(core.progress) === JSON.stringify(progressNow()),
    }).toStrictEqual({ sends: 2, kept: true });
  });

  it("sends the save as the page is hidden, and one farewell after it, kept alive, as the page then goes at once", async () => {
    vi.useFakeTimers();
    const { sent, farewells } = fakeCore(3, said);
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });
    update((now) => withoutLine(now, 1));
    shownAs("hidden");
    window.dispatchEvent(new Event("pagehide"));
    // Sent as the page goes, before anything else runs.
    const atOnce = farewells.length;
    await vi.advanceTimersByTimeAsync(0);
    expect({
      atOnce,
      // Either may land first: core goes on from whichever it kept (`page`).
      saves: sent
        .map(({ body }) => body?.page?.save ?? 0)
        .toSorted((one, other) => one - other),
      farewells: farewells.map(({ leave, keepalive }) => [
        leave.save?.page?.save,
        keepalive,
      ]),
    }).toStrictEqual({ atOnce: 1, saves: [1, 2], farewells: [[2, true]] });
  });

  it("sends one farewell as the page goes, then acts on no answer and saves nothing, whatever comes", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, said);
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });
    let taken = 0;
    onTestFinished(
      onTaken(() => {
        taken += 1;
      })
    );
    update((now) => ({ ...now, phase: "readback" }));
    await vi.advanceTimersByTimeAsync(1000);
    update((now) => withoutLine(now, 1));
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);
    // The farewell lands first, then the save before it, refused.
    sent.at(1)?.land();
    sent.at(0)?.land();
    update((now) => ({ ...now, phase: "steps" }));
    await vi.advanceTimersByTimeAsync(5000);
    expect({
      sends: sent.length,
      taken,
      phase: progressNow().phase,
    }).toStrictEqual({ sends: 2, taken: 0, phase: "steps" });
  });

  it("saves once brought back from the back/forward cache, over the farewell core kept", async () => {
    vi.useFakeTimers();
    const { core, sent } = fakeCore(3, said);
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });
    update((now) => withoutLine(now, 1));
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);
    sent.at(0)?.land();
    update((now) => ({ ...now, phase: "readback" }));
    window.dispatchEvent(new Event("pageshow"));
    await vi.advanceTimersByTimeAsync(0);
    sent.at(1)?.land();
    await vi.advanceTimersByTimeAsync(0);
    expect({
      sends: sent.length,
      // From the version it knew: core takes it over its farewell.
      back: sent.at(1)?.body?.version,
      kept: JSON.stringify(core.progress) === JSON.stringify(progressNow()),
    }).toStrictEqual({ sends: 2, back: 3, kept: true });
  });

  it("saves once brought back, though the farewell never arrived", async () => {
    vi.useFakeTimers();
    const { core, sent } = fakeCore(3, said);
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });
    update((now) => withoutLine(now, 1));
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);
    sent.at(0)?.lose();
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event("pageshow"));
    await vi.advanceTimersByTimeAsync(0);
    sent.at(1)?.land();
    await vi.advanceTimersByTimeAsync(0);
    expect({
      sends: sent.length,
      kept: JSON.stringify(core.progress) === JSON.stringify(progressNow()),
    }).toStrictEqual({ sends: 2, kept: true });
  });

  it("takes the copy another tab kept while it was gone, once brought back, and never saves over it", async () => {
    vi.useFakeTimers();
    const { core, sent, otherTab } = fakeCore(3, said);
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });
    let taken = 0;
    onTestFinished(
      onTaken(() => {
        taken += 1;
      })
    );
    update((now) => withoutLine(now, 1));
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);
    // Another tab keeps its copy; this one's farewell arrives after, refused.
    const theirs: InterviewProgress = { ...said, phase: "steps" };
    otherTab(theirs);
    sent.at(0)?.land();
    window.dispatchEvent(new Event("pageshow"));
    await vi.advanceTimersByTimeAsync(0);
    sent.at(1)?.land();
    await vi.advanceTimersByTimeAsync(5000);
    expect({
      sends: sent.length,
      taken,
      shown: progressNow().phase,
      core: JSON.stringify(core.progress) === JSON.stringify(theirs),
    }).toStrictEqual({ sends: 2, taken: 1, shown: "steps", core: true });
  });

  it("sends nothing as the page goes while they are to read what the interview says now", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, said);
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });
    update((now) => withoutLine(now, 1));
    await vi.advanceTimersByTimeAsync(1000);
    sent.at(0)?.land(refusedWith("interview.notice_changed"));
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(1);
  });

  it("stops when core refuses for good the save sent once brought back", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, said);
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });
    const stopped: string[] = [];
    onTestFinished(
      onRefusedForGood((message) => {
        stopped.push(message);
      })
    );
    update((now) => withoutLine(now, 1));
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event("pageshow"));
    await vi.advanceTimersByTimeAsync(0);
    sent.at(1)?.land(refusedWith("interview.closed"));
    await vi.advanceTimersByTimeAsync(0);
    update((now) => ({ ...now, phase: "readback" }));
    await vi.advanceTimersByTimeAsync(5000);
    expect({ stopped: stopped.length, sends: sent.length }).toStrictEqual({
      stopped: 1,
      sends: 2,
    });
  });

  it("sends a change made after a save whose answer was lost, as the page goes, and its next save, on from that save", async () => {
    vi.useFakeTimers();
    const sent: Sent[] = [];
    // Core takes the first save, but its answer is lost on the way.
    const { promise: never } = Promise.withResolvers<never>();
    reachFakeInterview({
      save: async (save) => {
        sent.push({ action: "save", body: save });
        if (sent.length === 1) {
          throw dropped();
        }
        return await never;
      },
    });
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });

    update((now) => ({ ...now, phase: "readback" }));
    await vi.advanceTimersByTimeAsync(1000);
    // Their line removed before it is tried again; then it is, and the
    // page goes while that one is on its way.
    update((now) => withoutLine(now, 1));
    await vi.advanceTimersByTimeAsync(5000);
    window.dispatchEvent(new Event("pagehide"));
    await vi.advanceTimersByTimeAsync(0);

    const [lost, again, closing] = sent;
    expect({
      sent: sent.length,
      again: { version: again?.body?.version, page: again?.body?.page },
      closing: {
        version: closing?.body?.version,
        page: closing?.body?.page,
        removed: JSON.stringify(closing?.body?.progress).includes(
          '"removed":true'
        ),
      },
    }).toStrictEqual({
      sent: 3,
      again: { version: 3, page: { id: pageOf(lost), save: 2 } },
      closing: {
        version: 3,
        page: { id: pageOf(lost), save: 3 },
        removed: true,
      },
    });
  });

  it("goes on from the save it sent as it went, once the page is brought back from the back/forward cache", async () => {
    vi.useFakeTimers();
    // Nothing core answers reaches the page: the save it sends as it goes
    // lands, and the page never hears of it.
    const sent = noAnswers();
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });

    update((now) => withoutLine(now, 1));
    window.dispatchEvent(new Event("pagehide"));
    // Back from the cache: what they change next is saved after it.
    window.dispatchEvent(new Event("pageshow"));
    update((now) => ({ ...now, phase: "readback" }));
    await vi.advanceTimersByTimeAsync(1000);

    const [went, next] = sent;
    expect({
      went: { page: went?.body?.page },
      next: { version: next?.body?.version, page: next?.body?.page },
    }).toStrictEqual({
      went: { page: { id: pageOf(went), save: 1 } },
      next: { version: 3, page: { id: pageOf(went), save: 2 } },
    });
  });

  it("sends no approval for a page that went while its facts were hashed", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, agreed);
    holdInterview({
      kind: "own",
      version: 3,
      progress: agreed,
    });
    const hashing = hashingHeld();
    approveWhenKept();
    // Gone before the hashing ended: what waits goes in the farewell.
    pageHides();
    await hashing.goes();
    await vi.advanceTimersByTimeAsync(5000);
    expect(actions(sent)).toStrictEqual(["save"]);
  });

  it.each(["the save it goes with", "its approval"])(
    "sends what they agreed to in its farewell, and nothing written down after, when the page goes before core answered %s",
    async (unanswered) => {
      vi.useFakeTimers();
      const { sent, farewells } = fakeCore(3, said);
      holdInterview({ kind: "own", version: 3, progress: said });
      hashingAtOnce();
      update(() => agreed);
      approveWhenKept();
      await sentCount(sent, 1);
      if (unanswered === "its approval") {
        sent.at(0)?.land();
        await sentCount(sent, 2);
      }
      // One more, not read back yet.
      update((now) => ({
        ...now,
        facts: [
          ...now.facts,
          { id: "f3", tag: "wait", text: "It waits.", record: "It waits." },
        ],
      }));
      pageHides();
      expect(farewells.map(({ leave }) => leave.save?.agreed)).toStrictEqual([
        ["f1", "f2"],
      ]);
    }
  );

  it("opens a completed interview core holds something of as not agreed to back at its summary, and one all agreed to as completed", () => {
    const completed: InterviewProgress = { ...agreed, person: "completed" };
    expect({
      all: opensAt({ ...completed, phase: "story" }),
      some: opensAt({
        ...completed,
        phase: "story",
        facts: completed.facts.map(({ agreed: _agreed, ...fact }) => fact),
      }),
    }).toStrictEqual({
      all: { person: "completed", phase: "story" },
      some: { person: "incomplete", phase: "readback" },
    });
  });

  it("sends no approval for an interview deleted while its facts were hashed", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, agreed);
    holdInterview({
      kind: "own",
      version: 3,
      progress: agreed,
    });
    const hashing = hashingHeld();
    approveWhenKept();
    forgetInterview();
    await hashing.goes();
    await vi.advanceTimersByTimeAsync(5000);
    expect(actions(sent)).toStrictEqual([]);
  });

  it("saves at once when brought back, though a save from before it went is still on its way", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, said);
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });
    update((now) => withoutLine(now, 1));
    await vi.advanceTimersByTimeAsync(1000);
    pageHides();
    pageShows();
    await vi.advanceTimersByTimeAsync(0);
    // The save before it went, its farewell, and the save once back.
    expect(sent.map(({ body }) => body?.page?.save)).toStrictEqual([1, 2, 3]);
  });

  it("tries a failed approval again only after its back-off, though a change came meanwhile", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, agreed);
    holdInterview({
      kind: "own",
      version: 3,
      progress: agreed,
    });
    hashingAtOnce();
    approveWhenKept();
    await sentCount(sent, 1);
    update((now) => ({ ...now, phase: "result" }));
    sent.at(0)?.land(coreFailing());
    await vi.advanceTimersByTimeAsync(1500);
    const beforeBackOff = sent.length;
    await vi.advanceTimersByTimeAsync(1000);
    await sentCount(sent, 2);
    expect({ beforeBackOff, after: actions(sent) }).toStrictEqual({
      beforeBackOff: 1,
      after: ["approve", "save"],
    });
  });

  it("sends nothing once the interview is let go, though a retry and a change were both waiting", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, agreed);
    holdInterview({
      kind: "own",
      version: 3,
      progress: agreed,
    });
    hashingAtOnce();
    approveWhenKept();
    await sentCount(sent, 1);
    update((now) => ({ ...now, phase: "result" }));
    sent.at(0)?.land(coreFailing());
    await vi.advanceTimersByTimeAsync(0);
    releaseInterview();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(actions(sent)).toStrictEqual(["approve"]);
  });

  it("approves nothing once another tab's copy took this one's place, and shows it so", async () => {
    vi.useFakeTimers();
    const { sent, otherTab } = fakeCore(3, agreed);
    holdInterview({
      kind: "own",
      version: 3,
      progress: agreed,
    });
    const shown = saveStateShown();
    update((now) => ({ ...now, phase: "result" }));
    hashingAtOnce();
    approveWhenKept();
    await sentCount(sent, 1);
    otherTab({ ...agreed, phase: "steps" });
    sent.at(0)?.land();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect({ actions: actions(sent), shown: shown() }).toStrictEqual({
      actions: ["save"],
      shown: "elsewhere",
    });
  });

  it("tries a failed approval again after its back-off, saying so meanwhile, and then shows it kept", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, agreed);
    holdInterview({
      kind: "own",
      version: 3,
      progress: agreed,
    });
    const shown = saveStateShown();
    hashingAtOnce();
    approveWhenKept();
    await sentCount(sent, 1);
    sent.at(0)?.land(coreFailing());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const meanwhile = shown();
    await vi.advanceTimersByTimeAsync(2000);
    await sentCount(sent, 2);
    sent.at(1)?.land();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect({ meanwhile, actions: actions(sent), shown: shown() }).toStrictEqual(
      {
        meanwhile: "retrying",
        actions: ["approve", "approve"],
        shown: "saved",
      }
    );
  });

  it("takes no approval's answer once the page went during it, and approves again once brought back", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, agreed);
    holdInterview({
      kind: "own",
      version: 3,
      progress: agreed,
    });
    hashingAtOnce();
    approveWhenKept();
    await sentCount(sent, 1);
    // Gone while core is asked: the farewell goes, the approval's answer is not taken.
    pageHides();
    sent.at(0)?.land();
    sent.at(1)?.land();
    await vi.advanceTimersByTimeAsync(5000);
    const away = actions(sent);
    pageShows();
    await sentCount(sent, 3);
    sent.at(2)?.land();
    await sentCount(sent, 4);
    expect({ away, back: actions(sent).slice(2) }).toStrictEqual({
      away: ["approve", "save"],
      back: ["save", "approve"],
    });
  });

  it("saves at once as it is hidden while a retry waits, and only once", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, said);
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });
    update((now) => withoutLine(now, 1));
    await vi.advanceTimersByTimeAsync(1000);
    sent.at(0)?.land(coreFailing());
    await vi.advanceTimersByTimeAsync(0);
    shownAs("hidden");
    await vi.advanceTimersByTimeAsync(0);
    const atOnce = sent.length;
    sent.at(1)?.land();
    await vi.advanceTimersByTimeAsync(5000);
    expect({ atOnce, sends: sent.length }).toStrictEqual({
      atOnce: 2,
      sends: 2,
    });
  });

  it("sends one farewell as the page goes twice", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, said);
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });
    update((now) => withoutLine(now, 1));
    pageHides();
    pageHides();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(1);
  });

  it("sends nothing as the page goes when nothing waits, or saving stopped for good", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, said);
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });
    pageHides();
    await vi.advanceTimersByTimeAsync(0);
    const clean = sent.length;
    pageShows();
    update((now) => withoutLine(now, 1));
    await vi.advanceTimersByTimeAsync(1000);
    sent.at(0)?.land(refusedWith("interview.closed"));
    await vi.advanceTimersByTimeAsync(0);
    update((now) => ({ ...now, phase: "readback" }));
    pageHides();
    await vi.advanceTimersByTimeAsync(0);
    expect({ clean, stopped: sent.length }).toStrictEqual({
      clean: 0,
      stopped: 1,
    });
  });

  it("does nothing as the page first shows", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, said);
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });
    pageShows();
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent).toHaveLength(0);
  });

  it("sends nothing as the page goes while they take part in no notice, and saves once they agree to it", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, said);
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });
    update((now) => withoutLine(now, 1));
    await vi.advanceTimersByTimeAsync(1000);
    sent.at(0)?.land(refusedWith("interview.not_participating"));
    await vi.advanceTimersByTimeAsync(0);
    pageHides();
    pageShows();
    await vi.advanceTimersByTimeAsync(5000);
    const held = sent.length;
    // They read what the interview is for, and agree again.
    update((now) => ({ ...now, told: true }));
    await vi.advanceTimersByTimeAsync(1000);
    expect({ held, sends: sent.length }).toStrictEqual({ held: 1, sends: 2 });
  });

  it("shows no save under way on a page that went", async () => {
    vi.useFakeTimers();
    fakeCore(3, said);
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });
    const shown = saveStateShown();
    update((now) => withoutLine(now, 1));
    pageHides();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(shown()).toBe("saved");
  });

  it("approves nothing once another tab's copy took this one's place as core answered an approval, though another was asked for meanwhile", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, agreed);
    holdInterview({
      kind: "own",
      version: 3,
      progress: agreed,
    });
    const shown = saveStateShown();
    hashingAtOnce();
    approveWhenKept();
    await sentCount(sent, 1);
    // A second agreement while core is asked: it waits for the first.
    approveWhenKept();
    sent.at(0)?.land({
      approved: false,
      version: 4,
      progress: { ...agreed, phase: "steps" },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect({
      actions: actions(sent),
      shown: shown(),
      phase: progressNow().phase,
    }).toStrictEqual({
      actions: ["approve"],
      shown: "elsewhere",
      phase: "steps",
    });
  });

  it("saves nothing over another tab's copy that took this one's place as core answered an approval, though something changed meanwhile", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, agreed);
    holdInterview({
      kind: "own",
      version: 3,
      progress: agreed,
    });
    const shown = saveStateShown();
    hashingAtOnce();
    approveWhenKept();
    await sentCount(sent, 1);
    update((now) => ({ ...now, phase: "result" }));
    sent.at(0)?.land({
      approved: false,
      version: 4,
      progress: { ...agreed, phase: "steps" },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect({ actions: actions(sent), shown: shown() }).toStrictEqual({
      actions: ["approve"],
      shown: "elsewhere",
    });
  });

  it("asks again at once for an approval that waits for its retry, as the page is hidden", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, agreed);
    holdInterview({
      kind: "own",
      version: 3,
      progress: agreed,
    });
    hashingAtOnce();
    approveWhenKept();
    await sentCount(sent, 1);
    sent.at(0)?.land(coreFailing());
    await vi.advanceTimersByTimeAsync(0);
    shownAs("hidden");
    await vi.advanceTimersByTimeAsync(0);
    expect(actions(sent)).toStrictEqual(["approve", "approve"]);
  });

  it("approves right after the save on its way, though the page was hidden meanwhile", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, agreed);
    holdInterview({
      kind: "own",
      version: 3,
      progress: agreed,
    });
    hashingAtOnce();
    update((now) => ({ ...now, phase: "result" }));
    approveWhenKept();
    await sentCount(sent, 1);
    shownAs("hidden");
    sent.at(0)?.land();
    // Well within the wait between two saves: the approval waits for
    // nothing once that save is kept.
    await vi.advanceTimersByTimeAsync(100);
    expect(actions(sent)).toStrictEqual(["save", "approve"]);
  });

  it("sends its farewell as the page goes and asks what else holds something, though one of those fails, and reports the failure", async () => {
    vi.useFakeTimers();
    const reported: unknown[] = [];
    vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
      reported.push(
        JSON.parse(typeof init.body === "string" ? init.body : "{}")
      );
      return await Promise.resolve(new Response(null, { status: 204 }));
    });
    // The farewell goes to core's interview; the reports, to the fetch before.
    const { sent } = fakeCore(3, said);
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });
    onTestFinished(
      beforeLeave(() => {
        throw new Error("The conversation could not end.");
      })
    );
    let asked = 0;
    onTestFinished(
      beforeLeave(() => {
        asked += 1;
      })
    );
    update((now) => withoutLine(now, 1));
    pageHides();
    await vi.advanceTimersByTimeAsync(0);
    expect({
      asked,
      farewell: actions(sent),
      reported: z
        .array(z.looseObject({ kind: z.string(), message: z.string() }))
        .parse(reported)
        .filter(({ kind }) => kind === "uncaught")
        .map(({ message }) => message),
    }).toStrictEqual({
      asked: 1,
      farewell: ["save"],
      reported: ["The conversation could not end."],
    });
  });

  it("shows no save under way for a change made after the page went", async () => {
    vi.useFakeTimers();
    fakeCore(3, said);
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });
    const shown = saveStateShown();
    update((now) => withoutLine(now, 1));
    pageHides();
    update((now) => ({ ...now, phase: "readback" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(shown()).toBe("saved");
  });

  it("keeps its copy on top when core kept nothing to go on from", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, said);
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });
    update((now) => withoutLine(now, 1));
    await vi.advanceTimersByTimeAsync(1000);
    sent.at(0)?.land({ saved: false, version: 7, progress: null });
    await vi.advanceTimersByTimeAsync(1000);
    expect({
      sends: sent.length,
      again: sent.at(1)?.body?.version,
      removed: JSON.stringify(sent.at(1)?.body?.progress).includes(
        '"removed":true'
      ),
    }).toStrictEqual({ sends: 2, again: 7, removed: true });
  });

  it("tries again after the first back-off once brought back, however often it failed before it went", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, said);
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });
    update((now) => withoutLine(now, 1));
    await vi.advanceTimersByTimeAsync(1000);
    sent.at(0)?.land(coreFailing());
    await vi.advanceTimersByTimeAsync(2000);
    sent.at(1)?.land(coreFailing());
    await vi.advanceTimersByTimeAsync(0);
    pageHides();
    pageShows();
    await vi.advanceTimersByTimeAsync(0);
    // The save once back fails too: tried again after a second, not four.
    sent.at(3)?.land(coreFailing());
    await vi.advanceTimersByTimeAsync(2000);
    // Two failed before it went, its farewell, the save once back that
    // failed, and that one again a second on.
    expect(sent.map(({ body }) => body?.page?.save)).toStrictEqual([
      1, 2, 3, 4, 5,
    ]);
  });

  it("keeps saving one at a time once back, though the answer to a save from before it went comes meanwhile", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, said);
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });
    update((now) => withoutLine(now, 1));
    await vi.advanceTimersByTimeAsync(1000);
    pageHides();
    pageShows();
    await vi.advanceTimersByTimeAsync(0);
    // The save from before it went answers while the one once back is on its way.
    sent.at(0)?.land();
    await vi.advanceTimersByTimeAsync(0);
    update((now) => ({ ...now, phase: "readback" }));
    await vi.advanceTimersByTimeAsync(1000);
    const whileOnItsWay = sent.length;
    sent.at(2)?.land();
    await vi.advanceTimersByTimeAsync(1000);
    expect({ whileOnItsWay, after: sent.length }).toStrictEqual({
      whileOnItsWay: 3,
      after: 4,
    });
  });

  it("sends a farewell each time the page goes, after each time it is brought back", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, said);
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });
    update((now) => withoutLine(now, 1));
    pageHides();
    pageShows();
    await vi.advanceTimersByTimeAsync(0);
    update((now) => ({ ...now, phase: "readback" }));
    pageHides();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.map(({ body }) => ({ page: body?.page }))).toStrictEqual([
      { page: { id: pageOf(sent.at(0)), save: 1 } },
      { page: { id: pageOf(sent.at(0)), save: 2 } },
      { page: { id: pageOf(sent.at(0)), save: 3 } },
    ]);
  });

  it("holds an approval core refused for a changed notice across the page going and coming back, and approves once they agree again", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, agreed);
    holdInterview({
      kind: "own",
      version: 3,
      progress: agreed,
    });
    hashingAtOnce();
    approveWhenKept();
    await sentCount(sent, 1);
    sent.at(0)?.land(refusedWith("interview.notice_changed"));
    await vi.advanceTimersByTimeAsync(0);
    pageHides();
    pageShows();
    await vi.advanceTimersByTimeAsync(5000);
    const held = actions(sent);
    update((now) => ({ ...now, told: true }));
    await vi.advanceTimersByTimeAsync(1000);
    sent.at(1)?.land();
    await sentCount(sent, 3);
    expect({ held, after: actions(sent) }).toStrictEqual({
      held: ["approve"],
      after: ["approve", "save", "approve"],
    });
  });

  it("waits for an in-flight save and any change made meanwhile when flushing a reopened completed interview", async () => {
    vi.useFakeTimers();
    const completed: InterviewProgress = { ...agreed, person: "completed" };
    const { core, sent } = fakeCore(3, completed);
    holdInterview({
      kind: "own",
      version: 3,
      progress: completed,
    });
    update(reopened);
    update((now) =>
      withLine(now, { from: "person", text: "One more thing.", typed: true })
    );
    keepNow();
    await vi.advanceTimersByTimeAsync(0);
    // Another answer lands while that save is still on its way.
    update((now) =>
      withLine(now, { from: "person", text: "And another.", typed: true })
    );
    let settled = false;
    const flushing = keptSoFar().then((ok) => {
      settled = true;
      return ok;
    });
    await vi.advanceTimersByTimeAsync(0);
    const beforeFirstLands = settled;
    sent.at(0)?.land();
    await vi.advanceTimersByTimeAsync(0);
    const beforeSecondLands = settled;
    sent.at(1)?.land();
    const ok = await flushing;
    expect({
      beforeFirstLands,
      beforeSecondLands,
      ok,
      sends: sent.length,
      kept: JSON.stringify(core.progress).includes("And another."),
    }).toStrictEqual({
      beforeFirstLands: false,
      beforeSecondLands: false,
      ok: true,
      sends: 2,
      kept: true,
    });
  });

  it("reports false from keptSoFar when the latest changes could not be saved", async () => {
    vi.useFakeTimers();
    const { sent } = fakeCore(3, said);
    holdInterview({
      kind: "own",
      version: 3,
      progress: said,
    });
    update((now) => withoutLine(now, 1));
    const flushing = keptSoFar();
    await vi.advanceTimersByTimeAsync(0);
    sent.at(0)?.land(coreFailing());
    const ok = await flushing;
    expect({ ok }).toStrictEqual({ ok: false });
  });
});
