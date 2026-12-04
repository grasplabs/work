/**
 * The demo Apps' pages: each App keeps one table of the work its process
 * moves through four stages, and its page (`src/routes/index.tsx`) counts
 * the records in each stage and lists them, a record's stage changed in
 * place and shown at once, before Grasp answers (an optimistic update).
 * The month-end close also keeps its accruals: a form that adds one, and
 * one query answering them with their total, each add and delete shown at
 * once, total and all. Written as an App's builder would, with the public
 * SDK and `@grasp-os/app-kit` only, every add, edit and delete with an
 * optimistic update, as the Pages guide has it. The seed adds each
 * table's records through the App's data import.
 */
import type { DefinitionOperation } from "@grasp-os/runtime/definition";

/** An App's board: its table, its four stages, and the records it starts with. */
export interface Board {
  title: string;
  intro: string;
  /** The table, as `api.<table>` names it: `deals`. */
  table: string;
  /** What one record is, as its first column's heading: `Deal`. */
  noun: string;
  /** Its second text field: who or what a record is for. */
  party: string;
  /** Its stages in order, each by its label. */
  stages: Readonly<Record<string, string>>;
  /** Whether a record has an amount in euros. */
  money: boolean;
  /** Title, party, stage and, with `money`, euros. */
  records: readonly (readonly [string, string, string, number?])[];
  /** The accruals its page keeps beside the board, each a description and euros. */
  accruals?: readonly (readonly [string, number])[];
}

/** The board of each App, by the App's name. */
export const boards: Readonly<Record<string, Board>> = {
  "Opportunity-to-Cash": {
    title: "Advice pipeline",
    intro: "Every advice file from first call to invoice.",
    table: "deals",
    noun: "Deal",
    party: "client",
    stages: { lead: "Lead", proposal: "Proposal", won: "Won", paid: "Paid" },
    money: true,
    records: [
      ["Mortgage advice", "J. Visser", "lead", 2450],
      ["Pension review", "Bakker Holding", "proposal", 3800],
      ["Wealth plan", "M. de Jong", "proposal", 6200],
      ["Mortgage advice", "S. Smit", "won", 2450],
      ["Annual review", "Van Dijk BV", "paid", 1200],
      ["Insurance check", "L. Mulder", "paid", 950],
    ],
  },
  "Issue-to-Resolution": {
    title: "Service desk",
    intro: "Client questions and complaints until they are resolved.",
    table: "tickets",
    noun: "Ticket",
    party: "client",
    stages: {
      open: "Open",
      working: "In progress",
      waiting: "Waiting on client",
      resolved: "Resolved",
    },
    money: false,
    records: [
      ["Statement missing for Q3", "Bakker Holding", "open"],
      ["Wrong IBAN on invoice", "J. Visser", "open"],
      ["Question about advice fee", "S. Smit", "working"],
      ["Documents for mortgage file", "M. de Jong", "waiting"],
      ["Complaint about response time", "Van Dijk BV", "working"],
      ["Change of address", "L. Mulder", "resolved"],
    ],
  },
  "Purchase-to-Pay": {
    title: "Invoices to pay",
    intro: "Supplier invoices from receipt to payment.",
    table: "invoices",
    noun: "Invoice",
    party: "supplier",
    stages: {
      received: "Received",
      approved: "Approved",
      scheduled: "Scheduled",
      paid: "Paid",
    },
    money: true,
    records: [
      ["INV-2026-1184", "Kantoorhuis Utrecht", "received", 1840],
      ["INV-2026-1185", "Datafeed Europe", "received", 4200],
      ["INV-2026-1171", "CleanCo", "approved", 612],
      ["INV-2026-1162", "Legal & Partners", "scheduled", 3150],
      ["INV-2026-1150", "Kantoorhuis Utrecht", "paid", 1840],
      ["INV-2026-1149", "TelecomNL", "paid", 289],
    ],
  },
  "Risk-to-Compliance": {
    title: "Risk register",
    intro: "Risks from first sighting until they are under control.",
    table: "risks",
    noun: "Risk",
    party: "area",
    stages: {
      identified: "Identified",
      assessed: "Assessed",
      mitigating: "Mitigating",
      controlled: "Controlled",
    },
    money: false,
    records: [
      ["Advice given without suitability check", "Advice", "identified"],
      ["Client files kept past retention", "Operations", "assessed"],
      ["Single supplier for market data", "Finance", "mitigating"],
      ["Shared passwords on desk laptops", "IT", "mitigating"],
      ["Late AFM incident reporting", "Compliance", "controlled"],
    ],
  },
  "Record-to-Report": {
    title: "Month-end close",
    intro: "This month's close, task by task.",
    table: "closeTasks",
    noun: "Task",
    party: "assignee",
    stages: {
      todo: "To do",
      doing: "Doing",
      review: "In review",
      done: "Done",
    },
    money: false,
    records: [
      ["Reconcile bank accounts", "Eva", "done"],
      ["Book accruals", "Eva", "review"],
      ["Revenue recognition", "Daan", "doing"],
      ["Intercompany balances", "Daan", "todo"],
      ["Management report", "Eva", "todo"],
    ],
    accruals: [
      ["Audit fee, Q4", 4200],
      ["Office cleaning, November", 612.5],
    ],
  },
  "Hire-to-Retire": {
    title: "Hiring",
    intro: "Candidates for the open roles, from application to hire.",
    table: "candidates",
    noun: "Candidate",
    party: "role",
    stages: {
      applied: "Applied",
      interview: "Interview",
      offer: "Offer",
      hired: "Hired",
    },
    money: false,
    records: [
      ["Femke Jansen", "Mortgage adviser", "applied"],
      ["Ahmed El Amrani", "Mortgage adviser", "interview"],
      ["Lotte Vermeer", "Compliance officer", "interview"],
      ["Tom Hendriks", "Financial controller", "offer"],
      ["Iris de Graaf", "Client service", "hired"],
    ],
  },
};

/** Who reads and writes every table of a board: everyone in the App. */
const membersAccess = { read: "appMembers", write: "appMembers" } as const;

/** The accruals' table: what each is for, and its euros. */
const accrualFields = {
  description: "v.string().trim().min(1).max(200)",
  amount: "v.number().min(0).max(10000000)",
};

/** The fields of `board`'s own table, each as code writes its type. */
const boardFields = (board: Board): Record<string, string> => ({
  title: "v.string().trim().min(1).max(200)",
  [board.party]: "v.string().trim().max(200)",
  stage: `v.enum(${JSON.stringify(Object.keys(board.stages))})`,
  ...(board.money ? { amount: "v.money()" } : {}),
});

/** The definition operations that add `board`'s tables. */
export const boardOperations = (board: Board): DefinitionOperation[] => [
  {
    op: "addTable",
    name: board.table,
    fields: boardFields(board),
    access: membersAccess,
  },
  { op: "addIndex", table: board.table, name: "by_stage", fields: ["stage"] },
  ...(board.accruals === undefined
    ? []
    : [
        {
          op: "addTable",
          name: "accruals",
          fields: accrualFields,
          access: membersAccess,
        } as const,
      ]),
];

/**
 * `board`'s tables as a test's App declares them (core's
 * `app-definitions.ts`): its fields, indexes and access, by name.
 */
export const boardTables = (
  board: Board
): Record<
  string,
  {
    fields: Readonly<Record<string, string>>;
    indexes: Record<string, string[]>;
    access: typeof membersAccess;
  }
> => ({
  [board.table]: {
    fields: boardFields(board),
    indexes: { by_stage: ["stage"] },
    access: membersAccess,
  },
  ...(board.accruals === undefined
    ? {}
    : {
        accruals: { fields: accrualFields, indexes: {}, access: membersAccess },
      }),
});

/** `text` as JSX text: its apostrophes as entities, as the App lint asks. */
const jsxText = (text: string): string => text.replaceAll("'", "&apos;");

/**
 * The accruals' server functions: one query answers them, newest first,
 * with their total, worked out from the same records.
 */
const accrualsServer = `import { v } from "@grasp-os/sdk";
import { doc, mutation, query } from "@server/_generated/server";

export const overview = query({
  args: {},
  returns: v.object({
    entries: v.array(doc("accruals")).max(200),
    total: v.number(),
  }),
  handler: async (ctx) => {
    const entries = await ctx.db.query("accruals").order("desc").take(200);
    return {
      entries,
      total: entries.reduce((sum, entry) => sum + entry.amount, 0),
    };
  },
});

export const add = mutation({
  args: {
    description: v.string().trim().min(1).max(200),
    amount: v.number().min(0).max(10000000),
  },
  returns: v.id("accruals"),
  handler: async (ctx, args) => await ctx.db.insert("accruals", args),
});

export const remove = mutation({
  args: { id: v.id("accruals") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.delete("accruals", args.id);
    return null;
  },
});
`;

/**
 * The accruals' card: a form that adds one, their total and their list,
 * from one query. An add and a delete each show at once, the total worked
 * out again from the entries shown, as the server works it out.
 */
const accrualsCard = `import { useForm, useMutation, useQuery } from "@grasp-os/sdk/react";
import type { OptimisticLocalStore } from "@grasp-os/sdk/react";
import { Button } from "@grasp-os/app-kit/components/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@grasp-os/app-kit/components/card";
import {
  Form,
  FormError,
  NumberField,
  SubmitButton,
  TextField,
} from "@grasp-os/app-kit/form";
import { api } from "@server/_generated/api";
import type { Doc, Id } from "@server/_generated/dataModel";
import { useState } from "react";

const euros = new Intl.NumberFormat("en", {
  style: "currency",
  currency: "EUR",
});

/**
 * Shows the accruals as \`change\` makes them, as many as the query takes,
 * with their total worked out again from them, as the server works it out.
 */
const showEntries = (
  localStore: OptimisticLocalStore,
  change: (entries: Doc<"accruals">[]) => Doc<"accruals">[]
) => {
  const shown = localStore.getQuery(api.accruals.overview);
  if (shown !== undefined) {
    const entries = change(shown.entries).slice(0, 200);
    localStore.setQuery(api.accruals.overview, {}, {
      entries,
      total: entries.reduce((sum, entry) => sum + entry.amount, 0),
    });
  }
};

export const Accruals = () => {
  const shown = useQuery(api.accruals.overview);
  const remove = useMutation(api.accruals.remove);
  const [failure, setFailure] = useState<string>();
  const form = useForm(api.accruals.add, {
    defaultValues: { description: "", amount: 0 },
    resetOnSuccess: true,
    // On top, where the query puts it, newest first, standing in until
    // Grasp's row takes its place.
    optimisticUpdate: (localStore, args) =>
      showEntries(localStore, (entries) => [
        {
          _id: \`new-\${crypto.randomUUID()}\` as Id<"accruals">,
          _ownerId: "",
          _createdAt: Date.now(),
          _updatedAt: Date.now(),
          ...args,
        },
        ...entries,
      ]),
  });
  /** Deletes \`entry\`, and says why if that failed: it is back in the list. */
  const removeEntry = async (entry: Doc<"accruals">) => {
    setFailure(undefined);
    try {
      await remove(
        { id: entry._id },
        {
          optimisticUpdate: (localStore, { id }) =>
            showEntries(localStore, (entries) =>
              entries.filter((each) => each._id !== id)
            ),
        }
      );
    } catch (error) {
      setFailure(error instanceof Error ? error.message : "That didn't delete.");
    }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Accruals</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-4">
          <p className="text-2xl font-semibold tabular-nums">
            {shown === undefined ? "–" : euros.format(shown.total)}
          </p>
          <Form form={form}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <TextField form={form} label="Description" name="description" />
              <NumberField form={form} label="Amount (€)" name="amount" />
            </div>
            <FormError form={form} />
            <SubmitButton className="self-start" form={form}>
              Add accrual
            </SubmitButton>
          </Form>
          {failure === undefined ? null : (
            <p className="text-destructive text-sm" role="alert">
              {failure}
            </p>
          )}
          <ul className="flex flex-col gap-2">
            {shown?.entries.map((entry) => (
              <li className="flex items-center gap-4" key={entry._id}>
                <span className="flex-1">{entry.description}</span>
                <span className="tabular-nums">{euros.format(entry.amount)}</span>
                <Button
                  aria-label={\`Delete \${entry.description}\`}
                // Not a record yet: nothing to delete until Grasp's row arrives.
                disabled={entry._id.startsWith("new-")}
                  onClick={() => removeEntry(entry)}
                  size="sm"
                  variant="outline"
                >
                  Delete
                </Button>
              </li>
            ))}
          </ul>
        </div>
      </CardContent>
    </Card>
  );
};
`;

/** `board`'s server functions and page, by path. */
export const boardFiles = ({
  title,
  intro,
  table,
  noun,
  party,
  stages,
  money,
  accruals,
}: Board): Record<string, string> => {
  const columns = [
    `{ field: "title", label: ${JSON.stringify(noun)} }`,
    JSON.stringify(party),
    ...(money ? ['"amount"'] : []),
    `{
            field: "stage",
            cell: (row) => stages[row.stage],
            edit: async (row, stage) =>
              await setStage(
                { id: row._id, stage },
                {
                  // Shown at once: the record in its new stage and the
                  // counts with it, until Grasp's own results come.
                  optimisticUpdate: (localStore) => {
                    // The record's stage as the page shows it now, read
                    // each time this runs: it runs again over newer results.
                    const pages = localStore.getAllQueries(api.board.list);
                    const from = pages
                      .flatMap(({ value }) => value?.items ?? [])
                      .find((item) => item._id === row._id)?.stage;
                    if (from === undefined || from === stage) {
                      return;
                    }
                    const groups = localStore.getQuery(api.board.byStage);
                    if (groups !== undefined) {
                      const countOf = (key: string) =>
                        groups.find((group) => group.stage === key)?.count ?? 0;
                      localStore.setQuery(api.board.byStage, {}, [
                        ...groups.filter(
                          (group) =>
                            group.stage !== from && group.stage !== stage
                        ),
                        ...(countOf(from) > 1
                          ? [{ stage: from, count: countOf(from) - 1 }]
                          : []),
                        { stage, count: countOf(stage) + 1 },
                      ]);
                    }
                    for (const { args, value } of pages) {
                      if (value !== undefined) {
                        localStore.setQuery(api.board.list, args, {
                          ...value,
                          items: value.items.map((item) =>
                            item._id === row._id ? { ...item, stage } : item
                          ),
                        });
                      }
                    }
                  },
                }
              ),
          }`,
  ];
  return {
    ...(accruals === undefined
      ? {}
      : {
          "server/accruals.ts": accrualsServer,
          "src/components/accruals.tsx": accrualsCard,
        }),
    "server/board.ts": `import {
  paginationOptionsValidator,
  paginationResultValidator,
  v,
} from "@grasp-os/sdk";
import { doc, mutation, query } from "@server/_generated/server";

const stage = v.enum(${JSON.stringify(Object.keys(stages))});

export const list = query({
  args: { pagination: paginationOptionsValidator },
  returns: paginationResultValidator(doc("${table}")),
  handler: async (ctx, args) =>
    await ctx.db
      .query("${table}")
      .withIndex("by_stage")
      .paginate(args.pagination),
});

export const byStage = query({
  args: {},
  returns: v
    .array(v.object({ stage, count: v.number().integer().min(0) }))
    .max(${Object.keys(stages).length}),
  handler: async (ctx) => {
    const groups = await ctx.db
      .query("${table}")
      .withIndex("by_stage")
      .group({ by: ["stage"] });
    return groups.map(({ key, count }) => ({ stage: key.stage, count }));
  },
});

export const setStage = mutation({
  args: { id: v.id("${table}"), stage },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.patch("${table}", args.id, { stage: args.stage });
    return null;
  },
});
`,
    "src/routes/index.tsx": `import { useMutation, useQuery } from "@grasp-os/sdk/react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@grasp-os/app-kit/components/card";
import { DataTable } from "@grasp-os/app-kit/components/data-table";
import { api } from "@server/_generated/api";
import { createFileRoute } from "@tanstack/react-router";
${accruals === undefined ? "" : 'import { Accruals } from "../components/accruals.tsx";\n'}
const stages = ${JSON.stringify(stages)} as const;

const Board = () => {
  const counts = useQuery(api.board.byStage);
  const setStage = useMutation(api.board.setStage);
  return (
    <main className="flex flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">${jsxText(title)}</h1>
        <p className="text-muted-foreground text-sm">${jsxText(intro)}</p>
      </header>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Object.entries(stages).map(([stage, label]) => (
          <Card key={stage} size="sm">
            <CardHeader>
              <CardTitle>{label}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-2xl font-semibold tabular-nums">
                {counts === undefined
                  ? "–"
                  : (counts.find((group) => group.stage === stage)?.count ?? 0)}
              </p>
            </CardContent>
          </Card>
        ))}
      </div>
      <DataTable
        args={() => ({})}
        columns={[
          ${columns.join(",\n          ")},
        ]}
        label="${title}"
        query={api.board.list}
      />${accruals === undefined ? "" : "\n      <Accruals />"}
    </main>
  );
};

export const Route = createFileRoute("/")({ component: Board });
`,
  };
};

/** A CSV cell: quoted, its quotes doubled. */
const cell = (value: string): string => `"${value.replaceAll('"', '""')}"`;

/** `board`'s accruals as the CSV the App's data import reads, and its columns' fields. */
export const accrualsCsv = ({
  accruals,
}: Board): { csv: string; mapping: Record<string, string> } => ({
  csv: `description,amount\n${(accruals ?? [])
    .map(([description, amount]) => `${cell(description)},${amount}`)
    .join("\n")}\n`,
  mapping: { description: "description", amount: "amount" },
});

/** `board`'s records as the CSV the App's data import reads, and its columns' fields. */
export const boardCsv = ({
  party,
  money,
  records,
}: Board): { csv: string; mapping: Record<string, string> } => {
  const fields = ["title", party, "stage", ...(money ? ["amount"] : [])];
  const rows = records.map(([title, who, stage, euros]) =>
    [
      title,
      who,
      stage,
      ...(money
        ? [JSON.stringify({ currency: "EUR", minorUnits: (euros ?? 0) * 100 })]
        : []),
    ]
      .map(cell)
      .join(",")
  );
  return {
    csv: `${[fields.join(","), ...rows].join("\n")}\n`,
    mapping: Object.fromEntries(fields.map((field) => [field, field])),
  };
};
