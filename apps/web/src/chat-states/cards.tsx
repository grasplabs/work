import type { PendingAction } from "@grasp-os/shared/connect";
import { editedInput } from "@grasp-os/shared/held-edits";
import { useState } from "react";

import { ApprovalCard } from "../chat/approval-card.tsx";
import type { CardCall } from "../chat/approval-parts.tsx";
import { draftOf } from "../chat/held-drafts.ts";
import { summaryOf } from "../chat/held-summary.ts";
import * as data from "./fixtures.ts";

// The cards for what waits for your OK, live on the board: open them,
// change their words, send them. Nothing leaves the page.

const doNothing = (): void => {
  // Nothing to do here.
};

const cardOf = (
  action: PendingAction,
  provider: string,
  over: Partial<CardCall> = {}
): CardCall => {
  const draft = draftOf(action);
  return {
    id: action.id,
    where: { name: action.connectionName ?? "", provider, logo: null },
    what: action.description?.title ?? "Create issue",
    editable: true,
    ...(draft === undefined ? {} : { draft, makes: draft.kind }),
    summary: summaryOf(
      action.input,
      action.description,
      (key) => draft?.shown.includes(key) ?? false
    ),
    exact: action.input,
    technical: action.action,
    state: { is: "waiting" },
    ...over,
  };
};

export const email = cardOf(data.email, "google");
export const outlook = cardOf(
  { ...data.email, id: "pending-31", connectionName: "Microsoft 365" },
  "microsoft"
);
export const toMany = cardOf(
  {
    ...data.email,
    id: "pending-32",
    input: JSON.stringify({
      mailbox: "sanne@noordkade.test",
      to: ["ben@northwind.test", "accounts.payable.department@northwind.test"],
      cc: ["tom@noordkade.test"],
      subject:
        "Re: Invoices INV-7, INV-9 and INV-12 for the work we did in November",
      body: "Hi Ben,\n\nThe three invoices for November are attached. Could you pay them before Friday?\n\nThanks,\nSanne",
    }),
  },
  "google"
);
export const issue = cardOf(
  {
    ...data.issue,
    input: JSON.stringify({
      title: "Send the invoice to Northwind",
      description:
        "Northwind asked for the November invoice twice. Send it and tell Ben it is on its way.",
      team: "Finance",
      priority: "High",
    }),
  },
  "linear"
);
export const event = cardOf(data.event, "google");
export const task = cardOf(
  {
    ...data.event,
    id: "pending-41",
    connectionName: "Microsoft 365",
    action: "tasks.create",
    input: JSON.stringify({
      title: "Check if Northwind paid",
      due: "2026-12-21",
      notes: "Look at the bank lines first.",
    }),
    description: {
      title: "Add a task",
      fields: [],
      complete: false,
      shows: {
        kind: "task",
        title: ["title"],
        due: ["due"],
        notes: ["notes"],
      },
    },
  },
  "microsoft"
);
export const appWrite: CardCall = {
  id: "held-11",
  where: { name: "Notes", provider: "app-1", logo: null },
  what: "Make a change in this App",
  warning: "privateOrOutside",
  endsAt: new Date(Date.now() + 8 * 3_600_000).toISOString(),
  summary: summaryOf(
    JSON.stringify({ title: "Invoice sent", to: "Northwind" })
  ),
  exact: JSON.stringify({ args: { title: "Invoice sent", to: "Northwind" } }),
  technical: "notes.create",
  state: { is: "waiting" },
};
export const start: CardCall = {
  id: "held-12",
  where: { name: "Invoice chaser", provider: "", logo: null },
  what: "Start Invoice chaser?",
  technical: "",
  summary: summaryOf(JSON.stringify({ month: "November", remind: true })),
  exact: JSON.stringify({ month: "November", remind: true }),
  state: { is: "waiting" },
};
export const visit: CardCall = {
  id: "held-13",
  where: { name: "Web", provider: "web", logo: null },
  what: "Open a web page on northwind.test",
  addresses: ["https://northwind.test/invoices/november?from=sanne"],
  warning: "privateRead",
  summary: { rows: [], more: 0 },
  exact: JSON.stringify({
    url: "https://northwind.test/invoices/november?from=sanne",
  }),
  technical: "web.open",
  state: { is: "waiting" },
};

/** `card` as it stands `is`. */
export const standing = (
  card: CardCall,
  state: CardCall["state"],
  over: Partial<CardCall> = {}
): CardCall => ({ ...card, id: `${card.id}-${state.is}`, state, ...over });

/** `card` once nothing of what it held shows any more. */
export const bare = ({
  id,
  where,
  what,
  makes,
  state,
}: CardCall): CardCall => ({
  id: `${id}-bare`,
  where,
  what,
  ...(makes === undefined ? {} : { makes }),
  technical: "",
  state,
});

export const Cards = ({ calls }: { calls: readonly CardCall[] }) => {
  const [now, setNow] = useState(calls);
  const change = (id: string, over: Partial<CardCall>): void => {
    setNow((was) =>
      was.map((call) => (call.id === id ? { ...call, ...over } : call))
    );
  };
  return (
    <ApprovalCard
      calls={now}
      onDecide={(decisions) => {
        for (const { id, approve, edits } of decisions) {
          const call = now.find((one) => one.id === id);
          const exact =
            edits === undefined || call?.exact === undefined
              ? undefined
              : editedInput(call.exact, edits);
          const { draft } = call ?? {};
          const textAt = (place: readonly string[] | undefined) =>
            edits?.find(({ path }) => path.join(".") === place?.join("."))
              ?.text;
          change(id, {
            state: approve ? { is: "running" } : { is: "declined" },
            ...(exact === undefined ? {} : { exact }),
            ...(draft?.kind === "email"
              ? {
                  draft: {
                    ...draft,
                    subject: textAt(draft.places.subject) ?? draft.subject,
                    body: textAt(draft.places.body) ?? draft.body,
                  },
                }
              : {}),
          });
          if (approve) {
            setTimeout(() => {
              change(id, { state: { is: "done" } });
            }, 1400);
          }
        }
      }}
      onDismiss={doNothing}
      pausedBy={undefined}
    />
  );
};
