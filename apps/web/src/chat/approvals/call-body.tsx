import { Badge } from "@grasp-os/ui/components/badge";
import { Text } from "@grasp-os/ui/components/text";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { formatDraftEventTime, formatDue, formatList } from "../../format.ts";
import { useMinute } from "../../hooks/use-minute.ts";
import { Facts, RowValue } from "./approval-parts.tsx";
import type { CardCall, Fact } from "./approval-parts.tsx";
import { People } from "./draft-people.tsx";
import type { ChatDraft } from "./held-drafts.ts";
import { cutOf } from "./held-summary.ts";
import { HeldText } from "./held-text.tsx";
import type { Editing } from "./held-text.tsx";

// What a held call's card opens on: the thing it makes or the values it
// sends, each by its name, as the app it goes to lays it out (who an
// email is to, its subject, then its words). Each value is the input's
// own; a text its person may change is changed where it stands
// (held-text.tsx). What the draft has no place for stands among the rest
// by the tool's own labels (`CardCall.summary`).

const styles = stylex.create({
  strip: {
    display: "flex",
    alignItems: "baseline",
    flexWrap: "wrap",
    gap: space["2"],
    color: colors.mutedForeground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    overflowWrap: "anywhere",
  },
  location: { flex: "1 1 8rem", minWidth: 0 },
  meta: {
    display: "flex",
    flexWrap: "wrap",
    gap: space["1"],
    minWidth: 0,
    margin: 0,
  },
  entry: { minWidth: 0, margin: 0 },

  // A visit's address: whole, on a line of its own, broken anywhere it
  // must be. What follows the host is where what it sends would sit, so
  // it is never cut.
  address: { display: "block", overflowWrap: "anywhere", hyphens: "none" },
  // Keep the address lines and the letter on one surface. Its bottom
  // padding and the gap before the actions each give half the space.
  email: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["3"],
    marginInline: `calc(-1 * ${space["2"]})`,
    paddingInline: space["2"],
    paddingBlock: space["3"],
    borderRadius: radius.lg,
    backgroundColor: `color-mix(in oklch, ${colors.muted} 55%, ${colors.card})`,
  },
  // An email's own words, a step under what it is.
  letter: {
    paddingBlockStart: space["3"],
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
    color: colors.foreground,
  },
});

const peopleFact = (
  id: string,
  label: string,
  people: readonly string[],
  editor?: Editing["to"]
): Fact[] =>
  people.length === 0 && editor === undefined
    ? []
    : [{ id, label, value: <People people={people} editor={editor} /> }];

/** An email's rows: who it is to, and its subject. */
const useEmailFacts = (
  draft: Extract<ChatDraft, { kind: "email" }>,
  editing: Editing
): Fact[] => {
  const { t } = useLingui();
  const subject = t({ message: "Subject", context: "an email's field" });
  return [
    ...peopleFact(
      "to",
      t({ message: "To", context: "an email's field" }),
      editing.to?.emails ?? draft.to,
      editing.to
    ),
    ...peopleFact(
      "cc",
      t({ message: "Cc", context: "an email's field" }),
      draft.cc
    ),
    ...peopleFact(
      "bcc",
      t({ message: "Bcc", context: "an email's field" }),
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
          size="xs"
          subtle
        />
      ),
    },
  ];
};

/** The values no draft shows, by their own names, the words among them its person's to change. */
const useRows = (call: CardCall, editing: Editing): Fact[] => {
  const { t } = useLingui();
  const email = call.draft?.kind === "email";
  return (call.summary?.rows ?? []).map(({ key, label, value, place }) => {
    const name =
      email && label === "From"
        ? t({ message: "From", context: "an email's field" })
        : (label ?? t`What it sends`);
    return {
      id: email ? `extra-${key}` : key,
      label: name,
      value:
        value.kind === "text" && place !== undefined ? (
          <HeldText
            editing={editing}
            held={value.text}
            lines
            name={name}
            place={place}
            size={email ? "xs" : "sm"}
            subtle={email}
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
  draft: Extract<ChatDraft, { kind: "email" }>;
  editing: Editing;
}) => {
  const { t } = useLingui();
  const facts = useEmailFacts(draft, editing);
  const rows = useRows(call, editing);
  return (
    <div {...stylex.props(styles.email)}>
      <Facts compact items={[...facts, ...rows]} />
      <div {...stylex.props(styles.letter)}>
        <HeldText
          editing={editing}
          held={draft.body}
          lines
          name={t({ message: "Message", context: "an email's field" })}
          place={draft.places.body}
          size="sm"
          subtle
        />
      </div>
    </div>
  );
};

const EventStrip = ({
  draft,
  editing,
}: {
  draft: Extract<ChatDraft, { kind: "event" }>;
  editing: Editing;
}) => {
  const { t } = useLingui();
  const { when, zone } = formatDraftEventTime(
    draft.start,
    draft.end,
    draft.allDay,
    draft.timeZone,
    useMinute()
  );
  const guests = peopleFact(
    "attendees",
    t({ message: "Guests", context: "an event's guests" }),
    draft.attendees
  );
  return (
    <>
      <div {...stylex.props(styles.strip)}>
        <span>
          {when}
          {zone === undefined ? null : ` ${zone}`}
        </span>
        {draft.location === undefined ? null : (
          <>
            <span aria-hidden="true">·</span>
            <div {...stylex.props(styles.location)}>
              <HeldText
                editing={editing}
                held={draft.location}
                name={t({ message: "Where", context: "an event's place" })}
                place={draft.places.location}
              />
            </div>
          </>
        )}
      </div>
      {guests.length === 0 ? null : <Facts items={guests} />}
    </>
  );
};

const metadata = new Set([
  "team",
  "project",
  "priority",
  "status",
  "state",
  "assignee",
  "owner",
  "repo",
  "repository",
  "labels",
]);

const TaskMeta = ({
  draft,
  rows,
  call,
}: {
  call: CardCall;
  draft: Extract<ChatDraft, { kind: "issue" | "task" }>;
  rows: Fact[];
}) => {
  const { t } = useLingui();
  const now = useMinute();
  // Badges take plain words. Lists and expandable values keep their full controls.
  const pills: Fact[] = [];
  const other: Fact[] = [];
  for (const [index, row] of rows.entries()) {
    const value = call.summary?.rows[index]?.value;
    if (
      metadata.has(row.id) &&
      value?.kind === "text" &&
      !cutOf(value.text).cut &&
      !value.text.includes("\n")
    ) {
      pills.push({ ...row, value: value.text });
    } else {
      other.push(row);
    }
  }
  if (draft.kind === "task" && draft.due !== undefined) {
    pills.push({
      id: "due",
      label: t({ message: "Due", context: "a task's field" }),
      value: formatDue(draft.due, now),
    });
  }
  return (
    <>
      {pills.length === 0 ? null : (
        <dl {...stylex.props(styles.meta)}>
          {pills.map(({ id, label, value }) => (
            <div key={id} {...stylex.props(styles.entry)}>
              <dt {...stylex.props(visuallyHidden)}>{label}</dt>
              <dd {...stylex.props(styles.entry)}>
                <Badge variant="secondary">{value}</Badge>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {other.length === 0 ? null : <Facts items={other} />}
    </>
  );
};

const PlanBody = ({
  call,
  draft,
  editing,
}: {
  call: CardCall;
  draft: Exclude<ChatDraft, { kind: "email" | "message" }>;
  editing: Editing;
}) => {
  const { t } = useLingui();
  const rows = useRows(call, editing);
  return (
    <>
      <HeldText
        editing={editing}
        held={draft.title}
        size="base"
        name={t({ message: "Title", context: "an event's or a task's field" })}
        place={draft.places.title}
      />
      {draft.kind === "event" ? (
        <>
          <EventStrip draft={draft} editing={editing} />
          {rows.length === 0 ? null : <Facts items={rows} />}
        </>
      ) : (
        <TaskMeta call={call} draft={draft} rows={rows} />
      )}
      {draft.notes === undefined ? null : (
        <HeldText
          editing={editing}
          held={draft.notes}
          lines
          name={
            draft.kind === "issue"
              ? t`Description`
              : t({ message: "Notes", context: "an event's or a task's field" })
          }
          place={draft.places.notes}
        />
      )}
    </>
  );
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
  const { t } = useLingui();
  const { draft } = call;
  if (draft === undefined) {
    return <ValuesBody call={call} editing={editing} />;
  }
  if (draft.kind === "message") {
    return (
      <>
        <Text size="sm" wrap="anywhere">
          {draft.target}
        </Text>
        <ValuesBody call={call} editing={editing} />
        <HeldText
          editing={editing}
          held={draft.body}
          lines
          name={t`Message`}
          place={draft.places.body}
          size="base"
        />
      </>
    );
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
  if (draft?.kind === "email" || draft?.kind === "message") {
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
