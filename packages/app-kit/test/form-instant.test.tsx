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
import { useForm, useMutation, useQuery } from "@grasp-os/runtime/react";
import { act } from "react";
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
// it, a new entry stands in under an `_id` starting with `new-` until
// core's row arrives, its own Delete disabled until then.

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
const train: Entry = { _id: "e1", description: "Train", amount: 100 };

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
    defaultValues: { description: "", amount: 0 },
    resetOnSuccess: true,
    optimisticUpdate: (localStore, args) => {
      showEntries(localStore, (entries) => [
        { _id: `new-${crypto.randomUUID()}`, ...args },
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
              disabled={_id.startsWith("new-")}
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
  // What core holds: an add that answers adds its entry under core's ID.
  const entries = [train];
  const host = testHost(async (sent) => {
    if (sent.contractId === "expenses.overview") {
      const total = entries.reduce((sum, { amount }) => sum + amount, 0);
      return { value: { entries: [...entries], total } };
    }
    const { promise, resolve } = Promise.withResolvers<Answer>();
    waiting.push(resolve);
    const answer = await promise;
    if (
      sent.contractId === "expenses.add" &&
      answer !== "pending" &&
      "value" in answer
    ) {
      entries.unshift({
        _id: `e${entries.length + 1}`,
        description: String(sent.input.description),
        amount: Number(sent.input.amount),
      });
    }
    return answer;
  });
  return {
    ...host,
    /** Lets the first save still held answer as `answer` says. */
    release: async (answer?: Answer) => {
      waiting.shift()?.(answer ?? { value: "e2" });
      await settle();
    },
    /** Core's newer result, pushed as it would be after a commit. */
    pushed: async () => {
      await act(async () => {
        await host.pushAgain();
      });
      await settle();
    },
  };
};

/** Whether the Delete of the entry `description` takes a click. */
const deletable = (description: string): boolean =>
  !find(`[aria-label="Delete ${description}"]`).hasAttribute("disabled");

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
  it("keeps a new entry's own Delete off until core's row arrives, then deletes it", async () => {
    const { client, calls, release, pushed } = heldSaves();
    await rendered(client, <Expenses />);
    await add("Taxi", "12");
    const whileHeld = deletable("Taxi");
    await release();
    await pushed();
    const arrived = deletable("Taxi");
    await click(find('[aria-label="Delete Taxi"]'));
    const removed = calls.at(-1);

    expect({ whileHeld, arrived, removed }).toStrictEqual({
      whileHeld: false,
      arrived: true,
      removed: {
        contractId: "expenses.remove",
        input: { id: "e2" },
        pagination: undefined,
      },
    });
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
      calls: [{ description: "Taxi", amount: 12 }],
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
