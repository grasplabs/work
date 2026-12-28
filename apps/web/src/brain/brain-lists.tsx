import type { Source } from "@grasp-os/shared/brain";
import { heardOn } from "@grasp-os/shared/brain";
import type { RestsOn } from "@grasp-os/shared/work-knowledge";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import {
  AppWindowIcon,
  CircleHelpIcon,
  FileDocIcon,
  UsersIcon,
  WorkflowIcon,
} from "@grasp-os/ui/lib/icons";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";

import { formatDay, formatList } from "../format.ts";
import { atlasOf, isWaiting, TEAM_FOLDER } from "./brain-atlas.ts";
import {
  inCompanyOrder,
  openAboutTool,
  openOn,
  openUnder,
  subjectsOf,
} from "./brain-counts.ts";
import { useBrainData } from "./brain-data.ts";
import { BrainList } from "./brain-list.tsx";
import type {
  ListCell,
  ListColumn,
  ListGroup,
  ListOption,
  ListRow,
  ListSearch,
} from "./brain-list.tsx";
import { findFolder, noteGroups } from "./brain-sections.ts";
import {
  connectionFor,
  folderTree,
  given,
  groupLabel,
  kindLabel,
  statusLabel,
} from "./brain.ts";
import type { Note } from "./brain.ts";
import { restsOnKind } from "./evidence-kind.ts";

// The Brain's five lists, each as its own rows, columns and filter, drawn
// alike by BrainList. What a list counts is counted elsewhere, once: a
// note's state is `isWaiting` (brain-atlas.ts) and the questions still open
// are brain-counts.ts's. Tools and sources have no state, so no list says
// one for them. No list counts people or conversations: a team's size, or
// how many conversations told a piece of work, would point at who talked
// (packages/shared/src/work-knowledge.ts).

/** What the route gives every list: the address's filter and search, and how to change them. */
interface ListProps {
  search: ListSearch;
  onSearch: (next: ListSearch) => Promise<void>;
}

/** A row of a list whose notes have a state: teams and pieces of work. */
interface StateRow extends ListRow {
  waiting: boolean;
  /** Its questions still open, as brain-counts.ts counts them for it. */
  open: number;
}

/** The columns and filter every list of notes with a state has: their state, and the questions still open. */
const useStateParts = <Row extends StateRow>() => {
  const { t } = useLingui();
  const state: ListColumn<Row> = {
    key: "state",
    head: t({
      message: "State",
      context: "a Brain list's column: Known or Still waiting",
    }),
    cell: (row) => ({ kind: "state", waiting: row.waiting }),
  };
  const open: ListColumn<Row> = {
    key: "open",
    head: t`Still open`,
    align: "end",
    cell: (row) => ({ kind: "open", count: row.open }),
  };
  const options: ListOption<Row>[] = [
    { value: "known", label: t`Known`, keeps: (row) => !row.waiting },
    { value: "waiting", label: t`Still waiting`, keeps: (row) => row.waiting },
    {
      value: "open",
      label: t`With a question still open`,
      keeps: (row) => row.open > 0,
    },
  ];
  return { state, open, options };
};

/* ── Teams ─────────────────────────────────────────────────────────────────────────────────────── */

interface TeamRow extends StateRow {
  work: number;
  tools: number;
}

/** How many tools each team named: a tool's note links the teams that name it (brain.ts). */
const toolsPerTeam = (notes: Note[], teams: ReadonlySet<string>) => {
  const counts = new Map<string, number>();
  for (const note of notes) {
    if (note.kind !== "tool") {
      continue;
    }
    for (const id of new Set(note.links)) {
      if (teams.has(id)) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
  }
  return counts;
};

/** Every team, under its group as the company has them, with its work, its tools and its questions still open. */
export const TeamsList = ({ search, onSearch }: ListProps) => {
  const { t, i18n } = useLingui();
  const { brain, workspace } = useBrainData();
  const atlas = atlasOf(workspace, brain);
  const tools = toolsPerTeam(
    brain.notes,
    new Set(workspace.teams.map((team) => team.id))
  );
  const { state, open, options } = useStateParts<TeamRow>();
  const groups = inCompanyOrder(atlas)
    .filter((region) => region.group !== undefined)
    .map((region): ListGroup<TeamRow> => ({
      key: region.id,
      name: region.name,
      rows: region.notes
        .filter((note) => note.kind === "team")
        .map((team) => ({
          id: team.id,
          name: team.title,
          waiting: isWaiting(team),
          work: region.notes.filter(
            (note) =>
              note.kind === "candidate" &&
              note.path[0] === TEAM_FOLDER &&
              note.path[1] === team.id
          ).length,
          tools: tools.get(team.id) ?? 0,
          open: openUnder(atlas, team.id),
        })),
    }));
  const columns: ListColumn<TeamRow>[] = [
    state,
    {
      key: "work",
      head: i18n._(groupLabel.candidates),
      align: "end",
      cell: (row) => ({ kind: "count", count: row.work }),
    },
    {
      key: "tools",
      head: i18n._(groupLabel.tools),
      align: "end",
      cell: (row) => ({ kind: "count", count: row.tools }),
    },
    open,
  ];
  return (
    <BrainList
      columns={columns}
      filterLabel={t`Which teams to show`}
      groups={groups}
      icon={UsersIcon}
      nameHead={i18n._(kindLabel.team)}
      onSearch={onSearch}
      options={options}
      search={search}
      title={i18n._(groupLabel.teams)}
    />
  );
};

/* ── Pieces of work ────────────────────────────────────────────────────────────────────────────── */

interface WorkRow extends StateRow {
  /** How far its workflow is, in words; not drawn yet too where the reader isn't shown its workflow. */
  drawn: string;
}

/** Every piece of work, under the team whose work it is, with its state, how far its workflow is, and its questions still open. */
export const WorkList = ({ search, onSearch }: ListProps) => {
  const { t, i18n } = useLingui();
  const { brain, workspace } = useBrainData();
  const atlas = atlasOf(workspace, brain);
  const { state, open, options } = useStateParts<WorkRow>();
  const rowOf = (note: Note): WorkRow => {
    const flowId = workspace.candidates.find(
      (each) => each.id === note.id
    )?.workflowId;
    const flow = given(flowId)
      ? workspace.workflows.find((each) => each.id === flowId)
      : undefined;
    // A workflow the reader is not shown reads as not drawn, as on the note page, so nothing hints at it.
    const drawn =
      flow === undefined ? t`Not drawn yet` : i18n._(statusLabel[flow.status]);
    return {
      id: note.id,
      name: note.title,
      waiting: isWaiting(note),
      drawn,
      open: openOn(atlas, note.id),
    };
  };
  // Each team's work under it, in the company's order; then the work no team holds yet.
  const teams = inCompanyOrder(atlas).flatMap((region) =>
    region.notes
      .filter((note) => note.kind === "team")
      .map((team): ListGroup<WorkRow> => ({
        key: team.id,
        name: team.title,
        page: team.id,
        rows: region.notes
          .filter(
            (note) =>
              note.kind === "candidate" &&
              note.path[0] === TEAM_FOLDER &&
              note.path[1] === team.id
          )
          .map(rowOf),
      }))
  );
  const loose = brain.notes.filter(
    (note) => note.kind === "candidate" && !atlas.home.has(note.id)
  );
  const groups: ListGroup<WorkRow>[] = [
    ...teams,
    {
      key: "no-team",
      name: t({
        message: "No team yet",
        context: "the pieces of work no team is named for",
      }),
      rows: loose.map(rowOf),
    },
  ];
  const columns: ListColumn<WorkRow>[] = [
    state,
    {
      key: "drawn",
      head: t({
        message: "In Workflows",
        context:
          "note property: the drawn version of this workflow on the Workflows page",
      }),
      cell: (row) => ({ kind: "words", words: row.drawn }),
    },
    open,
  ];
  return (
    <BrainList
      columns={columns}
      filterLabel={t`Which pieces of work to show`}
      groups={groups}
      icon={WorkflowIcon}
      nameHead={i18n._(kindLabel.candidate)}
      onSearch={onSearch}
      options={options}
      search={search}
      title={i18n._(groupLabel.candidates)}
    />
  );
};

/* ── Tools ─────────────────────────────────────────────────────────────────────────────────────── */

interface ToolRow extends ListRow {
  /** How many teams named it. */
  teams: number;
  /** Whether Grasp reaches it for the reader: a connection they have, one they could make, or none. */
  reach: "connected" | "available" | "none";
  /** The questions about tools alone that name it. */
  open: number;
}

/** What Grasp's reach of a tool is called. */
const useReachWords = (): Record<ToolRow["reach"], string> => {
  const { t } = useLingui();
  return {
    connected: t({ message: "Connected", context: "a tool Grasp can reach" }),
    available: t({
      message: "Can be connected",
      context: "a tool Grasp can reach once connected",
    }),
    none: t`No connector yet`,
  };
};

/** Every tool the teams named, with how many teams named it, whether Grasp can reach it, and the questions still open that name it. */
export const ToolsList = ({
  search,
  onSearch,
  admin,
}: ListProps & { admin: boolean }) => {
  const { t, i18n } = useLingui();
  const { brain, workspace } = useBrainData();
  const atlas = atlasOf(workspace, brain);
  const words = useReachWords();
  // Every row's link says Manage; its name says whose connection, so a list of links tells them apart.
  const manageOf = (tool: string) => ({
    label: t({
      message: "Manage",
      context: "a tool's connection, on the Brain's list of tools",
    }),
    name: t({
      message: `Manage the connection to ${tool}`,
      context:
        "a link on the Brain's list of tools, as a screen reader says it",
    }),
    to: "/connectors" as const,
  });
  const teamIds = new Set(workspace.teams.map((team) => team.id));
  const folder = findFolder(folderTree(brain.notes), "2 Inventory/Tools");
  const folders = folder === undefined ? [] : noteGroups(folder);
  const groups = folders.map((group): ListGroup<ToolRow> => ({
    key: group.key,
    // One group needs no heading.
    ...(folders.length > 1 && group.name !== undefined
      ? { name: group.name }
      : {}),
    rows: group.notes
      .filter((note) => note.kind === "tool")
      .map((note) => {
        const connection = connectionFor(workspace, [note.title]);
        let reach: ToolRow["reach"] = "none";
        if (connection !== undefined) {
          reach = connection.status === "connected" ? "connected" : "available";
        }
        return {
          id: note.id,
          name: note.title,
          teams: new Set(note.links.filter((id) => teamIds.has(id))).size,
          reach,
          open: openAboutTool(atlas, note.id),
        };
      }),
  }));
  const teamsText = ({ teams }: ToolRow): string =>
    teams === 0
      ? t`None yet`
      : t({
          message: plural(teams, { one: "# team", other: "# teams" }),
          context: "how many teams named a tool",
        });
  const columns: ListColumn<ToolRow>[] = [
    {
      key: "teams",
      head: t`Named by`,
      cell: (row) => ({ kind: "words", words: teamsText(row) }),
    },
    {
      key: "reach",
      head: t`Grasp access`,
      cell: (row) => ({
        kind: "words",
        words: words[row.reach],
        // An admin goes to the connectors from a tool Grasp has one for.
        ...(admin && row.reach !== "none" ? { link: manageOf(row.name) } : {}),
      }),
    },
    {
      key: "open",
      head: t`Still open`,
      align: "end",
      cell: (row) => ({ kind: "open", count: row.open }),
    },
  ];
  const options: ListOption<ToolRow>[] = [
    {
      value: "reached",
      label: t`Grasp can reach it`,
      keeps: (row) => row.reach === "connected",
    },
    {
      value: "open",
      label: t`Named in a question still open`,
      keeps: (row) => row.open > 0,
    },
  ];
  return (
    <BrainList
      columns={columns}
      filterLabel={t`Which tools to show`}
      groups={groups}
      icon={AppWindowIcon}
      nameHead={i18n._(kindLabel.tool)}
      onSearch={onSearch}
      options={options}
      search={search}
      title={i18n._(groupLabel.tools)}
    />
  );
};

/* ── Questions ─────────────────────────────────────────────────────────────────────────────────── */

/**
 * Where a question stands. Core sends open, answered or closed today: still open is what
 * brain-counts.ts counts as open, answered is closed with an answer, closed is closed without one.
 * Finer steps (not asked yet, asked, closed without an answer, answer removed) are core's to send:
 * they replace `stepOf` and join `STEPS`, each with its words in `useStepWords`.
 */
type Step = "open" | "answered" | "closed";

/** The steps in the order the list groups them. */
const STEPS: Step[] = ["open", "answered", "closed"];

interface QuestionRow extends ListRow {
  step: Step;
  /** Who can answer it, as a role. */
  owner: string;
  /** Since when it stands where it is: noticed, or answered or closed. */
  since: string;
}

/** What each step is called. */
const useStepWords = (): Record<Step, string> => {
  const { t } = useLingui();
  return {
    open: t`Still open`,
    answered: t({
      message: "Answered",
      context: "a question's step, on the Brain's list of questions",
    }),
    closed: t({
      message: "Closed",
      context: "a question's step, on the Brain's list of questions",
    }),
  };
};

/** Every question the brain asks, open ones under who can answer them, then the answered and the closed. */
export const QuestionsList = ({ search, onSearch }: ListProps) => {
  const { t, i18n } = useLingui();
  const { brain, workspace } = useBrainData();
  const atlas = atlasOf(workspace, brain);
  const steps = useStepWords();
  const byId = new Map(brain.notes.map((note) => [note.id, note]));
  const open = new Set(atlas.open.map((item) => item.noteId));
  const stepOf = (gapId: string, answer: string | undefined): Step => {
    if (open.has(gapId)) {
      return "open";
    }
    return given(answer) ? "answered" : "closed";
  };
  const aboutText = (subjects: string): string =>
    t({ message: `About ${subjects}`, context: "what a question is about" });
  const sources = new Map(
    workspace.sources.map((source) => [source.id, source])
  );
  const rows = workspace.gaps
    .filter((gap) => byId.has(gap.id))
    .map((gap): QuestionRow => {
      const about = subjectsOf(workspace, byId, gap.about).map(
        (id) => byId.get(id)?.title ?? id
      );
      const step = stepOf(gap.id, gap.answer);
      return {
        id: gap.id,
        name: byId.get(gap.id)?.title ?? gap.question,
        ...(about.length === 0 ? {} : { detail: aboutText(formatList(about)) }),
        step,
        owner: gap.owner,
        since: formatDay(
          step === "open"
            ? heardOn(gap, sources.get(gap.sourceId))
            : (gap.closedAt ?? "")
        ),
      };
    });
  const owners = [
    ...new Set(
      rows.filter((row) => row.step === "open").map((row) => row.owner)
    ),
  ];
  const groups: ListGroup<QuestionRow>[] = [
    ...owners.map((owner) => ({
      key: `owner:${owner}`,
      name: t({
        message: `${owner} can answer`,
        context: "a group of questions, under who can answer them",
      }),
      rows: rows.filter((row) => row.step === "open" && row.owner === owner),
    })),
    ...STEPS.filter((step) => step !== "open").map((step) => ({
      key: step,
      name: steps[step],
      rows: rows.filter((row) => row.step === step),
    })),
  ];
  // The board's own questions are no gaps of the brain: the Vision page lists them.
  const board = atlas.open.filter((item) => !byId.has(item.id)).length;
  const columns: ListColumn<QuestionRow>[] = [
    {
      key: "step",
      head: t({
        message: "Step",
        context: "where a question stands: still open, answered or closed",
      }),
      cell: (row) => ({ kind: "words", words: steps[row.step] }),
    },
    {
      key: "since",
      head: t({
        message: "Since",
        context: "since when a question stands where it is",
      }),
      cell: (row) => ({ kind: "words", words: row.since }),
    },
  ];
  const options = STEPS.map((step): ListOption<QuestionRow> => ({
    value: step,
    label: steps[step],
    keeps: (row) => row.step === step,
  }));
  return (
    <BrainList
      columns={columns}
      filterLabel={t`Which questions to show`}
      groups={groups}
      icon={CircleHelpIcon}
      {...(board === 0
        ? {}
        : {
            intro: (
              <TextLink asChild>
                <Link params={{ noteId: "vision" }} to="/brain/$noteId">
                  {t({
                    message: plural(board, {
                      one: "One more question, for the board, is on the Vision page.",
                      other:
                        "# more questions, for the board, are on the Vision page.",
                    }),
                    context:
                      "the Brain's list of questions: where the board's own are",
                  })}
                </Link>
              </TextLink>
            ),
          })}
      nameHead={i18n._(kindLabel.gap)}
      onSearch={onSearch}
      options={options}
      search={search}
      title={i18n._(groupLabel.gaps)}
    />
  );
};

/* ── Sources ───────────────────────────────────────────────────────────────────────────────────── */

interface SourceRow extends ListRow {
  how: RestsOn;
  who: string;
  date: string;
  statements: number;
}

/** How a source came: people said it, a document or an export wrote it, Grasp saw it in use, or a run did it. */
const howItCame = (source: Source): RestsOn => {
  if (source.connection === "pulse") {
    return "seen";
  }
  switch (source.kind) {
    case "interview":
    case "chat": {
      return "said";
    }
    case "document":
    case "import": {
      return "written";
    }
    case "runLog": {
      return "done";
    }
    default: {
      return source.kind satisfies never;
    }
  }
};

/** Every source, under the way it was collected, with how it came, who gave it, its day and what the brain took from it. */
export const SourcesList = ({ search, onSearch }: ListProps) => {
  const { t, i18n } = useLingui();
  const { brain, workspace } = useBrainData();
  const folder = findFolder(folderTree(brain.notes), "Sources");
  const sources = new Map(
    workspace.sources.map((source) => [source.id, source])
  );
  const said = new Map<string, number>();
  for (const statement of workspace.statements) {
    said.set(statement.sourceId, (said.get(statement.sourceId) ?? 0) + 1);
  }
  const groups = (folder === undefined ? [] : noteGroups(folder)).map(
    (group): ListGroup<SourceRow> => ({
      key: group.key,
      ...(group.name === undefined ? {} : { name: group.name }),
      ...(group.page === undefined ? {} : { page: group.page.id }),
      rows: group.notes.flatMap((note) => {
        const source = sources.get(note.id);
        return note.kind !== "source" || source === undefined
          ? []
          : [
              {
                id: note.id,
                name: note.title,
                how: howItCame(source),
                who: source.who ?? "",
                date: formatDay(source.date),
                statements: said.get(note.id) ?? 0,
              },
            ];
      }),
    })
  );
  const columns: ListColumn<SourceRow>[] = [
    {
      key: "how",
      head: t({
        message: "How it came",
        context: "a source: said, written, seen in use or done in a run",
      }),
      cell: (row) => ({ kind: "words", words: i18n._(restsOnKind[row.how]) }),
    },
    // Left out when no source says who gave it, so an empty column takes no room.
    ...(groups.some((group) => group.rows.some((row) => row.who !== ""))
      ? [
          {
            key: "who",
            head: t({
              message: "Who",
              context: "who gave a source, as a role",
            }),
            cell: (row: SourceRow): ListCell => ({
              kind: "words",
              words: row.who,
            }),
          },
        ]
      : []),
    {
      key: "date",
      head: t({ message: "Date", context: "the day a source came in" }),
      cell: (row) => ({ kind: "words", words: row.date }),
    },
    {
      key: "statements",
      head: t`Statements`,
      align: "end",
      cell: (row) => ({ kind: "count", count: row.statements }),
    },
  ];
  const options = (["said", "written", "seen", "done"] as const).map(
    (how): ListOption<SourceRow> => ({
      value: how,
      label: i18n._(restsOnKind[how]),
      keeps: (row) => row.how === how,
    })
  );
  return (
    <BrainList
      columns={columns}
      filterLabel={t`Which sources to show`}
      groups={groups}
      icon={FileDocIcon}
      nameHead={i18n._(kindLabel.source)}
      onSearch={onSearch}
      options={options}
      search={search}
      title={i18n._(groupLabel.sources)}
    />
  );
};
