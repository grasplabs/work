import type { BrainReport } from "@grasp-os/shared/brain-report";
// @vitest-environment happy-dom
import { describe, expect, it } from "vite-plus/test";

import {
  brainReport,
  heardSnapshot,
} from "../../../deployer/test/snapshots.ts";
import {
  act,
  answeredAdmin,
  gridRow,
  openAdmin,
  settle,
  until,
} from "../../test/app.tsx";

// An organization's Brain section around its report, as the browser shows
// it: what it says of the brain from the snapshot, and the rest of the
// section while its core is slow. How the report itself reads is tested
// from real reports in test/admin-brain.test.ts.

const acme = gridRow({ id: "acme", name: "Acme" });

/** The Brain at work: its figures, named so. */
const atWork = (root: Element): Element | null =>
  root.querySelector('[aria-label="Brain status summary"]');

describe("an organization's brain", () => {
  it("says the brain itself isn't shared, and makes up no source's share", async () => {
    const { main } = await openAdmin("/organizations/acme/brain", {
      fetchClientGrid: [acme],
      fetchClientAdmin: answeredAdmin({
        client: acme,
        snapshot: heardSnapshot("Acme"),
      }),
      fetchBrainReport: brainReport(1_000_000),
    });
    const page = main();

    expect({
      toCome: page.includes("This section isn’t in the admin yet."),
      notShared: page.includes(
        "Acme does not share Brain content with Grasp staff. Only counts and operational status are shown here."
      ),
      // Core counts what is known as one number: no source's share is made up.
      sources: page.includes("Coverage by knowledge source"),
      sourcesWhy: page.includes(
        "This organization's workspace reports a single total for known items"
      ),
    }).toStrictEqual({
      toCome: false,
      notShared: true,
      sources: false,
      sourcesWhy: true,
    });
  });

  it("shows the rest of the section while its core is slow, and the report once it answers", async () => {
    const held = Promise.withResolvers<ReturnType<typeof brainReport>>();
    const reading = "Loading Brain health from the organization's workspace";
    const { container, main } = await openAdmin(
      "/organizations/acme/brain",
      {
        fetchClientGrid: [acme],
        fetchClientAdmin: answeredAdmin({
          client: acme,
          snapshot: heardSnapshot("Acme"),
        }),
        fetchBrainReport: async () => await held.promise,
      },
      { rest: false }
    );
    // Its core held: everything but the report shows.
    await until(() => main().includes(reading));
    const headings = () =>
      [...container.querySelectorAll("main h2")].map((h) => h.textContent);
    const beforeAnswer = {
      counts: headings().includes("Knowledge sources"),
      reading: main().includes(reading),
      report: atWork(container) !== null,
    };
    held.resolve(brainReport(1_000_000));
    await settle();

    expect({
      beforeAnswer,
      report: atWork(container) !== null,
    }).toStrictEqual({
      beforeAnswer: { counts: true, reading: true, report: false },
      report: true,
    });
  });
});

/** The control of `role` named `name` (its `aria-label`, or else its words). */
const control = (role: string, name: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>(`[role="${role}"], ${role}`)].find(
    (each) =>
      (each.getAttribute("aria-label") ?? each.textContent?.trim()) === name
  );

const press = async (element: HTMLElement | undefined) => {
  await act(() => {
    element?.click();
  });
  await settle();
};

/** Picks `option` of the menu `opener` opens, as a person does. */
const pick = async (opener: HTMLElement | undefined, option: string) => {
  await press(opener);
  await until(() => control("menuitemradio", option) !== undefined);
  await press(control("menuitemradio", option));
};

/** The words of the rows of the table named `label`. */
const rowsOf = (label: string): string[] =>
  [...document.querySelectorAll(`table[aria-label="${label}"] tbody tr`)].map(
    (row) => row.textContent ?? ""
  );

/** The part of the page titled `title`. */
const part = (title: string): Element | undefined =>
  [...document.querySelectorAll("section[aria-labelledby]")].find(
    (each) =>
      document.querySelector(
        `[id="${each.getAttribute("aria-labelledby") ?? ""}"]`
      )?.textContent === title
  );

/** The rows of the overview's list of what needs someone, by their titles. */
const needs = (): string[] => {
  const overview = part("Brain health");
  return [
    ...(overview?.querySelectorAll('[data-slot="item-title"]') ?? []),
  ].map((each) => each.textContent ?? "");
};

/** Acme's Brain, its core answering `report` to every read, each read counted. */
const openBrain = async (
  report: BrainReport | null,
  more: Record<string, unknown> = {}
) => {
  const reads: unknown[] = [];
  const page = await openAdmin("/organizations/acme/brain", {
    fetchClientGrid: [acme],
    fetchClientAdmin: answeredAdmin({
      client: acme,
      snapshot: heardSnapshot("Acme"),
    }),
    fetchBrainReport: (data: unknown) => {
      reads.push(data);
      return report;
    },
    ...more,
  });
  return { ...page, reads };
};

/** The field the erasure lookup takes a key or an id in. */
const field = (): HTMLInputElement | null =>
  document.querySelector<HTMLInputElement>('form input:not([type="hidden"])');
/** Whether the lookup shows a yes. */
const answer = (): boolean =>
  document.body.textContent?.includes(
    "Erased. Permanently hidden and recorded in the Brain's ledger"
  );

describe("investigating an organization's Brain", () => {
  it("opens with when its core answered and everything that needs someone, each a press away from its part", async () => {
    const report = brainReport(1_000_000);
    await openBrain({
      ...report,
      stepsFailed: {
        ...report.stepsFailed,
        embedding: { at: "2026-11-12T09:55:00.000Z", reason: "failed" },
      },
    });
    const opening = part("Brain health")?.textContent ?? "";
    const listed = needs();

    await press(control("button", "Go to Upkeep"));

    expect({
      when: opening.includes(
        "Last checked 12 Nov 2026, 10:00 UTC. Every check is recorded in the organization's audit log under your name."
      ),
      listed,
      focused: document.activeElement?.textContent,
    }).toStrictEqual({
      when: true,
      listed: ["1 parked item", "1 upkeep step failed"],
      focused: "Upkeep",
    });
  });

  it("says in one line when nothing needs anyone", async () => {
    const report = brainReport(1_000_000);
    await openBrain({
      ...report,
      queue: { ...report.queue, parked: [], parkedCount: 0 },
    });

    expect(needs()).toStrictEqual(["No issues found"]);
  });

  it("reads only its Brain again on request, and asks again after its core didn't answer", async () => {
    const answered = await openBrain(brainReport(1_000_000));
    const readsAtFirst = answered.reads.length;
    const others = () =>
      answered.calls.filter(({ fn }) => fn !== "fetchBrainReport").length;
    const othersAtFirst = others();
    await press(control("button", "Refresh"));
    const again = {
      reads: answered.reads.length - readsAtFirst,
      others: others() - othersAtFirst,
      shown: part("Brain health") !== undefined,
    };

    const silent = await openBrain(null);
    const silentAtFirst = silent.reads.length;
    await press(control("button", "Try again"));

    expect({
      again,
      silentAsked: silent.reads.length - silentAtFirst,
      sent: silent.reads.at(-1),
    }).toStrictEqual({
      again: { reads: 1, others: 0, shown: true },
      silentAsked: 1,
      sent: { clientId: "acme" },
    });
  });

  it("narrows parked items by kind and requeues the one shown, as the staff member", async () => {
    const report = brainReport(1_000_000);
    const [first] = report.queue.parked;
    if (first === undefined) {
      throw new Error("The report has a parked item");
    }
    const actions: unknown[] = [];
    await openBrain(
      {
        ...report,
        queue: {
          ...report.queue,
          parked: [
            first,
            { ...first, item: 42, kind: "brain.embed", error: "timed_out" },
            { ...first, item: 43, kind: "brain.embed", error: "timed_out" },
          ],
          parkedCount: 3,
        },
      },
      {
        brainActionFn: (data: unknown) => {
          actions.push(data);
          return { outcome: "done" };
        },
      }
    );
    const atFirst = rowsOf("Parked items").length;

    await pick(control("button", "Kind: All kinds"), "brain.extract (1)");
    const narrowed = rowsOf("Parked items");
    await press(control("button", "Requeue"));

    expect({
      atFirst,
      narrowed: narrowed.map((row) => row.startsWith("brain.extract")),
      said: document.body.textContent?.includes(
        "Item returned to the queue. It will run on the next cycle."
      ),
      actions,
    }).toStrictEqual({
      atFirst: 3,
      narrowed: [true],
      said: true,
      actions: [{ clientId: "acme", action: { type: "requeue", item: 41 } }],
    });
  });

  it("narrows synced connections to one feed", async () => {
    const report = brainReport(1_000_000);
    const row = {
      connection: "0a1b2c3d4e5f",
      provider: "google",
      feed: "gmail",
      phase: "changes" as const,
      items: 1200,
      syncedAt: "2026-11-12T09:58:00.000Z",
      behindSince: null,
      relistOverdue: false,
      error: null,
      failing: false,
    };
    await openBrain({
      ...report,
      sync: {
        overdueRelists: 0,
        connectAnswered: true,
        connections: [
          row,
          { ...row, connection: "1b2c3d4e5f60", feed: "drive" },
          { ...row, connection: "2c3d4e5f6071", feed: "drive" },
        ],
      },
    });
    const atFirst = rowsOf("Synced connections").length;

    await pick(control("button", "Feed: All feeds"), "google · gmail (1)");

    expect({
      atFirst,
      narrowed: rowsOf("Synced connections").map((each) =>
        each.includes("0a1b2c3d4e5f")
      ),
    }).toStrictEqual({ atFirst: 3, narrowed: [true] });
  });

  it("looks up whether a person was erased, shows the answer only for what is typed, and clears it, keeping nothing in the address", async () => {
    const asked: unknown[] = [];
    const page = await openBrain(brainReport(1_000_000), {
      brainErasureFn: (data: unknown) => {
        asked.push(data);
        return { state: "erased", at: "2026-11-10T09:30:00.000Z" };
      },
    });
    const type = async (words: string) => {
      await act(() => {
        const input = field();
        if (input === null) {
          return;
        }
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value"
        )?.set?.call(input, words);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await settle();
    };
    await pick(
      control("button", "Lookup type: Source (by key)"),
      "Person (by user ID)"
    );
    await type("user-17");
    await press(control("button", "Look up"));
    const answered = answer();
    await type("user-18");
    const afterTyping = answer();
    await press(control("button", "Clear"));

    expect({
      asked,
      answered,
      afterTyping,
      cleared: field()?.value,
      address: page.router.state.location.href,
    }).toStrictEqual({
      asked: [{ clientId: "acme", lookup: { kind: "person", id: "user-17" } }],
      answered: true,
      afterTyping: false,
      cleared: "",
      address: "/organizations/acme/brain",
    });
  });
});
