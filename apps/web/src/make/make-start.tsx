import type { ChatPlanKind } from "@grasp-os/shared/chat";
import type {
  Opportunity,
  OpportunityBasis,
} from "@grasp-os/shared/opportunities";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { toast } from "@grasp-os/ui/components/toast";
import { Icon, PlusIcon, XIcon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouter } from "@tanstack/react-router";
import { useId } from "react";

import { titleOf } from "../brain/opportunity-drafts.ts";
import { changeThenRefresh } from "../change-then-refresh.ts";
import { formatDecimal, formatList } from "../format.ts";
import { useCoreAction } from "../use-core-action.ts";
import { ProcessTile } from "../workflows/business-process.tsx";
import { hoursOf } from "./brain-first.ts";
import { starterIdeas } from "./examples.ts";
import { MakeStartStage } from "./make-start-stage.tsx";

// What the Apps and Workflows pages show a builder while they are empty:
// one calm block centred in the page. Its top half leads on the left with
// a title, one sentence and one clear button—either the largest routine
// the Brain found for an admin (brain-first.ts) or the page's plain
// start—beside a picture on the right of what the page is for, shown being
// done: Grasp's cursor building a small App, or wiring a small workflow and
// running it, on a dithered night (make-start-stage.tsx), above what is
// known of the routine's size where one was found. Along the foot of the same block,
// three starting ideas sit side by side; each opens the chat that makes it
// with its sentence in the box, for the person to change and send: an
// App's on New app (`/apps/new?idea=…`, the chat docked beside it), a
// workflow's on Make something (`/?make=workflow&idea=…`, examples.ts).

/** Below this width the top halves and the three foot cells stack. */
const STACKED = "@container (width < 46rem)";

const styles = stylex.create({
  // Centres the block vertically and horizontally inside the page's body.
  room: {
    containerType: "inline-size",
    display: "flex",
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    width: "100%",
    paddingBlockEnd: { default: space[8], [STACKED]: 0 },
  },
  card: {
    display: "flex",
    flexDirection: "column",
    width: "100%",
    maxWidth: "60rem",
    overflow: "clip",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    fontFamily: font.sans,
  },
  top: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1.05fr) minmax(0, 1fr)",
      [STACKED]: "minmax(0, 1fr)",
    },
  },
  copy: {
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    alignItems: "flex-start",
    gap: space[4],
    minWidth: 0,
    padding: { default: space[10], [STACKED]: space[6] },
  },
  eyebrowRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[2],
    width: "100%",
  },
  eyebrow: {
    display: "flex",
    alignItems: "center",
    gap: space[2],
    margin: 0,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    letterSpacing: font.trackingUi,
    color: colors.mutedForeground,
  },
  dot: {
    flexShrink: 0,
    width: "0.375rem",
    height: "0.375rem",
    borderRadius: radius.full,
    backgroundColor: colors.mint,
  },
  heading: {
    margin: 0,
    maxWidth: "20ch",
    fontFamily: font.serif,
    fontSize: { default: font.headingMd, [STACKED]: font.headingSm },
    lineHeight: { default: font.headingMdLine, [STACKED]: font.headingSmLine },
    fontWeight: font.weightNormal,
    letterSpacing: font.trackingTitle,
    textWrap: "balance",
    overflowWrap: "anywhere",
    color: colors.foreground,
  },
  sentence: {
    margin: 0,
    maxWidth: "38ch",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    textWrap: "pretty",
    color: colors.mutedForeground,
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[2],
    marginBlockStart: space[2],
  },
  // The picture: the stage fills it, with real figures at its foot when found.
  pane: {
    position: "relative",
    isolation: "isolate",
    overflow: "clip",
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space[4],
    minHeight: { default: "18.5rem", [STACKED]: "11rem" },
    padding: { default: space[5], [STACKED]: space[4] },
    order: { default: 0, [STACKED]: -1 },
    backgroundColor: colors.brandNight,
  },
  inset: {
    display: "grid",
    gap: space[3],
    minWidth: "12rem",
    maxWidth: "100%",
    padding: space[4],
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: `color-mix(in oklab, ${colors.border} 70%, transparent)`,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: `color-mix(in oklab, ${colors.card} 90%, transparent)`,
    backdropFilter: "blur(12px)",
    color: colors.foreground,
  },
  figures: {
    display: "flex",
    flexWrap: "wrap",
    columnGap: space[6],
    rowGap: space[3],
    margin: 0,
  },
  figure: { display: "grid", gap: space[1], margin: 0 },
  value: {
    margin: 0,
    fontSize: font.headingSm,
    lineHeight: font.headingSmLine,
    fontWeight: font.weightMedium,
    fontVariantNumeric: "tabular-nums",
    color: colors.foreground,
  },
  label: {
    order: 1,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  meta: {
    display: "grid",
    gap: space[1],
  },
  source: {
    margin: 0,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  systems: { display: "flex", flexWrap: "wrap", gap: space[1] },
  // The three starting ideas, integrated along the foot of the same block.
  ideas: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(3, minmax(0, 1fr))",
      [STACKED]: "minmax(0, 1fr)",
    },
    borderBlockStartWidth: 1,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  idea: {
    display: "flex",
    alignItems: "flex-start",
    gap: space[3],
    minWidth: 0,
    paddingBlock: space[5],
    paddingInline: space[6],
    textDecoration: "none",
    color: "inherit",
    backgroundColor: {
      default: "transparent",
      ":hover": colors.muted,
    },
    transitionProperty: "background-color",
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
    outlineWidth: { default: 0, ":focus-visible": 2 },
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineColor: { default: "transparent", ":focus-visible": colors.ring },
    outlineOffset: "-2px",
  },
  // The idea's tile rises a pixel as the idea is pointed at or focused: a small lift, no more.
  ideaTile: {
    display: "inline-flex",
    flexShrink: 0,
    transform: {
      default: "none",
      [stylex.when.ancestor(":hover")]: "translateY(-1px)",
      [stylex.when.ancestor(":focus-visible")]: "translateY(-1px)",
    },
    transitionProperty: "transform",
    transitionDuration: {
      default: duration.ui,
      "@media (prefers-reduced-motion: reduce)": "0s",
    },
    transitionTimingFunction: duration.ease,
  },
  ideaDivider: {
    borderInlineStartWidth: { default: 1, [STACKED]: 0 },
    borderInlineStartStyle: { default: "solid", [STACKED]: "none" },
    borderInlineStartColor: colors.border,
    borderBlockStartWidth: { default: 0, [STACKED]: 1 },
    borderBlockStartStyle: { default: "none", [STACKED]: "solid" },
    borderBlockStartColor: colors.border,
  },
  ideaWords: {
    display: "flex",
    flexDirection: "column",
    gap: space[1],
    minWidth: 0,
  },
  ideaTitle: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  ideaDescription: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    textWrap: "pretty",
    color: colors.mutedForeground,
  },
});

/** The way to make one, as the page's one main action. */
export const MakeLink = ({
  kind,
  variant = "default",
  size = "default",
}: {
  kind: ChatPlanKind;
  variant?: "default" | "outline" | "ghost";
  size?: "default" | "sm";
}) => (
  <Button asChild size={size} variant={variant}>
    {kind === "app" ? (
      // An App's own New app page, the chat that makes it docked beside.
      <Link to="/apps/new">
        {variant === "ghost" ? null : <Icon icon={PlusIcon} />}
        <Trans>Build new app</Trans>
      </Link>
    ) : (
      <Link search={{ make: kind }} to="/">
        {variant === "ghost" ? null : <Icon icon={PlusIcon} />}
        <Trans>Describe a workflow</Trans>
      </Link>
    )}
  </Button>
);

/** Where the evidence comes from, in a few words. */
const Source = ({ basis }: { basis: OpportunityBasis }) => {
  const words = {
    described: <Trans>From your team&apos;s interviews</Trans>,
    observed: <Trans>Seen in your team&apos;s activity</Trans>,
    both: <Trans>From interviews and activity</Trans>,
  };
  return <p {...stylex.props(styles.source)}>{words[basis]}</p>;
};

/** The systems its seen steps are in, each once, in their order. */
const systemsOf = (opportunity: Opportunity): string[] => [
  ...new Set(opportunity.seen?.steps.map(({ system }) => system)),
];

/**
 * What is known of a routine's size, on a translucent inset over the
 * picture: weekly cases and hours where known, else the systems it was
 * seen in; any connection needed first, and where it comes from.
 */
const Figures = ({ opportunity }: { opportunity: Opportunity }) => {
  const { t } = useLingui();
  const { casesPerWeek, setup } = opportunity;
  const hours = hoursOf(opportunity.hoursPerWeek);
  const cases = casesPerWeek === null ? undefined : Math.round(casesPerWeek);
  const counted = cases !== undefined || typeof hours === "number";
  const systems = counted ? [] : systemsOf(opportunity);
  const toConnect = formatList(setup);
  return (
    <div {...stylex.props(styles.inset)}>
      {counted ? (
        <dl aria-label={t`Its size`} {...stylex.props(styles.figures)}>
          {cases === undefined ? null : (
            <div {...stylex.props(styles.figure)}>
              <dt {...stylex.props(styles.label)}>
                {t`${plural(cases, { one: "case a week", other: "cases a week" })}`}
              </dt>
              <dd {...stylex.props(styles.value)}>{formatDecimal(cases)}</dd>
            </div>
          )}
          {typeof hours === "number" ? (
            <div {...stylex.props(styles.figure)}>
              <dt {...stylex.props(styles.label)}>
                {t`${plural(hours, {
                  one: "hour a week by hand",
                  other: "hours a week by hand",
                })}`}
              </dt>
              <dd {...stylex.props(styles.value)}>{formatDecimal(hours)}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}
      {systems.length === 0 ? null : (
        <span {...stylex.props(styles.systems)}>
          {systems.map((system) => (
            <Badge key={system} size="sm" variant="secondary">
              {system}
            </Badge>
          ))}
        </span>
      )}
      <div {...stylex.props(styles.meta)}>
        <Source basis={opportunity.basis} />
        {setup.length === 0 ? null : (
          <p {...stylex.props(styles.source)}>
            <Trans>Connect {toConnect} first.</Trans>
          </p>
        )}
      </div>
    </div>
  );
};

/** One crisp sentence for a Brain finding, naming its hours when known. */
const FindingSentence = ({
  kind,
  hoursPerWeek,
}: {
  kind: ChatPlanKind;
  hoursPerWeek: number | null;
}) => {
  const { t } = useLingui();
  const hours = hoursOf(hoursPerWeek);
  if (kind === "app") {
    if (hours === "under") {
      return (
        <p {...stylex.props(styles.sentence)}>
          <Trans>
            Takes your team under an hour a week — draft an App for it.
          </Trans>
        </p>
      );
    }
    if (hours !== undefined) {
      return (
        <p {...stylex.props(styles.sentence)}>
          {t`${plural(hours, {
            one: "Takes your team about # hour a week — draft an App for it.",
            other:
              "Takes your team about # hours a week — draft an App for it.",
          })}`}
        </p>
      );
    }
    return (
      <p {...stylex.props(styles.sentence)}>
        <Trans>
          Grasp drafts an App for this work, ready to edit before your team sees
          it.
        </Trans>
      </p>
    );
  }
  if (hours === "under") {
    return (
      <p {...stylex.props(styles.sentence)}>
        <Trans>
          Takes your team under an hour a week — let a workflow handle it.
        </Trans>
      </p>
    );
  }
  if (hours !== undefined) {
    return (
      <p {...stylex.props(styles.sentence)}>
        {t`${plural(hours, {
          one: "Takes your team about # hour a week — let a workflow handle it.",
          other:
            "Takes your team about # hours a week — let a workflow handle it.",
        })}`}
      </p>
    );
  }
  return (
    <p {...stylex.props(styles.sentence)}>
      <Trans>
        Grasp drafts a workflow for the routine part, and asks a person where it
        matters.
      </Trans>
    </p>
  );
};

/** The left side when the Brain found a routine: eyebrow with dismiss, title, one sentence, actions. */
const BrainLead = ({
  id,
  kind,
  opportunity,
  onDismiss,
}: {
  id: string;
  kind: ChatPlanKind;
  opportunity: Opportunity;
  onDismiss?: ((opportunity: Opportunity) => void) | undefined;
}) => {
  const { t, i18n } = useLingui();
  const router = useRouter();
  const { busy, run } = useCoreAction();
  const { routine, evidence } = opportunity;
  const name = titleOf({ name: opportunity.name }, i18n.locale);
  const putAside = (): void => {
    if (onDismiss !== undefined) {
      onDismiss(opportunity);
      return;
    }
    void run(
      async (session) => {
        await changeThenRefresh(
          async () => {
            await session.opportunities.dismiss({ routine, evidence });
          },
          async () => {
            await router.invalidate({ sync: true });
          }
        );
      },
      (reason) => {
        toast.error(reason);
      }
    );
  };
  return (
    <div {...stylex.props(styles.copy)}>
      <div {...stylex.props(styles.eyebrowRow)}>
        <p {...stylex.props(styles.eyebrow)}>
          <span aria-hidden="true" {...stylex.props(styles.dot)} />
          <Trans>Found in how your company works</Trans>
        </p>
        <Button
          aria-label={t({
            message: "Not now",
            context:
              "puts an opportunity aside for every admin until its evidence changes",
          })}
          disabled={busy}
          onClick={putAside}
          size="icon-xs"
          tooltip={t`Not now — hides it for every admin until its evidence changes.`}
          type="button"
          variant="ghost"
        >
          <Icon icon={XIcon} />
        </Button>
      </div>
      <h2 id={id} {...stylex.props(styles.heading)}>
        {name}
      </h2>
      <FindingSentence hoursPerWeek={opportunity.hoursPerWeek} kind={kind} />
      <div {...stylex.props(styles.actions)}>
        <Button asChild>
          <Link search={{ make: kind, opportunity: routine }} to="/">
            {kind === "app" ? (
              <Trans>Draft an App</Trans>
            ) : (
              <Trans>Draft a workflow</Trans>
            )}
          </Link>
        </Button>
        <MakeLink kind={kind} variant="ghost" />
      </div>
    </div>
  );
};

/** The left side with no Brain finding: title, one sentence, one clear button. */
const PlainLead = ({ id, kind }: { id: string; kind: ChatPlanKind }) => (
  <div {...stylex.props(styles.copy)}>
    <h2 id={id} {...stylex.props(styles.heading)}>
      {kind === "app" ? (
        <Trans>Build your first App</Trans>
      ) : (
        <Trans>Let routine work run itself</Trans>
      )}
    </h2>
    <p {...stylex.props(styles.sentence)}>
      {kind === "app" ? (
        <Trans>
          Describe what your team keeps track of, and Grasp builds the App
          around it.
        </Trans>
      ) : (
        <Trans>
          A workflow starts on a schedule or when something arrives, and asks a
          person where it matters.
        </Trans>
      )}
    </p>
    <div {...stylex.props(styles.actions)}>
      <MakeLink kind={kind} />
    </div>
  </div>
);

/** Three starting ideas integrated along the foot of the block. */
const StarterStrip = ({ kind }: { kind: ChatPlanKind }) => {
  const { t, i18n } = useLingui();
  return (
    <div aria-label={t`Starting ideas`} {...stylex.props(styles.ideas)}>
      {starterIdeas[kind].slice(0, 3).map((idea, index) => {
        const look = stylex.props(
          styles.idea,
          index > 0 && styles.ideaDivider,
          stylex.defaultMarker()
        );
        const words = (
          <>
            <span {...stylex.props(styles.ideaTile)}>
              <ProcessTile process={idea.process} />
            </span>
            <span {...stylex.props(styles.ideaWords)}>
              <span {...stylex.props(styles.ideaTitle)}>
                {i18n._(idea.title)}
              </span>
              <span {...stylex.props(styles.ideaDescription)}>
                {i18n._(idea.description)}
              </span>
            </span>
          </>
        );
        // An App's idea opens New app, the chat beside it; a workflow's,
        // Make something's chat.
        return kind === "app" ? (
          <Link
            key={idea.key}
            search={{ idea: idea.key }}
            to="/apps/new"
            {...look}
          >
            {words}
          </Link>
        ) : (
          <Link
            key={idea.key}
            search={{ make: kind, idea: idea.key }}
            to="/"
            {...look}
          >
            {words}
          </Link>
        );
      })}
    </div>
  );
};

/**
 * The empty page's centred start for who builds `kind`: one unified block
 * with the lead on the left, the stage on the right, and three
 * starting ideas integrated along its foot.
 */
export const MakeStart = ({
  kind,
  findings,
  onDismiss,
}: {
  kind: ChatPlanKind;
  findings: readonly Opportunity[];
  /** Local override for preview harnesses; production dismisses through core. */
  onDismiss?: (opportunity: Opportunity) => void;
}) => {
  const id = useId();
  const [first] = findings;
  return (
    <div {...stylex.props(styles.room)}>
      <section aria-labelledby={id} {...stylex.props(styles.card)}>
        <div {...stylex.props(styles.top)}>
          {first === undefined ? (
            <PlainLead id={id} kind={kind} />
          ) : (
            <BrainLead
              id={id}
              key={first.routine}
              kind={kind}
              onDismiss={onDismiss}
              opportunity={first}
            />
          )}
          <div {...stylex.props(styles.pane)}>
            <MakeStartStage kind={kind} />
            {first === undefined ? null : <Figures opportunity={first} />}
          </div>
        </div>
        <StarterStrip kind={kind} />
      </section>
    </div>
  );
};
