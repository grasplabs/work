import type {
  ChatPlanKind,
  ChatPlanned,
  ChatPlanNeed,
} from "@grasp-os/shared/chat-plans";
import type { ChatSubject } from "@grasp-os/shared/subject";
import { Button } from "@grasp-os/ui/components/button";
import { Markdown } from "@grasp-os/ui/components/markdown";
import {
  Sheet,
  SheetBody,
  SheetClose,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@grasp-os/ui/components/sheet";
import { Text } from "@grasp-os/ui/components/text";
import {
  Icon,
  LayoutGridIcon,
  RepeatIcon,
  UsersIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import type { ReactElement, ReactNode } from "react";

import { markMade } from "../../apps/made-tip.ts";
import { integrationKey } from "../../connections/integrations.ts";
import { formatList } from "../../format.ts";
import { FailureLine } from "../failure-line.tsx";
import { AnswerLinks } from "../thread/answer-words.tsx";
import { PlanPreview, planButton } from "./app-plan-card.tsx";
import { CardDisc, CardFoot } from "./chat-card.tsx";
import { MakeCard } from "./make-card.tsx";

// The plan Grasp's agent proposes before it makes anything new
// (`proposePlan`), in the chat's thread: what Grasp will make in plain
// words, each part by what it is to the person, never by Grasp's own words
// for it: a page the team opens (an App), and what runs on its own (a
// workflow), then who gets it. A part that needs a connection the person
// doesn't have yet says so, with the way to connect it (the integration's
// own page), so the plan never promises what can't be built. What it lists
// is the model's plain text, shown as text. Build it and Change plan
// are the thread's (`actions`), only while the plan waits for the person.
// A new App's plan is reviewed full size on the New app page while it waits
// (apps/app-plan-view.tsx); any other in a sheet here.

const styles = stylex.create({
  parts: {
    display: "grid",
    gap: space["4"],
    marginBlock: space["1"],
    marginInline: 0,
    padding: 0,
    listStyleType: "none",
  },
  // Its mark at the height of its first two lines, its words beside it.
  part: { display: "flex", gap: space["3"], minWidth: 0 },
  words: { display: "grid", flexGrow: 1, minWidth: 0 },
  name: {
    fontFamily: font.sans,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    fontWeight: font.weightMedium,
    overflowWrap: "anywhere",
  },
  need: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    marginBlockStart: space["1"],
  },
});

/** No connections needed, or none missing. */
const noNeeds: readonly ChatPlanNeed[] = [];

/** Nothing made of it yet. */
const nothingMade: readonly ChatSubject[] = [];

/** What each kind of part is, to someone who never built anything. */
const KindWords = ({ kind }: { kind: ChatPlanKind }) =>
  kind === "app" ? (
    <Trans>A page your team opens</Trans>
  ) : (
    <Trans>Runs on its own</Trans>
  );

/** A connection a part needs and the person lacks, with the way to connect it. */
const Need = ({ need }: { need: ChatPlanNeed }) => {
  const { name } = need;
  return (
    <span {...stylex.props(styles.need)}>
      <Text size="sm" color="muted" wrap="anywhere">
        <Trans>Needs {name} connected</Trans>
      </Text>
      <Button asChild size="sm" variant="outline">
        <Link
          params={{ integration: integrationKey(need.source, need.provider) }}
          to="/connectors/$integration"
        >
          <Trans>Connect</Trans>
        </Link>
      </Button>
    </span>
  );
};

/** The App first, then the workflow. */
const kindOrder: Readonly<Record<ChatPlanKind, number>> = {
  app: 0,
  workflow: 1,
};

const inOrder = (parts: ChatPlanned["parts"]): ChatPlanned["parts"] =>
  parts.toSorted((one, other) => kindOrder[one.kind] - kindOrder[other.kind]);

/** What a plan is called: what it makes, by name. */
export const planTitle = ({ parts }: ChatPlanned): string =>
  formatList(inOrder(parts).map(({ name }) => name));

/** Whether `need` is among `unmet`. */
const isUnmet = (need: ChatPlanNeed, unmet: readonly ChatPlanNeed[]): boolean =>
  unmet.some(
    ({ source, provider }) =>
      source === need.source && provider === need.provider
  );

/** One part of the plan: what it is, its name, what it does and what it still needs. */
const Part = ({
  icon,
  kind,
  name,
  does,
  needs = noNeeds,
}: {
  icon: IconData;
  kind: ReactNode;
  name: string;
  does: ReactNode;
  needs?: readonly ChatPlanNeed[];
}) => (
  <li {...stylex.props(styles.part)}>
    <CardDisc>
      <Icon icon={icon} />
    </CardDisc>
    <div {...stylex.props(styles.words)}>
      <span {...stylex.props(styles.name)}>{name}</span>
      <Text as="span" color="muted" size="sm">
        {kind}
      </Text>
      <Text as="span" size="sm">
        {does}
      </Text>
      {needs.map((need) => (
        <Need key={`${need.source}:${need.provider}`} need={need} />
      ))}
    </div>
  </li>
);

/**
 * What Build it makes of `plan`, part by part, and who gets it, each part
 * with the connections it still needs (`unmet`).
 */
export const PlanParts = ({
  plan: { parts, who },
  unmet,
}: {
  plan: ChatPlanned;
  unmet: readonly ChatPlanNeed[];
}) => (
  <ul {...stylex.props(styles.parts)}>
    {inOrder(parts).map((part) => (
      <Part
        does={part.does}
        icon={part.kind === "app" ? LayoutGridIcon : RepeatIcon}
        key={part.kind}
        kind={<KindWords kind={part.kind} />}
        name={part.name}
        needs={(part.needs ?? []).filter((need) => isUnmet(need, unmet))}
      />
    ))}
    <Part
      does={<Trans>Try it first. Share it when it&apos;s ready.</Trans>}
      icon={UsersIcon}
      kind={<Trans>Who gets it</Trans>}
      name={who}
    />
  </ul>
);

/** Opens `made`, what Build it made of the plan: its own page, with a chat of its own. */
const OpenMade = ({ made: { kind, id } }: { made: ChatSubject }) => (
  <Button asChild size="sm" variant="outline">
    {kind === "app" ? (
      <Link
        onClick={() => {
          markMade(id);
        }}
        params={{ app: id }}
        to="/apps/$app"
      >
        <Trans>Open app</Trans>
      </Link>
    ) : (
      <Link params={{ workflow: id }} to="/workflows/$workflow">
        <Trans>Open workflow</Trans>
      </Link>
    )}
  </Button>
);

/**
 * The plan, as a card: its parts, with the connections each still needs
 * (`unmet`), who gets it, `actions` while it waits, and the way to what was
 * `made` of it after.
 */
export const PlanCard = ({
  plan,
  unmet = noNeeds,
  made = nothingMade,
  unread,
  actions,
}: {
  plan: ChatPlanned;
  unmet?: readonly ChatPlanNeed[];
  made?: readonly ChatSubject[];
  /** Why it isn't known what it still needs, with the way to read it again. */
  unread?: ReactNode;
  actions: {
    busy: boolean;
    disabled: boolean;
    reason: string | undefined;
    failure: string | undefined;
    onChangePlan: () => void;
    onReview: () => void;
    onBuild: () => Promise<void>;
  } | null;
}) => {
  const { t } = useLingui();
  const { markdown } = plan;
  const title = planTitle(plan);
  const preview = inOrder(plan.parts)
    .map((part) => part.does)
    .join(" ");
  const reviewFullSize = markdown === undefined ? undefined : actions?.onReview;
  /** `button`, which opens the plan: full size, else in the sheet. */
  const reviews = (button: ReactElement) =>
    reviewFullSize === undefined ? (
      <SheetTrigger asChild>{button}</SheetTrigger>
    ) : (
      button
    );
  const reasonId = useId();
  const [open, setOpen] = useState(false);
  const build =
    actions === null ? null : (
      <Button
        size="sm"
        aria-describedby={
          actions.disabled && actions.reason !== undefined
            ? reasonId
            : undefined
        }
        disabled={actions.disabled}
        onClick={async () => {
          await actions.onBuild();
        }}
      >
        <Trans>Build it</Trans>
      </Button>
    );
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (actions?.busy !== true) {
          setOpen(next);
        }
      }}
    >
      <MakeCard
        label={t`Here's what Grasp will make`}
        waiting={actions !== null}
      >
        {reviews(
          <button
            type="button"
            aria-label={t`Review the plan: ${title}`}
            onClick={reviewFullSize}
            {...planButton}
          >
            <PlanPreview compact preview={preview} title={title} />
          </button>
        )}
        {actions !== null || made.length === 0 ? null : (
          <CardFoot>
            {made.map((each) => (
              <OpenMade key={each.kind} made={each} />
            ))}
          </CardFoot>
        )}
        {actions === null ? null : (
          <>
            {actions.reason === undefined ? null : (
              <Text id={reasonId} size="sm" color="muted" wrap="anywhere">
                {actions.reason}
              </Text>
            )}
            {unread}
            <CardFoot
              tools={reviews(
                <Button onClick={reviewFullSize} size="sm" variant="outline">
                  <Trans>Review</Trans>
                </Button>
              )}
            >
              <Button
                onClick={() => {
                  actions.onChangePlan();
                }}
                size="sm"
                variant="ghost"
              >
                <Trans>Change plan</Trans>
              </Button>
              {build}
            </CardFoot>
            <FailureLine>{actions.failure}</FailureLine>
          </>
        )}
      </MakeCard>
      <SheetContent size="lg">
        <SheetHeader>
          <SheetTitle>
            {t({
              message: "Plan",
              context: "what Grasp will build, before it builds it",
            })}
          </SheetTitle>
        </SheetHeader>
        <SheetBody>
          {/* Once it is made, what it lacked is its own page's to say. */}
          <PlanParts plan={plan} unmet={actions === null ? noNeeds : unmet} />
          {unread}
          {markdown === undefined ? null : (
            <AnswerLinks>
              <Markdown headingLevel={3} live="off">
                {markdown}
              </Markdown>
            </AnswerLinks>
          )}
          <FailureLine>{actions?.failure}</FailureLine>
        </SheetBody>
        <SheetFooter>
          <SheetClose>
            <Trans>Back</Trans>
          </SheetClose>
          {build}
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
};
