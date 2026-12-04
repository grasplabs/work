// @vitest-environment happy-dom

import { DataTable } from "@grasp-os/app-kit/components/data-table";
import type { DataTableState } from "@grasp-os/app-kit/components/data-table";
import {
  paginationOptionsValidator,
  paginationResultValidator,
  v,
} from "@grasp-os/runtime/app";
import type { Id } from "@grasp-os/runtime/app";
import { useMutation } from "@grasp-os/runtime/react";
import type { OptimisticLocalStore } from "@grasp-os/runtime/react";
import { act } from "react";
import { describe, expect, it } from "vite-plus/test";

import {
  click,
  find,
  leave,
  named,
  pageOf,
  reference,
  rendered,
  settle,
  testHost,
  typeInto,
  valueOf,
} from "./test-host.tsx";
import type { Answer, Sent } from "./test-host.tsx";

// The data table an App page shows its records in, against a real session
// client: what it asks the App's query for (the page size, then more on
// Load more; the search, sort and filters the person chose), how it shows
// and edits each field as the query declares it, what it does with the
// rows (an edit saved through the App's mutation, a bulk action on the
// rows selected, a row's own action, each failure shown), and what it
// shows when there is nothing, while it loads, and when the query fails.

const person = v.object({
  _id: v.id("people"),
  name: v.string(),
  team: v.enum(["sales", "support"]),
  active: v.boolean(),
  joined: v.timestamp(),
  score: v.number().nullable(),
  renews: v.timestamp(),
  tenure: v.duration(),
  address: v.object({ city: v.string(), country: v.enum(["nl", "de"]) }),
  bonus: v.number().optional(),
});

const listPeople = reference(
  "query",
  "people.list",
  v.object({
    pagination: paginationOptionsValidator,
    search: v.string(),
    sort: v.enum(["name", "-name"]).optional(),
    team: v.enum(["sales", "support"]).optional(),
  }),
  paginationResultValidator(person)
);

const renamePerson = reference(
  "mutation",
  "people.rename",
  v.object({ id: v.id("people"), name: v.string().min(1) }),
  v.null()
);

const movePerson = reference(
  "mutation",
  "people.move",
  v.object({ id: v.id("people"), team: v.enum(["sales", "support"]) }),
  v.null()
);

const rewardPerson = reference(
  "mutation",
  "people.reward",
  v.object({ id: v.id("people"), bonus: v.number().optional() }),
  v.null()
);

const renewPerson = reference(
  "mutation",
  "people.renew",
  v.object({ id: v.id("people"), renews: v.timestamp() }),
  v.null()
);

const activatePerson = reference(
  "mutation",
  "people.activate",
  v.object({ id: v.id("people"), active: v.boolean() }),
  v.null()
);

const scorePerson = reference(
  "mutation",
  "people.score",
  v.object({ id: v.id("people"), score: v.number().nullable() }),
  v.null()
);

const idOf = (index: number): Id<"people"> =>
  // SAFETY: the form of the store's IDs; the data table reads it as a key.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  `01890000-0000-7000-8000-00000000000${index}` as Id<"people">;

/**
 * When each person joined: a moment, which happens to be midnight UTC; a
 * moment all the same, shown with its time.
 */
const joined = Date.UTC(2026, 2, 14);

/** The day each person's contract renews, as a date field keeps a day. */
const renews = Date.UTC(2026, 11, 1);

const people = ["Ada", "Grace", "Linus", "Margaret", "Ken"].map(
  (name, index) => ({
    _id: idOf(index),
    name,
    team: index % 2 === 0 ? ("sales" as const) : ("support" as const),
    active: index !== 2,
    joined,
    renews,
    score: index === 0 ? 7 : null,
    // Two and a half hours.
    tenure: 9_000_000,
    address: { city: "Utrecht", country: "nl" as const },
    bonus: 3,
  })
);

/** A person as the list answers them. */
type Person = (typeof people)[number];

/** The query's arguments for what the person did, as a page hands them on. */
const argsOf = ({ search, sort, filters }: DataTableState<Person>) => {
  let order: "name" | "-name" | undefined;
  if (sort?.field === "name") {
    order = sort.direction === "asc" ? "name" : "-name";
  }
  return { search, sort: order, team: filters.team };
};

/** A host whose query answers `people` a page at a time, and whose mutations do as `saved` says. */
const hostOf = (
  saved: (sent: Sent) => Answer | Promise<Answer> = () => ({ value: null }),
  records: readonly unknown[] = people
) =>
  testHost(async (sent) =>
    sent.contractId === "people.list"
      ? pageOf(records, sent.pagination)
      : await saved(sent)
  );

/** An archive that does nothing, and succeeds. */
const archived = (): null => null;

const PeopleTable = ({
  selected,
  opened,
  archive = archived,
}: {
  selected: string[][];
  opened: string[];
  archive?: () => unknown;
}) => {
  const rename = useMutation(renamePerson);
  const score = useMutation(scorePerson);
  const move = useMutation(movePerson);
  const renew = useMutation(renewPerson);
  const reward = useMutation(rewardPerson);
  return (
    <DataTable
      args={argsOf}
      bulkActions={[
        {
          label: "Archive",
          onSelect: async (rows) => {
            selected.push(rows.map((row) => row.name));
            await archive();
          },
        },
      ]}
      columns={[
        {
          field: "name",
          sortable: true,
          edit: async (row, name) => await rename({ id: row._id, name }),
        },
        {
          field: "team",
          filter: { sales: "Sales", support: "Support" },
          edit: async (row, team) => await move({ id: row._id, team }),
        },
        "active",
        "joined",
        {
          field: "renews",
          day: true,
          edit: async (row, day) => await renew({ id: row._id, renews: day }),
        },
        {
          field: "score",
          edit: async (row, value) =>
            await score({ id: row._id, score: value }),
        },
        "tenure",
        "address",
        {
          field: "bonus",
          edit: async (row, bonus) => await reward({ id: row._id, bonus }),
        },
      ]}
      label="People"
      pageSize={2}
      query={listPeople}
      rowActions={[
        {
          label: "Open",
          onSelect: (row) => {
            opened.push(row.name);
          },
        },
      ]}
      search="Search people"
    />
  );
};

/** The data table, its actions recording into nothing a test reads. */
const peopleTable = <PeopleTable opened={[]} selected={[]} />;

/**
 * The data table with names, scores and whether each is active edited
 * through mutations that show themselves at once in the list's pages (an
 * optimistic update).
 */
const OptimisticPeople = () => {
  const rename = useMutation(renamePerson);
  const score = useMutation(scorePerson);
  const activate = useMutation(activatePerson);
  /** Shows `fields` of the row `id` at once, in every page of the list. */
  const shownAtOnce =
    (id: string, fields: Partial<Person>) =>
    (localStore: OptimisticLocalStore): void => {
      for (const page of localStore.getAllQueries(listPeople)) {
        if (page.value !== undefined) {
          localStore.setQuery(listPeople, page.args, {
            ...page.value,
            items: page.value.items.map((item) =>
              item._id === id ? { ...item, ...fields } : item
            ),
          });
        }
      }
    };
  return (
    <DataTable
      args={argsOf}
      columns={[
        {
          field: "name",
          edit: async (row, name) =>
            await rename(
              { id: row._id, name },
              { optimisticUpdate: shownAtOnce(row._id, { name }) }
            ),
        },
        {
          field: "score",
          edit: async (row, value) =>
            await score(
              { id: row._id, score: value },
              { optimisticUpdate: shownAtOnce(row._id, { score: value }) }
            ),
        },
        {
          field: "active",
          edit: async (row, active) =>
            await activate(
              { id: row._id, active },
              { optimisticUpdate: shownAtOnce(row._id, { active }) }
            ),
        },
      ]}
      label="People"
      pageSize={2}
      query={listPeople}
      search="Search people"
    />
  );
};

const addPerson = reference(
  "mutation",
  "people.add",
  v.object({ name: v.string() }),
  v.id("people")
);

/** Barbara, as core holds her once her add is committed. */
const barbara: Person = {
  _id: idOf(5),
  name: "Barbara",
  team: "support",
  active: true,
  joined,
  renews,
  score: null,
  tenure: 9_000_000,
  address: { city: "Utrecht", country: "nl" },
  bonus: 3,
};

/**
 * The data table beside a button that adds Barbara, shown at once on top
 * of the list's first page under a stand-in `_id` until core's row
 * arrives, as the Pages guide has it.
 */
const AddablePeople = ({
  selected,
  opened,
}: {
  selected: string[][];
  opened: string[];
}) => {
  const add = useMutation(addPerson);
  return (
    <>
      <button
        onClick={() => {
          void add(
            { name: "Barbara" },
            {
              optimisticUpdate: (localStore) => {
                for (const { args, value } of localStore.getAllQueries(
                  listPeople
                )) {
                  if (value !== undefined && args.pagination.cursor === null) {
                    localStore.setQuery(listPeople, args, {
                      ...value,
                      items: [
                        {
                          ...barbara,
                          // SAFETY: a stand-in, never sent: what an App's
                          // page shows a new row under until core's comes.
                          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
                          _id: "new-barbara" as Id<"people">,
                        },
                        ...value.items,
                      ],
                    });
                  }
                }
              },
            }
          );
        }}
        type="button"
      >
        Add Barbara
      </button>
      <PeopleTable opened={opened} selected={selected} />
    </>
  );
};

/**
 * A host whose add holds until the test lets it commit (`commit`), core's
 * list then holding Barbara on top, pushed as it would be after a commit.
 */
const heldAdd = () => {
  const records: Person[] = [...people];
  const { promise: committed, resolve } = Promise.withResolvers<null>();
  const host = hostOf(async (sent) => {
    if (sent.contractId !== "people.add") {
      return { value: null };
    }
    await committed;
    records.unshift(barbara);
    return { value: barbara._id };
  }, records);
  return {
    ...host,
    commit: async (): Promise<void> => {
      resolve(null);
      await settle();
      await act(async () => {
        await host.pushAgain();
      });
      await settle();
    },
  };
};

/**
 * A host whose saves answer only when the test lets each go, in the order
 * they came (`release`), and the client it serves.
 */
const heldSaves = () => {
  const held: ((answer: Answer) => void)[] = [];
  const host = hostOf(async () => {
    const { promise, resolve } = Promise.withResolvers<Answer>();
    held.push(resolve);
    return await promise;
  });
  return {
    ...host,
    /**
     * Lets every save held so far answer as `answer` says, and waits for
     * what follows.
     */
    release: async (answer?: Answer) => {
      for (const answered of held.splice(0)) {
        answered(answer ?? { value: null });
      }
      await settle();
    },
  };
};

/** The names in the data table's rows, in order. */
const names = (): string[] =>
  [...document.querySelectorAll("tbody tr")].map(
    (row) => row.querySelectorAll("td")[1]?.textContent?.trim() ?? ""
  );

/** Which of Barbara's own controls her row offers. */
const barbarasControls = (): string[] =>
  ["Edit Name for Barbara", "Select Barbara", "Actions for Barbara"].filter(
    (name) => document.querySelector(`[aria-label="${name}"]`) !== null
  );

/** What the last read asked the query for. */
const lastInput = (reads: readonly Sent[]) => reads.at(-1)?.input;

/** Presses `key` in `element`, as a person's keyboard does. */
const press = async (element: HTMLElement, key: string): Promise<void> => {
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key }));
    await Promise.resolve();
  });
  await settle();
};

describe("a data table", () => {
  it("reads its first page, and more on Load more", async () => {
    const { client, reads } = hostOf();
    await rendered(client, peopleTable);
    const first = { names: names(), read: reads.at(-1) };
    await click(find("button", "Load more"));
    const second = { names: names(), page: reads.at(-1)?.pagination };
    await click(find("button", "Load more"));
    expect({ first, second }).toStrictEqual({
      first: {
        names: ["Ada", "Grace"],
        read: {
          contractId: "people.list",
          input: { search: "" },
          pagination: { pageSize: 2, cursor: null },
        },
      },
      // The next page, from where the first ends.
      second: {
        names: ["Ada", "Grace", "Linus", "Margaret"],
        page: { pageSize: 2, cursor: "2" },
      },
    });
    expect(names()).toHaveLength(people.length);
    // Everything loaded: nothing more to load.
    expect(document.body.textContent).not.toContain("Load more");
  });

  it("hands the query the search, sort and filter the person chose", async () => {
    const { client, reads } = hostOf();
    await rendered(client, peopleTable);
    const asked: unknown[] = [];
    await typeInto(named("Search"), " gra ");
    // Not on each key: once typing settles.
    asked.push(lastInput(reads));
    await settle(350);
    asked.push(lastInput(reads));
    await click(find("th button", "Name"));
    asked.push(lastInput(reads));
    const ascending = find("th[aria-sort]").getAttribute("aria-sort");
    await click(find("th button", "Name"));
    asked.push(lastInput(reads));
    await click(find("th button", "Name"));
    asked.push(lastInput(reads));
    await typeInto(named("Team"), "support");
    asked.push(lastInput(reads));
    expect(asked).toStrictEqual([
      { search: "" },
      { search: "gra" },
      { search: "gra", sort: "name" },
      { search: "gra", sort: "-name" },
      { search: "gra" },
      { search: "gra", team: "support" },
    ]);
    expect(ascending).toBe("ascending");
    // Another filter starts the list again, at its first page.
    expect(reads.at(-1)?.pagination).toStrictEqual({
      pageSize: 2,
      cursor: null,
    });
  });

  it("shows each field as the query declares it", async () => {
    const { client } = hostOf();
    await rendered(client, peopleTable);
    const cells = [...(document.querySelector("tbody tr")?.children ?? [])]
      .map((cell) => cell.textContent?.trim())
      .slice(1, -1);
    expect(cells).toStrictEqual([
      "Ada",
      "sales",
      "Yes",
      new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(joined),
      new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeZone: "UTC",
      }).format(renews),
      "7",
      `${new Intl.NumberFormat(undefined, { style: "unit", unit: "hour", unitDisplay: "short" }).format(2)} ${new Intl.NumberFormat(undefined, { style: "unit", unit: "minute", unitDisplay: "short" }).format(30)}`,
      "city: Utrecht, country: nl",
      "3",
    ]);
  });

  it("saves a cell edited in place through the App's mutation, and says why a save failed", async () => {
    let refuse = true;
    const { client, calls } = hostOf(() =>
      refuse
        ? { failed: "people.locked", message: "Ada's record is locked." }
        : { value: null }
    );
    await rendered(client, peopleTable);
    await click(named("Edit Name for Ada"));
    await typeInto(named("Edit Name for Ada"), "Ada Lovelace");
    await leave(named("Edit Name for Ada"));
    const refused = {
      calls: [...calls],
      alert: find('[role="alert"]').textContent,
      cell: named("Edit Name for Ada").tagName,
    };
    // Opened again: with what was typed, to save again.
    await click(named("Edit Name for Ada"));
    const kept = valueOf(named("Edit Name for Ada")).value;
    refuse = false;
    await leave(named("Edit Name for Ada"));
    expect({ refused, kept }).toStrictEqual({
      refused: {
        calls: [
          {
            contractId: "people.rename",
            input: { id: idOf(0), name: "Ada Lovelace" },
            pagination: undefined,
          },
        ],
        alert: "Ada's record is locked.",
        cell: "BUTTON",
      },
      kept: "Ada Lovelace",
    });
    expect(calls).toHaveLength(2);
    // Saved: the editor closes, and nothing is wrong.
    expect(
      document.querySelector(
        '[role="alert"], input[aria-label="Edit Name for Ada"]'
      )
    ).toBeNull();
  });

  it("says why an edit its App showed at once failed, without taking the person back or saving it again", async () => {
    const { client, calls, release } = heldSaves();
    await rendered(client, <OptimisticPeople />);
    await click(named("Edit Name for Ada"));
    await typeInto(named("Edit Name for Ada"), "Ada Lovelace");
    await press(named("Edit Name for Ada"), "Enter");
    // The person moves on, to another cell, before the refusal comes.
    const elsewhere = named("Edit Name for Grace");
    elsewhere.focus();
    await release({
      failed: "people.locked",
      message: "Ada's record is locked.",
    });
    const refused = {
      focused: document.activeElement === elsewhere,
      alert: find('[role="alert"]').textContent,
      shown: named("Edit Name for Ada").textContent,
    };
    // Leaving where they are saves nothing again.
    await leave(elsewhere);
    const sent = calls.length;
    await click(named("Edit Name for Ada"));

    expect({
      refused,
      sent,
      opened: valueOf(named("Edit Name for Ada")).value,
    }).toStrictEqual({
      refused: {
        focused: true,
        alert: "Ada's record is locked.",
        shown: "Ada",
      },
      sent: 1,
      opened: "Ada Lovelace",
    });
  });

  it("shows an edit its App shows at once as done and usable, and a second edit at once too, sent after the first", async () => {
    const { client, calls, release } = heldSaves();
    await rendered(client, <OptimisticPeople />);
    await click(named("Edit Name for Ada"));
    await typeInto(named("Edit Name for Ada"), "Ada Lovelace");
    await press(named("Edit Name for Ada"), "Enter");
    // The row shows its new name at once, so the cell is named by it.
    const renamed = named("Edit Name for Ada Lovelace");
    const first = {
      shown: renamed.textContent,
      tag: renamed.tagName,
      disabled: renamed.hasAttribute("disabled"),
      spinners: document.querySelectorAll('[data-slot="spinner"]').length,
    };
    // A second edit while the first is still being saved.
    await click(renamed);
    await typeInto(named("Edit Name for Ada Lovelace"), "Ada King");
    await press(named("Edit Name for Ada Lovelace"), "Enter");
    const second = {
      shown: named("Edit Name for Ada King").textContent,
      spinners: document.querySelectorAll('[data-slot="spinner"]').length,
      sent: calls.map(({ input }) => input.name),
    };
    await release();
    await release();

    expect({
      first,
      second,
      sent: calls.map(({ input }) => input.name),
    }).toStrictEqual({
      first: {
        shown: "Ada Lovelace",
        tag: "BUTTON",
        disabled: false,
        spinners: 0,
      },
      // The second waits for the first to answer: the last edit is kept.
      second: { shown: "Ada King", spinners: 0, sent: ["Ada Lovelace"] },
      sent: ["Ada Lovelace", "Ada King"],
    });
  });

  it("shows a number and a switch its App shows at once as done, however the number was typed", async () => {
    const { client, release } = heldSaves();
    await rendered(client, <OptimisticPeople />);
    await click(named("Edit Score for Ada"));
    await typeInto(named("Edit Score for Ada"), "1.50");
    await press(named("Edit Score for Ada"), "Enter");
    await click(named("Edit Active for Ada"));
    const shown = {
      score: named("Edit Score for Ada").textContent,
      scoreCell: named("Edit Score for Ada").tagName,
      active: named("Edit Active for Ada").getAttribute("aria-checked"),
      activeDisabled: named("Edit Active for Ada").hasAttribute("disabled"),
      spinners: document.querySelectorAll('[data-slot="spinner"]').length,
    };
    await release();
    await release();

    expect(shown).toStrictEqual({
      score: new Intl.NumberFormat().format(1.5),
      scoreCell: "BUTTON",
      active: "false",
      activeDisabled: false,
      spinners: 0,
    });
  });

  it("saves on Enter and drops the edit on Escape, back on the cell either way", async () => {
    const { client, calls } = hostOf();
    await rendered(client, peopleTable);
    await click(named("Edit Name for Grace"));
    await typeInto(named("Edit Name for Grace"), "Grace Hopper");
    await press(named("Edit Name for Grace"), "Escape");
    const escaped = {
      calls: calls.length,
      focused: document.activeElement?.getAttribute("aria-label"),
      tag: document.activeElement?.tagName,
    };
    await click(named("Edit Name for Grace"));
    await typeInto(named("Edit Name for Grace"), "Grace Hopper");
    await press(named("Edit Name for Grace"), "Enter");
    expect({ escaped, calls }).toStrictEqual({
      escaped: { calls: 0, focused: "Edit Name for Grace", tag: "BUTTON" },
      calls: [
        {
          contractId: "people.rename",
          input: { id: idOf(1), name: "Grace Hopper" },
          pagination: undefined,
        },
      ],
    });
    expect(document.activeElement?.tagName).toBe("BUTTON");
  });

  it("edits a nullable number as a number, and clears it to null", async () => {
    const { client, calls } = hostOf();
    await rendered(client, peopleTable);
    await click(named("Edit Score for Ada"));
    const editor = valueOf(named("Edit Score for Ada"));
    const type = editor.getAttribute("type");
    await typeInto(editor, "9");
    await press(named("Edit Score for Ada"), "Enter");
    await click(named("Edit Score for Ada"));
    await typeInto(named("Edit Score for Ada"), "");
    await press(named("Edit Score for Ada"), "Enter");
    expect({ type, sent: calls.map(({ input }) => input) }).toStrictEqual({
      type: "number",
      sent: [
        { id: idOf(0), score: 9 },
        { id: idOf(0), score: null },
      ],
    });
  });

  it("edits a day as that day, in UTC, wherever the person is", async () => {
    const { client, calls } = hostOf();
    await rendered(client, peopleTable);
    await click(named("Edit Renews for Ada"));
    const editor = valueOf(named("Edit Renews for Ada"));
    const shown = { type: editor.getAttribute("type"), value: editor.value };
    await typeInto(editor, "2027-01-05");
    await press(named("Edit Renews for Ada"), "Enter");
    expect({ shown, sent: calls.map(({ input }) => input) }).toStrictEqual({
      shown: { type: "date", value: "2026-12-01" },
      sent: [{ id: idOf(0), renews: Date.UTC(2027, 0, 5) }],
    });
  });

  it("leaves out an optional number the person cleared, where a required one says it needs a value", async () => {
    const { client, calls } = hostOf();
    await rendered(client, peopleTable);
    await click(named("Edit Bonus for Ada"));
    await typeInto(named("Edit Bonus for Ada"), "");
    await press(named("Edit Bonus for Ada"), "Enter");
    await click(named("Edit Renews for Ada"));
    await typeInto(named("Edit Renews for Ada"), "");
    await press(named("Edit Renews for Ada"), "Enter");
    expect({
      sent: calls.map(({ input }) => input),
      problem: find('[role="alert"]').textContent,
    }).toStrictEqual({
      sent: [{ id: idOf(0) }],
      problem: "Enter a value.",
    });
  });

  it("starts the selection afresh when the list is read for other arguments", async () => {
    const { client } = hostOf();
    await rendered(client, peopleTable);
    await click(named("Select Ada"));
    await typeInto(named("Team"), "support");
    await typeInto(named("Team"), "");
    expect(document.querySelector('[aria-label="Selected rows"]')).toBeNull();
    expect(
      named("Select Ada").getAttribute("aria-checked") ??
        named("Select Ada").dataset.checked
    ).not.toBe("true");
  });

  it("shows a choice's value again when its save fails, its reason shown, after the person leaves it", async () => {
    const { client } = hostOf(() => ({
      failed: "people.full",
      message: "Support is full.",
    }));
    await rendered(client, peopleTable);
    await click(named("Edit Team for Ada"));
    await typeInto(named("Edit Team for Ada"), "support");
    await leave(named("Edit Team for Ada"));
    const cell = named("Edit Team for Ada");
    expect({
      alert: find('[role="alert"]').textContent,
      cell: cell.tagName,
      shown: cell.textContent,
      describedBy: cell.getAttribute("aria-describedby"),
      focused: document.activeElement === cell,
    }).toStrictEqual({
      alert: "Support is full.",
      cell: "BUTTON",
      shown: "sales",
      describedBy: find('[role="alert"]').id,
      focused: true,
    });
  });

  it("acts on the rows selected, and on one row from its menu", async () => {
    const selected: string[][] = [];
    const opened: string[] = [];
    const { client } = hostOf();
    await rendered(client, <PeopleTable opened={opened} selected={selected} />);
    await click(named("Select Grace"));
    const count = find('[aria-label="Selected rows"] span').textContent;
    await click(find("button", "Archive"));
    // Done: nothing selected any more.
    const cleared =
      document.querySelector('[aria-label="Selected rows"]') === null;
    await click(named("Select all rows"));
    await click(find("button", "Archive"));
    await click(named("Actions for Ada"));
    await click(find('[role="menuitem"]', "Open"));
    expect({ count, cleared, selected, opened }).toStrictEqual({
      count: "1 selected",
      cleared: true,
      selected: [["Grace"], ["Ada", "Grace"]],
      opened: ["Ada"],
    });
  });

  it("offers a new row standing in no edit, selection or menu until core's row arrives, then all three", async () => {
    const selected: string[][] = [];
    const opened: string[] = [];
    const { client, calls, commit } = heldAdd();
    await rendered(
      client,
      <AddablePeople opened={opened} selected={selected} />
    );
    await click(find("button", "Add Barbara"));
    const standingIn = { names: names(), controls: barbarasControls() };
    await commit();
    const arrived = { names: names(), controls: barbarasControls() };
    await click(named("Select Barbara"));
    await click(find("button", "Archive"));
    await click(named("Actions for Barbara"));
    await click(find('[role="menuitem"]', "Open"));
    await click(named("Edit Name for Barbara"));
    await typeInto(named("Edit Name for Barbara"), "Barbara Liskov");
    await press(named("Edit Name for Barbara"), "Enter");

    expect({
      standingIn,
      arrived,
      selected,
      opened,
      renamed: calls.at(-1)?.input,
    }).toStrictEqual({
      standingIn: { names: ["Barbara", "Ada", "Grace"], controls: [] },
      arrived: {
        names: ["Barbara", "Ada"],
        controls: [
          "Edit Name for Barbara",
          "Select Barbara",
          "Actions for Barbara",
        ],
      },
      selected: [["Barbara"]],
      opened: ["Barbara"],
      renamed: { id: idOf(5), name: "Barbara Liskov" },
    });
  });

  it("shows a bulk action's failure, and keeps the selection to try again", async () => {
    const { client } = hostOf();
    await rendered(
      client,
      <PeopleTable
        archive={() => {
          throw new Error("Archiving is paused.");
        }}
        opened={[]}
        selected={[]}
      />
    );
    await click(named("Select Ada"));
    await click(find("button", "Archive"));
    expect(find('[role="alert"]').textContent).toBe("Archiving is paused.");
    expect(find('[aria-label="Selected rows"] span').textContent).toBe(
      "1 selected"
    );
  });

  it("hides the columns the person hides", async () => {
    const { client } = hostOf();
    await rendered(client, peopleTable);
    const before = find("thead").textContent;
    await click(find("button", "Columns"));
    await click(find('[role="menuitemcheckbox"]', "Active"));
    expect(before).toContain("Active");
    expect(find("thead").textContent).toBe(
      "NameTeamJoinedRenewsScoreTenureAddressBonusActions"
    );
  });

  it("says when there is nothing, and when nothing matches", async () => {
    const { client } = hostOf(undefined, []);
    await rendered(client, peopleTable);
    const nothing = find("tbody").textContent;
    await typeInto(named("Team"), "sales");
    expect({ nothing, noMatches: find("tbody").textContent }).toStrictEqual({
      nothing: "Nothing here yet.",
      noMatches: "Nothing matches.",
    });
  });

  it("shows placeholder rows while its first page loads", async () => {
    // A host that hasn't answered: the first page is still loading.
    const { client } = testHost(() => "pending");
    await rendered(client, peopleTable);
    expect(find("table").getAttribute("aria-busy")).toBe("true");
    expect(document.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(3);
  });

  it("shows a failed query in its place, and reads it again on Try again", async () => {
    let fail = true;
    const { client } = testHost((sent) =>
      fail
        ? { failed: "people.unavailable", message: "The directory is down." }
        : pageOf(people, sent.pagination)
    );
    await rendered(client, peopleTable);
    expect(find('[role="alert"]').textContent).toContain(
      "The directory is down."
    );
    // The search stays usable while the list failed.
    expect(named("Search").getAttribute("type")).toBe("search");
    fail = false;
    await click(find("button", "Try again"));
    expect(names()).toStrictEqual(["Ada", "Grace"]);
  });
});
