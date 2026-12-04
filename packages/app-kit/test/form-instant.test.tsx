// @vitest-environment happy-dom

import { Button } from "@grasp-os/app-kit/components/button";
import {
  Form,
  FormError,
  NumberField,
  SubmitButton,
  TextField,
} from "@grasp-os/app-kit/form";
import { v } from "@grasp-os/runtime/app";
import type { InferInput } from "@grasp-os/runtime/app";
import type { OptimisticLocalStore } from "@grasp-os/runtime/react";
import { newId, useForm, useMutation, useQuery } from "@grasp-os/runtime/react";
import { describe, expect, it } from "vite-plus/test";

import {
  click,
  find,
  reference,
  rendered,
  settle,
  testHost,
  typeInto,
  valueOf,
} from "./test-host.tsx";
import type { Answer } from "./test-host.tsx";

// A form whose mutation shows its change at once (an optimistic update),
// against a real session client: the entry and the total it moves show
// as the person submits, the form clears and stays usable while core has
// it, a second entry goes after the first, and a failure takes the change
// back, puts back what was typed and says why. As the Pages guide has
// it, each new entry is made under its own record ID (`newId`), so it is
// a whole row at once: deleting it goes after it is added.

const entry = v.object({
  _id: v.string(),
  description: v.string(),
  amount: v.number(),
});

type Entry = InferInput<typeof entry>;

const overview = reference(
  "query",
  "expenses.overview",
  v.object({}),
  v.object({ entries: v.array(entry), total: v.number() })
);

const addExpense = reference(
  "mutation",
  "expenses.add",
  v.object({
    id: v.id("expenses"),
    description: v.string().trim().min(1),
    amount: v.number().min(0),
  }),
  v.string()
);

const removeExpense = reference(
  "mutation",
  "expenses.remove",
  v.object({ id: v.string() }),
  v.null()
);

/** What core holds before anything is added. */
const held = {
  entries: [{ _id: "e1", description: "Train", amount: 100 }],
  total: 100,
};

/** Shows the entries as `change` makes them, with their total. */
const showEntries = (
  localStore: OptimisticLocalStore,
  change: (entries: Entry[]) => Entry[]
): void => {
  const now = localStore.getQuery(overview, {});
  if (now !== undefined) {
    const entries = change(now.entries);
    const total = entries.reduce((sum, { amount }) => sum + amount, 0);
    localStore.setQuery(overview, {}, { entries, total });
  }
};

const Expenses = () => {
  const shown = useQuery(overview, {});
  const remove = useMutation(removeExpense);
  const form = useForm(addExpense, {
    defaultValues: () => ({
      id: newId("expenses"),
      description: "",
      amount: 0,
    }),
    resetOnSuccess: true,
    optimisticUpdate: (localStore, { id, ...fields }) => {
      showEntries(localStore, (entries) => [
        { _id: id, ...fields },
        ...entries,
      ]);
    },
  });
  return (
    <main>
      <Form form={form}>
        <TextField form={form} label="Description" name="description" />
        <NumberField form={form} label="Amount" name="amount" />
        <FormError form={form} />
        <SubmitButton form={form}>Add</SubmitButton>
      </Form>
      <p aria-label="Total">{shown?.total}</p>
      <ul>
        {shown?.entries.map(({ _id, description }) => (
          <li key={_id}>
            <span>{description}</span>
            <Button
              aria-label={`Delete ${description}`}
              onClick={() => {
                void remove(
                  { id: _id },
                  {
                    optimisticUpdate: (localStore) => {
                      showEntries(localStore, (entries) =>
                        entries.filter((each) => each._id !== _id)
                      );
                    },
                  }
                );
              }}
            >
              Delete
            </Button>
          </li>
        ))}
      </ul>
    </main>
  );
};

/**
 * A host whose saves answer only when the test lets each go, in the order
 * they came (`release`), and the client it serves.
 */
const heldSaves = () => {
  const waiting: ((answer: Answer) => void)[] = [];
  const host = testHost(async (sent) => {
    if (sent.contractId === "expenses.overview") {
      return { value: held };
    }
    const { promise, resolve } = Promise.withResolvers<Answer>();
    waiting.push(resolve);
    return await promise;
  });
  return {
    ...host,
    /** Lets the first save still held answer as `answer` says. */
    release: async (answer?: Answer) => {
      waiting.shift()?.(answer ?? { value: "e2" });
      await settle();
    },
  };
};

/** The field labelled `label`. */
const field = (label: string) =>
  valueOf(find(`#${find("label", label).getAttribute("for") ?? ""}`));

/** Types an entry into the form and submits it. */
const add = async (description: string, amount: string): Promise<void> => {
  await typeInto(field("Description"), description);
  await typeInto(field("Amount"), amount);
  await click(find("button", "Add"));
};

/** What the page shows: its entries, its total, and its form. */
const screen = () => {
  const button = find("button", "Add");
  return {
    entries: [...document.querySelectorAll("li span")].map(
      (item) => item.textContent
    ),
    total: find('[aria-label="Total"]').textContent,
    typed: [field("Description").value, field("Amount").value],
    locked: field("Description").disabled || button.hasAttribute("disabled"),
    saving:
      button.getAttribute("aria-busy") === "true" ||
      document.querySelector('[data-slot="spinner"]') !== null,
    error: document.querySelector('[data-slot="alert"]')?.textContent ?? "",
  };
};

describe("a form with an optimistic update", () => {
  it("makes a new entry a whole row at once: deleting it goes after it is added, under the same ID", async () => {
    const { client, calls, release } = heldSaves();
    await rendered(client, <Expenses />);
    await add("Taxi", "12");
    await click(find('[aria-label="Delete Taxi"]'));
    const deleted = {
      ...screen(),
      sent: calls.map(({ contractId }) => contractId),
    };
    await release();
    await release({ value: null });
    const [added, removed] = calls;

    expect({
      deleted,
      sent: calls.map(({ contractId }) => contractId),
      sameId: added?.input.id === removed?.input.id,
    }).toStrictEqual({
      deleted: {
        entries: ["Train"],
        total: "100",
        typed: ["", "0"],
        locked: false,
        saving: false,
        error: "",
        // The delete waits for the add to answer.
        sent: ["expenses.add"],
      },
      sent: ["expenses.add", "expenses.remove"],
      sameId: true,
    });
  });

  it("gives each new entry an ID of its own", async () => {
    const { client, calls, release } = heldSaves();
    await rendered(client, <Expenses />);
    await add("Taxi", "12");
    await release();
    await add("Lunch", "8");
    await release();
    const [first, second] = calls.map(({ input }) => input.id);

    expect(first !== second && typeof second === "string").toBeTruthy();
  });

  it("shows the entry and the total it moves at once, clears itself and stays usable while core has it", async () => {
    const { client, calls, release } = heldSaves();
    await rendered(client, <Expenses />);
    await add("Taxi", "12");
    const sent = screen();
    await release();

    expect({
      sent,
      calls: calls.map(({ input }) => input),
    }).toStrictEqual({
      sent: {
        entries: ["Taxi", "Train"],
        total: "112",
        typed: ["", "0"],
        locked: false,
        saving: false,
        error: "",
      },
      calls: [{ id: calls[0]?.input.id, description: "Taxi", amount: 12 }],
    });
  });

  it("takes the change back when the save fails, puts back what was typed and says why", async () => {
    const { client, release } = heldSaves();
    await rendered(client, <Expenses />);
    await add("Taxi", "12");
    await release({
      failed: "expenses.closed",
      message: "This month is closed.",
    });

    expect(screen()).toStrictEqual({
      entries: ["Train"],
      total: "100",
      typed: ["Taxi", "12"],
      locked: false,
      saving: false,
      error: "This month is closed.",
    });
  });

  it("keeps what the person typed since, when an earlier entry fails", async () => {
    const { client, release } = heldSaves();
    await rendered(client, <Expenses />);
    await add("Taxi", "12");
    await typeInto(field("Description"), "Lunch");
    await release({
      failed: "expenses.closed",
      message: "This month is closed.",
    });

    expect(screen()).toMatchObject({
      entries: ["Train"],
      typed: ["Lunch", "0"],
      error: "This month is closed.",
    });
  });

  it("sends a second entry made while the first is saved after it, both shown at once", async () => {
    const { client, calls, release } = heldSaves();
    await rendered(client, <Expenses />);
    await add("Taxi", "12");
    await add("Lunch", "8");
    const both = {
      ...screen(),
      sent: calls.map(({ input }) => input.description),
    };
    await release();
    const afterFirst = calls.map(({ input }) => input.description);
    await release({ value: "e3" });

    expect({ both, afterFirst }).toStrictEqual({
      both: {
        entries: ["Lunch", "Taxi", "Train"],
        total: "120",
        typed: ["", "0"],
        locked: false,
        saving: false,
        error: "",
        // The second waits for the first to answer.
        sent: ["Taxi"],
      },
      afterFirst: ["Taxi", "Lunch"],
    });
  });
});
