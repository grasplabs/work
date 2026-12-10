import type { Source, Statement, Workspace } from "@grasp-os/shared/brain";
import { isAdmin } from "@grasp-os/shared/roles";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Text } from "@grasp-os/ui/components/text";
import {
  ClockIcon,
  FolderIcon,
  LinkIcon,
  StickyNoteIcon,
  WorkflowIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { focusRingText } from "@grasp-os/ui/lib/styles";
import { colors, font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouteContext, useRouter } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { formatDay, formatList, formatMonth } from "../../format.ts";
import { useCore } from "../../use-core.ts";
import { Capped, NoteChip } from "../brain-chips.tsx";
import { useCompanyText } from "../brain-home.tsx";
import { SourceContentsTable } from "../brain-source-contents.tsx";
import {
  given,
  kindLabel,
  sourceContents,
  splitTimeline,
  statementWords,
} from "../brain.ts";
import type { Note, NoteEvent, NotePoint, NoteRef } from "../brain.ts";
import { NoteBrainPage, openQuestionsOf } from "../note-page.tsx";
import type { PageFact } from "../page-properties.tsx";
import type { NotePageProps } from "./note-props.ts";
import { Statements, statementsOf } from "./statements.tsx";

// The page every note had before the one layout (note-layout.tsx), kept
// for the kinds that have not moved onto it yet: the company, a way of
// collecting and a source (until GRA-2532), and a question (until
// GRA-2533). Each of those pull requests adds its kind's own page to the
// route's dispatcher and deletes what here only its kind used; the
// company's moves with the brain's home. Its statements already use the
// shared rows (statements.tsx).

/** When the note was last heard: the day of the newest source that told any of its statements. */
const lastHeardOf = (
  statements: readonly Statement[],
  workspace: Workspace
): string | undefined =>
  statements
    .flatMap(({ sourceId }) => {
      const date = workspace.sources.find(({ id }) => id === sourceId)?.date;
      return date === undefined ? [] : [date];
    })
    .toSorted()
    .at(-1);

const styles = stylex.create({
  page: {
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    paddingInline: { default: space["6"], [media.md]: space["12"] },
    paddingBlockEnd: space["24"],
  },
  mentions: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    paddingTop: space["2"],
    paddingBottom: space["4"],
  },
  mention: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: { default: colors.mutedForeground, ":hover": colors.foreground },
    textDecorationLine: "none",
  },
  plain: {
    minWidth: 0,
    paddingBlock: 2,
    overflowWrap: "break-word",
  },
  // What the note holds beyond its text, in the page's reading column (page-brain's own measure,
  // its gutter's room before it on a wider window).
  rest: {
    display: "flex",
    flexDirection: "column",
    gap: space["8"],
    boxSizing: "border-box",
    width: "100%",
    maxWidth: {
      default: `calc(44rem + ${space["16"]})`,
      [media.maxSm]: "44rem",
    },
    marginInline: "auto",
    paddingInlineStart: { default: space["16"], [media.maxSm]: 0 },
  },
  eventTitle: {
    color: "inherit",
    textDecorationLine: { default: "none", ":hover": "underline" },
  },
  // A moment on the timeline: its day, then a line down the side and what happened.
  event: {
    display: "grid",
    gridTemplateColumns: `calc(1.375 * ${space["16"]}) minmax(0, 1fr)`,
    gap: space["3"],
  },
  day: {
    fontSize: font.textXs,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  happened: {
    display: "flex",
    flexDirection: "column",
    gap: 2,
    paddingBottom: space["3"],
    paddingInlineStart: space["3"],
    borderInlineStartWidth: 2,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
  // A moment the note itself was part of.
  ownEvent: { borderInlineStartColor: colors.foreground },
  // What has not happened yet: a dashed line.
  openEvent: {
    borderInlineStartStyle: "dashed",
    color: colors.mutedForeground,
  },
  eventDetail: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  timeline: {
    display: "flex",
    flexDirection: "column",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.bodyForeground,
  },
  month: {
    display: "flex",
    flexDirection: "column",
  },
  monthName: {
    margin: 0,
    paddingBottom: space["2"],
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  earlier: { paddingBottom: space["2"] },
});

/** A name in a property: a chip for a note, or plain words. */
const Ref = ({
  value,
  byId,
}: {
  value: NoteRef;
  byId: ReadonlyMap<string, Note>;
}) => {
  const target = value.to === undefined ? undefined : byId.get(value.to);
  if (target) {
    return <NoteChip label={value.label} note={target} />;
  }
  return <span {...stylex.props(styles.plain)}>{value.label}</span>;
};

const EventTitle = ({ entry }: { entry: NoteEvent }) => {
  if (entry.to !== undefined) {
    return (
      <Link
        params={{ noteId: entry.to }}
        to="/brain/$noteId"
        {...stylex.props(styles.eventTitle, focusRingText)}
      >
        {entry.title}
      </Link>
    );
  }
  return <span>{entry.title}</span>;
};

const TimelineEvent = ({ entry }: { entry: NoteEvent }) => {
  const { t } = useLingui();
  const own = entry.own || entry.quotes.some((quote) => quote.own);
  const statements = entry.quotes.length;
  return (
    <div {...stylex.props(styles.event)}>
      <span {...stylex.props(styles.day)}>{formatDay(entry.date)}</span>
      <div {...stylex.props(styles.happened, own && styles.ownEvent)}>
        <EventTitle entry={entry} />
        {given(entry.detail) || statements > 0 ? (
          <span {...stylex.props(styles.eventDetail)}>
            {[
              statements > 0
                ? t`${plural(statements, { one: "# statement", other: "# statements" })}`
                : undefined,
              entry.detail,
            ]
              .filter(given)
              .join(" · ")}
          </span>
        ) : null}
      </div>
    </div>
  );
};

/**
 * When each fact about this note came in, oldest first, then what has not happened yet. Compact:
 * the statements a moment brought are counted here and listed on the page. A long timeline folds
 * the events before its latest by month.
 */
const Timeline = ({ note }: { note: Note }) => {
  const { t } = useLingui();
  const { earlier, recent } = splitTimeline(note.timeline);
  const folded = earlier.reduce((sum, month) => sum + month.events.length, 0);
  return (
    <div {...stylex.props(styles.timeline)}>
      {earlier.length > 0 ? (
        <div {...stylex.props(styles.earlier)}>
          <Collapsible fitContent>
            <CollapsibleTrigger>
              {t({
                message: plural(folded, {
                  one: "# earlier",
                  other: "# earlier",
                }),
                comment: "Earlier events on a timeline, folded away",
              })}
            </CollapsibleTrigger>
            <CollapsibleContent>
              {earlier.map((month) => (
                <div key={month.month} {...stylex.props(styles.month)}>
                  <p {...stylex.props(styles.monthName)}>
                    {formatMonth(month.month)}
                  </p>
                  {month.events.map((entry, index) => (
                    <TimelineEvent
                      entry={entry}
                      key={`${entry.date}-${index}`}
                    />
                  ))}
                </div>
              ))}
            </CollapsibleContent>
          </Collapsible>
        </div>
      ) : null}
      {recent.map((entry, index) => (
        <TimelineEvent entry={entry} key={`${entry.date}-${index}`} />
      ))}
      {note.open.map((item) => (
        <div key={item} {...stylex.props(styles.event)}>
          <span {...stylex.props(styles.day)}>
            {t({ message: "Open", context: "on a timeline: not happened yet" })}
          </span>
          <span {...stylex.props(styles.happened, styles.openEvent)}>
            {item}
          </span>
        </div>
      ))}
    </div>
  );
};

/** A folded section at the foot of the page. */
const Fold = ({
  title,
  count,
  children,
}: {
  title: string;
  /** How many it holds, beside its title; none for a fold that counts nothing. */
  count?: number;
  children: ReactNode;
}) => (
  <Collapsible fitContent>
    <CollapsibleTrigger>
      {count === undefined || count === 0 ? (
        title
      ) : (
        <>
          {title}{" "}
          <Text as="span" color="subtle" size="sm">
            {count}
          </Text>
        </>
      )}
    </CollapsibleTrigger>
    <CollapsibleContent>{children}</CollapsibleContent>
  </Collapsible>
);

/** Which of the three groups a row of the details stands in: what the note is, its work, or where it comes from and what is open. */
type DetailGroup = "about" | "work" | "context";

/** A row of the details: what it is called, and the links in it, each with why it is here where that says more than the row does. */
interface DetailRow {
  label: string;
  refs: NoteRef[];
  reasons?: Map<string, string>;
  group: DetailGroup;
}

/** Each link once, by the note or the words it names. */
const once = (refs: NoteRef[]): NoteRef[] => {
  const seen = new Set<string>();
  return refs.filter((ref) => {
    const key = ref.to ?? ref.label;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
};

/** Rows of the same label as one row, their links and reasons together. */
const mergeRows = (rows: DetailRow[]): DetailRow[] => {
  const merged: DetailRow[] = [];
  for (const row of rows) {
    const same = merged.findIndex((each) => each.label === row.label);
    const before = merged[same];
    if (before === undefined) {
      merged.push(row);
    } else {
      merged[same] = {
        ...before,
        refs: [...before.refs, ...row.refs],
        reasons: new Map([...(before.reasons ?? []), ...(row.reasons ?? [])]),
      };
    }
  }
  return merged;
};

/**
 * A note's details: its properties and its links as one list, nothing said twice, each a row of
 * its own with its names in it: first what the note is, then its work, then where it comes from
 * and what is open. What the article already shows goes: how
 * many of each kind were said; a team keeps its roles. Every tool it is
 * linked to joins the property that already names tools. The other links follow: the open
 * questions about it; its sources, its own first (for a team its interview, its employees' chats,
 * the directory) and then the conversations that name it; and any other page that names it, under
 * its kind. What names it says on hover where: the sentence of a conversation, or the property of
 * a page. Long rows are capped behind "+N".
 */
const useDetailRows = (
  note: Note,
  byId: ReadonlyMap<string, Note>,
  workspace: Workspace
): DetailRow[] => {
  const { t } = useLingui();
  // What the article already shows: how many of each kind were said (the tabs over the statements).
  // A team's roles stay: its banner shows its interviewees or its drawing, not the roster's roles.
  // A tool's AI, as Grasp sees it, is left out: the Landscape it belonged with was removed.
  const shown = new Set([
    t`They told us`,
    t`What was said`,
    t`AI`,
    ...(note.statementIds.length > 0
      ? [t({ message: "Added", context: "note property: what a source added" })]
      : []),
  ]);
  const kindOf = (ref: NoteRef) =>
    ref.to === undefined ? undefined : byId.get(ref.to)?.kind;
  const isTool = (ref: NoteRef): boolean =>
    kindOf(ref) === "tool" || kindOf(ref) === "app";
  const linked = note.linked.flatMap((group) => group.refs);
  const kept = note.points.filter((point) => !shown.has(point.label));
  // Every tool it is linked to joins the property that already names tools ("They use", "Tools"), where it has one.
  const withTools = kept.find((point) => point.refs.some(isTool));
  const properties: NotePoint[] = kept.map((point) =>
    point === withTools
      ? { ...point, refs: once([...point.refs, ...linked.filter(isTool)]) }
      : point
  );
  const named = new Set(
    properties.flatMap((row) =>
      row.refs.flatMap((ref) =>
        [ref.to, ref.workflowId, ref.label].filter(given)
      )
    )
  );
  const unnamed = (ref: NoteRef): boolean =>
    !(withTools && isTool(ref)) &&
    ![ref.to, ref.workflowId, ref.label].some(
      (id) => given(id) && named.has(id)
    );
  // Pages outside the brain, such as a workflow on the Workflows page, keep the group the page gives them.
  const elsewhere: NotePoint[] = note.linked
    .map((group) => ({
      label: group.title,
      refs: group.refs.filter((ref) => ref.to === undefined && unnamed(ref)),
    }))
    .filter((row) => row.refs.length > 0);
  const rest = linked.filter((ref) => ref.to !== undefined && unnamed(ref));
  const sourceOf = (ref: NoteRef): Source | undefined =>
    workspace.sources.find((source) => source.id === ref.to);
  const own = rest.filter(
    (ref) =>
      kindOf(ref) === "source" &&
      ((sourceOf(ref)?.teamIds?.includes(note.id) ?? false) ||
        note.links.includes(ref.to ?? ""))
  );
  const questions = rest.filter((ref) => kindOf(ref) === "gap");
  const namedIn = rest.filter(
    (ref) => !own.includes(ref) && !questions.includes(ref)
  );
  // A conversation that names the team is a source like its own; any other page that names it keeps its kind's group.
  const sources = [
    ...own,
    ...namedIn.filter((ref) => kindOf(ref) === "source"),
  ];
  const otherPages = note.linked
    .map((group) => ({
      label: group.title,
      refs: group.refs.filter(
        (ref) => namedIn.includes(ref) && kindOf(ref) !== "source"
      ),
    }))
    .filter((row) => row.refs.length > 0);
  const { title } = note;
  // Where a note names this team: the first sentence of a conversation about it, or the properties of a page that list it.
  const reasons = new Map(
    namedIn.flatMap((ref): [string, string][] => {
      const source = sourceOf(ref);
      if (source) {
        const said = workspace.statements.filter(
          (statement) =>
            statement.sourceId === source.id &&
            note.statementIds.includes(statement.id)
        );
        const [first] = said;
        const more = said.length - 1;
        if (first) {
          return [
            [
              ref.to ?? "",
              more > 0
                ? `${statementWords(first.id, first.text)} ${t`and ${more} more`}`
                : statementWords(first.id, first.text),
            ],
          ];
        }
      }
      const where = (byId.get(ref.to ?? "")?.points ?? [])
        .filter((point) => point.refs.some((each) => each.to === note.id))
        .map((point) => `“${point.label}”`);
      const under = formatList(where);
      return where.length > 0
        ? [[ref.to ?? "", t`Names ${title} under ${under}`]]
        : [];
    })
  );
  // A row about workflows is the note's work; what it is stays on top; where it comes from and what is open close the list.
  const isWork = (row: { refs: NoteRef[] }): boolean =>
    row.refs.some(
      (ref) =>
        (given(ref.workflowId) && ref.to === undefined) ||
        kindOf(ref) === "candidate"
    );
  // A row of another page's kind that the properties already have, such as Workflows, joins that row.
  const rows = mergeRows(
    [
      ...properties.map((row): DetailRow => ({
        ...row,
        group: isWork(row) ? "work" : "about",
      })),
      ...elsewhere.map((row): DetailRow => ({ ...row, group: "work" })),
      { label: t`Open questions`, refs: questions, group: "context" as const },
      { label: t`Sources`, refs: sources, reasons, group: "context" as const },
      ...otherPages.map((row): DetailRow => ({
        ...row,
        reasons,
        group: isWork(row) ? "work" : "context",
      })),
    ].filter((row) => row.refs.length > 0)
  );
  // What the note is first, then its work, then where it comes from and what is open.
  const order: DetailGroup[] = ["about", "work", "context"];
  return order.flatMap((group) => rows.filter((row) => row.group === group));
};

/** A row's names: a chip for each note, with why it is here where that says more; plain words for the rest. */
const RowNames = ({
  row,
  byId,
}: {
  row: DetailRow;
  byId: ReadonlyMap<string, Note>;
}) => (
  <Capped>
    {row.refs.map((ref, at) => {
      const target = ref.to === undefined ? undefined : byId.get(ref.to);
      return target ? (
        <NoteChip
          key={`${ref.to}-${at}`}
          label={ref.label}
          note={target}
          reason={row.reasons?.get(target.id)}
        />
      ) : (
        <Ref byId={byId} key={`${ref.label}-${at}`} value={ref} />
      );
    })}
  </Capped>
);

/** A row's icon: the note's work, where it comes from, or what it links to. */
const rowIcon = (row: DetailRow, sourcesLabel: string): IconData => {
  if (row.group === "work") {
    return WorkflowIcon;
  }
  return row.label === sourcesLabel ? FolderIcon : LinkIcon;
};

/**
 * The note's facts, behind the page's Properties: what it is, when it was last heard, then its
 * details. Questions it waits on stand as questions of their own, so their row goes when there
 * are any.
 */
const useNoteFacts = ({
  note,
  byId,
  workspace,
  lastHeard,
  asking,
}: {
  note: Note;
  byId: ReadonlyMap<string, Note>;
  workspace: Workspace;
  lastHeard: string | undefined;
  asking: boolean;
}): PageFact[] => {
  const { t, i18n } = useLingui();
  const questionsLabel = t`Open questions`;
  const sourcesLabel = t`Sources`;
  const rows = useDetailRows(note, byId, workspace).filter(
    (row) => !(asking && row.label === questionsLabel)
  );
  return [
    { key: t`Kind`, value: i18n._(kindLabel[note.kind]), icon: StickyNoteIcon },
    ...(lastHeard === undefined
      ? []
      : [{ key: t`Last heard`, value: formatDay(lastHeard), icon: ClockIcon }]),
    ...rows.map((row) => ({
      key: row.label,
      icon: rowIcon(row, sourcesLabel),
      value: <RowNames byId={byId} row={row} />,
    })),
  ];
};

/** The statements that name the note without being linked to it, each a link to where it was said, folded at the page's foot. */
const Mentions = ({ note }: { note: Note }) => {
  const { t } = useLingui();
  if (note.mentions.length === 0) {
    return null;
  }
  return (
    <Fold count={note.mentions.length} title={t`Named, not linked`}>
      <div {...stylex.props(styles.mentions)}>
        {note.mentions.map(({ statementId, sourceId, text }) =>
          sourceId === undefined ? null : (
            <Link
              hash={statementId}
              key={statementId}
              params={{ noteId: sourceId }}
              to="/brain/$noteId"
              {...stylex.props(styles.mention, focusRingText)}
            >
              {statementWords(statementId, text)}
            </Link>
          )
        )}
      </div>
    </Fold>
  );
};

/**
 * What a source holds beyond Grasp's text: what an import brought in and
 * what was said in it, with the same statement rows every note's page
 * has. None for a note with nothing more.
 */
const SourceBody = ({
  note,
  workspace,
  brain,
  byId,
  opened,
}: NotePageProps) => {
  const { t } = useLingui();
  // An import has no text of its own: what it brought in is its content.
  const contents = workspace.sources.some((source) => source.id === note.id)
    ? sourceContents(workspace, note.id)
    : undefined;
  return (
    <>
      {contents ? (
        <SourceContentsTable byId={byId} contents={contents} />
      ) : null}
      <Statements
        brain={brain}
        opened={opened}
        statements={statementsOf(note, workspace)}
        title={t`What was said`}
        workspace={workspace}
      />
    </>
  );
};

/**
 * A note as a Brain page (the library's page-brain): its title, its facts and open questions
 * behind Properties, Grasp's text, then what else a source holds, and its timeline and the
 * statements that name it folded at its foot. The company's page, the brain's home, is its text
 * alone.
 */
export const PlainNotePage = (parts: NotePageProps) => {
  const { t } = useLingui();
  const { note, workspace, byId, brain } = parts;
  const company = note.kind === "company";
  const companyText = useCompanyText(brain);
  const { identity } = useRouteContext({ from: "/_shell" });
  const core = useCore();
  const router = useRouter();
  // The company's admins ask a question's owner from its row, as on Activity; core decides who may.
  const questions = openQuestionsOf(
    note,
    workspace,
    isAdmin(identity.role)
      ? async (gap) => {
          await core.withSession(async (session) => {
            await session.brain.askAboutGap(gap.id);
          });
          await router.invalidate({ sync: true });
        }
      : undefined
  );
  const facts = useNoteFacts({
    note,
    byId,
    workspace,
    // A source's summary already carries its date; the company is heard from everywhere.
    lastHeard:
      note.kind === "source" || company
        ? undefined
        : lastHeardOf(statementsOf(note, workspace), workspace),
    asking: questions.length > 0,
  });
  const events = note.timeline.length;
  return (
    <div {...stylex.props(styles.page)}>
      <NoteBrainPage
        byId={byId}
        facts={facts}
        note={note}
        questions={questions}
        {...(company ? { text: companyText } : {})}
      />
      {company ? null : (
        <div {...stylex.props(styles.rest)}>
          <SourceBody {...parts} />
          {events > 0 || note.open.length > 0 ? (
            <Fold count={events} title={t`Timeline`}>
              <Timeline note={note} />
            </Fold>
          ) : null}
          <Mentions note={note} />
        </div>
      )}
    </div>
  );
};
