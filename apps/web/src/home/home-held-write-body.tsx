import { visitedHosts } from "@grasp-os/shared/connect";
import type { HeldWriteItem } from "@grasp-os/shared/waiting";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Card } from "@grasp-os/ui/components/card";
import { Link } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import {
  CalendarIcon,
  ClockIcon,
  Icon,
  MapPinIcon,
  UsersIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { DetailsToggle, SummaryList } from "../chat/approval-parts.tsx";
import { draftOf } from "../chat/held-drafts.ts";
import type { HeldDraft } from "../chat/held-drafts.ts";
import { cutOf, summaryOf } from "../chat/held-summary.ts";
import { HeldWriteDetails, useShown } from "../chat/held-writes.tsx";
import {
  formatDate,
  formatDateTime,
  formatDraftEventTime,
  formatDue,
  formatList,
  formatTime,
} from "../format.ts";
import { useMinute } from "../use-minute.ts";
import { HomeAnswers } from "./home-answers.tsx";
import { cardStyles } from "./home-card-styles.ts";
import type { CardAct } from "./home-card.tsx";
import type { HomeItem } from "./home-items.ts";
import { useYesNo } from "./home-yes-no.tsx";

// A held write on Home: states in one plain line who wants to do what where,
// then draws the substance directly from the tool's own input (using the
// platform's ActionShows for email, calendar event, and task, or generic
// labelled lines from summaryOf for any other tool) so a person sees what
// they are approving without opening Details. Long values cut cleanly with
// Show more inline, and Details stays one press away for the exact input.
// Confirming still waits until any cut-short field is viewed in full (useShown).

const styles = stylex.create({
  // Quiet inset frame for an email preview, matching the mail brief card.
  mailBox: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
  },
  mailHead: {
    display: "grid",
    gridTemplateColumns: "max-content minmax(0, 1fr)",
    alignItems: "baseline",
    columnGap: space["3"],
    rowGap: space["1"],
    margin: 0,
    padding: space["3"],
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  mailBody: {
    padding: space["3"],
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  field: { display: "contents" },
  name: { margin: 0, color: colors.mutedForeground },
  value: {
    margin: 0,
    minWidth: 0,
    color: colors.foreground,
    overflowWrap: "anywhere",
    hyphens: "none",
  },
  subject: {
    margin: 0,
    minWidth: 0,
    color: colors.foreground,
    fontWeight: font.weightMedium,
    overflowWrap: "anywhere",
    hyphens: "none",
  },
  people: { display: "flex", flexWrap: "wrap", gap: space["1"] },
  person: {
    boxSizing: "border-box",
    maxWidth: "100%",
    paddingInline: space.badgeLabelPadding,
    paddingBlock: `calc((${size.badgeLabelHeight} - ${font.textSmLine}) / 2)`,
    borderRadius: `calc(${size.badgeLabelHeight} / 2)`,
    backgroundColor: colors.badgeSecondary,
    fontWeight: font.weightMedium,
    overflowWrap: "anywhere",
  },
  text: {
    margin: 0,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    hyphens: "none",
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
  },
  quietText: { color: colors.mutedForeground },
  moreLink: { marginInlineStart: space["1"] },
  // Structured icon-led rows for calendar events and tasks, matching draft-card.tsx.
  eventStack: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: 0,
  },
  eventTitle: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
    overflowWrap: "anywhere",
  },
  lines: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    alignItems: "start",
    columnGap: space["3"],
    rowGap: space["2"],
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  line: {
    display: "contents",
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
    overflowWrap: "anywhere",
  },
  lineMark: {
    display: "flex",
    alignItems: "center",
    height: font.textSmLine,
    color: colors.mutedForeground,
  },
  whenRow: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: space["2"],
  },
  notes: {
    paddingBlockStart: space["2"],
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  summaryBox: {
    containerType: "inline-size",
    minWidth: 0,
  },
  detailsToggle: {
    alignSelf: "flex-start",
  },
});

/** Account named by `subject.source.account`, never parsed out of display labels. */
const sourceAccountOf = (subject: HeldWriteItem): string | null => {
  const fromSource = subject.source?.account?.trim() ?? "";
  return fromSource === "" ? null : fromSource.toLowerCase();
};

/** One icon-led row inside an event or task preview. */
const DetailLine = ({
  icon,
  label,
  children,
}: {
  icon: IconData;
  label?: string;
  children: ReactNode;
}) => (
  <li {...stylex.props(styles.line)}>
    <span
      {...(label === undefined
        ? { "aria-hidden": true }
        : { role: "img", "aria-label": label })}
      {...stylex.props(styles.lineMark)}
    >
      <Icon icon={icon} />
    </span>
    <span>{children}</span>
  </li>
);

/** One addressee row inside an email preview. */
const Addressees = ({ name, people }: { name: string; people: string[] }) =>
  people.length === 0 ? null : (
    <div {...stylex.props(styles.field)}>
      <dt {...stylex.props(styles.name)}>{name}</dt>
      <dd {...stylex.props(styles.value, styles.people)}>
        {people.map((person, index) => (
          // By place: an address may appear twice in raw tool input.
          <span key={index} {...stylex.props(styles.person)}>
            {person}
          </span>
        ))}
      </dd>
    </div>
  );

/** Untrusted text block cut cleanly with an inline Show more / Show less toggle. */
const CutText = ({
  text,
  quiet = false,
  onExpand,
}: {
  text: string;
  quiet?: boolean;
  onExpand?: () => void;
}) => {
  const { t } = useLingui();
  const [all, setAll] = useState(false);
  const { start, cut } = cutOf(text);
  return (
    <p {...stylex.props(styles.text, quiet && styles.quietText)}>
      {all || !cut ? text : `${start}…`}
      {cut ? (
        <Link asChild style={styles.moreLink}>
          <button
            aria-expanded={all}
            onClick={() => {
              if (!all) {
                onExpand?.();
              }
              setAll(!all);
            }}
            type="button"
          >
            {all ? t`Show less` : t`Show more`}
          </button>
        </Link>
      ) : null}
    </p>
  );
};

/** Resolves whether a held write came from a chat, an app, or a workflow. */
const askerKindOf = (subject: HeldWriteItem): "chat" | "app" | "workflow" => {
  if (subject.askedBy !== undefined) {
    return subject.askedBy.kind;
  }
  if (
    subject.action.subject.type === "workflow" ||
    subject.action.mode === "workflow"
  ) {
    return "workflow";
  }
  return subject.action.context.type === "chat" ? "chat" : "app";
};

/** One whole localized sentence saying who asked to act where, and when. */
const useAskedLine = (subject: HeldWriteItem): string => {
  const { t } = useLingui();
  const now = useMinute();
  const { action, askedBy } = subject;
  const where = action.connectionName ?? action.connectionId;
  const at = new Date(action.requestedAt);
  const today = at.toDateString() === now.toDateString();
  const time = formatTime(at);
  const date = formatDate(at);
  const kind = askerKindOf(subject);
  const trimmed = askedBy?.name?.trim() ?? "";
  const name = trimmed === "" ? null : trimmed;
  if (kind === "chat") {
    if (name === null) {
      return today
        ? t`Asked in a chat on ${where} at ${time}.`
        : t`Asked in a chat on ${where} on ${date} at ${time}.`;
    }
    return today
      ? t`Asked in chat “${name}” on ${where} at ${time}.`
      : t`Asked in chat “${name}” on ${where} on ${date} at ${time}.`;
  }
  if (kind === "workflow") {
    if (name === null) {
      return today
        ? t`Asked by a workflow on ${where} at ${time}.`
        : t`Asked by a workflow on ${where} on ${date} at ${time}.`;
    }
    return today
      ? t`Asked by workflow “${name}” on ${where} at ${time}.`
      : t`Asked by workflow “${name}” on ${where} on ${date} at ${time}.`;
  }
  if (name === null) {
    return today
      ? t`Asked by an app on ${where} at ${time}.`
      : t`Asked by an app on ${where} on ${date} at ${time}.`;
  }
  return today
    ? t`Asked by app “${name}” on ${where} at ${time}.`
    : t`Asked by app “${name}” on ${where} on ${date} at ${time}.`;
};

/** Structured preview of a held write that declares ActionShows (email, event, or task). */
const DraftSubstance = ({
  draft,
  now,
  onExpandBody,
}: {
  draft: HeldDraft;
  now: Date;
  onExpandBody: () => void;
}) => {
  const { t } = useLingui();
  if (draft.kind === "email") {
    return (
      <Card padding="none" size="sm" variant="outline">
        <div {...stylex.props(styles.mailBox)}>
          <dl {...stylex.props(styles.mailHead)}>
            <Addressees
              name={t({ message: "To", context: "an email's field" })}
              people={draft.to}
            />
            <Addressees
              name={t({ message: "Cc", context: "an email's field" })}
              people={draft.cc}
            />
            <Addressees
              name={t({ message: "Bcc", context: "an email's field" })}
              people={draft.bcc}
            />
            <div {...stylex.props(styles.field)}>
              <dt {...stylex.props(styles.name)}>
                {t({ message: "Subject", context: "an email's field" })}
              </dt>
              <dd {...stylex.props(styles.subject)}>{draft.subject}</dd>
            </div>
          </dl>
          <div {...stylex.props(styles.mailBody)}>
            <CutText onExpand={onExpandBody} text={draft.body} />
          </div>
        </div>
      </Card>
    );
  }
  if (draft.kind === "event") {
    const { when, zone } = formatDraftEventTime(
      draft.start,
      draft.end,
      draft.allDay,
      draft.timeZone,
      now
    );
    return (
      <div {...stylex.props(styles.eventStack)}>
        <p {...stylex.props(styles.eventTitle)}>{draft.title}</p>
        <ul {...stylex.props(styles.lines)}>
          <DetailLine icon={ClockIcon}>
            <span {...stylex.props(styles.whenRow)}>
              <span>{when}</span>
              {zone === undefined ? null : (
                <Text as="span" color="muted" size="sm">
                  {zone}
                </Text>
              )}
            </span>
          </DetailLine>
          {draft.attendees.length === 0 ? null : (
            <DetailLine
              icon={UsersIcon}
              label={t({ message: "Invited", context: "an event's guests" })}
            >
              <span {...stylex.props(styles.people)}>
                {draft.attendees.map((person, index) => (
                  // By place: an address may appear twice in raw tool input.
                  <span key={index} {...stylex.props(styles.person)}>
                    {person}
                  </span>
                ))}
              </span>
            </DetailLine>
          )}
          {draft.location === undefined ? null : (
            <DetailLine
              icon={MapPinIcon}
              label={t({ message: "Where", context: "an event's place" })}
            >
              {draft.location}
            </DetailLine>
          )}
        </ul>
        {draft.notes === undefined ? null : (
          <div {...stylex.props(styles.notes)}>
            <CutText onExpand={onExpandBody} quiet text={draft.notes} />
          </div>
        )}
      </div>
    );
  }
  const due = draft.due === undefined ? undefined : formatDue(draft.due, now);
  return (
    <div {...stylex.props(styles.eventStack)}>
      <p {...stylex.props(styles.eventTitle)}>{draft.title}</p>
      {due === undefined ? null : (
        <ul {...stylex.props(styles.lines)}>
          <DetailLine icon={CalendarIcon}>
            <Trans>Due {due}</Trans>
          </DetailLine>
        </ul>
      )}
      {draft.notes === undefined ? null : (
        <div {...stylex.props(styles.notes)}>
          <CutText onExpand={onExpandBody} quiet text={draft.notes} />
        </div>
      )}
    </div>
  );
};

/** Warnings and security notes that always stand above substance and Details. */
const HeldWarnings = ({
  action,
  unreadable,
  unreadableId,
}: {
  action: HeldWriteItem["action"];
  unreadable: boolean;
  unreadableId: string;
}) => {
  const { t } = useLingui();
  const hosts = formatList(visitedHosts(action.visits ?? []));
  return (
    <>
      {action.warning === "privateRead" ? (
        <Alert live="off" variant="warning">
          <AlertDescription>
            {t`This chat read private data: this may send it out`}
          </AlertDescription>
        </Alert>
      ) : null}
      {action.warning === "unknown" ? (
        <Alert live="off" variant="warning">
          <AlertDescription>
            {t`Where this came from couldn't be checked: look at it closely before you confirm it`}
          </AlertDescription>
        </Alert>
      ) : null}
      {unreadable ? (
        <Alert id={unreadableId} live="off" variant="warning">
          <AlertDescription>
            {t`What this came through can no longer be read, so it can't be confirmed. Decline it, and ask for it again.`}
          </AlertDescription>
        </Alert>
      ) : null}
      {action.visits === undefined ? null : (
        <Text size="sm">{t`It would visit ${hosts}.`}</Text>
      )}
    </>
  );
};

/**
 * Returns the held field key to mark seen when expanding a draft's body/notes,
 * only when the draft covers every property inside that field (`shownByDraft`).
 */
const coveredBodyKeyOf = (
  action: HeldWriteItem["action"],
  shownByDraft: ReadonlySet<string>
): string | undefined => {
  const shows = action.description?.shows;
  const key = shows?.kind === "email" ? shows.body[0] : shows?.notes?.[0];
  return key !== undefined && shownByDraft.has(key) ? key : undefined;
};

/** Top-level input keys whose `description.fields` value is a single string. */
const describedStringKeysOf = (
  action: HeldWriteItem["action"]
): ReadonlySet<string> =>
  new Set(
    (action.description?.fields ?? [])
      .filter(({ value }) => typeof value === "string")
      .map(({ input }) => input)
  );

/**
 * A held write: confirming it is for what the person was shown, all of
 * it, through the binding it came by. Confirm waits, with why, while part
 * of it is unseen, and for good when the binding can no longer be read.
 */
export const HeldWriteBody = ({
  act,
  item,
  subject,
}: {
  act: CardAct;
  item: HomeItem;
  subject: HeldWriteItem;
}) => {
  const { t } = useLingui();
  const { action } = subject;
  const shown = useShown(action);
  const unreadableId = useId();
  const unseenId = useId();
  const detailsId = useId();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const unreadable = action.binding === "unreadable";
  let heldBy: string | undefined;
  if (unreadable) {
    heldBy = unreadableId;
  } else if (shown.unseen) {
    heldBy = unseenId;
  }
  const answers = useYesNo(act, item, {
    yes: {
      kind: "heldWrite",
      id: action.id,
      verdict: "approve",
      inputHash: action.inputHash,
    },
    no: { kind: "heldWrite", id: action.id, verdict: "decline" },
    yesLabel: t`Confirm`,
    heldBy,
  });
  const now = useMinute();
  const askedLine = useAskedLine(subject);
  const draft = draftOf(action);
  const shownByDraft = new Set(draft?.shown);
  const account = draft === undefined ? null : sourceAccountOf(subject);
  const summary = summaryOf(
    action.input,
    action.description,
    (key, value) =>
      shownByDraft.has(key) ||
      (account !== null &&
        typeof value === "string" &&
        value.trim().toLowerCase() === account)
  );
  const coveredBodyKey = coveredBodyKeyOf(action, shownByDraft);
  const describedStringKeys = describedStringKeysOf(action);
  const files = (action.attachments ?? []).map(({ name }) => name);
  const count = files.length;
  const attached = formatList(files);
  const endsAt =
    action.endsAt === undefined ? "" : formatDateTime(action.endsAt);
  return (
    <div {...stylex.props(cardStyles.parts)}>
      <Text color="muted" size="sm">
        {askedLine}
      </Text>
      <HeldWarnings
        action={action}
        unreadable={unreadable}
        unreadableId={unreadableId}
      />
      {draft === undefined ? null : (
        <DraftSubstance
          draft={draft}
          now={now}
          onExpandBody={() => {
            if (coveredBodyKey !== undefined) {
              shown.onShowAll(coveredBodyKey);
            }
          }}
        />
      )}
      {summary.rows.length === 0 ? null : (
        <div {...stylex.props(styles.summaryBox)}>
          <SummaryList
            onShowAll={(key) => {
              if (describedStringKeys.has(key)) {
                shown.onShowAll(key);
              }
            }}
            summary={summary}
          />
        </div>
      )}
      {count === 0 ? null : (
        <Text size="sm">
          {plural(count, {
            one: `It attaches one file: ${attached}.`,
            other: `It attaches # files: ${attached}.`,
          })}
        </Text>
      )}
      {endsAt === "" ? null : (
        <Text
          color="muted"
          size="sm"
        >{t`Declined on its own at ${endsAt}.`}</Text>
      )}
      <div {...stylex.props(styles.detailsToggle)}>
        <DetailsToggle
          controls={detailsId}
          more={summary.more}
          name={item.title}
          onToggle={() => {
            setDetailsOpen(!detailsOpen);
          }}
          open={detailsOpen}
        />
      </div>
      {detailsOpen ? (
        <div id={detailsId} {...stylex.props(cardStyles.parts)}>
          <HeldWriteDetails action={action} shown={shown} />
        </div>
      ) : null}
      <HomeAnswers
        act={act}
        answers={answers}
        held={
          shown.unseen && !unreadable
            ? {
                id: unseenId,
                text: t`Part of what will be sent is cut short. Open Details and show it all, or exactly what will be sent, to confirm.`,
              }
            : undefined
        }
      />
    </div>
  );
};
