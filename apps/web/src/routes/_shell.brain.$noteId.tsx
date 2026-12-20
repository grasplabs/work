import type { Source, Statement, Workspace } from "@grasp-os/shared/brain";
import { isAdmin } from "@grasp-os/shared/roles";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  CircleIcon,
  ClockIcon,
  FolderIcon,
  HistoryIcon,
  Icon,
  LinkIcon,
  ListChecksIcon,
  StickyNoteIcon,
  TextAlignStartIcon,
  TextIcon,
  WorkflowIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { focusRingText } from "@grasp-os/ui/lib/styles";
import { colors, font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  createFileRoute,
  Link,
  useLocation,
  useNavigate,
  useRouteContext,
  useRouter,
} from "@tanstack/react-router";
import { useState } from "react";
import type { ReactNode } from "react";

import { kernOf } from "../brain/article-kern.ts";
import type { StatementRow } from "../brain/article-kern.ts";
import { NoteHeader } from "../brain/brain-article/kern.tsx";
import { MentionLinks } from "../brain/brain-article/mention-links.tsx";
import { NoteArticle } from "../brain/brain-article/note-article.tsx";
import type { ArticleView } from "../brain/brain-article/note-article.tsx";
import { StatementsByKind } from "../brain/brain-article/statements-by-kind.tsx";
import {
  Surface,
  SurfaceList,
  SurfaceRow,
} from "../brain/brain-article/surface.tsx";
import { TeamWork } from "../brain/brain-article/team-work.tsx";
import { Capped, NoteChip } from "../brain/brain-chips.tsx";
import { useBrainData } from "../brain/brain-data.ts";
import { useCompanyText } from "../brain/brain-home.tsx";
import { BrainNotFound } from "../brain/brain-not-found.tsx";
import { SourceContentsTable } from "../brain/brain-source-contents.tsx";
import {
  given,
  kindLabel,
  mentionParts,
  sourceContents,
  splitTimeline,
  statementWords,
} from "../brain/brain.ts";
import type { Note, NoteEvent, NotePoint, NoteRef } from "../brain/brain.ts";
import { useCanForget, useForget } from "../brain/forget.tsx";
import {
  nameableFrom,
  NoteBrainPage,
  onArticle,
  openQuestionsOf,
} from "../brain/note-page.tsx";
import { AskButton } from "../brain/page-properties.tsx";
import type { PageFact, PageOpenQuestion } from "../brain/page-properties.tsx";
import { placeOf } from "../brain/transcript.ts";
import { labelOf } from "../brain/witness.ts";
import { WorkKnowledgeTab } from "../brain/work-knowledge.tsx";
import { AppLogo } from "../connections/app-logo.tsx";
import { formatDay, formatList, formatMonth } from "../format.ts";
import { PillTabs } from "../frame/pill-tabs.tsx";
import { useCore } from "../use-core.ts";

// One note, as the prototype has it (`routes/brain/$noteId.tsx`). Where the
// prototype links out of the brain, to a workflow on its Workflows page, a
// policy or a domain, Grasp has no such page yet: those names stay
// plain words, and a note's domains are left out, as core gives the brain
// none (brain/rpc.ts).

const styles = stylex.create({
  plain: {
    minWidth: 0,
    paddingBlock: 2,
    overflowWrap: "break-word",
  },
  // An interview's write-up, in its card.
  article: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    lineHeight: 1.75,
  },
  paragraph: { margin: 0 },
  // The note scrolls inside the Brain page, which keeps the space below it.
  page: {
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    paddingInline: { default: space["6"], [media.md]: space["12"] },
  },
  // What the note holds beyond its text, in the page's reading column (page-brain's own measure,
  // its gutter's room before it on a wider window), its cards one under the other.
  rest: {
    display: "flex",
    marginBlockStart: { default: space["16"], ":empty": 0 },
    flexDirection: "column",
    gap: space["3"],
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
  // The details: each name in a fixed column at the start, its names beside it; on a phone, the name
  // over its names.
  details: {
    display: "flex",
    flexDirection: "column",
    gap: { default: space["3"], [media.maxSm]: space["4"] },
    margin: 0,
  },
  detail: {
    display: "grid",
    gridTemplateColumns: {
      default: `calc(2.5 * ${space["16"]}) minmax(0, 1fr)`,
      [media.maxSm]: "minmax(0, 1fr)",
    },
    alignItems: "baseline",
    columnGap: space["4"],
    rowGap: space["1"],
  },
  detailName: {
    margin: 0,
    minWidth: 0,
    color: colors.mutedForeground,
    overflowWrap: "break-word",
  },
  detailValue: {
    margin: 0,
    minWidth: 0,
    color: colors.foreground,
    overflowWrap: "break-word",
  },
  // Show all lines its words up with the names over it.
  seeAll: {
    alignSelf: "flex-start",
    marginInlineStart: `calc(-1 * ${space["3"]})`,
  },
  // What is still open: an empty ring, its words, and who can answer at the end.
  ring: {
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
  },
  openWords: { flexGrow: 1, minWidth: 0, overflowWrap: "break-word" },
  owner: {
    flexShrink: 0,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    whiteSpace: "nowrap",
  },
  // A piece of work's tabs over its page, and what Grasp knows about it, in the page's own column.
  workColumn: {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: {
      default: `calc(44rem + ${space["16"]})`,
      [media.maxSm]: "44rem",
    },
    marginInline: "auto",
    paddingInlineStart: { default: space["16"], [media.maxSm]: 0 },
  },
  // The pills on the line the column's words start on: the column's room, less its gutter.
  workTabs: {
    marginBlockStart: space["4"],
    marginInlineStart: {
      default: `calc(max(0px, (100% - 44rem - ${space["16"]}) / 2) + ${space["16"]})`,
      [media.maxSm]: "max(0px, (100% - 44rem) / 2)",
    },
  },
});

/** A name in a property: a chip for a note, or plain words. */
const Ref = ({ value, byId }: { value: NoteRef; byId: Map<string, Note> }) => {
  const target = value.to === undefined ? undefined : byId.get(value.to);
  if (target) {
    return <NoteChip label={value.label} note={target} />;
  }
  return <span {...stylex.props(styles.plain)}>{value.label}</span>;
};

/** Text with the notes it names as chips, each the first time it is named. */
const Mentioned = ({
  text,
  nameable,
  byId,
}: {
  text: string;
  nameable: Note[];
  byId: Map<string, Note>;
}) => (
  <>
    {mentionParts(text, nameable).map((part, index) => {
      if (typeof part === "string") {
        return <span key={index}>{part}</span>;
      }
      const target = byId.get(part.id);
      return target ? (
        <NoteChip key={index} label={part.label} note={target} />
      ) : (
        <span key={index}>{part.label}</span>
      );
    })}
  </>
);

/** An interview's summary: its article, with the notes it names as chips, in a card of its own. */
const Article = ({
  paragraphs,
  nameable,
  byId,
}: {
  paragraphs: string[] | undefined;
  nameable: Note[];
  byId: Map<string, Note>;
}) => {
  const { t } = useLingui();
  if (paragraphs === undefined || paragraphs.length === 0) {
    return null;
  }
  return (
    <Surface icon={TextIcon} title={t`Summary`}>
      <div {...stylex.props(styles.article)}>
        {paragraphs.map((paragraph) => (
          <p key={paragraph} {...stylex.props(styles.paragraph)}>
            <Mentioned byId={byId} nameable={nameable} text={paragraph} />
          </p>
        ))}
      </div>
    </Surface>
  );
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
const Timeline = ({
  note,
  withOpen = true,
}: {
  note: Note;
  /** Ends on what has not happened yet; not where the page lists it on its own. */
  withOpen?: boolean;
}) => {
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
      {(withOpen ? note.open : []).map((item) => (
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
  byId: Map<string, Note>,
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
  byId: Map<string, Note>;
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

/** How many rows of the details show before the rest fold behind Show all. */
const SHOWN_DETAILS = 5;

/**
 * A team's or a subject's details, the first card of its page: each row's name in a column of its
 * own and its names beside it. Questions it waits on stand as questions of their own (`asking`),
 * so their row goes when there are any. A long list shows its first rows until Show all.
 */
const DetailsCard = ({
  note,
  byId,
  workspace,
  asking,
}: {
  note: Note;
  byId: Map<string, Note>;
  workspace: Workspace;
  asking: boolean;
}) => {
  const { t } = useLingui();
  const [all, setAll] = useState(false);
  const questionsLabel = t`Open questions`;
  const rows = useDetailRows(note, byId, workspace).filter(
    (row) => !(asking && row.label === questionsLabel)
  );
  if (rows.length === 0) {
    return null;
  }
  return (
    <Surface icon={TextAlignStartIcon} title={t`Details`}>
      <dl {...stylex.props(styles.details)}>
        {(all ? rows : rows.slice(0, SHOWN_DETAILS)).map((row) => (
          <div key={row.label} {...stylex.props(styles.detail)}>
            <dt {...stylex.props(styles.detailName)}>{row.label}</dt>
            <dd {...stylex.props(styles.detailValue)}>
              <RowNames byId={byId} row={row} />
            </dd>
          </div>
        ))}
      </dl>
      {rows.length > SHOWN_DETAILS ? (
        <Button
          aria-expanded={all}
          onClick={() => {
            setAll(!all);
          }}
          size="xs"
          style={styles.seeAll}
          variant="ghost"
        >
          {all ? t`Show less` : t`Show all`}
        </Button>
      ) : null}
    </Surface>
  );
};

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
  byId: Map<string, Note>;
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

/**
 * The questions the brain still waits on about this note, each with the role that can answer and,
 * for the company's admins, Ask (core decides who may), as on Activity.
 */
const useOpenQuestions = (
  note: Note,
  workspace: Workspace
): PageOpenQuestion[] => {
  const { identity } = useRouteContext({ from: "/_shell" });
  const core = useCore();
  const router = useRouter();
  return openQuestionsOf(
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
};

/** An empty ring before what is still open. */
const Ring = () => (
  <span aria-hidden="true" {...stylex.props(styles.ring)}>
    <Icon icon={CircleIcon} />
  </span>
);

/**
 * What is still open about the note, as a checklist in a white card: the questions it waits on,
 * each with who can answer and Ask, then what has not happened yet.
 */
const StillOpen = ({
  questions,
  open,
}: {
  questions: readonly PageOpenQuestion[];
  open: readonly string[];
}) => {
  const { t } = useLingui();
  const count = questions.length + open.length;
  if (count === 0) {
    return null;
  }
  return (
    <Surface count={count} icon={ListChecksIcon} title={t`Still open`}>
      <SurfaceList>
        {questions.map((question) => (
          <SurfaceRow key={question.id}>
            <Ring />
            <span {...stylex.props(styles.openWords)}>{question.question}</span>
            <span {...stylex.props(styles.owner)}>{question.who}</span>
            <AskButton open={question} />
          </SurfaceRow>
        ))}
        {open.map((item) => (
          <SurfaceRow key={item}>
            <Ring />
            <span {...stylex.props(styles.openWords)}>{item}</span>
          </SurfaceRow>
        ))}
      </SurfaceList>
    </Surface>
  );
};

/** What a tool is, before its title: its logo. None for any other note. */
const logoOf = (note: Note): ReactNode =>
  note.kind === "tool" || note.kind === "app" ? (
    <AppLogo logo={note.logoSrc} name={note.title} />
  ) : undefined;

/** The statements that name the note without being linked to it, each opening where it was said. */
const Mentions = ({ note }: { note: Note }) => {
  const { t } = useLingui();
  if (note.mentions.length === 0) {
    return null;
  }
  return (
    <Surface
      count={note.mentions.length}
      icon={LinkIcon}
      title={t`Named, not linked`}
    >
      <MentionLinks mentions={note.mentions} />
    </Surface>
  );
};

/**
 * What a source holds beyond Grasp's text: what an import brought in and what was said in it,
 * one kind at a time. None for a note with nothing more.
 */
const SourceBody = ({
  note,
  workspace,
  byId,
  statements,
  activeId,
  onRemove,
}: NoteParts) => {
  // An import has no text of its own: what it brought in is its content.
  const contents = workspace.sources.some((source) => source.id === note.id)
    ? sourceContents(workspace, note.id)
    : undefined;
  if (contents === undefined && statements.length === 0) {
    return null;
  }
  return (
    <>
      {contents ? (
        <SourceContentsTable byId={byId} contents={contents} />
      ) : null}
      {statements.length > 0 ? (
        <StatementsByKind
          activeId={activeId}
          kern={kernOf(note.id, statements)}
          onRemove={onRemove}
          rows={statements}
        />
      ) : null}
    </>
  );
};

/** What both kinds of note page are given: the note, what it was told, and how to take a statement out. */
interface NoteParts {
  note: Note;
  workspace: Workspace;
  byId: Map<string, Note>;
  statements: StatementRow[];
  /** The statement a link opened, when it is one of this note's. */
  activeId: string | undefined;
  /** Takes one thing that was said out of the brain, for whoever may. */
  onRemove: ((statement: Statement) => void) | undefined;
}

/**
 * A note as a Brain page (the library's page-brain, Ruben's pick D): its title, its facts and open
 * questions behind Properties, Grasp's text, then what else a source holds, its timeline and the
 * statements that name it, each a card at its foot. The company's page, the brain's home, is its
 * text alone.
 */
const BrainPageNote = (parts: NoteParts) => {
  const { t } = useLingui();
  const { brain } = useBrainData();
  const { note, workspace, byId, statements } = parts;
  const company = note.kind === "company";
  const companyText = useCompanyText(brain);
  const { GoalsEditor } = Route.useLoaderData();
  const questions = useOpenQuestions(note, workspace);
  const facts = useNoteFacts({
    note,
    byId,
    workspace,
    // A source's summary already carries its date; the company is heard from everywhere.
    lastHeard:
      note.kind === "source" || company
        ? undefined
        : kernOf(note.id, statements).lastHeard,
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
          {/* The Vision page is where the board's goals are listed and, by admins, reworded. */}
          {note.kind === "vision" && GoalsEditor !== undefined ? (
            <GoalsEditor goals={workspace.goals} />
          ) : null}
          <SourceBody {...parts} />
          {events > 0 || note.open.length > 0 ? (
            <Surface
              // A timeline of only what is still open counts nothing that happened.
              count={events > 0 ? events : undefined}
              icon={HistoryIcon}
              title={t`Timeline`}
            >
              <Timeline note={note} />
            </Surface>
          ) : null}
          <Mentions note={note} />
        </div>
      )}
    </div>
  );
};

/**
 * A team's or a subject's page, one calm column (note-article.tsx), until Ruben picks between D
 * and the library's parked BrainSubject for them: its title and a strip of its facts, then its
 * Overview as cards: its details, its write-up, what is still open, a team's work or what was
 * said one kind at a time, and the statements that name it. Its Timeline is a tab of its own
 * where it has one, and a piece of work's Knowledge another (`?knowledge` opens it).
 */
const ArticleNote = ({
  note,
  workspace,
  byId,
  statements,
  activeId,
  onRemove,
}: NoteParts) => {
  const { t } = useLingui();
  const { brain } = useBrainData();
  const { knowledge } = Route.useSearch();
  const navigate = useNavigate({ from: "/brain/$noteId" });
  const questions = useOpenQuestions(note, workspace);
  const kern = kernOf(note.id, statements);
  const events = note.timeline.length;
  const work = note.kind === "candidate";
  const views: ArticleView[] = [
    {
      value: "overview",
      label: t`Overview`,
      content: (
        <>
          <DetailsCard
            asking={questions.length > 0}
            byId={byId}
            note={note}
            workspace={workspace}
          />
          <Article
            byId={byId}
            nameable={nameableFrom(note, byId)}
            paragraphs={note.article}
          />
          <StillOpen open={note.open} questions={questions} />
          {note.kind === "team" ? (
            // A team's page is its work, never its people's words: those live on the work's pages.
            <TeamWork brain={brain} team={note} ws={workspace} />
          ) : null}
          {note.kind !== "team" && statements.length > 0 ? (
            <StatementsByKind
              activeId={activeId}
              kern={kern}
              onRemove={onRemove}
              rows={statements}
            />
          ) : null}
          <Mentions note={note} />
        </>
      ),
    },
    // What is still open stands in the overview, so the timeline is what happened.
    ...(events > 0
      ? [
          {
            value: "timeline",
            label: t`Timeline`,
            count: events,
            content: (
              <Surface>
                <Timeline note={note} withOpen={false} />
              </Surface>
            ),
          },
        ]
      : []),
    ...(work
      ? [
          {
            value: "knowledge",
            label: t({
              message: "Knowledge",
              context: "tab: what Grasp knows about a piece of work",
            }),
            content: <WorkKnowledgeTab work={note.id} />,
          },
        ]
      : []),
  ];
  return (
    <NoteArticle
      header={<NoteHeader kern={kern} logo={logoOf(note)} note={note} />}
      label={note.title}
      {...(work
        ? {
            view: knowledge === true ? "knowledge" : undefined,
            onView: (value: string) => {
              if ((value === "knowledge") !== (knowledge === true)) {
                void navigate({
                  search: value === "knowledge" ? { knowledge: true } : {},
                  hash: (previous) => previous ?? "",
                });
              }
            },
          }
        : {})}
      views={views}
    />
  );
};

/**
 * One note's page: what it was told and who may take a statement out, then a team's or a
 * subject's article, or the Brain page every other note has.
 */
const NoteContent = ({
  note,
  workspace,
  byId,
  hash,
}: {
  note: Note;
  workspace: Workspace;
  byId: Map<string, Note>;
  hash: string;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const canForget = useCanForget();
  // Once a source is gone its page is too: back to the brain. One thing said goes and the page stays.
  const forget = useForget((target) => {
    if ("source" in target) {
      void navigate({ to: "/brain" });
    }
  });
  const onRemove = canForget
    ? (statement: Statement) => {
        forget.ask({ statements: [statement.id] }, t`what was said`);
      }
    : undefined;
  const statements = note.statementIds.flatMap((id) => {
    const statement = workspace.statements.find(
      (candidate) => candidate.id === id
    );
    const place = statement ? placeOf(statement, workspace.sources) : undefined;
    return statement && place
      ? [{ statement, place, who: labelOf(workspace, place.source) }]
      : [];
  });
  const parts: NoteParts = {
    note,
    workspace,
    byId,
    statements,
    activeId: statements.some((row) => row.statement.id === hash)
      ? hash
      : undefined,
    onRemove,
  };
  return (
    <>
      {onArticle(note) ? (
        <ArticleNote {...parts} />
      ) : (
        <BrainPageNote {...parts} />
      )}
      {forget.element}
    </>
  );
};

/**
 * A piece of work's Brain page: its note, and what Grasp knows about it in its own sentences
 * (`?knowledge` opens that tab, as the brain's navigation does), in the page's own column. A piece
 * of work with an article has both as tabs of its own page.
 */
const WorkTabs = ({ note, children }: { note: Note; children: ReactNode }) => {
  const { t } = useLingui();
  const { knowledge } = Route.useSearch();
  const navigate = useNavigate({ from: "/brain/$noteId" });
  return (
    <PillTabs
      label={t`Views of this piece of work`}
      onChange={(value) => {
        void navigate({
          search: value === "knowledge" ? { knowledge: true } : {},
          hash: (previous) => previous ?? "",
        });
      }}
      style={styles.workTabs}
      tabs={[
        {
          value: "note",
          label: t({
            message: "Note",
            context: "tab: a piece of work's note in the brain",
          }),
        },
        {
          value: "knowledge",
          label: t({
            message: "Knowledge",
            context: "tab: what Grasp knows about a piece of work",
          }),
        },
      ]}
      value={knowledge === true ? "knowledge" : "note"}
    >
      {knowledge === true ? (
        <div {...stylex.props(styles.workColumn)}>
          <WorkKnowledgeTab work={note.id} />
        </div>
      ) : (
        children
      )}
    </PillTabs>
  );
};

/**
 * One note, read like a page, the same for every kind: a team or a subject as one calm column of
 * cards (`brain/brain-article/`), every other note as a Brain page. The company's note is the
 * exception: it is the brain's home. Everything in it starts afresh for another note.
 */
const NotePage = () => {
  const { t } = useLingui();
  const { noteId } = Route.useParams();
  const { brain, workspace } = useBrainData();
  // The statement a link opened: its id is the address's hash.
  const hash = useLocation({ select: (location) => location.hash });
  const note = brain.notes.find((candidate) => candidate.id === noteId);

  if (!note) {
    return <BrainNotFound title={t`Note not found`} />;
  }
  const content = (
    <NoteContent
      byId={new Map(brain.notes.map((candidate) => [candidate.id, candidate]))}
      hash={hash}
      key={note.id}
      note={note}
      workspace={workspace}
    />
  );
  // A piece of work has what Grasp knows about it beside its note: on an article, as a tab of its own.
  return note.kind === "candidate" && !onArticle(note) ? (
    <WorkTabs note={note}>{content}</WorkTabs>
  ) : (
    content
  );
};

export const Route = createFileRoute("/_shell/brain/$noteId")({
  // `?knowledge` opens a piece of work on what Grasp knows about it.
  validateSearch: (search: Record<string, unknown>): { knowledge?: true } =>
    search.knowledge === true || search.knowledge === "true"
      ? { knowledge: true }
      : {},
  // Only an admin on the Vision page rewords the board's goals, so the editor's code comes with that
  // page alone, loaded before it shows, so nothing moves in after.
  loader: async ({ params, context }) => {
    if (params.noteId !== "vision" || !isAdmin(context.identity.role)) {
      return { GoalsEditor: undefined };
    }
    const { GoalsEditor } = await import("../brain/goals-editor.tsx");
    return { GoalsEditor };
  },
  component: NotePage,
});
