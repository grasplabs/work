// @vitest-environment happy-dom

import {
  CheckboxField,
  DateField,
  DateTimeField,
  FileField,
  Form,
  FormError,
  MultiSelectField,
  NumberField,
  RelationField,
  SelectField,
  SubmitButton,
  SwitchField,
  TextareaField,
  TextField,
} from "@grasp-os/app-kit/form";
import { v } from "@grasp-os/runtime/app";
import type { FilesReference, Id, InferInput } from "@grasp-os/runtime/app";
import { useForm } from "@grasp-os/runtime/react";
import { act } from "react";
import { describe, expect, it } from "vite-plus/test";

import {
  click,
  find,
  leave,
  reference,
  rendered,
  settle,
  testHost,
  typeInto,
  uploadedFileId,
  valueOf,
} from "./test-host.tsx";

// The form fields an App page binds to a form `useForm` made, one for
// every kind of value its schema can declare, against a real session
// client: each says what the schema refuses (a value it needs, a bound,
// a whole number), only once the person left it or tried to submit, and
// hands the form the value the schema takes (an enum's value, a number, a
// day as the moment it starts, a record's ID, a file's reference, text).

const task = v.object({
  title: v.string().trim().min(1),
  status: v.enum(["open", "closed"]),
  labels: v.array(v.enum(["red", "green", "blue"])).min(1),
  estimate: v.number().integer().min(1).max(10),
  due: v.timestamp(),
  remind: v.timestamp().optional(),
  urgent: v.boolean(),
  notify: v.boolean(),
  owner: v.id("people"),
  notes: v.string().min(1),
  brief: v.file(),
});

type Task = InferInput<typeof task>;

const searchPeople = reference(
  "query",
  "people.search",
  v.object({ search: v.string() }),
  v.array(v.object({ _id: v.id("people"), name: v.string() }))
);

const getPerson = reference(
  "query",
  "people.get",
  v.object({ id: v.id("people") }),
  v.object({ _id: v.id("people"), name: v.string() }).nullable()
);

const briefs: FilesReference<"briefs", readonly ["upload"]> = {
  kind: "files",
  alias: "briefs",
  operations: ["upload"],
};

const grace = "01890000-0000-7000-8000-000000000002";
const directory = [
  { _id: "01890000-0000-7000-8000-000000000001", name: "Ada" },
  { _id: grace, name: "Grace" },
];

/** A new task, nothing filled in yet: what the schema still refuses. */
const blank: Partial<Task> = {
  title: "",
  labels: [],
  urgent: false,
  notify: false,
  notes: "",
};

const TaskForm = ({ saved }: { saved: unknown[] }) => {
  const form = useForm(task, {
    // SAFETY: a form starts with what the person hasn't filled in yet,
    // which the schema refuses until they do; that is what is tested.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    defaultValues: blank as Task,
    onSubmit: (values) => {
      saved.push(values);
    },
  });
  return (
    <Form form={form}>
      <TextField form={form} label="Title" name="title" />
      <SelectField
        form={form}
        label="Status"
        name="status"
        options={{ open: "Open", closed: "Closed" }}
      />
      <MultiSelectField
        form={form}
        label="Labels"
        name="labels"
        options={{ red: "Red", green: "Green", blue: "Blue" }}
      />
      <NumberField form={form} label="Estimate" name="estimate" />
      <DateField form={form} label="Due" name="due" />
      <DateTimeField form={form} label="Remind me" name="remind" />
      <CheckboxField form={form} label="Urgent" name="urgent" />
      <SwitchField form={form} label="Notify the team" name="notify" />
      <RelationField
        args={(search) => ({ search })}
        form={form}
        label="Owner"
        name="owner"
        optionLabel={(person) => person.name}
        query={searchPeople}
      />
      <TextareaField form={form} label="Notes" name="notes" />
      <FileField form={form} label="Brief" name="brief" resource={briefs} />
      <SubmitButton form={form}>Save task</SubmitButton>
    </Form>
  );
};

/** What the field labelled `label` says is wrong with it; "" for nothing. */
const errorOf = (label: string): string => {
  const heading = [...document.querySelectorAll("label, legend")].find(
    (element) => element.textContent?.trim() === label
  );
  const field = heading?.closest(
    '[data-slot="field"], [data-slot="field-set"]'
  );
  if (field === null || field === undefined) {
    throw new Error(`No field labelled ${label}.`);
  }
  return field.querySelector('[data-slot="field-error"]')?.textContent ?? "";
};

/** The control labelled `label`. */
const control = (label: string): HTMLElement => {
  const element = [...document.querySelectorAll("label")].find(
    (each) => each.textContent?.trim() === label
  );
  const id = element?.getAttribute("for");
  const found =
    id === null || id === undefined
      ? null
      : document.querySelector<HTMLElement>(`#${CSS.escape(id)}`);
  if (found === null) {
    throw new Error(`No control labelled ${label}.`);
  }
  return found;
};

/** A host whose people search answers the directory by name, and its lookup by ID. */
const hostOf = (options?: { readonly holdUploads?: boolean }) =>
  testHost(
    ({ contractId, input }) =>
      contractId === "people.get"
        ? { value: directory.find(({ _id }) => _id === input.id) ?? null }
        : {
            value: directory.filter(({ name }) =>
              name.toLowerCase().includes(String(input.search).toLowerCase())
            ),
          },
    options
  );

/** A review: an enum, a moment that may be cleared, and a person it starts with. */
const review = v.object({
  rank: v.enum(["urgent", "high", "low"]),
  reviewed: v.timestamp().nullable(),
  reviewer: v.id("people"),
});

/** When the review was done: a day, as a date field keeps it. */
const reviewedOn = Date.UTC(2026, 10, 3);

const ReviewForm = ({
  saved,
  lookup = true,
}: {
  saved: unknown[];
  lookup?: boolean;
}) => {
  const form = useForm(review, {
    defaultValues: {
      rank: "high",
      reviewed: reviewedOn,
      // SAFETY: the form of the store's IDs: Grace's.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      reviewer: grace as Id<"people">,
    },
    onSubmit: (values) => {
      saved.push(values);
    },
  });
  return (
    <Form form={form}>
      <SelectField form={form} label="Rank" name="rank" />
      <DateField form={form} label="Reviewed" name="reviewed" />
      <RelationField
        args={(search) => ({ search })}
        form={form}
        label="Reviewer"
        lookup={
          lookup ? { query: getPerson, args: (id) => ({ id }) } : undefined
        }
        name="reviewer"
        optionLabel={(person) => person.name}
        query={searchPeople}
      />
      <SubmitButton form={form}>Save review</SubmitButton>
    </Form>
  );
};

const contact = v.object({
  name: v.string().trim().min(1),
  company: v.string().trim(),
  email: v.string().trim().email().optional(),
  notes: v.string().optional(),
});

const ContactForm = ({ saved }: { saved: unknown[] }) => {
  const form = useForm(contact, {
    defaultValues: { name: "Ada", company: "" },
    onSubmit: (values) => {
      saved.push(values);
    },
  });
  return (
    <Form form={form}>
      <TextField form={form} label="Name" name="name" />
      <TextField form={form} label="Company" name="company" />
      <TextField form={form} label="Email" name="email" type="email" />
      <TextareaField form={form} label="Notes" name="notes" />
      <SubmitButton form={form}>Save contact</SubmitButton>
    </Form>
  );
};

const updateTask = reference(
  "mutation",
  "tasks.update",
  v.object({
    title: v.string().min(1).optional(),
    notes: v.string().optional(),
    contact: v.string().email().nullable(),
    link: v.string().url().nullable().optional(),
    due: v.timestamp().nullable().optional(),
    estimate: v.number().optional(),
  }),
  v.null()
);

/** A task being edited, every field of it filled in. */
const EditTaskForm = () => {
  const form = useForm(updateTask, {
    defaultValues: {
      title: "Launch",
      notes: "Call Ada",
      contact: "ada@example.com",
      link: "https://example.com",
      due: reviewedOn,
      estimate: 3,
    },
    onSuccess: () => {
      throw new Error("The list is gone.");
    },
  });
  return (
    <Form form={form}>
      <TextField form={form} label="Title" name="title" />
      <TextareaField form={form} label="Notes" name="notes" />
      <TextField form={form} label="Contact" name="contact" />
      <form.Field name="link">
        {(field) => (
          <button
            onClick={() => {
              // oxlint-disable-next-line unicorn/no-useless-undefined -- how a page's own control empties an optional field
              field.handleChange(undefined);
            }}
            type="button"
          >
            Remove link
          </button>
        )}
      </form.Field>
      <DateField form={form} label="Due" name="due" />
      <NumberField form={form} label="Estimate" name="estimate" />
      <FormError form={form} />
      <SubmitButton form={form}>Save task</SubmitButton>
    </Form>
  );
};

describe("the form fields", () => {
  it("save what the person emptied of a record as empty, and never leave it out", async () => {
    const { client, calls } = testHost(() => ({ value: null }));
    await rendered(client, <EditTaskForm />);
    for (const label of ["Notes", "Contact", "Due"]) {
      // oxlint-disable-next-line no-await-in-loop -- one field after another
      await typeInto(control(label), "");
    }
    await click(find("button", "Remove link"));
    await click(find("button", "Save task"));
    await settle();
    expect(calls.map(({ input }) => input)).toStrictEqual([
      { notes: "", contact: null, link: null, due: null },
    ]);
  });

  it("ask for a value where an emptied field can't be saved as empty", async () => {
    const { client, calls } = testHost(() => ({ value: null }));
    await rendered(client, <EditTaskForm />);
    await typeInto(control("Title"), "");
    await typeInto(control("Estimate"), "");
    await click(find("button", "Save task"));
    await settle();
    expect({
      title: errorOf("Title"),
      estimate: errorOf("Estimate"),
      calls,
    }).toStrictEqual({
      title: "A value is required.",
      estimate: "A value is required.",
      calls: [],
    });
  });

  it("say what the schema refuses once the person tries to submit, and not before", async () => {
    const saved: unknown[] = [];
    const { client } = hostOf();
    await rendered(client, <TaskForm saved={saved} />);
    expect(document.querySelectorAll('[data-slot="field-error"]')).toHaveLength(
      0
    );
    await click(find("button", "Save task"));
    expect({
      title: errorOf("Title"),
      status: errorOf("Status"),
      labels: errorOf("Labels"),
      estimate: errorOf("Estimate"),
      due: errorOf("Due"),
      remind: errorOf("Remind me"),
      owner: errorOf("Owner"),
      notes: errorOf("Notes"),
      brief: errorOf("Brief"),
    }).toStrictEqual({
      title: "The value is too short.",
      status: "A value is required.",
      labels: "The value is too short.",
      estimate: "A value is required.",
      due: "A value is required.",
      // Optional: nothing to say.
      remind: "",
      owner: "A value is required.",
      notes: "The value is too short.",
      brief: "A value is required.",
    });
    expect(saved).toStrictEqual([]);
    // Each control says so, for assistive technology.
    expect(control("Title").getAttribute("aria-invalid")).toBe("true");
    expect(control("Title").getAttribute("aria-required")).toBe("true");
  });

  it("check a number's bounds and that it is whole, from the schema", async () => {
    const { client } = hostOf();
    await rendered(client, <TaskForm saved={[]} />);
    const estimate = valueOf(control("Estimate"));
    expect({
      min: estimate.getAttribute("min"),
      max: estimate.getAttribute("max"),
      step: estimate.getAttribute("step"),
    }).toStrictEqual({
      min: "1",
      max: "10",
      step: "1",
    });
    await typeInto(estimate, "11");
    // Not while the person is still typing in it: once they leave it.
    expect(errorOf("Estimate")).toBe("");
    await leave(estimate);
    expect(errorOf("Estimate")).toBe("The number is too large.");
    await typeInto(estimate, "2.5");
    await leave(estimate);
    expect(errorOf("Estimate")).toBe("The number must be a whole number.");
    await typeInto(estimate, "3");
    await leave(estimate);
    expect(errorOf("Estimate")).toBe("");
  });

  it("hand the form each value as the schema takes it", async () => {
    const saved: unknown[] = [];
    const { client, reads, uploads } = hostOf();
    await rendered(client, <TaskForm saved={saved} />);

    await typeInto(control("Title"), " Launch ");
    await typeInto(control("Status"), "closed");
    await click(control("Blue"));
    await click(control("Red"));
    await typeInto(control("Estimate"), "3");
    await typeInto(control("Due"), "2026-11-03");
    await typeInto(control("Remind me"), "2026-11-02T09:30");
    await click(control("Urgent"));
    await click(control("Notify the team"));

    // The owner: searched for as typed, once typing settles, and picked.
    const owner = valueOf(control("Owner"));
    await typeInto(owner, "gra");
    await settle(300);
    expect(reads.at(-1)).toMatchObject({
      contractId: "people.search",
      input: { search: "gra" },
    });
    await click(find('[role="option"]', "Grace"));
    expect(owner.value).toBe("Grace");

    // Notes: typed.
    const notes = control("Notes");
    if (!(notes instanceof HTMLTextAreaElement)) {
      throw new TypeError("Notes aren't a text area.");
    }
    await typeInto(notes, "Ship it");

    // The brief: uploaded through the App's files resource.
    const brief = control("Brief");
    await act(async () => {
      Object.defineProperty(brief, "files", {
        value: [new File(["# Brief"], "brief.md", { type: "text/markdown" })],
      });
      brief.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
    });
    await settle();
    expect(uploads).toStrictEqual([{ resource: "briefs", name: "brief.md" }]);
    expect(document.body.textContent).toContain("brief.md");

    await click(find("button", "Save task"));
    await settle();
    expect(saved).toStrictEqual([
      {
        title: "Launch",
        status: "closed",
        // In the schema's order, whatever order they were picked in.
        labels: ["red", "blue"],
        estimate: 3,
        // The day, as the moment it starts in UTC.
        due: Date.UTC(2026, 10, 3),
        // The moment, in the person's own time zone.
        remind: new Date(2026, 10, 2, 9, 30).getTime(),
        urgent: true,
        notify: true,
        owner: grace,
        notes: "Ship it",
        brief: { id: uploadedFileId },
      },
    ]);
  });

  it("clear a choice the person takes back, which the schema then needs again", async () => {
    const { client } = hostOf();
    await rendered(client, <TaskForm saved={[]} />);
    const status = control("Status");
    await typeInto(status, "open");
    await typeInto(status, "");
    await click(find("button", "Save task"));
    expect(errorOf("Status")).toBe("A value is required.");
  });

  it("offer the schema's own choices, in its order, and clear a nullable value to null", async () => {
    const saved: unknown[] = [];
    const { client } = hostOf();
    await rendered(client, <ReviewForm saved={saved} />);
    const choices = [
      ...valueOf(control("Rank")).querySelectorAll("option"),
    ].map((option) => option.textContent);
    await typeInto(control("Reviewed"), "");
    await click(find("button", "Save review"));
    expect(choices).toStrictEqual(["Choose…", "urgent", "high", "low"]);
    expect(saved).toStrictEqual([
      { rank: "high", reviewed: null, reviewer: grace },
    ]);
  });

  it("leave out an optional text the person typed and emptied again, and keep a required one as empty text", async () => {
    const saved: unknown[] = [];
    const { client } = hostOf();
    await rendered(client, <ContactForm saved={saved} />);
    for (const label of ["Company", "Email", "Notes"]) {
      // oxlint-disable-next-line no-await-in-loop -- one field after another
      await typeInto(control(label), "typed@example.com");
      // oxlint-disable-next-line no-await-in-loop -- as above
      await typeInto(control(label), "");
    }
    await click(find("button", "Save contact"));
    await settle();
    expect({ email: errorOf("Email"), saved }).toStrictEqual({
      email: "",
      saved: [{ name: "Ada", company: "" }],
    });
  });

  it("name the record a relation starts with, read by its ID", async () => {
    const { client, reads } = hostOf();
    await rendered(client, <ReviewForm saved={[]} />);
    await settle(300);
    expect(valueOf(control("Reviewer")).value).toBe("Grace");
    const lookups = reads.filter(
      ({ contractId }) => contractId === "people.get"
    );
    expect(new Set(lookups.map(({ input }) => input.id))).toStrictEqual(
      new Set([grace])
    );
  });

  it("show a relation's starting record by its ID without a lookup, while no search lists it", async () => {
    // A search that answers no one: the record the field holds isn't listed.
    const { client } = testHost(() => ({ value: [] }));
    await rendered(client, <ReviewForm lookup={false} saved={[]} />);
    await settle(300);
    expect(valueOf(control("Reviewer")).value).toBe(grace);
  });

  it("don't submit while a file uploads", async () => {
    const saved: unknown[] = [];
    const { client, uploads } = hostOf({ holdUploads: true });
    await rendered(client, <TaskForm saved={saved} />);
    const brief = control("Brief");
    await act(async () => {
      Object.defineProperty(brief, "files", {
        configurable: true,
        value: [new File(["# Brief"], "brief.md", { type: "text/markdown" })],
      });
      brief.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
    });
    await settle();
    const save = find("button", "Save task");
    await click(save);
    expect({
      uploads: uploads.length,
      disabled: save.hasAttribute("disabled"),
      saved,
      // Not even checked: no submit was tried.
      title: errorOf("Title"),
    }).toStrictEqual({ uploads: 1, disabled: true, saved: [], title: "" });
    // A stalled upload can be cancelled: the form submits again.
    await click(find("button", "Cancel upload"));
    expect(save.hasAttribute("disabled")).toBeFalsy();
    // Cancelled by the person: no failure to show for it.
    // (The field's own "required" stays: it holds no file.)
    expect(document.querySelector('p[role="alert"]')).toBeNull();
  });

  it("say what follows a save failed in the page's language", async () => {
    document.documentElement.lang = "nl";
    const { client } = testHost(() => ({ value: null }));
    await rendered(client, <EditTaskForm />);
    await click(find("button", "Save task"));
    await settle();
    expect(find('[role="alert"]').textContent).toBe(
      "Opgeslagen, maar de volgende stap is mislukt: The list is gone."
    );
    document.documentElement.lang = "";
  });
});
