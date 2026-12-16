/**
 * An organization's Workflows, ported from the prototype
 * (grasplabs/prototype `components/admin/org-workflows.tsx`) and composed
 * as the product composes a page: how many pieces of work stand where, as
 * figures; then every piece of work in one table (a row each on a phone),
 * with how far it is known, how many of the people who do it talked, how
 * many of its steps enough of them described, and how much is still
 * missing, all as the model counts them (`workflowListOf`). The rules
 * that say when one counts as known are behind their own button, and
 * staff change them there; each row counts its work as known by hand, or
 * draws it again from what its people agreed to. Each change is a command
 * to the company's Grasp (commands.tsx).
 *
 * Not here yet, as the prototype has it: a row opening the work's own
 * record (its steps on the canvas, and who described which).
 */
import type { AdminView } from "@grasp-os/shared/admin/admin-view";
import {
  STANDINGS,
  workflowListOf,
} from "@grasp-os/shared/admin/admin-workflows";
import type {
  Standing,
  WorkflowRow,
} from "@grasp-os/shared/admin/admin-workflows";
import {
  SETTLERS,
  STARTING_ORG_RULES,
} from "@grasp-os/shared/admin/onboarding-admin";
import type {
  OrgRules,
  Settler,
} from "@grasp-os/shared/admin/onboarding-admin";
import { orgRulesSchema } from "@grasp-os/shared/onboarding-staff";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import type { BadgeVariant } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { NumberField } from "@grasp-os/ui/components/number-field";
import { Progress } from "@grasp-os/ui/components/progress";
import {
  Section as Part,
  SectionHeader,
} from "@grasp-os/ui/components/section-header";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  Icon,
  SearchIcon,
  SlidersHorizontalIcon,
} from "@grasp-os/ui/lib/icons";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { ActionRows } from "./action-rows.tsx";
import type { ActionColumn } from "./action-rows.tsx";
import { Choice } from "./choice.tsx";
import { CommandMenu } from "./command-menu.tsx";
import { CommandFailure, useCommand } from "./commands.tsx";

const styles = stylex.create({
  // The page's parts, a step further apart than the lines within each.
  parts: { display: "flex", flexDirection: "column", gap: space["10"] },
  part: { display: "flex", flexDirection: "column", gap: space["4"] },
  // The filters, on one line that wraps on a phone.
  filters: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  // The search takes the row on a phone, and a field's width beside the filters on a wider screen.
  search: { width: { default: "100%", [media.sm]: "14rem" } },
  team: { width: { default: "100%", [media.sm]: "12rem" } },
  // How many it shows, and the way back to all of them.
  shown: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
  },
  // So many of so many: the figure, then a thin bar.
  meter: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    minWidth: "9rem",
  },
  meterFigure: { flexShrink: 0, width: "3.5rem" },
  meterBar: { flexGrow: 1 },
  numberField: { width: "7rem" },
  form: { display: "flex", flexDirection: "column", gap: space["5"] },
  // The dialog's form holds its body and footer: it shrinks with the
  // dialog so its body scrolls and its buttons stay in sight.
  dialogForm: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  settles: { width: "100%", maxWidth: "18rem" },
});

const all = "all";

/** With more workflows than this, the list can be searched and narrowed by standing and team. */
const FILTER_FROM = 5;

/** Each standing in words, as the figures, the list and its filter say it. */
const standingWords: Record<Standing, string> = {
  known: "Known",
  nearly: "Nearly there",
  mapping: "Mapping",
  blocked: "Conflicting accounts",
};

/** Each standing as a Badge: green once known, amber while it waits on a difference. */
const standingTones: Record<Standing, BadgeVariant> = {
  known: "success",
  nearly: "info",
  mapping: "default",
  blocked: "warning",
};

/** What each standing's figure says under it. */
const standingLines: Record<Standing, string> = {
  known: "Enough people described every step",
  nearly: "Close to fully mapped",
  mapping: "Still being described in interviews",
  blocked: "People describe steps differently",
};

const percent = new Intl.NumberFormat("en", {
  style: "percent",
  maximumFractionDigits: 1,
});

const settlerWords: Record<Settler, string> = {
  owner: "Workflow owner",
  lead: "Team lead",
  sponsor: "Sponsor",
};

/** So many of so many. */
const of = (count: number, total: number): string => `${count} of ${total}`;

/** One for one, many for the rest. */
const plural = (count: number, one: string, other: string): string =>
  count === 1 ? one : other;

/**
 * What a piece of work still lacks, in words. Known or not, the count is
 * everything `missingOf` names (people still to talk, steps, numbers and
 * questions), so it is never called questions alone.
 */
const lackingWords = ({ missing }: WorkflowRow): string =>
  missing === 0
    ? "Nothing missing"
    : `${missing} ${plural(missing, "item", "items")} missing`;

/** So many of so many, as a number and a thin bar; nothing to count says so. */
const Meter = ({
  value,
  total,
  label,
}: {
  value: number;
  total: number;
  label: string;
}) => {
  if (total === 0) {
    return (
      <Text color="muted" size="sm">
        None yet
      </Text>
    );
  }
  return (
    <span {...stylex.props(styles.meter)}>
      <span {...stylex.props(styles.meterFigure)}>{of(value, total)}</span>
      <Progress
        aria-label={label}
        getAriaValueText={() => of(value, total)}
        max={total}
        style={styles.meterBar}
        value={Math.min(value, total)}
      />
    </span>
  );
};

/** One rule as a number field: what it is and why, with its bounds. */
const RuleField = ({
  label,
  description,
  value,
  min,
  max,
  step = 1,
  onChange,
}: {
  label: string;
  description: string;
  value: number;
  min: number;
  max: number;
  /** A share in percent takes one decimal; counts stay whole. */
  step?: number;
  onChange: (value: number) => void;
}) => (
  <Field>
    <FieldLabel>{label}</FieldLabel>
    <NumberField
      max={max}
      min={min}
      // An emptied field is no number, which the rules' check refuses.
      onValueChange={(next) => {
        onChange(next ?? Number.NaN);
      }}
      step={step}
      style={styles.numberField}
      value={Number.isNaN(value) ? null : value}
    />
    <FieldDescription>{description}</FieldDescription>
  </Field>
);

/**
 * The rules that say when a workflow counts as known at this
 * organization, as they stand, for staff to change. Every organization
 * starts with the same values, and can go back to them.
 */
const Rules = ({
  clientId,
  rules,
  open,
  onOpenChange,
}: {
  clientId: string;
  rules: OrgRules;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  const { busy, failure, give } = useCommand(clientId);
  const [draft, setDraft] = useState<OrgRules>(rules);
  const set = (change: Partial<OrgRules>) => {
    setDraft({ ...draft, ...change });
  };
  const parsed = orgRulesSchema.safeParse(draft);
  const starting = JSON.stringify(rules) === JSON.stringify(STARTING_ORG_RULES);
  const save = async (next: OrgRules | null): Promise<void> => {
    if (await give({ type: "onboarding.rules", payload: { rules: next } })) {
      onOpenChange(false);
    }
  };
  const fewer = draft.people - 1;
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Workflow completion rules</DialogTitle>
          <DialogDescription>
            Applies to this organization only. Every organization starts with
            the same defaults.
          </DialogDescription>
        </DialogHeader>
        <form
          {...stylex.props(styles.dialogForm)}
          onSubmit={(event) => {
            event.preventDefault();
            if (parsed.success) {
              void save(parsed.data);
            }
          }}
        >
          <DialogBody>
            <div {...stylex.props(styles.form)}>
              <RuleField
                description={`People who do the work themselves, or ${fewer} plus a document, log or example. A team lead’s estimate doesn’t count.`}
                label="People per step"
                max={10}
                min={1}
                onChange={(people) => {
                  set({ people });
                }}
                value={draft.people}
              />
              <RuleField
                description="Approved interviews required before evaluating completion. Below this, the workflow stays in mapping."
                label="Minimum interviews before checking"
                max={30}
                min={1}
                onChange={(minInterviews) => {
                  set({ minInterviews });
                }}
                value={draft.minInterviews}
              />
              <RuleField
                description="How many recent interviews are checked for new facts."
                label="Recent interviews reviewed"
                max={10}
                min={1}
                onChange={(run) => {
                  set({ run });
                }}
                value={draft.run}
              />
              <RuleField
                description={`Mapping stops once recent interviews add less than this share of new facts, since further interviews mostly repeat what’s known. Currently ${percent.format(draft.stopShare)}.`}
                label="Saturation threshold (%)"
                max={100}
                min={0}
                onChange={(share) => {
                  set({ stopShare: share / 100 });
                }}
                step={0.1}
                value={Math.round(draft.stopShare * 1000) / 10}
              />
              <RuleField
                description="After this many interviews without settling, Stephen asks the team lead to split it into separate workflows."
                label="Max interviews before splitting"
                max={50}
                min={1}
                onChange={(maxInterviews) => {
                  set({ maxInterviews });
                }}
                value={draft.maxInterviews}
              />
              <Field style={styles.settles}>
                <FieldLabel>Who resolves conflicts</FieldLabel>
                <Choice
                  items={SETTLERS.map((each) => ({
                    value: each,
                    label: settlerWords[each],
                  }))}
                  label="Resolved by"
                  onValueChange={(value) => {
                    const settles = SETTLERS.find((each) => each === value);
                    if (settles !== undefined) {
                      set({ settles });
                    }
                  }}
                  value={draft.settles}
                />
                <FieldDescription>
                  Most differences are valid variations by case, office or date.
                  Only unexplained conflicts need someone to resolve them.
                </FieldDescription>
              </Field>
              {parsed.success ? null : (
                <Alert live="polite" variant="warning">
                  <AlertDescription>
                    One or more values are out of range.
                  </AlertDescription>
                </Alert>
              )}
              <CommandFailure failure={failure} />
            </div>
          </DialogBody>
          <DialogFooter>
            {starting ? null : (
              <Button
                disabled={busy}
                onClick={() => {
                  void save(null);
                }}
                type="button"
                variant="outline"
              >
                Reset to defaults
              </Button>
            )}
            <Button disabled={busy || !parsed.success} type="submit">
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

/** One piece of work as the list says it: its row, its team's name, and the company it is for. */
interface WorkLine {
  row: WorkflowRow;
  team: string;
  clientId: string;
}

/** Where a piece of work stands, as a Badge: counted by hand says so. */
const StageBadge = ({ line }: { line: WorkLine }) => {
  const { work, standing } = line.row;
  return (
    <Badge variant={work.byHand ? "success" : standingTones[standing]}>
      {work.byHand ? "Marked known by Grasp" : standingWords[standing]}
    </Badge>
  );
};

const workColumns: readonly ActionColumn<WorkLine>[] = [
  { id: "team", head: "Team", cell: ({ team }) => team },
  {
    id: "stage",
    head: "Status",
    cell: (line) => <StageBadge line={line} />,
  },
  {
    id: "talked",
    head: "Interviewed",
    cell: ({ row }) => (
      <Meter
        label={`${row.work.work.name}: people interviewed`}
        total={row.work.doers}
        value={row.work.approved}
      />
    ),
    fact: ({ row }) =>
      row.work.doers === 0 ? null : of(row.work.approved, row.work.doers),
  },
  {
    id: "steps",
    head: "Steps described",
    cell: ({ row }) => (
      <Meter
        label={`${row.work.work.name}: steps described`}
        total={row.work.steps}
        value={row.work.evidenced}
      />
    ),
    fact: ({ row }) =>
      row.work.steps === 0 ? null : of(row.work.evidenced, row.work.steps),
  },
  {
    id: "missing",
    head: "Open items",
    cell: ({ row }) => lackingWords(row),
  },
];

/** What Grasp can do for one workflow, in its row's menu: count it as known by hand, or stop; draw it again. */
const workActions = ({ row, clientId }: WorkLine) => {
  const { id, byHand, work } = row.work;
  return (
    <CommandMenu
      clientId={clientId}
      items={[
        {
          words: byHand ? "Remove known status" : "Mark as known",
          command: {
            type: "onboarding.count_as_known",
            payload: { work: id, counted: !byHand },
          },
        },
        {
          words: "Redraw workflow",
          command: { type: "onboarding.draw_again", payload: { work: id } },
        },
      ]}
      label={`Actions for ${work.name}`}
    />
  );
};

/** How many pieces of work stand where: one figure a standing, of all of them. */
const Figures = ({
  counts,
  total,
}: {
  counts: Record<Standing, number>;
  total: number;
}) => (
  <StatGroup aria-label={`Status across all ${total} workflows`} columns={4}>
    {STANDINGS.toReversed().map((standing) => (
      <Stat
        change={standingLines[standing]}
        key={standing}
        label={standingWords[standing]}
        value={of(counts[standing], total)}
        variant={
          standing === "blocked" && counts.blocked > 0 ? "warning" : "default"
        }
      />
    ))}
  </StatGroup>
);

/** The rows that hold work up first: by standing (`STANDINGS`), then the most still missing. */
const byPriority = (a: WorkflowRow, b: WorkflowRow): number =>
  STANDINGS.indexOf(a.standing) - STANDINGS.indexOf(b.standing) ||
  b.missing - a.missing;

/**
 * The section for `view`. Until the company's core draws the work from
 * its interviews at all (`view.unknown.works`), there is no work to list,
 * and the section says it isn't known yet rather than that none was found.
 * Once there is: the figures over all of it, then the list, what holds
 * work up first. A list longer than a glance is searched by name and
 * narrowed by standing and team; what it shows is counted against all.
 */
export const OrgWorkflows = ({
  view,
  clientId,
}: {
  view: AdminView;
  clientId: string;
}) => {
  const [team, setTeam] = useState<string>(all);
  const [standing, setStanding] = useState<Standing | typeof all>(all);
  const [query, setQuery] = useState("");
  const [rulesOpen, setRulesOpen] = useState(false);

  if (view.works.length === 0) {
    let none = "A team’s workflows appear here once its team lead names them.";
    if (view.unknown.works) {
      none =
        "Not available yet: this organization’s Grasp doesn’t extract workflows from interviews yet.";
    } else if (view.told) {
      none =
        "No workflows found yet. Workflows appear here as interviews come in.";
    }
    return (
      <Empty align="start" size="sm">
        <EmptyHeader>
          <EmptyTitle>No workflows yet</EmptyTitle>
          <EmptyDescription>{none}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  const list = workflowListOf(view);
  const rows = list.rows.toSorted(byPriority);
  // A short list is read whole: its filters come once it is long.
  const filtered = rows.length > FILTER_FROM;
  const teamNames = new Map(
    view.teams.map((each) => [each.team.id, each.team.name])
  );
  const teams = [
    { value: all, label: "All teams" },
    ...view.teams
      .filter((each) => rows.some((row) => row.work.team === each.team.id))
      .map((each) => ({ value: each.team.id, label: each.team.name })),
  ];
  const wanted = query.trim().toLowerCase();
  const shown = rows.filter(
    (row) =>
      (team === all || row.work.team === team) &&
      (standing === all || row.standing === standing) &&
      (wanted === "" || row.work.work.name.toLowerCase().includes(wanted))
  );
  const filters = [
    { value: all, label: `All ${rows.length}` },
    ...STANDINGS.filter((each) => list.counts[each] > 0).map((each) => ({
      value: each,
      label: `${standingWords[each]} ${list.counts[each]}`,
    })),
  ];
  const narrowed = team !== all || standing !== all || wanted !== "";
  const clear = () => {
    setTeam(all);
    setStanding(all);
    setQuery("");
  };

  return (
    <div {...stylex.props(styles.parts)}>
      <Figures counts={list.counts} total={rows.length} />
      <Part aria-labelledby="work">
        <SectionHeader
          actions={
            <Button
              onClick={() => {
                setRulesOpen(true);
              }}
              size="sm"
              variant="outline"
            >
              <Icon icon={SlidersHorizontalIcon} />
              Completion rules
            </Button>
          }
          description="Workflows named by team leads, with items needing attention first."
          id="work"
          title="Workflows"
          variant="group"
        />
        <div {...stylex.props(styles.part)}>
          {filtered ? (
            <div {...stylex.props(styles.filters)}>
              <InputGroup style={styles.search}>
                <InputGroupInput
                  aria-label="Search workflows"
                  onChange={(event) => {
                    setQuery(event.target.value);
                  }}
                  placeholder="Search by name"
                  type="search"
                  value={query}
                />
                <InputGroupAddon>
                  <Icon icon={SearchIcon} />
                </InputGroupAddon>
              </InputGroup>
              <ToggleGroup
                aria-label="Filter by status"
                onValueChange={(value) => {
                  const [next] = value;
                  setStanding(STANDINGS.find((each) => each === next) ?? all);
                }}
                size="sm"
                value={[standing]}
              >
                {filters.map((each) => (
                  <ToggleGroupItem key={each.value} value={each.value}>
                    {each.label}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
              {teams.length > 2 ? (
                <span {...stylex.props(styles.team)}>
                  <Choice
                    items={teams}
                    label="Team"
                    onValueChange={setTeam}
                    size="sm"
                    value={team}
                  />
                </span>
              ) : null}
            </div>
          ) : null}
          {filtered ? (
            <div {...stylex.props(styles.shown)}>
              <span aria-live="polite">
                <Text color="muted" size="sm">
                  {`Showing ${of(shown.length, rows.length)} workflows`}
                </Text>
              </span>
              {narrowed && shown.length > 0 ? (
                <Button onClick={clear} size="sm" variant="ghost">
                  Clear filters
                </Button>
              ) : null}
            </div>
          ) : null}
          {shown.length === 0 ? (
            <Empty align="start" size="sm">
              <EmptyHeader>
                <EmptyTitle>No matching workflows</EmptyTitle>
                <EmptyDescription>
                  Try a different name, status or team.
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button onClick={clear} size="sm" variant="outline">
                  Clear filters
                </Button>
              </EmptyContent>
            </Empty>
          ) : (
            // A piece of work opens nothing of its own yet: each row holds what Grasp can do for it.
            <ActionRows
              actions={workActions}
              actionsHead="Actions"
              columns={workColumns}
              label="Workflows"
              name={({ row }) => row.work.work.name}
              nameHead="Workflow"
              rowKey={({ row }) => row.work.id}
              rows={shown.map((row) => ({
                row,
                team: teamNames.get(row.work.team) ?? "",
                clientId,
              }))}
            />
          )}
        </div>
      </Part>
      {rulesOpen ? (
        <Rules
          clientId={clientId}
          onOpenChange={setRulesOpen}
          open={rulesOpen}
          rules={view.state.rules}
        />
      ) : null}
    </div>
  );
};
