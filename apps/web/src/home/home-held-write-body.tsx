import { visitedHosts } from "@grasp-os/shared/held-actions";
import { isRecord } from "@grasp-os/shared/json";
import type { HeldWriteItem } from "@grasp-os/shared/waiting";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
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

import { SummaryList } from "../chat/approvals/approval-parts.tsx";
import { draftOf } from "../chat/approvals/held-drafts.ts";
import type { HeldDraft } from "../chat/approvals/held-drafts.ts";
import { cutItems, cutOf, summaryOf } from "../chat/approvals/held-summary.ts";
import type { Summary } from "../chat/approvals/held-summary.ts";
import { HeldWriteDetails, useShown } from "../chat/approvals/held-writes.tsx";
import {
  formatDate,
  formatDateTime,
  formatDraftEventTime,
  formatDue,
  formatList,
  formatTime,
} from "../format.ts";
import { useMinute } from "../hooks/use-minute.ts";
import { HomeAnswers } from "./home-answers.tsx";
import { cardStyles } from "./home-card-styles.ts";
import type { CardAct } from "./home-card.tsx";
import type { HomeItem } from "./home-items.ts";
import { useYesNo } from "./home-yes-no.tsx";
import { Reason } from "./mail/mail-parts.tsx";
import { layout, prose, surface } from "./tray-styles.ts";

// A held write on Home: states in one plain line who wants to do what where,
// then draws the substance directly from the tool's own input (using the
// platform's ActionShows for email, calendar event, and task, or generic
// labelled lines from summaryOf for any other tool) so a person sees what
// they are approving without opening Details. Long values cut cleanly with
// Show more inline, and Details stays one press away for the exact input.
// Confirming still waits until any cut-short field is viewed in full (useShown).

const styles = stylex.create({
  // An email as it goes out, as a reply's envelope and letter stand.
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
    paddingBlock: space["3"],
    paddingInline: space["4"],
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  mailBody: {
    paddingBlock: space["3"],
    paddingInline: space["4"],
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
  people: { display: "flex", flexWrap: "wrap", gap: space["1"] },
  person: {
    boxSizing: "border-box",
    maxWidth: "100%",
    paddingInline: space.badgeLabelPadding,
    paddingBlock: `calc((${size.badgeLabelHeight} - ${font.textSmLine}) / 2)`,
    borderRadius: `calc(${size.badgeLabelHeight} / 2)`,
    backgroundColor: colors.badgeSecondary,
    overflowWrap: "anywhere",
  },
  text: { color: colors.foreground, hyphens: "none" },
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
  // Each part of what goes out, on the edge its words share.
  part: { paddingBlock: space["3"], paddingInline: space["4"] },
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
    <p {...stylex.props(prose.text, styles.text, quiet && styles.quietText)}>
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
            <dd {...stylex.props(styles.value)}>{draft.subject}</dd>
          </div>
        </dl>
        <div {...stylex.props(styles.mailBody)}>
          <CutText onExpand={onExpandBody} text={draft.body} />
        </div>
      </div>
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
      <div {...stylex.props(styles.eventStack, styles.part)}>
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
    <div {...stylex.props(styles.eventStack, styles.part)}>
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

/** What the write sends, as the tinted block that goes out in the person's name. */
const GoesOut = ({
  draft,
  summary,
  count,
  attached,
  onExpandBody,
  onShowAll,
}: {
  draft: HeldDraft | undefined;
  summary: Summary;
  /** How many files go with it, and their names. */
  count: number;
  attached: string;
  onExpandBody: () => void;
  onShowAll: (key: string) => void;
}) => {
  const now = useMinute();
  const hasRows = summary.rows.length > 0;
  return (
    <div {...stylex.props(surface.block, surface.outgoing, surface.inset)}>
      {draft === undefined ? null : (
        <DraftSubstance draft={draft} now={now} onExpandBody={onExpandBody} />
      )}
      {hasRows ? (
        <div
          {...stylex.props(
            styles.summaryBox,
            styles.part,
            draft !== undefined && layout.ruled
          )}
        >
          <SummaryList onShowAll={onShowAll} summary={summary} />
        </div>
      ) : null}
      {count === 0 ? null : (
        <div
          {...stylex.props(
            styles.part,
            (draft !== undefined || hasRows) && layout.ruled
          )}
        >
          <Text size="sm">
            {plural(count, {
              one: `It attaches one file: ${attached}.`,
              other: `It attaches # files: ${attached}.`,
            })}
          </Text>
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
      {action.paid === true ? (
        <Text size="sm">{t`This costs your company money.`}</Text>
      ) : null}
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

/** Key identifying a draft body or notes cut on the card. */
const draftCutKey = "draft:body";

/**
 * Keys of every value this card renders cut short, derived from the same
 * `cutOf` and `cutItems` calls that render the cut: draft body/notes, cut
 * summary text rows, and cut summary list rows.
 */
const cutKeysOf = (
  draft: HeldDraft | undefined,
  summary: Summary
): string[] => {
  const keys: string[] = [];
  const draftBody = draft?.kind === "email" ? draft.body : draft?.notes;
  if (draftBody !== undefined && cutOf(draftBody).cut) {
    keys.push(draftCutKey);
  }
  for (const { key, value } of summary.rows) {
    if (
      (value.kind === "text" && cutOf(value.text).cut) ||
      (value.kind === "list" && value.items.length > cutItems)
    ) {
      keys.push(`row:${key}`);
    }
  }
  return keys;
};

/**
 * Whether any non-empty described field not shown in `draft` or omitted as a
 * redundant account was left off the card's summary rows (behind Details).
 */
const hasHiddenDescribedOf = (
  action: HeldWriteItem["action"],
  summary: Summary,
  omitted: (key: string, value: unknown) => boolean
): boolean => {
  const fields = action.description?.fields ?? [];
  if (fields.length === 0) {
    return false;
  }
  let held: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(action.input);
    if (isRecord(parsed)) {
      held = parsed;
    }
  } catch {
    // Non-JSON input has no keyed properties to compare against `omitted`.
  }
  const shownRowKeys = new Set(summary.rows.map(({ key }) => key));
  return fields.some(({ input, value }) => {
    const nonEmpty =
      typeof value === "string" ? value !== "" : value.length > 0;
    return nonEmpty && !omitted(input, held[input]) && !shownRowKeys.has(input);
  });
};

/** Appends `key` to `seen` once. */
const addSeen = (seen: readonly string[], key: string): string[] =>
  seen.includes(key) ? [...seen] : [...seen, key];

/** Id of the line explaining why Confirm waits, if any. */
const heldByIdOf = (
  unreadable: boolean,
  needsToSeeMore: boolean,
  unreadableId: string,
  unseenId: string
): string | undefined => {
  if (unreadable) {
    return unreadableId;
  }
  return needsToSeeMore ? unseenId : undefined;
};

/**
 * A held write: confirming it is for what the person was shown, all of
 * it, through the binding it came by. On Home, Confirm waits while:
 * - the binding can no longer be read (for good),
 * - the description is incomplete or hides described fields behind Details and
 *   Details has not been opened,
 * - any value the card itself shows cut short (`cutOf`/`cutItems`) has not been
 *   expanded via Show more and Details has not been opened, or
 * - any field cut in Details (`useShown`) has not been shown in full.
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
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [detailsSeen, setDetailsSeen] = useState(false);
  const [expandedCuts, setExpandedCuts] = useState<string[]>([]);
  const askedLine = useAskedLine(subject);
  const draft = draftOf(action);
  const shownByDraft = new Set(draft?.shown);
  const account = draft === undefined ? null : sourceAccountOf(subject);
  const omitted = (key: string, value: unknown): boolean =>
    shownByDraft.has(key) ||
    (account !== null &&
      typeof value === "string" &&
      value.trim().toLowerCase() === account);
  const summary = summaryOf(action.input, action.description, omitted);
  const cutKeys = cutKeysOf(draft, summary);
  const needsDetails =
    (action.description?.complete !== true ||
      hasHiddenDescribedOf(action, summary, omitted)) &&
    !detailsSeen;
  const hasUnexpandedCut =
    !detailsSeen && cutKeys.some((key) => !expandedCuts.includes(key));
  const needsToSeeMore = shown.unseen || needsDetails || hasUnexpandedCut;
  const unreadable = action.binding === "unreadable";
  const heldBy = heldByIdOf(unreadable, needsToSeeMore, unreadableId, unseenId);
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
  const coveredBodyKey = coveredBodyKeyOf(action, shownByDraft);
  const describedStringKeys = describedStringKeysOf(action);
  const files = (action.attachments ?? []).map(({ name }) => name);
  const count = files.length;
  const attached = formatList(files);
  const endsAt =
    action.endsAt === undefined ? "" : formatDateTime(action.endsAt);
  const heldText = needsDetails
    ? t`Part of what will be sent isn't shown here. Open Details to review all of it before you confirm.`
    : t`Part of what will be sent is cut short. Press Show more to read it all, or open Details, before you confirm.`;
  const { more } = summary;
  const name = item.title;
  const goesOut = draft !== undefined || summary.rows.length > 0 || count > 0;
  return (
    <>
      <Reason
        name={
          more > 0 ? t`Details: ${name}, ${more} more` : t`Details: ${name}`
        }
        onToggle={() => {
          if (!detailsOpen) {
            setDetailsSeen(true);
          }
          setDetailsOpen(!detailsOpen);
        }}
        open={detailsOpen}
        opener={more > 0 ? t`Details · ${more} more` : t`Details`}
        panel={
          <div {...stylex.props(cardStyles.parts, cardStyles.opened)}>
            <HeldWriteDetails action={action} shown={shown} />
          </div>
        }
        why={askedLine}
      >
        <HeldWarnings
          action={action}
          unreadable={unreadable}
          unreadableId={unreadableId}
        />
        {endsAt === "" ? null : (
          <Text
            color="muted"
            size="sm"
          >{t`Declined on its own at ${endsAt}.`}</Text>
        )}
      </Reason>
      {goesOut ? (
        <GoesOut
          attached={attached}
          count={count}
          draft={draft}
          onExpandBody={() => {
            setExpandedCuts((seen) => addSeen(seen, draftCutKey));
            if (coveredBodyKey !== undefined) {
              shown.onShowAll(coveredBodyKey);
            }
          }}
          onShowAll={(key) => {
            setExpandedCuts((seen) => addSeen(seen, `row:${key}`));
            if (describedStringKeys.has(key)) {
              shown.onShowAll(key);
            }
          }}
          summary={summary}
        />
      ) : null}
      <HomeAnswers
        act={act}
        answers={answers}
        held={
          needsToSeeMore && !unreadable
            ? { id: unseenId, text: heldText }
            : undefined
        }
        ruled={!goesOut}
      />
    </>
  );
};
