import { errorCodeOf } from "@grasp-os/shared/errors";
import type {
  Opportunity,
  OpportunityBasis,
  OpportunityDecision,
  OpportunityForm,
  SeenRoutine,
  SeenStep,
} from "@grasp-os/shared/opportunities";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyHeader,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupClear,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import {
  SidePanel,
  SidePanelContent,
  SidePanelSection,
} from "@grasp-os/ui/components/side-panel";
import { Text } from "@grasp-os/ui/components/text";
import {
  AppWindowIcon,
  CableIcon,
  Icon,
  SearchIcon,
  SparklesIcon,
  WorkflowIcon,
  ZapIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouteContext } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import type { ReactNode, Ref } from "react";

import { useNewChat } from "../chat/use-new-chat.ts";
import type { CoreConnection } from "../core/core-connection.ts";
import {
  changeFailureText,
  CoreDroppedError,
} from "../core/core-dropped-error.ts";
import type { Loaded } from "../core/load-from-core.tsx";
import { useCore } from "../core/use-core.ts";
import { ErrorText } from "../errors/error-text.tsx";
import { formatDate, formatList } from "../format.ts";
import { PagePanel, PagePanelHeader } from "../frame/page-panel.tsx";
import { NotLoadedState } from "../frame/page-states.tsx";
import { PillTabs } from "../frame/pill-tabs.tsx";
import type { PillTab } from "../frame/pill-tabs.tsx";
import { OpportunitiesFrame } from "./opportunities-frame.tsx";
import {
  formFilters,
  hoursOf,
  inOpenTab,
  matchesOpportunity,
} from "./opportunities-view.ts";
import type { FormFilter, OpportunitiesTab } from "./opportunities-view.ts";
import {
  briefOf,
  observedEvidence,
  observedProposal,
  onlySeen,
  titleOf,
} from "./opportunity-drafts.ts";
import { OpportunityFigures } from "./opportunity-figures.tsx";

// Opportunities (GRA-1750): what Grasp could automate or improve, from how
// the company's teams describe their work and sequences of actions recorded
// for at least five teammates (GRA-1764), for admins. Built in the family of Brain ›
// Sources: pill tabs and search laid out by their own width, calm flat rows
// with hairlines only (what · for whom, saving, and one clear action at wide
// widths; full wrapping name and saving alone on narrow screens where the row
// opens the sheet), direct chat start via `useNewChat("page")` (or drafting a
// skill / opening the covered App; any row that cannot be started stays
// focusable with a one-line tooltip saying why), and full evidence opening in
// the page's side panel (`frame/page-panel.tsx`). Core holds every rule
// (opportunities/opportunities.ts): the page only asks.

/** Below this list width, the row drops its icon tile, team and button so the full name wraps beside its hours. */
const ROW_NARROW = "@container (width < 36rem)";

type VisibilityChange =
  | "hide"
  | "solved"
  | "restore"
  | NonNullable<Opportunity["previouslySolved"]>;

/** Hides `opportunity` for every admin, or shows it again; why not, when it wasn't. */
const acting = async (
  core: CoreConnection,
  { routine, evidence, dismissal }: Opportunity,
  change: VisibilityChange
): Promise<OpportunityDecision | null> =>
  await core.withSession(async (session) => {
    if (typeof change === "object") {
      await session.opportunities.restore({
        routine,
        evidence: change.evidence,
        id: change.id,
        reason: "solved",
      });
      return null;
    }
    if (change === "restore") {
      if (dismissal) {
        await session.opportunities.restore({
          routine,
          evidence,
          ...dismissal,
        });
      }
      return null;
    }
    return await session.opportunities.dismiss({
      routine,
      evidence,
      ...(change === "solved" ? { reason: change } : {}),
    });
  });

/**
 * Has the route read the page again: done however it went, as the page
 * shows what the route read (a read that failed says so itself).
 * Outside the page, as the React Compiler can't compile `try`.
 */
const readAgain = async (reread: () => Promise<void>): Promise<void> => {
  try {
    await reread();
  } catch {
    // The page shows the route's last read, which says why.
  }
};

/** Where focus goes as the detail panel closes: its row's place, and what opened it. */
interface Back {
  /** Its row's place in the list; -1 where it has none. */
  at: number;
  opener: Element | null;
}

/**
 * Where focus goes back to as an opportunity closes (`back`): the row in its
 * place (the last where it was last); else what opened it while connected;
 * else the page's heading.
 */
const backTarget = (
  back: Back,
  listed: HTMLElement | null,
  heading: HTMLElement | null
): HTMLElement | null => {
  const rows = [
    ...(listed?.querySelectorAll<HTMLElement>("[data-row-press]") ?? []),
  ];
  const row =
    back.at === -1 ? undefined : rows[Math.min(back.at, rows.length - 1)];
  const opener =
    back.opener instanceof HTMLElement && back.opener.isConnected
      ? back.opener
      : undefined;
  return row ?? opener ?? heading;
};

const styles = stylex.create({
  // The search at the pills' end: takes the room left, never the pills' own;
  // on a phone, from the start across the full width. Matches Brain › Sources.
  toolbar: {
    display: "flex",
    flexWrap: "wrap",
    flexGrow: 1,
    flexBasis: 0,
    justifyContent: { default: "flex-end", [media.maxSm]: "flex-start" },
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
  },
  search: {
    flexGrow: 1,
    maxWidth: { default: "18rem", [media.maxSm]: "none" },
  },
  // Body under the pill bar: calm spacing matching Brain › Sources.
  body: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    paddingBlockStart: space["5"],
    minWidth: 0,
  },
  // The list measures itself so wide rows keep icon · title · team · hours · button
  // on one line, while narrow rows (390px) show the whole wrapping name and hours alone.
  listRoom: {
    containerType: "inline-size",
    minWidth: 0,
  },
  // Hidden on narrow lists where the whole row opens the sheet (which holds the action).
  // Repeats ItemMedia and ItemActions' own `display: "flex"` at wide widths so StyleX
  // does not unset it (a `default: null` strips their flex centring).
  hideNarrow: {
    display: { default: "flex", [ROW_NARROW]: "none" },
  },
  // Keeps the row's content from forcing the hours onto a second line on 390px.
  rowContent: { flexBasis: 0 },
  rowLine: {
    display: "flex",
    alignItems: "baseline",
    columnGap: space["1"],
    minWidth: 0,
    overflow: { default: "hidden", [ROW_NARROW]: "visible" },
    whiteSpace: { default: "nowrap", [ROW_NARROW]: "normal" },
  },
  rowName: {
    minWidth: 0,
    overflow: { default: "hidden", [ROW_NARROW]: "visible" },
    textOverflow: { default: "ellipsis", [ROW_NARROW]: "clip" },
    whiteSpace: { default: "nowrap", [ROW_NARROW]: "normal" },
  },
  rowSep: {
    display: { default: "inline", [ROW_NARROW]: "none" },
    flexShrink: 0,
    fontWeight: font.weightNormal,
    color: colors.mutedForeground,
  },
  rowWho: {
    display: { default: "inline", [ROW_NARROW]: "none" },
    flexShrink: 0,
    maxWidth: "40%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontWeight: font.weightNormal,
    color: colors.mutedForeground,
  },
  rowSaving: {
    flexShrink: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    whiteSpace: "nowrap",
    fontVariantNumeric: "tabular-nums",
  },
  // One-line undo strip after hiding an opportunity.
  undoRow: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  // Inside the side panel: aligned with SidePanel's inset, matching Sources.
  panelBody: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    paddingBlock: space["3"],
    paddingInline: space.sidePanelPadding,
  },
  panelActions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    paddingBlockStart: space["4"],
    paddingBlockEnd: space["1"],
    paddingInline: space.sidePanelPadding,
  },
  words: { display: "flex", flexDirection: "column", gap: space["1"] },
  inlineRow: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  // A routine's steps, numbered.
  steps: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    margin: 0,
    paddingInlineStart: space["5"],
    listStyleType: "decimal",
  },
  plain: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  start: { alignSelf: "flex-start" },
});

/** Icon for what Grasp proposes an opportunity could become. */
const formIconOf = (form: OpportunityForm | null): IconData => {
  if (form === "workflow") {
    return WorkflowIcon;
  }
  if (form === "app" || form === "change") {
    return AppWindowIcon;
  }
  if (form === "skill") {
    return ZapIcon;
  }
  if (form === "connection") {
    return CableIcon;
  }
  return SparklesIcon;
};

/** What Grasp proposes, as a short label. */
const useFormLabel = (): ((opportunity: Opportunity) => string) => {
  const { t } = useLingui();
  const labels: Record<OpportunityForm, string> = {
    workflow: t({
      message: "A workflow",
      context: "what an opportunity could become",
    }),
    app: t({
      message: "An App",
      context: "what an opportunity could become",
    }),
    skill: t({
      message: "A skill",
      context: "what an opportunity could become",
    }),
    change: t({
      message: "A change to an existing App",
      context: "what an opportunity could become",
    }),
    connection: t({
      message: "A connection only",
      context: "what an opportunity could become",
    }),
  };
  return (opportunity) => {
    if (onlySeen(opportunity) && opportunity.form === null) {
      return "";
    }
    const { form } = opportunity;
    return form === null ? t`Nothing proposed yet` : labels[form];
  };
};

/** Short weekly saving for the one-line row: whole hours (or under an hour), or cases when hours are unknown. */
const useRowSaving = (): ((opportunity: Opportunity) => string | undefined) => {
  const { t } = useLingui();
  return (opportunity) => {
    if (onlySeen(opportunity)) {
      const steps = opportunity.seen.steps.length;
      return t`${plural(steps, { one: "# observed step", other: "# observed steps" })}`;
    }
    const hours = hoursOf(opportunity.hoursPerWeek);
    let label: string | undefined;
    if (hours === "under") {
      label = t({
        message: "<1 hr/wk",
        context: "short weekly time saving on an opportunity row",
      });
    } else if (hours !== undefined) {
      label = t({
        message: plural(hours, {
          one: "~# hr/wk",
          other: "~# hrs/wk",
        }),
        context: "short weekly time saving on an opportunity row",
      });
    } else if (opportunity.casesPerWeek !== null) {
      const cases = Math.max(1, Math.round(opportunity.casesPerWeek));
      label = t({
        message: plural(cases, {
          one: "# case/wk",
          other: "# cases/wk",
        }),
        context: "short weekly case count on an opportunity row",
      });
    }
    return label;
  };
};

/** Full weekly hours summary for the detail panel header, rebuilt from the demo's wording. */
const useHoursSummary = (): ((
  hoursPerWeek: number | null
) => string | undefined) => {
  const { t } = useLingui();
  return (hoursPerWeek) => {
    const hours = hoursOf(hoursPerWeek);
    let summary: string | undefined;
    if (hours === "under") {
      summary = t`Under an hour a week`;
    } else if (hours !== undefined) {
      summary = t`${plural(hours, {
        one: "About # hour a week",
        other: "About # hours a week",
      })}`;
    }
    return summary;
  };
};

/** Where an opportunity's evidence comes from. */
const BasisText = ({ basis }: { basis: OpportunityBasis }) => {
  if (basis === "observed") {
    return <Trans>Seen in the team&apos;s activity.</Trans>;
  }
  if (basis === "both") {
    return (
      <Trans>
        The team’s interviews and activity have at least one system in common.
      </Trans>
    );
  }
  return <Trans>Described in the team&apos;s interviews.</Trans>;
};

/** How long after the step before one comes, as people take it. */
const AfterText = ({ hours }: { hours: number }) => {
  const { t } = useLingui();
  return hours === 0
    ? t`Within the hour of the step before`
    : t`${plural(hours, {
        one: "# hour after the step before",
        other: "# hours after the step before",
      })}`;
};

/** One step seen, with when it comes and whether it may have side effects in another system. */
const SeenStepItem = ({
  seen: { system, step, hoursAfter, possibleCrossSystemEffect },
}: {
  seen: SeenStep;
}) => (
  <li>
    <span {...stylex.props(styles.inlineRow)}>
      <Text as="span" size="sm">
        <Trans context="a system and a step taken in it">
          {system}: {step}
        </Trans>
      </Text>
      {possibleCrossSystemEffect ? (
        <Badge size="sm">
          <Trans>Action in another system may have side effects</Trans>
        </Badge>
      ) : null}
    </span>
    {hoursAfter === null ? null : (
      <Text size="xs" color="muted">
        <AfterText hours={hoursAfter} />
      </Text>
    )}
  </li>
);

/** What was seen of a routine in activity: its steps, and what some do instead. */
const SeenDetails = ({ seen }: { seen: SeenRoutine }) => {
  const { i18n } = useLingui();
  return (
    <>
      <Text size="sm" color="muted">
        {i18n._(observedEvidence)}
      </Text>
      {seen.repeated ? (
        <Text size="sm">
          <Trans>
            At least five teammates completed this sequence more than once.
          </Trans>
        </Text>
      ) : null}
      <ol {...stylex.props(styles.steps)}>
        {seen.steps.map((step, at) => (
          <SeenStepItem key={`${at}:${step.system}:${step.step}`} seen={step} />
        ))}
      </ol>
      {seen.variants.length === 0 ? null : (
        <ul {...stylex.props(styles.plain)}>
          {seen.variants.map(({ after, system, step }) => {
            const position = after + 1;
            return (
              <li key={`${after}:${system}:${step}`}>
                <Text size="sm" color="muted">
                  <Trans>
                    After step {position}, some go to {system}: {step}
                  </Trans>
                </Text>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
};

/** Whether `differs` has something to say (wait until a proposal names systems when nothing was seen-only). */
const hasDiffers = (differs: Opportunity["differs"]): boolean =>
  differs !== null &&
  (differs.toldOnly !== null || differs.seenOnly.length > 0);

/** Where what a team described and what it was seen doing differ, by system. */
const DiffersText = ({
  differs,
}: {
  differs: NonNullable<Opportunity["differs"]>;
}) => {
  const seenOnly = formatList(differs.seenOnly);
  const toldOnlyList = differs.toldOnly ?? [];
  const toldOnly = formatList(toldOnlyList);
  if (
    differs.toldOnly !== null &&
    differs.seenOnly.length === 0 &&
    toldOnlyList.length === 0
  ) {
    return (
      <Text size="sm">
        <Trans>
          What was described and what was seen use the same systems.
        </Trans>
      </Text>
    );
  }
  return (
    <div {...stylex.props(styles.words)}>
      {differs.seenOnly.length === 0 ? null : (
        <Text size="sm">
          <Trans>Seen, but not described: {seenOnly}.</Trans>
        </Text>
      )}
      {toldOnlyList.length === 0 ? null : (
        <Text size="sm">
          <Trans>Described, but not seen: {toldOnly}.</Trans>
        </Text>
      )}
    </div>
  );
};

type Start = ReturnType<typeof useNewChat>["start"];

/** Why an opportunity without a buildable chat/editor path cannot be started. */
const useCannotStartReason = (): ((opportunity: Opportunity) => string) => {
  const { t } = useLingui();
  return (opportunity) => {
    if (opportunity.form === "connection") {
      if (opportunity.setup.length > 0) {
        const systems = formatList(opportunity.setup);
        return t`Connect ${systems} first.`;
      }
      return t`This only needs a connection.`;
    }
    return t`Grasp hasn't proposed how to build this yet.`;
  };
};

/**
 * One clear action for an opportunity:
 * - Activity alone: explore the observed actions in a regular chat.
 * - Workflow or App: starts a new chat immediately with the first prompt sent (`useNewChat("page")`).
 * - Skill: opens Brain › Skills pre-filled with the skill draft.
 * - Change to an existing App: opens that App (core drops any change with no known App into no proposal).
 * - Anything else (unproposed, connection-only, or blocked chat): stays focusable and says why on hover and focus.
 */
const OpportunityAction = ({
  opportunity,
  start,
  compact = false,
}: {
  opportunity: Opportunity;
  start: Start;
  /** Short one-word label for narrow 1-line rows; full explicit label inside the panel. */
  compact?: boolean;
}) => {
  const { t, i18n } = useLingui();
  const cannotStartReason = useCannotStartReason();
  const { form, routine, covers } = opportunity;
  const title = titleOf(opportunity, i18n.locale);
  const variant = compact ? "outline" : "default";
  const startName = compact
    ? t({
        message: `Start: “${title}”`,
        context: "starts building an opportunity in chat, named for it",
      })
    : undefined;
  const startLabel = compact
    ? t({
        message: "Start",
        context: "starts building an opportunity in chat",
      })
    : t`Start chat`;

  const explore = onlySeen(opportunity);
  const make =
    !explore && (form === "workflow" || form === "app")
      ? { kind: form }
      : undefined;
  if (explore || make !== undefined) {
    const blocked = start.reason !== undefined;
    return (
      <Button
        aria-label={
          explore && compact ? t`Explore in chat: “${title}”` : startName
        }
        disabled={blocked}
        focusableWhenDisabled={blocked}
        size="sm"
        tooltip={start.reason}
        type="button"
        variant={variant}
        onClick={() => start.send?.(briefOf(opportunity, i18n), make)}
      >
        {explore ? t`Explore in chat` : startLabel}
      </Button>
    );
  }

  if (form === "skill") {
    const named = compact
      ? t({
          message: `Draft: “${title}”`,
          context: "drafts a skill from an opportunity, named for it",
        })
      : undefined;
    const label = compact
      ? t({
          message: "Draft",
          context: "drafts a skill from an opportunity",
        })
      : t({
          message: "Draft skill",
          context: "drafts a skill from an opportunity",
        });
    return (
      <Button aria-label={named} asChild size="sm" variant={variant}>
        <Link search={{ opportunity: routine }} to="/brain/skills">
          {label}
        </Link>
      </Button>
    );
  }

  if (form === "change" && covers !== null) {
    const app = covers.name;
    const named = compact
      ? t({
          message: `Open: “${app}”`,
          context:
            "opens the App that already covers an opportunity, named for it",
        })
      : undefined;
    const label = compact
      ? t({
          message: "Open",
          context: "opens the App that already covers an opportunity",
        })
      : t`Open App`;
    return (
      <Button aria-label={named} asChild size="sm" variant={variant}>
        <Link params={{ app: covers.app }} to="/apps/$app">
          {label}
        </Link>
      </Button>
    );
  }

  return (
    <Button
      aria-label={startName}
      disabled
      focusableWhenDisabled
      size="sm"
      tooltip={cannotStartReason(opportunity)}
      type="button"
      variant="outline"
    >
      {startLabel}
    </Button>
  );
};

/** One opportunity as a single calm row: icon, what · for whom, saving, and one clear action. */
const OpportunityRow = ({
  opportunity,
  active,
  busy,
  start,
  saving,
  onOpen,
  onRestore,
}: {
  opportunity: Opportunity;
  active: boolean;
  busy: boolean;
  start: Start;
  saving: string | undefined;
  onOpen: () => void;
  onRestore: () => void;
}) => {
  const { t, i18n } = useLingui();
  const { identity } = useRouteContext({ from: "/_shell" });
  const title = titleOf(opportunity, i18n.locale);
  const { teamName } = opportunity;
  return (
    <Item active={active} onClick={onOpen} size="sm">
      <ItemMedia style={styles.hideNarrow} variant="icon">
        <Icon icon={formIconOf(opportunity.form)} />
      </ItemMedia>
      <ItemContent style={styles.rowContent}>
        <ItemTitle>
          <span {...stylex.props(styles.rowLine)}>
            <span {...stylex.props(styles.rowName)}>{title}</span>
            {teamName === undefined ? null : (
              <>
                {" "}
                <span aria-hidden="true" {...stylex.props(styles.rowSep)}>
                  ·
                </span>
                <span {...stylex.props(styles.rowWho)}>{teamName}</span>
              </>
            )}
          </span>
        </ItemTitle>
      </ItemContent>
      {saving === undefined ? null : (
        <span {...stylex.props(styles.rowSaving)}>{saving}</span>
      )}
      {identity.staff && opportunity.dismissed ? null : (
        <ItemActions style={styles.hideNarrow}>
          {opportunity.dismissed ? (
            <Button
              aria-label={t({
                message: `Show again: “${title}”`,
                context:
                  "shows a hidden opportunity again for every admin, named for it",
              })}
              disabled={busy || !opportunity.dismissal}
              onClick={onRestore}
              size="sm"
              type="button"
              variant="outline"
            >
              {t({
                message: "Show again",
                context: "shows a hidden opportunity again for every admin",
              })}
            </Button>
          ) : (
            <OpportunityAction
              compact
              opportunity={opportunity}
              start={start}
            />
          )}
        </ItemActions>
      )}
    </Item>
  );
};

const PreviousDecision = ({
  previous,
  busy,
  ref,
  onUndo,
}: {
  previous: NonNullable<Opportunity["previouslySolved"]>;
  busy: boolean;
  ref: Ref<HTMLButtonElement>;
  onUndo: () => void;
}) => {
  const explanation = useId();
  const decisions = previous.count;
  const date = formatDate(previous.solvedAt);
  return (
    <div {...stylex.props(styles.panelBody)}>
      <Text id={explanation} size="sm">
        <Plural
          one={`This work was marked as solved on ${date}. It stays off Home until that decision is undone.`}
          other={`This work was marked as solved # times, most recently on ${date}. It stays off Home until all those decisions are undone.`}
          value={decisions}
        />
      </Text>

      <Button
        aria-describedby={explanation}
        ref={ref}
        disabled={busy}
        onClick={onUndo}
        size="sm"
        style={styles.start}
        type="button"
        variant="outline"
      >
        <Plural
          one="Undo “already solved” for everyone"
          other="Undo the latest “already solved” decision for everyone"
          value={decisions}
        />
      </Button>
    </div>
  );
};

/** One opportunity's full details in the page's side panel. */
const OpportunityPanel = ({
  opportunity,
  start,
  busy,
  failed,
  onClose,
  onFeedback,
  onToggleHidden,
}: {
  opportunity: Opportunity;
  start: Start;
  busy: boolean;
  failed: string | undefined;
  onClose: () => void;
  onFeedback: () => void;
  onToggleHidden: (change: VisibilityChange) => void;
}) => {
  const { t, i18n } = useLingui();
  const formLabel = useFormLabel();
  const hoursSummary = useHoursSummary();
  const title = titleOf(opportunity, i18n.locale);
  const {
    steps,
    covers,
    setup,
    personApproves,
    seen,
    differs,
    previouslySolved,
  } = opportunity;
  const { identity } = useRouteContext({ from: "/_shell" });
  const solveButton = useRef<HTMLButtonElement>(null);
  const undoButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  useEffect(() => {
    if (busy || !returnFocus.current) {
      return;
    }
    returnFocus.current = false;
    if (
      document.activeElement === document.body ||
      document.activeElement?.isConnected !== true
    ) {
      (undoButton.current ?? solveButton.current)?.focus();
    }
  }, [busy]);
  const approves = new Set(personApproves);
  const systems = formatList(setup);
  const app = covers?.name ?? "";
  const summary = hoursSummary(opportunity.hoursPerWeek);
  const meta: ReactNode[] = [
    opportunity.teamName,
    formLabel(opportunity),
    summary,
  ].filter((part): part is string => part !== undefined && part !== "");

  return (
    <SidePanel aria-label={title}>
      <PagePanelHeader
        description={<BasisText basis={opportunity.basis} />}
        meta={meta}
        onClose={onClose}
        title={title}
      />
      <SidePanelContent>
        <div {...stylex.props(styles.panelActions)}>
          {opportunity.dismissed ? null : (
            <OpportunityAction opportunity={opportunity} start={start} />
          )}
          {!identity.staff &&
            (opportunity.dismissed ? (
              <Button
                disabled={busy || !opportunity.dismissal}
                onClick={() => {
                  onToggleHidden("restore");
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                {t({
                  message: "Show again",
                  context: "shows a hidden opportunity again for every admin",
                })}
              </Button>
            ) : (
              <Button
                disabled={busy}
                onClick={() => {
                  onToggleHidden("hide");
                }}
                size="sm"
                type="button"
                variant="ghost"
              >
                {t({
                  message: "Hide for every admin",
                  context:
                    "hides an opportunity for every admin until its evidence changes",
                })}
              </Button>
            ))}
          {opportunity.dismissed || identity.staff ? null : (
            <Button
              ref={solveButton}
              disabled={busy}
              onClick={() => {
                onToggleHidden("solved");
              }}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Trans>Hide as already solved for everyone</Trans>
            </Button>
          )}
        </div>

        {failed === undefined ? null : <ErrorText>{failed}</ErrorText>}
        {opportunity.dismissed || !previouslySolved ? null : (
          <PreviousDecision
            previous={previouslySolved}
            busy={busy}
            ref={undoButton}
            onUndo={() => {
              returnFocus.current = true;
              onToggleHidden(previouslySolved);
            }}
          />
        )}

        <OpportunityFigures
          key={opportunity.evidence}
          onFeedback={onFeedback}
          opportunity={opportunity}
        />

        {covers === null ? null : (
          <SidePanelSection title={t`Existing App`}>
            <div {...stylex.props(styles.panelBody)}>
              <Text size="sm">
                <Trans>
                  Already covered by{" "}
                  <TextLink asChild>
                    <Link params={{ app: covers.app }} to="/apps/$app">
                      {app}
                    </Link>
                  </TextLink>
                  : a change to it, nothing new.
                </Trans>
              </Text>
            </div>
          </SidePanelSection>
        )}

        {setup.length === 0 ? null : (
          <SidePanelSection title={t`Connect first`}>
            <div {...stylex.props(styles.panelBody)}>
              <Text size="sm">
                <Trans>This needs {systems}.</Trans>
              </Text>
              <Button asChild size="xs" style={styles.start} variant="outline">
                <Link to="/connectors">
                  <Trans>Open connectors</Trans>
                </Link>
              </Button>
            </div>
          </SidePanelSection>
        )}

        {steps.length === 0 ? null : (
          <SidePanelSection title={t`How the team does it today`}>
            <div {...stylex.props(styles.panelBody)}>
              <ol {...stylex.props(styles.steps)}>
                {steps.map((step, at) => (
                  <li key={`${at}:${step}`}>
                    <span {...stylex.props(styles.inlineRow)}>
                      <Text as="span" size="sm">
                        {step}
                      </Text>
                      {approves.has(at + 1) ? (
                        <Badge size="sm" variant="warning">
                          <Trans>A person approves</Trans>
                        </Badge>
                      ) : null}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          </SidePanelSection>
        )}

        {seen === null ? null : (
          <SidePanelSection title={t`Seen in activity`}>
            <div {...stylex.props(styles.panelBody)}>
              {onlySeen(opportunity) && opportunity.form === "workflow" ? (
                <Text size="sm">{i18n._(observedProposal(opportunity))}</Text>
              ) : null}
              <SeenDetails seen={seen} />
            </div>
          </SidePanelSection>
        )}

        {hasDiffers(differs) && differs !== null ? (
          <SidePanelSection title={t`Described and seen`}>
            <div {...stylex.props(styles.panelBody)}>
              <DiffersText differs={differs} />
            </div>
          </SidePanelSection>
        ) : null}
      </SidePanelContent>
    </SidePanel>
  );
};

/** Calm one-line empty state inside the normal page frame. */
const OpportunitiesEmpty = ({
  tab,
  query,
  onClearSearch,
}: {
  tab: OpportunitiesTab;
  query: string;
  onClearSearch: () => void;
}) => {
  const trimmed = query.trim();
  if (trimmed !== "") {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle level={2}>
            <Trans comment="Use the quotation marks of your language.">
              No opportunities match “{trimmed}”
            </Trans>
          </EmptyTitle>
        </EmptyHeader>
        <EmptyContent>
          <Button onClick={onClearSearch} size="sm" variant="ghost">
            <Trans>Clear search</Trans>
          </Button>
        </EmptyContent>
      </Empty>
    );
  }
  if (tab === "hidden") {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle level={2}>
            <Trans>No hidden opportunities</Trans>
          </EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle level={2}>
          <Trans>Nothing to automate yet</Trans>
        </EmptyTitle>
      </EmptyHeader>
    </Empty>
  );
};

/**
 * Builds the pill tabs (`All`, dynamic form filters when multiple forms exist,
 * and `Hidden`) and filters the active tab's opportunities.
 */
const useOpportunityTabs = (
  openList: readonly Opportunity[],
  dismissed: readonly Opportunity[],
  chosenTab: OpportunitiesTab
) => {
  const { t } = useLingui();
  const presentForms = formFilters.filter((kind) => {
    const count = openList.filter(({ form }) => form === kind).length;
    return count > 0 && count < openList.length;
  });
  const activeTab: OpportunitiesTab =
    chosenTab === "all" ||
    chosenTab === "hidden" ||
    presentForms.includes(chosenTab)
      ? chosenTab
      : "all";
  const formTabLabels: Record<FormFilter, string> = {
    workflow: t({
      message: "Workflows",
      context: "a filter of opportunities by what they could become",
    }),
    app: t({
      message: "Apps",
      context: "a filter of opportunities by what they could become",
    }),
    skill: t({
      message: "Skills",
      context: "a filter of opportunities by what they could become",
    }),
  };
  const tabs: PillTab<OpportunitiesTab>[] = [
    {
      value: "all",
      label: t({ message: "All", context: "all open opportunities" }),
      ...(openList.length > 0 ? { count: openList.length } : {}),
    },
    ...presentForms.map((kind): PillTab<OpportunitiesTab> => ({
      value: kind,
      label: formTabLabels[kind],
      count: openList.filter(({ form }) => form === kind).length,
    })),
    {
      value: "hidden",
      label: t({
        message: "Hidden",
        context: "opportunities hidden for every admin",
      }),
      ...(dismissed.length > 0 ? { count: dismissed.length } : {}),
    },
  ];
  const baseList =
    activeTab === "hidden"
      ? dismissed
      : openList.filter((each) => inOpenTab(each, activeTab));
  return { tabs, activeTab, baseList };
};

/**
 * Tracks optimistic dismiss/restore state until `reread` settles, plus the
 * last hidden opportunity for one-line Undo while core keeps it hidden.
 */
const useDismissals = (
  read: Loaded<Opportunity[]>,
  reread: () => Promise<void>,
  opened: string | undefined
) => {
  const core = useCore();
  const [changed, setChanged] = useState<
    ReadonlyMap<string, OpportunityDecision | null>
  >(new Map());
  const [hidden, setHidden] = useState<string | undefined>();
  const [changedOn, setChangedOn] = useState(read);
  if (read !== changedOn) {
    setChangedOn(read);
    setChanged(new Map());
    if (
      hidden !== undefined &&
      (read.state !== "ready" ||
        !read.data.some((card) => card.dismissal?.id === hidden))
    ) {
      setHidden(undefined);
    }
  }
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{
    opened: string | undefined;
    message: string;
  }>();
  if (failure && failure.opened !== opened) {
    setFailure(undefined);
  }

  const act = (
    opportunity: Opportunity,
    change: VisibilityChange,
    onDone?: () => void
  ) => {
    if (busy) {
      return;
    }
    setBusy(true);
    setFailure(undefined);
    void (async () => {
      try {
        const decision = await acting(core, opportunity, change);
        // Undoing a previous decision leaves this evidence and any other
        // card's Undo alone. The fresh list supplies the next decision.
        if (typeof change === "string") {
          setHidden(decision?.id);
          setChanged((now) => new Map(now).set(opportunity.routine, decision));
          onDone?.();
        }
        await readAgain(reread);
      } catch (error) {
        setFailure({ opened, message: changeFailureText(error) });
        if (
          error instanceof CoreDroppedError ||
          errorCodeOf(error) === "brain.opportunity_changed"
        ) {
          await readAgain(reread);
        }
      }
      setBusy(false);
    })();
  };

  const all =
    read.state === "ready"
      ? read.data.map((each) => {
          const decision = changed.get(each.routine);
          if (decision === undefined) {
            return each;
          }
          const {
            dismissal: _dismissal,
            previouslySolved: _previous,
            ...card
          } = each;
          return decision === null
            ? { ...card, dismissed: false }
            : { ...card, dismissed: true, dismissal: decision };
        })
      : [];
  const openList = all.filter(({ dismissed }) => !dismissed);
  const dismissed = all.filter(({ dismissed: hiddenNow }) => hiddenNow);
  const stillHidden =
    hidden === undefined
      ? undefined
      : dismissed.find(({ dismissal }) => dismissal?.id === hidden);
  return {
    all,
    openList,
    dismissed,
    stillHidden,
    busy,
    failed: failure?.message,
    act,
  };
};

/**
 * The admin's Opportunities page, as its route read it (`readOpportunities`);
 * `reread` has the route read it again, and waits for that.
 */
export const OpportunitiesPage = ({
  read,
  reread,
  opened,
  onOpen,
}: {
  read: Loaded<Opportunity[]>;
  reread: () => Promise<void>;
  /** Routine id open in the page's side panel, from the address. */
  opened?: string | undefined;
  /** Opens `routine` in the side panel, or closes it when undefined. */
  onOpen?: (routine: string | undefined, replace?: boolean) => void;
}) => {
  const { start, composer } = useNewChat("page");
  const { i18n, t } = useLingui();
  const formLabel = useFormLabel();
  const rowSaving = useRowSaving();
  const [chosenTab, setChosenTab] = useState<OpportunitiesTab>("all");
  const [query, setQuery] = useState("");
  const [localOpened, setLocalOpened] = useState<string | undefined>();
  const currentOpened = onOpen === undefined ? localOpened : opened;
  const setOpened = (routine: string | undefined, replace?: boolean) => {
    if (onOpen === undefined) {
      setLocalOpened(routine);
    } else {
      onOpen(routine, replace);
    }
  };

  // Focus restoration when the side panel closes, matching Brain › Sources.
  const listedPart = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLSpanElement>(null);
  const opener = useRef<Element | null>(null);
  const back = useRef<Back | undefined>(undefined);

  const { all, openList, dismissed, stillHidden, busy, failed, act } =
    useDismissals(read, reread, currentOpened);
  const { tabs, activeTab, baseList } = useOpportunityTabs(
    openList,
    dismissed,
    chosenTab
  );
  const shown = baseList.filter((each) =>
    matchesOpportunity(each, titleOf(each, i18n.locale), formLabel(each), query)
  );
  const selected =
    currentOpened === undefined
      ? undefined
      : all.find(
          ({ routine, dismissed: hidden }) =>
            routine === currentOpened &&
            (!hidden || activeTab === "hidden" || busy)
        );

  // Drop a stale ?opportunity= link once core's list is ready and doesn't hold it.
  const openAction = useRef(onOpen);
  useEffect(() => {
    openAction.current = onOpen;
  }, [onOpen]);
  const stale =
    read.state === "ready" &&
    currentOpened !== undefined &&
    selected === undefined;
  useEffect(() => {
    if (!stale) {
      return;
    }
    if (openAction.current === undefined) {
      setLocalOpened(undefined);
    } else {
      openAction.current(undefined, true);
    }
  }, [stale]);

  const openRow = (routine: string) => {
    back.current = undefined;
    if (currentOpened !== routine) {
      opener.current = document.activeElement;
    }
    setOpened(routine);
  };

  const closePanel = () => {
    if (currentOpened !== undefined) {
      back.current = {
        at: shown.findIndex(({ routine }) => routine === currentOpened),
        opener: opener.current,
      };
    }
    setOpened(undefined);
  };

  const isPanelOpen = selected !== undefined;
  useEffect(() => {
    if (back.current === undefined || isPanelOpen) {
      return;
    }
    const target = backTarget(
      back.current,
      listedPart.current,
      heading.current
    );
    if (target === null || target.closest("[inert]") !== null) {
      return;
    }
    back.current = undefined;
    const active = document.activeElement;
    if (
      active === null ||
      !active.isConnected ||
      active === heading.current ||
      active.contains(target)
    ) {
      target.focus();
    }
  }, [isPanelOpen]);

  const sheetFocus = (): HTMLElement | null =>
    back.current === undefined
      ? null
      : backTarget(back.current, listedPart.current, heading.current);

  const hiddenTitle =
    stillHidden === undefined ? "" : titleOf(stillHidden, i18n.locale);

  const panel = (
    <PagePanel
      byRequest
      finalFocus={sheetFocus}
      label={t`Opportunity`}
      onOpenChange={(isOpen) => {
        if (!isOpen) {
          closePanel();
        }
      }}
      open={isPanelOpen}
    >
      {selected === undefined ? null : (
        <OpportunityPanel
          busy={busy}
          failed={failed}
          key={selected.routine}
          onClose={closePanel}
          onFeedback={() => {
            void readAgain(reread);
          }}
          onToggleHidden={(change) => {
            act(selected, change, () => {
              if (change !== "restore" && currentOpened === selected.routine) {
                closePanel();
              }
            });
          }}
          opportunity={selected}
          start={start}
        />
      )}
    </PagePanel>
  );

  return (
    <OpportunitiesFrame
      panel={panel}
      title={
        <span ref={heading} tabIndex={-1}>
          <Trans context="the Brain's opportunities page">Opportunities</Trans>
        </span>
      }
    >
      {read.state === "ready" ? (
        <PillTabs
          label={t`Filter opportunities`}
          onChange={setChosenTab}
          tabs={tabs}
          trailing={
            <div {...stylex.props(styles.toolbar)}>
              <InputGroup style={styles.search}>
                <InputGroupAddon>
                  <Icon icon={SearchIcon} />
                </InputGroupAddon>
                <InputGroupInput
                  aria-label={t`Search opportunities`}
                  onValueChange={setQuery}
                  placeholder={t`Search opportunities`}
                  type="search"
                  value={query}
                />
                <InputGroupClear aria-label={t`Clear search`} />
              </InputGroup>
            </div>
          }
          value={activeTab}
        >
          <div {...stylex.props(styles.body)}>
            {currentOpened !== undefined || failed === undefined ? null : (
              <ErrorText>{failed}</ErrorText>
            )}
            {composer.failure === undefined ? null : (
              <ErrorText>{composer.failure}</ErrorText>
            )}
            {stillHidden === undefined ? null : (
              <div {...stylex.props(styles.undoRow)}>
                <Text as="span" size="sm">
                  <Trans>
                    {hiddenTitle} is hidden for every admin until its evidence
                    changes.
                  </Trans>
                </Text>
                <Button
                  disabled={busy}
                  onClick={() => {
                    act(stillHidden, "restore");
                  }}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  {t({
                    message: "Undo",
                    context: "shows the opportunity just hidden again",
                  })}
                </Button>
              </div>
            )}
            {shown.length === 0 ? (
              <OpportunitiesEmpty
                onClearSearch={() => {
                  setQuery("");
                }}
                query={query}
                tab={activeTab}
              />
            ) : (
              <div ref={listedPart} {...stylex.props(styles.listRoom)}>
                <ItemGroup
                  aria-label={t({
                    message: "Opportunities",
                    context: "the Brain's opportunities page",
                  })}
                  separated
                >
                  {shown.map((opportunity) => (
                    <OpportunityRow
                      active={selected?.routine === opportunity.routine}
                      busy={busy}
                      key={opportunity.routine}
                      onOpen={() => {
                        openRow(opportunity.routine);
                      }}
                      onRestore={() => {
                        act(opportunity, "restore");
                      }}
                      opportunity={opportunity}
                      saving={rowSaving(opportunity)}
                      start={start}
                    />
                  ))}
                </ItemGroup>
              </div>
            )}
          </div>
        </PillTabs>
      ) : (
        <NotLoadedState heading="h2" page={read} reread={reread} />
      )}
    </OpportunitiesFrame>
  );
};
