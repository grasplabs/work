import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import { Text } from "@grasp-os/ui/components/text";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { formatDraftEventTime, formatDue, formatList } from "../format.ts";
import { useMinute } from "../use-minute.ts";
import { Facts, RowValue } from "./approval-parts.tsx";
import type { CardCall, Fact } from "./approval-parts.tsx";
import type { HeldDraft } from "./held-drafts.ts";
import { HeldText } from "./held-text.tsx";
import type { Editing } from "./held-text.tsx";

// What a held call's card opens on: the thing it makes or the values it
// sends, each by its name, as the app it goes to lays it out (who an
// email is to, its subject, then its words). Each value is the input's
// own; a text its person may change is changed where it stands
// (held-text.tsx). What the draft has no place for stands among the rest
// by the tool's own labels (`CardCall.summary`).

const styles = stylex.create({
  people: { display: "flex", flexWrap: "wrap", gap: space["1"] },
  // A person as the mail app draws one: their first letter and their
  // address, whole, its lines broken anywhere, in a hairline of its own.
  person: {
    display: "inline-flex",
    alignItems: "center",
    boxSizing: "border-box",
    gap: space["1"],
    maxWidth: "100%",
    minHeight: space["6"],
    // The row keeps the height of its line.
    marginBlock: `calc((${font.textSmLine} - ${space["6"]}) / 2)`,
    paddingInlineStart: space["1"],
    paddingInlineEnd: space["2"],
    borderRadius: space["3"],
    boxShadow: size.borderStrong,
    overflowWrap: "anywhere",
    hyphens: "none",
  },
  // A visit's address: whole, on a line of its own, broken anywhere it
  // must be. What follows the host is where what it sends would sit, so
  // it is never cut.
  address: { display: "block", overflowWrap: "anywhere", hyphens: "none" },
  // An email's own words, a step under what it is.
  letter: {
    marginBlockStart: space["2"],
    color: colors.foreground,
  },
});

/** An email's or an event's people, each in a pill. */
const People = ({ people }: { people: readonly string[] }) => (
  <div {...stylex.props(styles.people)}>
    {people.map((person, index) => (
      // By place: an address may stand twice.
      <span key={index} {...stylex.props(styles.person)}>
        <Avatar decorative name={person} size="2xs">
          <AvatarFallback />
        </Avatar>
        <span>{person}</span>
      </span>
    ))}
  </div>
);

/** A row of people, if there are any, with a press that copies their addresses. */
const peopleFact = (
  id: string,
  label: string,
  copy: string,
  people: readonly string[]
): Fact[] =>
  people.length === 0
    ? []
    : [
        {
          id,
          label,
          value: <People people={people} />,
          end: (
            <CopyButton
              aria-label={copy}
              size="icon-xs"
              value={people.join(", ")}
            />
          ),
        },
      ];

/** An email's rows: who it is to, and its subject. */
const useEmailFacts = (
  draft: Extract<HeldDraft, { kind: "email" }>,
  editing: Editing
): Fact[] => {
  const { t } = useLingui();
  const subject = t({ message: "Subject", context: "an email's field" });
  return [
    ...peopleFact(
      "to",
      t({ message: "To", context: "an email's field" }),
      draft.to.length === 1 ? t`Copy email` : t`Copy emails`,
      draft.to
    ),
    ...peopleFact(
      "cc",
      t({ message: "Cc", context: "an email's field" }),
      t`Copy Cc`,
      draft.cc
    ),
    ...peopleFact(
      "bcc",
      t({ message: "Bcc", context: "an email's field" }),
      t`Copy Bcc`,
      draft.bcc
    ),
    {
      id: "subject",
      label: subject,
      value: (
        <HeldText
          editing={editing}
          held={draft.subject}
          name={subject}
          place={draft.places.subject}
        />
      ),
    },
  ];
};

/** An event's or a task's rows: its title, when it is, who comes, where, and its notes. */
const usePlanFacts = (
  draft: Exclude<HeldDraft, { kind: "email" }>,
  editing: Editing
): Fact[] => {
  const { t } = useLingui();
  const now = useMinute();
  const text = (
    id: "location" | "notes" | "title",
    label: string,
    held: string | undefined
  ): Fact[] =>
    held === undefined
      ? []
      : [
          {
            id,
            label,
            value: (
              <HeldText
                editing={editing}
                held={held}
                lines={id === "notes"}
                name={label}
                place={draft.places[id]}
              />
            ),
          },
        ];
  const title = text(
    "title",
    t({ message: "Title", context: "an event's or a task's field" }),
    draft.title
  );
  const notes = text(
    "notes",
    t({ message: "Notes", context: "an event's or a task's field" }),
    draft.notes
  );
  if (draft.kind === "task") {
    return [
      ...title,
      ...(draft.due === undefined
        ? []
        : [
            {
              id: "due",
              label: t({ message: "Due", context: "a task's field" }),
              value: formatDue(draft.due, now),
            },
          ]),
      ...notes,
    ];
  }
  const { when, zone } = formatDraftEventTime(
    draft.start,
    draft.end,
    draft.allDay,
    draft.timeZone,
    now
  );
  return [
    ...title,
    {
      id: "when",
      label: t({ message: "When", context: "an event's field" }),
      value: (
        <>
          {when}
          {zone === undefined ? null : (
            <Text as="span" color="muted" size="sm">
              {" "}
              {zone}
            </Text>
          )}
        </>
      ),
    },
    ...peopleFact(
      "attendees",
      t({ message: "Invited", context: "an event's guests" }),
      draft.attendees.length === 1 ? t`Copy email` : t`Copy emails`,
      draft.attendees
    ),
    ...text(
      "location",
      t({ message: "Where", context: "an event's place" }),
      draft.location
    ),
    ...notes,
  ];
};

/** The values no draft shows, by their own names, the words among them its person's to change. */
const useRows = (call: CardCall, editing: Editing): Fact[] => {
  const { t } = useLingui();
  return (call.summary?.rows ?? []).map(({ key, label, value, place }) => {
    const name = label ?? t`What it sends`;
    return {
      id: `row:${key}`,
      label: name,
      value:
        value.kind === "text" && place !== undefined ? (
          <HeldText
            editing={editing}
            held={value.text}
            lines
            name={name}
            place={place}
          />
        ) : (
          <RowValue value={value} />
        ),
    };
  });
};

const EmailBody = ({
  call,
  draft,
  editing,
}: {
  call: CardCall;
  draft: Extract<HeldDraft, { kind: "email" }>;
  editing: Editing;
}) => {
  const { t } = useLingui();
  const facts = useEmailFacts(draft, editing);
  const rows = useRows(call, editing);
  return (
    <>
      <Facts items={[...facts, ...rows]} />
      <div {...stylex.props(styles.letter)}>
        <HeldText
          editing={editing}
          held={draft.body}
          lines
          name={t({ message: "Message", context: "an email's field" })}
          place={draft.places.body}
          size="base"
        />
      </div>
    </>
  );
};

const PlanBody = ({
  call,
  draft,
  editing,
}: {
  call: CardCall;
  draft: Exclude<HeldDraft, { kind: "email" }>;
  editing: Editing;
}) => {
  const facts = usePlanFacts(draft, editing);
  const rows = useRows(call, editing);
  return <Facts items={[...facts, ...rows]} />;
};

const ValuesBody = ({
  call,
  editing,
}: {
  call: CardCall;
  editing: Editing;
}) => {
  const rows = useRows(call, editing);
  return (
    <>
      {call.addresses === undefined ? null : (
        <Text as="div" size="sm">
          {call.addresses.map((address, index) => (
            // By place: an address may stand twice.
            <span key={index} {...stylex.props(styles.address)}>
              {address}
            </span>
          ))}
        </Text>
      )}
      {rows.length === 0 ? null : <Facts items={rows} />}
    </>
  );
};

/** What `call` makes or sends, its texts as its person has them now (`editing`). */
export const CallBody = ({
  call,
  editing,
}: {
  call: CardCall;
  editing: Editing;
}) => {
  const { draft } = call;
  if (draft === undefined) {
    return <ValuesBody call={call} editing={editing} />;
  }
  return draft.kind === "email" ? (
    <EmailBody call={call} draft={draft} editing={editing} />
  ) : (
    <PlanBody call={call} draft={draft} editing={editing} />
  );
};

/**
 * `call` as plain words to take elsewhere: an email's own, else the title
 * and the values under it, one a line.
 */
export const copyOf = (call: CardCall, editing: Editing): string => {
  const { draft, summary, addresses } = call;
  if (draft?.kind === "email") {
    return editing.now(draft.places.body, draft.body);
  }
  if (draft !== undefined) {
    return [
      editing.now(draft.places.title, draft.title),
      ...(draft.notes === undefined
        ? []
        : [editing.now(draft.places.notes, draft.notes)]),
    ].join("\n\n");
  }
  if (addresses !== undefined) {
    return addresses.join("\n");
  }
  return (summary?.rows ?? [])
    .flatMap(({ label, place, value }) => {
      const words =
        value.kind === "text"
          ? editing.now(place, value.text)
          : value.kind === "list" && formatList(value.items);
      return words === false
        ? []
        : [label === null ? words : `${label}: ${words}`];
    })
    .join("\n");
};
