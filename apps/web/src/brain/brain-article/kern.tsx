import type { Statement } from "@grasp-os/shared/brain";
import { heardOn } from "@grasp-os/shared/brain";
import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import { ClockIcon, Icon, TrashIcon } from "@grasp-os/ui/lib/icons";
import { focusRingText } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { formatDay, isoWeek } from "../../format.ts";
import { ClaimBasis } from "../aggregate.tsx";
import { summaryFacts } from "../article-kern.ts";
import type { Kern, StatementRow } from "../article-kern.ts";
import { KindDot } from "../brain-chips.tsx";
import { given, isTeamClaim, kindLabel, statementWords } from "../brain.ts";
import type { Note } from "../brain.ts";
import { KindLabel } from "../statement-kind.tsx";

// The pieces of a note's page (note-article.tsx): its header, and a statement as a line.

const styles = stylex.create({
  header: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["3"],
    minWidth: 0,
  },
  titleRow: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: 0,
  },
  // The facts under the title, each a quiet pill on the page's soft ground.
  facts: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  fact: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    paddingBlock: space["1"],
    paddingInline: space["3"],
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.bodyForeground,
  },
  factMark: {
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
  },
  line: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "baseline",
    gap: space["4"],
    paddingBlock: space["3"],
    borderTopWidth: { default: size.hairline, ":first-child": 0 },
    borderTopStyle: "solid",
    borderTopColor: colors.border,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.bodyForeground,
  },
  lineRemovable: {
    gridTemplateColumns: "minmax(0, 1fr) auto auto",
  },
  said: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["1"],
    minWidth: 0,
  },
  words: {
    color: "inherit",
    textDecorationLine: { default: "none", ":hover": "underline" },
  },
  kind: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  where: {
    maxWidth: `calc(4 * ${space["16"]})`,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    textAlign: "end",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: { default: colors.mutedForeground, ":hover": colors.foreground },
    textDecorationLine: { default: "none", ":hover": "underline" },
  },
  remove: { alignSelf: "center" },
});

/** A fact in the strip under the title: its mark, where it has one, and its words. */
const Fact = ({
  mark,
  children,
}: {
  mark?: ReactNode;
  children: ReactNode;
}) => (
  <li {...stylex.props(styles.fact)}>
    {mark === undefined ? null : (
      <span aria-hidden="true" {...stylex.props(styles.factMark)}>
        {mark}
      </span>
    )}
    {children}
  </li>
);

/**
 * The top of a note's page: its title, a tool's logo before it, and under it a quiet strip of its
 * facts: its kind, its summary where that is a few short facts ("9 people", "Not interviewed
 * yet"), and when it was last heard of. A summary that says more stands under the strip as a
 * sentence. A source's summary already carries its date.
 */
export const NoteHeader = ({
  note,
  kern,
  logo,
}: {
  note: Note;
  kern: Kern;
  /** What the note is, before its title: a tool's logo. */
  logo?: ReactNode;
}) => {
  const { i18n } = useLingui();
  const facts = summaryFacts(note.summary, i18n.locale);
  const heard = note.kind === "source" ? undefined : kern.lastHeard;
  const day = heard === undefined ? undefined : formatDay(heard);
  return (
    <header {...stylex.props(styles.header)}>
      <div {...stylex.props(styles.titleRow)}>
        {logo}
        <Heading level={1} size="lg">
          {note.kind === "statement"
            ? statementWords(note.id, note.title)
            : note.title}
        </Heading>
      </div>
      {note.kind === "statement" && isTeamClaim(note.id) ? (
        <ClaimBasis statementId={note.id} />
      ) : null}
      <ul {...stylex.props(styles.facts)}>
        <Fact mark={<KindDot kind={note.kind} />}>
          {i18n._(kindLabel[note.kind])}
        </Fact>
        {facts?.map((fact) => (
          <Fact key={fact}>{fact}</Fact>
        ))}
        {day === undefined ? null : (
          <Fact mark={<Icon icon={ClockIcon} />}>
            <Trans>Last heard {day}</Trans>
          </Fact>
        )}
      </ul>
      {facts === undefined && note.summary !== "" ? (
        <Text color="muted">{note.summary}</Text>
      ) : null}
    </header>
  );
};

/** A statement as a line in a list: its words, and where and when it was said; both open it where it was said. */
export const StatementLine = ({
  row,
  showKind = false,
  onRemove,
}: {
  row: StatementRow;
  showKind?: boolean;
  /** Takes the statement out of the brain, for whoever may: a small button at its end. */
  onRemove?: ((statement: Statement) => void) | undefined;
}) => {
  const { t } = useLingui();
  const { statement, place, who } = row;
  const week = isoWeek(heardOn(statement, place.source));
  return (
    <li
      data-statement={statement.id}
      {...stylex.props(
        styles.line,
        onRemove !== undefined && styles.lineRemovable
      )}
    >
      <span {...stylex.props(styles.said)}>
        <Link
          hash={statement.id}
          params={{ noteId: place.source.id }}
          to="/brain/$noteId"
          {...stylex.props(styles.words, focusRingText)}
        >
          {statement.text}
        </Link>
        {showKind ? (
          <span {...stylex.props(styles.kind)}>
            <KindLabel kind={statement.kind} />
          </span>
        ) : null}
        {isTeamClaim(statement.id) ? (
          <ClaimBasis statementId={statement.id} />
        ) : null}
      </span>
      {/* Who said it as the company may read it, and the week: never a name, a day or the minute in the conversation. The source's title is its tooltip. */}
      <Tooltip>
        <TooltipTrigger asChild>
          <Link
            hash={statement.id}
            params={{ noteId: place.source.id }}
            to="/brain/$noteId"
            {...stylex.props(styles.where, focusRingText)}
          >
            {[who, t`week ${week}`].filter(given).join(" · ")}
          </Link>
        </TooltipTrigger>
        <TooltipContent>{place.source.title}</TooltipContent>
      </Tooltip>
      {onRemove === undefined ? null : (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              aria-label={t`Remove this from the brain`}
              onClick={() => {
                onRemove(statement);
              }}
              size="icon-xs"
              style={styles.remove}
              variant="ghost"
            >
              <Icon icon={TrashIcon} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t`Remove from the brain`}</TooltipContent>
        </Tooltip>
      )}
    </li>
  );
};
