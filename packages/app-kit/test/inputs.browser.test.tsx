// Number and date inputs in a real Chromium, whose own reading of what a
// person types they rest on: it reports a number or a date it can't read
// as empty, which must never pass for a cleared value, and it takes a year
// digit by digit, each a date of its own.
import "./kit.css";
import { DataTable } from "@grasp-os/app-kit/components/data-table";
import {
  DateField,
  DateTimeField,
  Form,
  NumberField,
  SubmitButton,
} from "@grasp-os/app-kit/form";
import {
  paginationOptionsValidator,
  paginationResultValidator,
  v,
} from "@grasp-os/runtime/app";
import { useForm, useMutation } from "@grasp-os/runtime/react";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { pageOf, reference, rendered, testHost } from "./test-host.tsx";

const visit = v.object({
  at: v.timestamp().nullable(),
  followUp: v.timestamp().nullable(),
  guests: v.number().nullable(),
  rooms: v.number(),
  beds: v.number().nullable(),
});

const day = new Intl.DateTimeFormat("en", { dateStyle: "long" });

const focusOnMount = (element: HTMLInputElement | null): void => {
  element?.focus();
};

/** A visit's form, which shows what it holds as the person types. */
const VisitForm = ({ saved }: { saved: unknown[] }) => {
  const form = useForm(visit, {
    defaultValues: {
      at: new Date(2026, 10, 3, 9, 30).getTime(),
      followUp: null,
      guests: 100,
      rooms: 1,
      beds: null,
    },
    onSubmit: (values) => {
      saved.push(values);
    },
  });
  return (
    <>
      <Form form={form}>
        <DateTimeField form={form} label="At" name="at" />
        <DateField form={form} label="Follow-up" name="followUp" />
        <NumberField form={form} label="Guests" name="guests" />
        <NumberField
          form={form}
          label="Rooms"
          name="rooms"
          ref={focusOnMount}
        />
        <form.Subscribe selector={({ values }) => values.guests}>
          {(guests) => (
            <p>
              {guests === null ? "Nobody" : `${guests.toFixed(0)} expected`}
            </p>
          )}
        </form.Subscribe>
        <form.Subscribe selector={({ values }) => values.at}>
          {(at) => <p>{at === null ? "Any time" : day.format(at)}</p>}
        </form.Subscribe>
        <NumberField form={form} label="Beds" name="beds" />
        <NumberField form={form} label="Beds" name="beds" />
        <SubmitButton form={form}>Save visit</SubmitButton>
      </Form>
      <SubmitButton form={form}>Save from the footer</SubmitButton>
      <button
        onClick={() => {
          form.reset();
        }}
        type="button"
      >
        Start over
      </button>
    </>
  );
};

const listVisits = reference(
  "query",
  "visits.list",
  v.object({ pagination: paginationOptionsValidator }),
  paginationResultValidator(
    v.object({
      _id: v.id("visits"),
      at: v.timestamp(),
      guests: v.number().nullable(),
    })
  )
);

const setGuests = reference(
  "mutation",
  "visits.setGuests",
  v.object({ id: v.id("visits"), guests: v.number().nullable() }),
  v.null()
);

const setAt = reference(
  "mutation",
  "visits.setAt",
  v.object({ id: v.id("visits"), at: v.timestamp() }),
  v.null()
);

/** The one visit the list answers. */
const visits = [
  {
    _id: "01890000-0000-7000-8000-000000000001",
    at: new Date(2026, 10, 3, 9, 30).getTime(),
    guests: 100,
  },
];

const VisitTable = () => {
  const save = useMutation(setGuests);
  const move = useMutation(setAt);
  return (
    <DataTable
      args={() => ({})}
      columns={[
        {
          field: "guests",
          label: "Guests",
          edit: async (row, guests) => await save({ id: row._id, guests }),
        },
        {
          field: "at",
          label: "At",
          edit: async (row, at) => await move({ id: row._id, at }),
        },
      ]}
      label="Visits"
      query={listVisits}
    />
  );
};

describe("what a person types into a number or date input", () => {
  it("is refused by a form while it isn't a number, and never saved as empty", async () => {
    const saved: unknown[] = [];
    const { client } = testHost(() => ({ value: null }));
    await rendered(client, <VisitForm saved={saved} />);
    const guests = page.getByRole("spinbutton", { name: "Guests" });
    const save = page.getByRole("button", { name: "Save visit" });
    const refused = page.getByText("Enter a number.");

    await userEvent.type(guests, "e");
    await userEvent.click(save);
    await expect.element(refused).toBeVisible();
    // Nor from a button outside the form's own element, in a dialog's footer.
    await userEvent.click(
      page.getByRole("button", { name: "Save from the footer" })
    );
    await expect.element(refused).toBeVisible();
    expect(saved).toStrictEqual([]);
    // Emptied, then something unreadable typed: no value changed to hear of.
    await userEvent.fill(guests, "");
    await userEvent.tab();
    await expect.element(refused).not.toBeInTheDocument();
    await userEvent.type(guests, "e");
    await userEvent.tab();
    await expect.element(refused).toBeVisible();

    // Put right and made unreadable again before leaving it.
    await userEvent.fill(guests, "11");
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    await userEvent.type(guests, "e");
    await userEvent.tab();
    await expect.element(refused).toBeVisible();

    await userEvent.fill(guests, "12");
    // Said no longer once it is corrected, before the person leaves it.
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    await userEvent.click(save);
    await expect.poll(() => saved).toMatchObject([{ guests: 12 }]);
  });

  it("is refused by a form while a date is half there, and saved as empty once all of it is gone", async () => {
    const saved: unknown[] = [];
    const { client } = testHost(() => ({ value: null }));
    await rendered(client, <VisitForm saved={saved} />);
    const followUp = page.getByLabelText("Follow-up");
    const save = page.getByRole("button", { name: "Save visit" });
    const refused = page.getByText("Enter a date.");

    await userEvent.click(followUp, { position: { x: 12, y: 16 } });
    // Submitted from the field, which it doesn't leave.
    await userEvent.keyboard("11{Enter}");
    await expect.element(refused).toBeVisible();
    expect(saved).toStrictEqual([]);

    await userEvent.click(followUp, { position: { x: 12, y: 16 } });
    await userEvent.keyboard("{Backspace}");
    await userEvent.click(page.getByRole("spinbutton", { name: "Guests" }));
    await expect.element(refused).not.toBeInTheDocument();
    await userEvent.click(save);
    await expect.poll(() => saved).toMatchObject([{ followUp: null }]);
  });

  it("keeps a moment while its year is typed over", async () => {
    const saved: unknown[] = [];
    const { client } = testHost(() => ({ value: null }));
    await rendered(client, <VisitForm saved={saved} />);

    await userEvent.click(page.getByLabelText("At"), {
      position: { x: 12, y: 16 },
    });
    // From the month, past the day, to the year; then straight on to the time.
    await userEvent.keyboard("{ArrowRight}{ArrowRight}20311015a");
    await userEvent.click(page.getByRole("button", { name: "Save visit" }));

    await expect
      .poll(() => saved)
      .toMatchObject([{ at: new Date(2031, 10, 3, 10, 15).getTime() }]);
  });

  it("has its field say what was wrong no longer than it is", async () => {
    const { client } = testHost(() => ({ value: null }));
    await rendered(client, <VisitForm saved={[]} />);
    const rooms = page.getByRole("spinbutton", { name: "Rooms" });
    // By the ref the page gave it, once: it can be left.
    await expect.element(rooms).toHaveFocus();

    await userEvent.fill(rooms, "");
    await userEvent.tab();
    await expect.element(page.getByRole("alert")).toBeVisible();
    await expect.element(rooms).not.toHaveFocus();
    await userEvent.fill(rooms, "2");
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  });

  it("never reaches the page's own code as a date that isn't one", async () => {
    const { client } = testHost(() => ({ value: null }));
    await rendered(client, <VisitForm saved={[]} />);
    await expect.element(page.getByText("November 3, 2026")).toBeVisible();

    await userEvent.click(page.getByLabelText("At"), {
      position: { x: 12, y: 16 },
    });
    await userEvent.keyboard("{Backspace}");

    await expect.element(page.getByText("Any time")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Save visit" }));
    await expect.element(page.getByText("Enter a date.")).toBeVisible();
  });

  it("is gone from an input once the form is reset", async () => {
    const saved: unknown[] = [];
    const { client } = testHost(() => ({ value: null }));
    await rendered(client, <VisitForm saved={saved} />);
    const refused = page.getByText("Enter a date.");

    await userEvent.click(page.getByLabelText("Follow-up"), {
      position: { x: 12, y: 16 },
    });
    await userEvent.keyboard("11{Enter}");
    await expect.element(refused).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Start over" }));
    await expect.element(refused).not.toBeInTheDocument();

    await userEvent.click(page.getByRole("button", { name: "Save visit" }));
    await expect.poll(() => saved).toMatchObject([{ followUp: null }]);
  });

  it("is refused by a cell while it isn't a number, and its problem goes once the old value is back", async () => {
    const { client, calls } = testHost(({ pagination }) =>
      pageOf(visits, pagination)
    );
    await rendered(client, <VisitTable />);

    await userEvent.click(page.getByRole("button", { name: /^Edit Guests/u }));
    const cell = page.getByRole("spinbutton", { name: /^Edit Guests/u });
    await userEvent.type(cell, "e{Enter}");
    const problem = page.getByRole("alert");
    await expect.element(problem).toHaveTextContent("Enter a number.");

    await userEvent.fill(cell, "100");
    await userEvent.type(cell, "{Enter}");
    await expect.element(problem).not.toBeInTheDocument();
    expect(calls).toStrictEqual([]);
  });

  it("stays in an empty cell that can't read it", async () => {
    const { client, calls } = testHost(({ pagination }) =>
      pageOf(
        visits.map((one) => ({ ...one, guests: null })),
        pagination
      )
    );
    await rendered(client, <VisitTable />);

    await userEvent.click(page.getByRole("button", { name: /^Edit Guests/u }));
    await userEvent.keyboard("100e{Enter}");

    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Enter a number.");
    expect(calls).toStrictEqual([]);
  });

  it("is refused where a field is on the page twice", async () => {
    const saved: unknown[] = [];
    const { client } = testHost(() => ({ value: null }));
    await rendered(client, <VisitForm saved={saved} />);

    // The first of the two; the other still reads.
    await userEvent.fill(
      page.getByRole("spinbutton", { name: "Beds" }).first(),
      ""
    );
    await userEvent.type(
      page.getByRole("spinbutton", { name: "Beds" }).first(),
      "e"
    );
    await userEvent.click(page.getByRole("button", { name: "Save visit" }));

    await expect
      .element(page.getByText("Enter a number.").first())
      .toBeVisible();
    expect(saved).toStrictEqual([]);
  });

  it("saves a cell's moment as it is typed straight through", async () => {
    const { client, calls } = testHost(({ contractId, pagination }) =>
      contractId === "visits.list"
        ? pageOf(visits, pagination)
        : { value: null }
    );
    await rendered(client, <VisitTable />);

    await userEvent.click(page.getByRole("button", { name: /^Edit At/u }));
    await userEvent.keyboard("120320311015a{Enter}");

    await expect
      .poll(() => calls.map(({ input }) => input))
      .toMatchObject([{ at: new Date(2031, 11, 3, 10, 15).getTime() }]);
  });
});
