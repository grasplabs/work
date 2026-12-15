import type {
  ChatPlanKind,
  ChatPlanned,
  ChatPlanNeed,
} from "@grasp-os/shared/chat";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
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
import type { ReactNode } from "react";

import { integrationKey } from "../connections/integrations.ts";
import { CardDisc } from "./chat-card.tsx";
import { MakeCard } from "./make-card.tsx";

// The plan Grasp's agent proposes before it makes anything new
// (`proposePlan`), in the chat's thread: what Grasp will make in plain
// words, each part by what it is to the person, never by Grasp's own words
// for it: a page the team opens (an App), and what runs on its own (a
// workflow), then who gets it. A part that needs a connection the person
// doesn't have yet says so, with the way to connect it (the integration's
// own page), so the plan never promises what can't be built. What it lists
// is the model's plain text, shown as text. Build it and Change the plan
// are the thread's (`actions`), only while the plan waits for the person.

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
      <Badge variant="warning">
        <Trans>Needs {name} connected</Trans>
      </Badge>
      <Button asChild size="xs" variant="outline">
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

/** The App first, then the workflow. */
const kindOrder: Readonly<Record<ChatPlanKind, number>> = {
  app: 0,
  workflow: 1,
};

/** Whether `need` is among `unmet`. */
const isUnmet = (need: ChatPlanNeed, unmet: readonly ChatPlanNeed[]): boolean =>
  unmet.some(
    ({ source, provider }) =>
      source === need.source && provider === need.provider
  );

/**
 * The plan, as a card: its parts, with the connections each still needs
 * (`unmet`), who gets it, and `actions` while it waits.
 */
export const PlanCard = ({
  plan,
  unmet = noNeeds,
  actions,
}: {
  plan: ChatPlanned;
  unmet?: readonly ChatPlanNeed[];
  actions?: ReactNode;
}) => {
  const { t } = useLingui();
  const parts = plan.parts.toSorted(
    (one, other) => kindOrder[one.kind] - kindOrder[other.kind]
  );
  return (
    <MakeCard
      actions={actions}
      description={
        <Trans>
          Nothing is made until you say Build it. You can change any of it
          first.
        </Trans>
      }
      label={t`Here's what Grasp will make`}
      title={<Trans>Here&apos;s what Grasp will make</Trans>}
    >
      <ul {...stylex.props(styles.parts)}>
        {parts.map((part) => (
          <Part
            does={part.does}
            icon={part.kind === "app" ? LayoutGridIcon : RepeatIcon}
            key={part.kind}
            kind={<KindWords kind={part.kind} />}
            name={part.name}
            // Once it is made, what it lacked is its own page's to say.
            needs={
              actions === undefined
                ? noNeeds
                : (part.needs ?? []).filter((need) => isUnmet(need, unmet))
            }
          />
        ))}
        <Part
          does={
            <Trans>
              Only you see it while you try it. You share it when it&apos;s
              right.
            </Trans>
          }
          icon={UsersIcon}
          kind={<Trans>Who gets it</Trans>}
          name={plan.who}
        />
      </ul>
    </MakeCard>
  );
};
