import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Text } from "@grasp-os/ui/components/text";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { SlackLogo } from "../../connections/brand-logos.ts";
import type { DraftStatus } from "../draft/draft.tsx";
import { EmailDraft, ReplyDraft } from "../draft/email.tsx";
import type { EmailDraftValue, ReplyDraftValue } from "../draft/email.tsx";
import { EventChangeDraft, EventDraft } from "../draft/event.tsx";
import type { EventDraftValue } from "../draft/event.tsx";
import { MessageDraft } from "../draft/message.tsx";
import type { MessageDraftValue } from "../draft/message.tsx";
import { TaskDraft } from "../draft/task.tsx";
import type { TaskDraftValue } from "../draft/task.tsx";
import { Section } from "./basis-parts.tsx";
import { photoOf } from "./photos.ts";

// The Draft family's parity board (#basis-drafts): grasplabs/ui's own
// examples (examples/draft/*.tsx), the same data, drawn by the port in
// apps/web/src/inbox/draft, so each state stands beside its reference
// png in grasplabs/ui's handover/drafts. Each panel is found by its
// `data-parity` name. The people are the inbox's sample day's, with their
// photos; the words are in English, as the references are. Nothing here
// renders right to left: all five of our locales run left to right.

const styles = stylex.create({
  column: {
    display: "grid",
    gap: space["6"],
    width: "100%",
    maxWidth: size.confirmationWidth,
  },
  item: { display: "grid", gap: space["2"] },
  panels: { display: "grid", gap: space["12"] },
});

/** A specimen's action: nothing happens on the board. */
const nothing = () => {
  // A specimen: acting on a draft here does nothing.
};
const zone = "Europe/Amsterdam";
const slack = (
  <BrandIcon decorative logo={SlackLogo} name="Slack" size="xs" tile={false} />
);

const email: EmailDraftValue = {
  to: [
    {
      name: "Thomas Smit",
      email: "thomas@vandijk.nl",
      picture: photoOf("Thomas Smit"),
    },
  ],
  subject: "A quick call tomorrow",
  body: "Hi Thomas,\n\nI've put us in for 14:00 tomorrow. If that doesn't work, 13:30 or 15:00 are free too; let me know what suits you best.",
  signature: "Best,\nSanne",
};

const reply: ReplyDraftValue = {
  to: [
    {
      name: "Lisa Martens",
      email: "lisa@noordkade.nl",
      picture: photoOf("Lisa Martens"),
    },
  ],
  subject: "Re: Survey results before Friday?",
  body: "Hi Lisa,\n\nYes, Friday works. I'll add the survey results to the quarterly summary on Thursday so you have a day to look them over.",
  signature: "Best,\nSanne",
  original: {
    from: {
      name: "Lisa Martens",
      email: "lisa@noordkade.nl",
      picture: photoOf("Lisa Martens"),
    },
    at: "2026-11-17T09:12:00+01:00",
    text: "Hi Sanne,\n\nCan we add the survey results to the quarterly summary before Friday? The board meets on Monday.\n\nThanks,\nLisa",
  },
};

const event: EventDraftValue = {
  title: "Van Dijk renewal",
  start: "2026-11-19T14:00:00+01:00",
  end: "2026-11-19T14:30:00+01:00",
  people: [
    {
      name: "Sanne de Wit",
      email: "sanne@noordkade.nl",
      picture: photoOf("Sanne de Wit"),
      you: true,
      busy: [
        {
          start: "2026-11-19T13:00:00+01:00",
          end: "2026-11-19T13:45:00+01:00",
        },
      ],
    },
    {
      name: "Thomas Smit",
      email: "thomas@vandijk.nl",
      picture: photoOf("Thomas Smit"),
      busy: [
        {
          start: "2026-11-19T14:15:00+01:00",
          end: "2026-11-19T15:00:00+01:00",
        },
      ],
    },
  ],
  call: { label: "Video call" },
};

const was: EventDraftValue = {
  title: "Kestrel contract review",
  start: "2026-11-20T14:00:00+01:00",
  end: "2026-11-20T14:30:00+01:00",
  people: [
    {
      name: "Sanne de Wit",
      email: "sanne@noordkade.nl",
      picture: photoOf("Sanne de Wit"),
      you: true,
    },
    {
      name: "Thomas Smit",
      email: "thomas@vandijk.nl",
      picture: photoOf("Thomas Smit"),
    },
  ],
  call: { label: "Zoom" },
  place: "Herengracht 182, Amsterdam",
};

const moved: EventDraftValue = {
  ...was,
  start: "2026-11-20T15:30:00+01:00",
  end: "2026-11-20T16:00:00+01:00",
  people: [
    {
      name: "Sanne de Wit",
      email: "sanne@noordkade.nl",
      picture: photoOf("Sanne de Wit"),
      you: true,
    },
    {
      name: "Lisa Martens",
      email: "lisa@noordkade.nl",
      picture: photoOf("Lisa Martens"),
      busy: [
        {
          start: "2026-11-20T13:00:00+01:00",
          end: "2026-11-20T14:00:00+01:00",
        },
      ],
    },
  ],
  place: "Keizersgracht 50, Amsterdam\nGround floor",
};

const planned: EventDraftValue = {
  title: "Quarter close",
  start: "2026-11-24T10:00:00+01:00",
  end: "2026-11-24T11:00:00+01:00",
  people: [
    {
      name: "Sanne de Wit",
      email: "sanne@noordkade.nl",
      picture: photoOf("Sanne de Wit"),
      you: true,
    },
  ],
  description: "Go through the late invoices before the board meets.",
};

const renamed: EventDraftValue = {
  ...planned,
  title: "Quarter close with the auditors",
  start: "2026-11-25T10:00:00+01:00",
  end: "2026-11-25T11:00:00+01:00",
  description: undefined,
};

const task: TaskDraftValue = {
  title: "Chase Kestrel about the payment terms",
  due: "2026-11-20T10:00:00+01:00",
  people: [
    {
      name: "Sanne de Wit",
      email: "sanne@noordkade.nl",
      picture: photoOf("Sanne de Wit"),
      you: true,
    },
  ],
  note: "Ask whether 30 days can stay for the current contract.",
};

const message: MessageDraftValue = {
  to: { name: "#finance", mark: slack },
  text: "Heads up: Kestrel Cleaning moves payment to 14 days from 1 December. I've asked them whether our current contract can keep 30 days and will share their answer here.",
};

const lockedEmail: EmailDraftValue = {
  to: [
    {
      name: "Thomas Smit",
      email: "thomas@vandijk.nl",
      picture: photoOf("Thomas Smit"),
    },
    {
      name: "Marieke Wilhelmina de Boer-van den Heuvel",
      email: "marieke.deboer-vandenheuvel@noordkade.nl",
      picture: photoOf("Marieke de Boer"),
    },
  ],
  bcc: [{ name: "Finance", email: "finance@noordkade.nl" }],
  subject:
    "The Kestrel Cleaning contract: payment terms from 1 December, and what we asked them to keep",
  body: "Hi Thomas, hi Marieke,\n\nKestrel moves payment to 14 days from 1 December.\nI've asked whether our current contract can keep 30 days.\n\nI'll share their answer as soon as it comes.",
  signature: "Best,\nSanne",
};

const lockedEvent: EventDraftValue = {
  title: "Kestrel contract review",
  start: "2026-11-20T14:00:00+01:00",
  end: "2026-11-20T14:30:00+01:00",
  people: [
    {
      name: "Sanne de Wit",
      email: "sanne@noordkade.nl",
      picture: photoOf("Sanne de Wit"),
      you: true,
    },
    {
      name: "Thomas Smit",
      email: "thomas@vandijk.nl",
      picture: photoOf("Thomas Smit"),
    },
  ],
  place: "Herengracht 182, Amsterdam\nThird floor, the room by the stairs",
};

const lockedMessage: MessageDraftValue = {
  to: { name: "#finance-and-operations-amsterdam-office", mark: slack },
  text: "Heads up: Kestrel Cleaning moves payment to 14 days from 1 December.\nI've asked them whether our contract can keep 30 days.",
};

/** A draft that keeps what is changed in it, as each example does. */
const useDraft = <T,>(first: T) => {
  const [value, setValue] = useState(first);
  return [value, setValue] as const;
};

/** One of their examples: its name over what it draws. */
const Panel = ({ name, children }: { name: string; children: ReactNode }) => (
  <div data-parity={name}>
    <div {...stylex.props(styles.column)}>{children}</div>
  </div>
);

/** A state's name over its draft, as their states pages have it. */
const State = ({ name, children }: { name: string; children: ReactNode }) => (
  <div {...stylex.props(styles.item)}>
    <Text color="muted" size="xs">
      {name}
    </Text>
    {children}
  </div>
);

/** The email arriving while the agent writes it: the frame whole, the words growing, then ready. */
const Arriving = () => {
  const words = email.body.split(" ");
  const [count, setCount] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => {
      setCount((now) => (now >= words.length + 14 ? 0 : now + 1));
    }, 120);
    return () => {
      window.clearInterval(timer);
    };
  }, [words.length]);
  const writing = count < words.length;
  return (
    <EmailDraft
      draft={{ ...email, body: words.slice(0, count).join(" ") }}
      onDismiss={nothing}
      onDraftChange={nothing}
      onSend={nothing}
      status={writing ? "drafting" : "ready"}
    />
  );
};

/** The Draft family's parity board. */
export const DraftsSection = () => {
  const { t } = useLingui();
  const [mail, setMail] = useDraft(email);
  const [answer, setAnswer] = useDraft(reply);
  const [meet, setMeet] = useDraft(event);
  const [todo, setTodo] = useDraft(task);
  const [note, setNote] = useDraft(message);
  const emailStates: {
    status: DraftStatus;
    name: string;
    value?: EmailDraftValue;
  }[] = [
    {
      status: "drafting",
      name: t`Drafting`,
      value: {
        ...email,
        body: "Hi Thomas,\n\nI've put us in for 14:00 tomorrow.",
      },
    },
    { status: "ready", name: t`Ready` },
    { status: "sending", name: t`Sending` },
    { status: "sent", name: t`Sent, with Undo` },
    { status: "failed", name: t`Failed` },
    { status: "dismissed", name: t`Discarded, with Restore` },
  ];
  const eventStates: { status: DraftStatus; name: string }[] = [
    { status: "drafting", name: t`Drafting` },
    { status: "ready", name: t`Ready` },
    { status: "sending", name: t`Creating` },
    { status: "sent", name: t`Created, with Undo` },
    { status: "failed", name: t`Failed` },
    { status: "dismissed", name: t`Discarded, with Restore` },
  ];
  return (
    <Section
      about={t`grasplabs/ui's own Draft examples, with their data, drawn by our port: each panel stands beside its reference in their handover. Compare state by state.`}
      id="basis-drafts"
      stack
      title={t`6. Drafts, every state`}
    >
      <div {...stylex.props(styles.panels)}>
        <Panel name="email">
          <EmailDraft
            draft={mail}
            onDismiss={nothing}
            onDraftChange={setMail}
            onSend={nothing}
          />
        </Panel>
        <Panel name="reply">
          <ReplyDraft
            draft={answer}
            onDismiss={nothing}
            onDraftChange={setAnswer}
            onSend={nothing}
            timeZone={zone}
          />
        </Panel>
        <Panel name="event">
          <EventDraft
            draft={meet}
            onCreate={nothing}
            onDismiss={nothing}
            onDraftChange={setMeet}
            onOpen={nothing}
            timeZone={zone}
          />
        </Panel>
        <Panel name="change">
          <EventChangeDraft
            draft={moved}
            onDismiss={nothing}
            onSave={nothing}
            timeZone={zone}
            was={was}
          />
          <EventChangeDraft
            draft={renamed}
            onDismiss={nothing}
            onSave={nothing}
            timeZone={zone}
            was={planned}
          />
        </Panel>
        <Panel name="task">
          <TaskDraft
            draft={todo}
            onAdd={nothing}
            onDismiss={nothing}
            onDraftChange={setTodo}
            timeZone={zone}
          />
        </Panel>
        <Panel name="message">
          <MessageDraft
            draft={note}
            onDismiss={nothing}
            onDraftChange={setNote}
            onSend={nothing}
            timeZone={zone}
          />
        </Panel>
        <Panel name="locked">
          <EmailDraft
            draft={lockedEmail}
            onDismiss={nothing}
            onDraftChange={nothing}
            onSend={nothing}
            readOnly
          />
          <EventDraft
            draft={lockedEvent}
            onCreate={nothing}
            onDismiss={nothing}
            timeZone={zone}
          />
          <TaskDraft
            draft={{
              title: "Chase Kestrel about the payment terms",
              people: [],
            }}
            onAdd={nothing}
            onDismiss={nothing}
            timeZone={zone}
          />
          <MessageDraft
            draft={lockedMessage}
            onDismiss={nothing}
            onSend={nothing}
          />
        </Panel>
        <Panel name="held">
          <EmailDraft
            draft={email}
            mainHeld={t`Read the whole email first`}
            onDismiss={nothing}
            onSend={nothing}
            readOnly
          />
        </Panel>
        <Panel name="states">
          {emailStates.map(({ status, name, value }) => (
            <State key={status} name={name}>
              <EmailDraft
                doneAt="2026-11-18T14:02:00+01:00"
                draft={value ?? email}
                onDismiss={nothing}
                onDraftChange={nothing}
                onRestore={nothing}
                onSend={nothing}
                onUndo={nothing}
                status={status}
                timeZone={zone}
              />
            </State>
          ))}
        </Panel>
        <Panel name="event-states">
          {eventStates.map(({ status, name }) => (
            <State key={status} name={name}>
              <EventDraft
                doneAt="2026-11-18T14:02:00+01:00"
                draft={event}
                onCreate={nothing}
                onDismiss={nothing}
                onDraftChange={nothing}
                onOpen={nothing}
                onRestore={nothing}
                onUndo={nothing}
                status={status}
                timeZone={zone}
              />
            </State>
          ))}
        </Panel>
        <Panel name="arriving">
          <Arriving />
        </Panel>
      </div>
    </Section>
  );
};
