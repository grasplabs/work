import { DataTable } from "@grasp-os/app-kit/components/data-table";
import {
  paginationOptionsValidator,
  paginationResultValidator,
  v,
} from "@grasp-os/runtime/app";
import type { Id } from "@grasp-os/runtime/app";
import type { GraspClient } from "@grasp-os/runtime/page";
import { GraspProvider, useMutation } from "@grasp-os/runtime/react";
import { act, useState } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  click,
  find,
  named,
  pageOf,
  reference,
  rendered,
  settle,
  testHost,
  typeInto,
  valueOf,
} from "./test-host.tsx";

// Which rows of a data table are drawn again, and that none is left as it
// was when it should have been. Core pushes a list's whole result again
// whatever changed in it, each record parsed afresh, so a table that draws
// every row for every push, key and tick keeps the person waiting on a long
// list; one that draws too few shows what is no longer so:
// - a record that changed only inside a nested value, or from null to missing;
// - records that moved, went, or have no `_id`;
// - a column's own `cell` that reads the App's state, or something outside
//   React, though its record is the same;
// - a record the App changed in place, which only the next push puts right;
// - an edit under way as a push lands, which must stay as it is.

const deal = v.object({
  _id: v.id("deals"),
  name: v.string(),
  stage: v.string(),
  note: v.string().nullable().optional(),
  closes: v.timestamp().nullable(),
  value: v.money(),
  address: v.object({ city: v.string() }),
});

interface Deal {
  _id: Id<"deals">;
  name: string;
  stage: string;
  note?: string | null;
  closes: number | null;
  value: { currency: string; minorUnits: number };
  address: { city: string };
}

const listDeals = reference(
  "query",
  "deals.list",
  v.object({ pagination: paginationOptionsValidator, search: v.string() }),
  paginationResultValidator(deal)
);

const saveDeal = reference(
  "mutation",
  "deals.save",
  v.object({ id: v.id("deals"), stage: v.string() }),
  v.null()
);

const listPlaces = reference(
  "query",
  "places.list",
  v.object({ pagination: paginationOptionsValidator }),
  paginationResultValidator(v.object({ city: v.string() }))
);

const dealOf = (name: string, day = 14): Deal => ({
  // SAFETY: the form of the store's IDs; the data table reads it as a key.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  _id: `deal-${name}` as Id<"deals">,
  name,
  stage: "new",
  note: null,
  closes: Date.UTC(2026, 2, day),
  value: { currency: "EUR", minorUnits: 1200 },
  address: { city: "Utrecht" },
});

/** Nobody's change of `deals`. */
const asTheyAre = (deals: Deal[]): Deal[] => deals;

/**
 * A host keeping deals `names`: a save sets a deal's stage, and `change`
 * is someone else's change of them, which the host pushes. As core does,
 * it answers each result afresh.
 */
const dealsHost = (...names: string[]) => {
  const kept = {
    deals: names.map((name, index) => dealOf(name, 14 + index)),
  };
  let theirs = asTheyAre;
  const host = testHost((sent) => {
    if (sent.contractId === "deals.list") {
      const search =
        typeof sent.input.search === "string"
          ? sent.input.search.toLowerCase()
          : "";
      const matching =
        search === ""
          ? kept.deals
          : kept.deals.filter(({ name }) =>
              name.toLowerCase().includes(search)
            );
      return structuredClone(pageOf(matching, sent.pagination));
    }
    const { id, stage } = sent.input;
    kept.deals = theirs(kept.deals).map((each) =>
      each._id === id && typeof stage === "string" ? { ...each, stage } : each
    );
    return { value: null };
  });
  return {
    client: host.client,
    reads: host.reads,
    /** Someone else changes the deals, and the table's page is told. */
    change: async (by: (deals: Deal[]) => Deal[]): Promise<void> => {
      theirs = by;
      await act(async () => {
        // A save of a deal nobody has: only `by` changes anything.
        await host.client.mutation(saveDeal, {
          id: dealOf("nobody's")._id,
          stage: "",
        });
      });
      theirs = asTheyAre;
      await settle();
    },
  };
};

/** `deals` with the one called `name` as `changed` says. */
const withDeal =
  (name: string, changed: (each: Deal) => Deal) =>
  (deals: Deal[]): Deal[] =>
    deals.map((each) => (each.name === name ? changed(each) : each));

const noSearch = ({ search }: { search: string }) => ({ search });

/** The text of each row's cell under the heading `label`. */
const column = (label: string): string[] => {
  const headings = [...document.querySelectorAll("thead th")];
  const at = headings.findIndex(({ textContent }) => textContent === label);
  return [...document.querySelectorAll("tbody tr")].map(
    (row) => row.querySelectorAll("td")[at]?.textContent ?? ""
  );
};

/** Formats a closing timestamp as a non-day `DataTable` cell does. */
const showDate = (moment: number): string =>
  new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(moment);

/**
 * Watches real `Intl.DateTimeFormat` calls without replacing formatting,
 * recording each formatted timestamp so a test sees which date cells ran.
 */
const observeDateFormats = (): {
  readonly formatted: number[];
  readonly stop: () => void;
} => {
  const formatted: number[] = [];
  const descriptor = Object.getOwnPropertyDescriptor(
    Intl.DateTimeFormat.prototype,
    "format"
  );
  const getter: unknown =
    descriptor === undefined ? undefined : Reflect.get(descriptor, "get");
  if (descriptor === undefined || typeof getter !== "function") {
    throw new TypeError("Expected Intl.DateTimeFormat.prototype.format getter");
  }
  Object.defineProperty(Intl.DateTimeFormat.prototype, "format", {
    ...descriptor,
    get(this: Intl.DateTimeFormat) {
      const bound: unknown = Reflect.apply(getter, this, []);
      if (typeof bound !== "function") {
        throw new TypeError(
          "Expected Intl.DateTimeFormat.prototype.format function"
        );
      }
      return (date?: Date | number): string => {
        if (typeof date === "number") {
          formatted.push(date);
        }
        return String(
          Reflect.apply(bound, this, date === undefined ? [] : [date])
        );
      };
    },
  });
  let stopped = false;
  return {
    formatted,
    stop: () => {
      if (stopped) {
        return;
      }
      stopped = true;
      Object.defineProperty(
        Intl.DateTimeFormat.prototype,
        "format",
        descriptor
      );
    },
  };
};

/**
 * Renders `page` under `client` while fake timers are active, without
 * `test-host.tsx`'s `settle()` (`setTimeout(0)`), which would block.
 */
const renderOnClock = async (
  client: GraspClient,
  page: ReactNode
): Promise<() => void> => {
  document.body.replaceChildren();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => {
    root.render(<GraspProvider client={client}>{page}</GraspProvider>);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  return () => {
    act(() => {
      root.unmount();
    });
  };
};

/** Types `value` into `target` without `settle()`'s `setTimeout(0)`. */
const typeOnClock = async (target: Element, value: string): Promise<void> => {
  const element = valueOf(target);
  await act(async () => {
    const prototype = Reflect.getPrototypeOf(element) ?? {};
    Reflect.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
      element,
      value
    );
    element.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "insertText" })
    );
    await Promise.resolve();
  });
};

/** Moves fake timers on by `ms`, flushing the updates they trigger. */
const advance = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

/**
 * A table of deals telling `drawn` of each row whose checkbox or menu is
 * drawn: both are named by the page's own words as they are.
 */
const Counted = ({
  drawn,
  args = noSearch,
}: {
  drawn: string[];
  args?: (state: { search: string }) => { search: string };
}) => {
  const save = useMutation(saveDeal);
  return (
    <DataTable
      args={args}
      bulkActions={[{ label: "Archive", onSelect: () => null }]}
      columns={[
        "name",
        {
          field: "stage",
          edit: async (row, stage) => await save({ id: row._id, stage }),
        },
        "closes",
        "value",
      ]}
      label="Deals"
      pageSize={3}
      query={listDeals}
      rowActions={[{ label: "Open", onSelect: () => null }]}
      search="Search deals"
      text={{
        selectRow: (row) => {
          drawn.push(row);
          return `Select ${row}`;
        },
        rowActions: (row) => {
          drawn.push(row);
          return `Actions for ${row}`;
        },
      }}
    />
  );
};

/** A cell's part with state of its own, which a push must not reset. */
const Opened = ({ name }: { name: string }) => {
  const [times, setTimes] = useState(0);
  return (
    <button
      onClick={() => {
        setTimes(times + 1);
      }}
      type="button"
    >{`${name} ${times}`}</button>
  );
};

/** A column's own cell with a part of its own. */
const openedCell = ({ name }: Deal): React.JSX.Element => (
  <Opened name={name} />
);

/** What a column's own cell reads outside React. */
const outside = { word: "first" };

/** A page whose table's cells read its state, and what is outside it. */
const Shortening = () => {
  const [short, setShort] = useState(false);
  return (
    <>
      <button
        onClick={() => {
          setShort(true);
        }}
        type="button"
      >
        Shorten
      </button>
      <DataTable
        args={noSearch}
        columns={[
          {
            field: "name",
            cell: (row) => (short ? row.name.slice(0, 1) : row.name),
          },
          { field: "stage", cell: () => outside.word },
          { field: "note", cell: openedCell },
        ]}
        label="Deals"
        query={listDeals}
      />
    </>
  );
};

/** Opens Ada from her row's menu. */
const openAda = async (): Promise<void> => {
  await click(named("Actions for Ada"));
  await click(find('[role="menuitem"]', "Open"));
};

describe("a data table's rows", () => {
  it("draws no row again while typing in the search box, and sends the settled search once", async () => {
    const drawn: string[] = [];
    const asked: string[] = [];
    const recordSearch = ({ search }: { search: string }) => {
      asked.push(search);
      return { search };
    };
    const { client, reads } = dealsHost("Ada", "Grace", "Linus");
    const { formatted, stop } = observeDateFormats();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let unmount: (() => void) | undefined;
    try {
      unmount = await renderOnClock(
        client,
        <Counted args={recordSearch} drawn={drawn} />
      );
      const initial = {
        drawn: drawn.splice(0).length,
        formatted: formatted.splice(0),
      };
      await typeOnClock(find("input[type=search]"), "a");
      await advance(200);
      await typeOnClock(find("input[type=search]"), "ad");
      await advance(299);
      const whileTyping = {
        drawn: drawn.splice(0),
        formatted: formatted.splice(0),
        asked: [...asked],
        reads: reads.map(({ input }) => input.search),
        names: column("Name"),
        typed: valueOf(find("input[type=search]")).value,
      };
      await advance(1);
      await advance(300);
      expect({
        initial,
        whileTyping,
        settled: {
          asked: [...asked],
          reads: reads.map(({ input }) => input.search),
          names: column("Name"),
          drawn: new Set(drawn),
          formatted: [...formatted],
        },
      }).toStrictEqual({
        // Each row's checkbox, menu and closing date, once.
        initial: {
          drawn: 6,
          formatted: [
            Date.UTC(2026, 2, 14),
            Date.UTC(2026, 2, 15),
            Date.UTC(2026, 2, 16),
          ],
        },
        whileTyping: {
          drawn: [],
          formatted: [],
          asked: [""],
          reads: [""],
          names: ["Ada", "Grace", "Linus"],
          typed: "ad",
        },
        // Settled once: the new query key mounts the matching row.
        settled: {
          asked: ["", "ad"],
          reads: ["", "ad"],
          names: ["Ada"],
          drawn: new Set(["Ada"]),
          formatted: [Date.UTC(2026, 2, 14)],
        },
      });
    } finally {
      unmount?.();
      stop();
      vi.useRealTimers();
    }
  });

  it("draws only what changed as a row is selected, a cell saved, someone else's change lands and more rows load", async () => {
    const drawn: string[] = [];
    const graceCloses = Date.UTC(2026, 3, 20);
    const { client, change } = dealsHost("Ada", "Grace", "Linus", "Ken");
    const { formatted, stop } = observeDateFormats();
    try {
      await rendered(client, <Counted drawn={drawn} />);
      const initialDates = formatted.splice(0);
      drawn.length = 0;
      await click(named("Select Grace"));
      const selecting = {
        drawn: drawn.splice(0),
        formatted: formatted.splice(0),
      };
      await click(named("Edit Stage for Ada"));
      await typeInto(named("Edit Stage for Ada"), "won");
      await act(async () => {
        named("Edit Stage for Ada").dispatchEvent(
          new KeyboardEvent("keydown", { bubbles: true, key: "Enter" })
        );
        await Promise.resolve();
      });
      await settle();
      const saving = {
        drawn: drawn.splice(0),
        formatted: formatted.splice(0),
      };
      await change((deals) =>
        withDeal("Grace", (each) => ({ ...each, closes: graceCloses }))(
          withDeal("Linus", (each) => ({
            ...each,
            name: "Linus T.",
            stage: "lost",
          }))(deals)
        )
      );
      const pushed = {
        drawn: new Set(drawn.splice(0)),
        formatted: formatted.splice(0),
      };
      await click(find("button", "Load more"));
      const loading = {
        drawn: new Set(drawn),
        formatted: [...formatted],
      };
      stop();
      expect({
        initialDates,
        selecting,
        saving,
        pushed,
        loading,
        names: column("Name"),
        stages: column("Stage"),
        closes: column("Closes"),
        selected: named("Select Grace").getAttribute("aria-checked"),
      }).toStrictEqual({
        initialDates: [
          Date.UTC(2026, 2, 14),
          Date.UTC(2026, 2, 15),
          Date.UTC(2026, 2, 16),
        ],
        selecting: { drawn: [], formatted: [] },
        saving: { drawn: [], formatted: [] },
        pushed: {
          drawn: new Set(["Linus T."]),
          formatted: [graceCloses],
        },
        loading: {
          drawn: new Set(["Ken"]),
          formatted: [Date.UTC(2026, 2, 17)],
        },
        names: ["Ada", "Grace", "Linus T.", "Ken"],
        stages: ["won", "new", "lost", "new"],
        closes: [
          showDate(Date.UTC(2026, 2, 14)),
          showDate(graceCloses),
          showDate(Date.UTC(2026, 2, 16)),
          showDate(Date.UTC(2026, 2, 17)),
        ],
        selected: "true",
      });
    } finally {
      stop();
    }
  });

  it("shows every change of a record: in a nested value, to nothing, and to a field left out", async () => {
    const { client, change } = dealsHost("Ada", "Grace");
    await rendered(
      client,
      <DataTable
        args={noSearch}
        columns={[
          "name",
          "value",
          "address",
          "closes",
          { field: "note", cell: (row) => ("note" in row ? "kept" : "none") },
        ]}
        label="Deals"
        query={listDeals}
      />
    );
    const closes = column("Closes");
    await change(
      withDeal("Ada", ({ note: _note, ...each }) => ({
        ...each,
        closes: null,
        value: { ...each.value, minorUnits: 990 },
        address: { city: "Delft" },
      }))
    );
    const after = {
      value: column("Value").map((shown) => shown.replaceAll(/[^\d.,]/gu, "")),
      address: column("Address"),
      closes: column("Closes"),
      note: column("Note"),
    };
    expect(after).toStrictEqual({
      value: ["9.90", "12.00"],
      address: ["city: Delft", "city: Utrecht"],
      closes: ["", closes[1]],
      note: ["none", "kept"],
    });
  });

  it("follows records that move and go, with what is selected of them", async () => {
    const chosen: string[][] = [];
    const { client, change } = dealsHost("Ada", "Grace", "Linus");
    await rendered(
      client,
      <DataTable
        args={noSearch}
        bulkActions={[
          {
            label: "Archive",
            onSelect: (rows) => {
              chosen.push(rows.map(({ name }) => name));
            },
          },
        ]}
        columns={["name", "stage"]}
        label="Deals"
        query={listDeals}
      />
    );
    await click(named("Select Ada"));
    await click(named("Select Linus"));
    await change((deals) =>
      withDeal("Linus", (each) => ({ ...each, stage: "won" }))(
        deals.toReversed().filter(({ name }) => name !== "Ada")
      )
    );
    const moved = { names: column("Name"), stages: column("Stage") };
    await click(find("button", "Archive"));
    await click(named("Select all rows"));
    await click(find("button", "Archive"));
    expect({ moved, chosen }).toStrictEqual({
      moved: { names: ["Linus", "Grace"], stages: ["won", "new"] },
      chosen: [["Linus"], ["Linus", "Grace"]],
    });
  });

  it("shows records without an ID as they come, two alike among them", async () => {
    const kept = { cities: ["Utrecht", "Utrecht", "Delft"] };
    const host = testHost((sent) => {
      if (sent.contractId === "places.list") {
        return pageOf(
          kept.cities.map((city) => ({ city })),
          sent.pagination
        );
      }
      kept.cities = ["Delft", "Utrecht", "Gouda", "Utrecht"];
      return { value: null };
    });
    await rendered(
      host.client,
      <DataTable
        args={() => ({})}
        columns={["city"]}
        label="Places"
        query={listPlaces}
      />
    );
    const before = column("City");
    await act(async () => {
      await host.client.mutation(saveDeal, {
        id: dealOf("any")._id,
        stage: "",
      });
    });
    await settle();
    expect({ before, after: column("City") }).toStrictEqual({
      before: ["Utrecht", "Utrecht", "Delft"],
      after: ["Delft", "Utrecht", "Gouda", "Utrecht"],
    });
  });

  it("leaves a cell being edited as it is while changes land around it: its input, its focus and where the caret stands", async () => {
    const { client, change } = dealsHost("Ada", "Grace");
    await rendered(client, <Counted drawn={[]} />);
    await click(named("Edit Stage for Grace"));
    await typeInto(named("Edit Stage for Grace"), "negotiating");
    const input = named("Edit Stage for Grace");
    if (!(input instanceof HTMLInputElement)) {
      throw new TypeError("Expected the cell's input");
    }
    input.setSelectionRange(3, 5);
    await change((deals) =>
      withDeal("Grace", (each) => ({
        ...each,
        stage: "open",
        value: { ...each.value, minorUnits: 5 },
      }))([dealOf("Ken"), ...deals])
    );
    const during = {
      same: named("Edit Stage for Grace") === input,
      focused: document.activeElement === input,
      caret: [input.selectionStart, input.selectionEnd],
      typed: input.value,
      names: column("Name"),
    };
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, key: "Enter" })
      );
      await Promise.resolve();
    });
    await settle();
    expect({ during, stages: column("Stage") }).toStrictEqual({
      during: {
        same: true,
        focused: true,
        caret: [3, 5],
        typed: "negotiating",
        names: ["Ken", "Ada", "Grace"],
      },
      stages: ["new", "new", "negotiating"],
    });
  });

  it("draws a column's own cell again as the App's state it reads changes, and with every push whatever it reads", async () => {
    const { client, change } = dealsHost("Ada", "Grace");
    await rendered(client, <Shortening />);
    await click(find("button", "Ada 0"));
    const full = column("Name");
    await click(find("button", "Shorten"));
    const short = column("Name");
    outside.word = "second";
    // Of another record: Ada's is as it was.
    await change(withDeal("Grace", (each) => ({ ...each, closes: null })));
    expect({
      full,
      short,
      outside: column("Stage"),
      opened: column("Note"),
    }).toStrictEqual({
      full: ["Ada", "Grace"],
      short: ["A", "G"],
      outside: ["second", "second"],
      opened: ["Ada 1", "Grace 0"],
    });
  });

  it("hands an action the record as it is now, and shows it so though the App changed the one it was handed", async () => {
    const handed: string[] = [];
    const { client, change } = dealsHost("Ada", "Grace");
    await rendered(
      client,
      <DataTable
        args={noSearch}
        columns={["name", "stage"]}
        label="Deals"
        query={listDeals}
        rowActions={[
          {
            label: "Open",
            onSelect: (row) => {
              handed.push(`${row.name}, ${row.stage}, ${row.address.city}`);
              // What an App shouldn't do, and one may: it changes the record.
              Reflect.set(row, "stage", "won");
              Reflect.set(row.address, "city", "Nowhere");
            },
          },
        ]}
      />
    );
    await openAda();
    // A push in which Ada is as she was.
    await change(withDeal("Grace", (each) => ({ ...each, stage: "lost" })));
    const healed = column("Stage");
    await openAda();
    // A push that makes of Ada what the App had made of its own copy.
    await change(withDeal("Ada", (each) => ({ ...each, stage: "won" })));
    const made = column("Stage");
    // A change of a field no column shows.
    await change(
      withDeal("Ada", (each) => ({ ...each, address: { city: "Delft" } }))
    );
    await openAda();
    expect({ healed, made, handed }).toStrictEqual({
      healed: ["new", "lost"],
      made: ["won", "lost"],
      handed: ["Ada, new, Utrecht", "Ada, new, Utrecht", "Ada, won, Delft"],
    });
  });
});
