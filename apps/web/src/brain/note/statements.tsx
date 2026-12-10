import type {
  Statement,
  StatementKind,
  Workspace,
} from "@grasp-os/shared/brain";
import type { RestsOn } from "@grasp-os/shared/work-knowledge";
import { Badge } from "@grasp-os/ui/components/badge";
import { DropdownMenuMore } from "@grasp-os/ui/components/dropdown-menu";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { LockIcon, Icon, TrashIcon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { formatList } from "../../format.ts";
import { ClaimBasis } from "../aggregate.tsx";
import {
  given,
  isTeamClaim,
  statementKindLabel,
  statementWords,
} from "../brain.ts";
import type { Note } from "../brain.ts";
import { useCanForget, useForget } from "../forget.tsx";
import { witnessOf } from "../witness.ts";
import { NoteSection } from "./note-layout.tsx";
import { kindWord, sourceRef } from "./note-props.ts";

// What the brain holds about a note, as the body of its page: each
// statement as a row, grouped by what part of the story it tells, with
// one marker under it (decision 4 of the redesign). The marker says only
// what core sends: what kind of statement it is (a label, no colour), what
// it rests on (said, written, seen, done) and its week, always; its team,
// the role and its source only where core ties the statement to them (the
// five-conversation floor, work-knowledge.ts). Nothing withheld is worked
// out or guessed. The company's admins take a statement out from a menu
// on its row: the question quotes it and names every note it leaves, and
// five seconds let them take it back (forget.tsx).

/** The parts of the story, in the order a reader wants them, and the kinds each holds. */
const parts: readonly {
  id: string;
  title: MessageDescriptor;
  kinds: readonly StatementKind[];
}[] = [
  { id: "time", title: msg`Where the time goes`, kinds: ["timeSink"] },
  {
    id: "way",
    title: msg`What gets in the way`,
    kinds: ["blocker", "handover"],
  },
  { id: "want", title: msg`What they want instead`, kinds: ["wish", "goal"] },
  {
    id: "runs",
    title: msg`How it is decided, and what it runs on`,
    kinds: ["rule", "tool"],
  },
];

/** What a statement rests on, as its marker says it. */
const restsOnWord: Readonly<Record<RestsOn, MessageDescriptor>> = {
  said: msg({
    message: "Said",
    context: "what a statement rests on: people said it",
  }),
  written: msg({
    message: "Written",
    context: "what a statement rests on: a document says it",
  }),
  seen: msg({
    message: "Seen",
    context: "what a statement rests on: Grasp saw it in use",
  }),
  done: msg({
    message: "Done",
    context: "what a statement rests on: it happened in a run",
  }),
};

/** Where a statement came from when its source is not named, as the question to remove it says it. */
const unnamedSource: Readonly<Record<RestsOn, MessageDescriptor>> = {
  said: msg`A conversation`,
  written: msg`A document`,
  seen: msg`A connection`,
  done: msg`A run`,
};

const styles = stylex.create({
  list: {
    display: "flex",
    flexDirection: "column",
    gap: space["8"],
  },
  part: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
  },
  partTitle: {
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightNormal,
    color: colors.mutedForeground,
  },
  rows: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  row: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    columnGap: space["3"],
    paddingBlock: space["3"],
    borderTopWidth: { default: size.hairline, ":first-child": 0 },
    borderTopStyle: "solid",
    borderTopColor: colors.border,
    scrollMarginBlock: space["16"],
  },
  // A statement a link pointed at: the row's ground, once, so the eye finds it.
  opened: {
    marginInline: `calc(-1 * ${space["2"]})`,
    paddingInline: space["2"],
    borderRadius: radius.sm,
    backgroundColor: colors.accent,
  },
  said: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["1"],
    minWidth: 0,
  },
  words: {
    margin: 0,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    color: colors.foreground,
    overflowWrap: "break-word",
  },
  // The kind's label stays at the start; the rest wraps beside it.
  marker: {
    display: "flex",
    alignItems: "baseline",
    columnGap: space["2"],
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  kind: { flexShrink: 0 },
  markerText: { minWidth: 0, overflowWrap: "break-word" },
  rests: { fontWeight: font.weightMedium, color: colors.foreground },
  floor: {
    display: "flex",
    alignItems: "flex-start",
    gap: space["2"],
    paddingBlock: space["3"],
    paddingInline: space["4"],
    borderRadius: radius.base,
    backgroundColor: colors.muted,
    color: colors.mutedForeground,
  },
  floorIcon: {
    display: "inline-flex",
    flexShrink: 0,
    paddingBlockStart: space["1"],
  },
  line: { display: "block" },
  quote: {
    display: "block",
    paddingInlineStart: space["3"],
    borderInlineStartWidth: 2,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
    color: colors.foreground,
  },
  standsOn: {
    display: "flex",
    justifyContent: "space-between",
    gap: space["3"],
    paddingBlock: space["1"],
    borderTopWidth: size.hairline,
    borderTopStyle: "solid",
    borderTopColor: colors.border,
  },
  standsOnKind: { color: colors.mutedForeground, whiteSpace: "nowrap" },
});

/** "2026-W42" as its week number. */
const weekNumberOf = (week: string): number => Number(week.slice(-2));

/**
 * Who said a statement, as the company may read it, where core ties it to
 * them: its teams, the speaker's own with their role where five or more in
 * that team hold it (witness.ts). Nothing below the floor.
 */
export const markerWho = (
  ws: Workspace,
  statement: Statement,
  i18n: I18n
): string | undefined => {
  if (!given(statement.sourceId)) {
    return undefined;
  }
  const source = ws.sources.find(({ id }) => id === statement.sourceId);
  const witness = source === undefined ? undefined : witnessOf(ws, source);
  const names = statement.teamIds.flatMap((id) => {
    const team = ws.teams.find((each) => each.id === id);
    if (team === undefined) {
      return [];
    }
    const role = team.id === witness?.team.id ? witness.role : undefined;
    const { name } = team;
    return [role === undefined ? name : i18n._(msg`${role} in ${name}`)];
  });
  return names.length === 0 ? undefined : formatList(names);
};

/** The marker under a statement: its kind, what it rests on, who, the week and its source, as far as core ties it. */
const Marker = ({
  statement,
  workspace,
  byId,
}: {
  statement: Statement;
  workspace: Workspace;
  byId: ReadonlyMap<string, Note>;
}) => {
  const { t, i18n } = useLingui();
  const who = markerWho(workspace, statement, i18n);
  const week = weekNumberOf(statement.week);
  const source = given(statement.sourceId)
    ? sourceRef(workspace, byId, statement.sourceId, i18n)
    : undefined;
  return (
    <p {...stylex.props(styles.marker)}>
      <Badge size="sm" style={styles.kind} variant="secondary">
        {i18n._(statementKindLabel[statement.kind])}
      </Badge>
      <span {...stylex.props(styles.markerText)}>
        <span {...stylex.props(styles.rests)}>
          {i18n._(restsOnWord[statement.restsOn])}
        </span>
        {[who, t`week ${week}`]
          .filter(given)
          .map((part) => ` · ${part}`)
          .join("")}
        {source === undefined ? null : (
          <>
            {" · "}
            {source.to === undefined ? (
              source.label
            ) : (
              <TextLink asChild>
                <Link
                  hash={statement.id}
                  params={{ noteId: source.to }}
                  to="/brain/$noteId"
                >
                  {source.label}
                </Link>
              </TextLink>
            )}
          </>
        )}
      </span>
    </p>
  );
};

/** What the question to remove a statement says first: the statement, and every note it is shown on. */
const RemovalWords = ({
  statement,
  workspace,
  byId,
}: {
  statement: Statement;
  workspace: Workspace;
  byId: ReadonlyMap<string, Note>;
}) => {
  const { t, i18n } = useLingui();
  const source = given(statement.sourceId)
    ? sourceRef(workspace, byId, statement.sourceId, i18n)
    : undefined;
  const notes = [...byId.values()].filter(
    (note) => note.kind !== "source" && note.statementIds.includes(statement.id)
  );
  const words = statementWords(statement.id, statement.text);
  return (
    <>
      <span {...stylex.props(styles.quote)}>{words}</span>
      <span {...stylex.props(styles.line)}>
        {t`It is one statement, shown on each of these. Removing it takes it off all of them:`}
      </span>
      <span {...stylex.props(styles.line)}>
        <span {...stylex.props(styles.standsOn)}>
          <span>
            {source === undefined
              ? i18n._(unnamedSource[statement.restsOn])
              : source.label}
          </span>
          <span {...stylex.props(styles.standsOnKind)}>
            {i18n._(kindWord("source"))}
          </span>
        </span>
        {notes.map((note) => (
          <span key={note.id} {...stylex.props(styles.standsOn)}>
            <span>{note.title}</span>
            <span {...stylex.props(styles.standsOnKind)}>
              {i18n._(kindWord(note.kind))}
            </span>
          </span>
        ))}
      </span>
    </>
  );
};

/** One statement as a row: its words, its marker, and the menu to remove it for whoever may. */
const StatementRow = ({
  statement,
  workspace,
  byId,
  opened,
  onRemove,
}: {
  statement: Statement;
  workspace: Workspace;
  byId: ReadonlyMap<string, Note>;
  opened: boolean;
  onRemove: ((statement: Statement) => void) | undefined;
}) => {
  const { t } = useLingui();
  return (
    <li
      data-statement={statement.id}
      {...stylex.props(styles.row, opened && styles.opened)}
    >
      <div {...stylex.props(styles.said)}>
        <p {...stylex.props(styles.words)}>
          {statementWords(statement.id, statement.text)}
        </p>
        {isTeamClaim(statement.id) ? (
          <ClaimBasis statementId={statement.id} />
        ) : null}
        <Marker byId={byId} statement={statement} workspace={workspace} />
      </div>
      {onRemove === undefined ? null : (
        <DropdownMenuMore
          aria-label={t`More for this statement`}
          items={[
            {
              label: t`Remove from the brain`,
              icon: TrashIcon,
              variant: "destructive",
              onSelect: () => {
                onRemove(statement);
              },
            },
          ]}
          size="icon-xs"
        />
      )}
    </li>
  );
};

/**
 * The note's statements, grouped by what part of the story they tell, each
 * with its marker; the statement a link opened (`opened`, the address's
 * hash) is brought into view. Where core names no source for some, one
 * line says why. For the company's admins, each row but a team's claim has
 * the menu that removes it (a claim stands while its people back it,
 * GRA-1748).
 */
export const Statements = ({
  statements,
  workspace,
  byId,
  opened,
  title,
}: {
  statements: readonly Statement[];
  workspace: Workspace;
  byId: ReadonlyMap<string, Note>;
  opened?: string | undefined;
  /** The section's heading. @default "What the brain knows" */
  title?: string;
}) => {
  const { t, i18n } = useLingui();
  const box = useRef<HTMLDivElement>(null);
  const canForget = useCanForget();
  const forget = useForget();
  useEffect(() => {
    if (opened === undefined || opened === "") {
      return;
    }
    box.current
      ?.querySelector(`[data-statement="${CSS.escape(opened)}"]`)
      ?.scrollIntoView({ block: "center" });
  }, [opened]);
  if (statements.length === 0) {
    return null;
  }
  const remove = canForget
    ? (statement: Statement) => {
        forget.ask(
          { statements: [statement.id] },
          t`this statement`,
          <RemovalWords
            byId={byId}
            statement={statement}
            workspace={workspace}
          />
        );
      }
    : undefined;
  const unnamed = statements.some(({ sourceId }) => !given(sourceId));
  return (
    <NoteSection
      count={statements.length}
      title={title ?? t`What the brain knows`}
    >
      {unnamed ? (
        <div {...stylex.props(styles.floor)}>
          <span aria-hidden="true" {...stylex.props(styles.floorIcon)}>
            <Icon icon={LockIcon} />
          </span>
          <Text as="span" color="muted" size="sm">
            {t`Some of these show no team and no source yet. A team, and a role where enough people hold it, stand beside a statement once five conversations have told the piece of work it is about, so that nobody can be picked out.`}
          </Text>
        </div>
      ) : null}
      <div ref={box} {...stylex.props(styles.list)}>
        {parts.map((part) => {
          const shown = statements.filter(({ kind }) =>
            part.kinds.includes(kind)
          );
          return shown.length === 0 ? null : (
            <div key={part.id} {...stylex.props(styles.part)}>
              <h3 {...stylex.props(styles.partTitle)}>{i18n._(part.title)}</h3>
              <ul {...stylex.props(styles.rows)}>
                {shown.map((statement) => (
                  <StatementRow
                    byId={byId}
                    key={statement.id}
                    onRemove={isTeamClaim(statement.id) ? undefined : remove}
                    opened={statement.id === opened}
                    statement={statement}
                    workspace={workspace}
                  />
                ))}
              </ul>
            </div>
          );
        })}
      </div>
      {forget.element}
    </NoteSection>
  );
};

/** The statements about `note`, in the brain's order: oldest week first. */
export const statementsOf = (
  note: { statementIds: readonly string[] },
  workspace: Workspace
): Statement[] =>
  note.statementIds.flatMap((id) => {
    const statement = workspace.statements.find(
      (candidate) => candidate.id === id
    );
    return statement ? [statement] : [];
  });
