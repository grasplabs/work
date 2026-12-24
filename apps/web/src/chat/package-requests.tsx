import type { ChatWaitsPart } from "@grasp-os/shared/chat";
import type {
  DependencyFinding,
  DependencyRequest,
} from "@grasp-os/shared/dependencies";
import { packageKey } from "@grasp-os/shared/dependencies";
import { lockedTarget } from "@grasp-os/shared/packages";
import { Badge } from "@grasp-os/ui/components/badge";
import { Text } from "@grasp-os/ui/components/text";
import { CubeIcon, Icon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useId, useState } from "react";

import { PauseNote } from "../answer-pause.tsx";
import type { AnswersPause } from "../answer-pause.tsx";
import { failureText } from "../error-words.ts";
import { formatList } from "../format.ts";
import { useCoreAction } from "../use-core-action.ts";
import { Facts } from "./approval-parts.tsx";
import { DraftFoot } from "./call-foot.tsx";
import { CardDisc } from "./chat-card.tsx";
import { DecisionButton } from "./decision-button.tsx";
import { FailureLine } from "./failure-line.tsx";
import { RequestCard, useRequestNames } from "./request-card.tsx";

const styles = stylex.create({
  findings: {
    display: "grid",
    gap: space["1"],
    margin: 0,
    paddingInlineStart: 0,
    listStyleType: "none",
  },
  finding: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    gap: space["2"],
  },
  list: { display: "grid", gap: space["2"] },
});

// The npm packages the chat's agent asked for (core's
// packages/requests.ts), each on a card: the App's builder
// approves or denies them here, in their own session, which the agent
// can't reach. The card shows the request as stored, and a decision names
// the graph it showed, so what is approved is what was shown.

const severities: Record<DependencyFinding["severity"], MessageDescriptor> = {
  critical: msg({ message: "Critical", context: "an advisory's severity" }),
  high: msg({ message: "High", context: "an advisory's severity" }),
  moderate: msg({ message: "Moderate", context: "an advisory's severity" }),
  low: msg({ message: "Low", context: "an advisory's severity" }),
  info: msg({ message: "Info", context: "an advisory's severity" }),
};

/** What was found of the packages, gravest first, as text: a package's own words. */
const Findings = ({ findings }: { findings: readonly DependencyFinding[] }) => {
  const { i18n } = useLingui();
  if (findings.length === 0) {
    return null;
  }
  return (
    <ul {...stylex.props(styles.findings)}>
      {findings.map((finding) => (
        <li
          key={`${packageKey(finding.package)}:${finding.id ?? finding.kind}`}
          {...stylex.props(styles.finding)}
        >
          <Badge
            variant={
              finding.severity === "critical" || finding.severity === "high"
                ? "destructive"
                : "warning"
            }
          >
            {i18n._(severities[finding.severity])}
          </Badge>
          <Text as="span" size="sm" wrap="anywhere">
            {packageKey(finding.package)}
          </Text>
          <Text as="span" size="sm" wrap="anywhere">
            {finding.summary}
          </Text>
        </li>
      ))}
    </ul>
  );
};

const PackageRequest = ({
  request,
  name: subject,
  pause,
  onDecided,
  onApproved,
}: {
  name: string;
  request: DependencyRequest;
  /** Held a moment after an answer in the chat moved this card into place. */
  pause: AnswersPause;
  /** Told once it was decided here: whether core took the decision. */
  onDecided: (taken: boolean) => void;
  onApproved: () => void;
}) => {
  const { t } = useLingui();
  const { busy, failure, run } = useCoreAction();
  const router = useRouter();
  const pauseId = useId();
  const [details, setDetails] = useState(false);
  const pausedBy = pause.held ? pauseId : undefined;
  const decide = async (approved: boolean): Promise<void> => {
    const decided = await run(async (session) => {
      await session.dependencies.decide(request.id, {
        approved,
        graphHash: request.graphHash,
      });
      return true;
    });
    onDecided(decided === true);
    if (decided === true && approved) {
      onApproved();
    }
    await router.invalidate();
  };
  const direct = formatList(
    Object.entries(request.lock.direct).map(([name, edge]) => {
      // An npm alias, as npm writes one: its own name, and its target's.
      const target = lockedTarget(name, edge);
      return target.name === name
        ? packageKey(target)
        : `${name}@npm:${packageKey(target)}`;
    })
  );
  const count = Object.keys(request.lock.packages).length;
  const removed = formatList(request.removed);
  return (
    <RequestCard
      label={t`Packages for ${subject}`}
      lead={t`Packages for ${subject}`}
      rest={direct}
      warning={request.findings.length > 0}
      mark={
        <CardDisc>
          <Icon icon={CubeIcon} />
        </CardDisc>
      }
    >
      {pause.held ? <PauseNote id={pauseId} /> : null}
      <Text size="sm" wrap="anywhere">
        {request.purpose}
      </Text>
      <Facts
        items={[
          { id: "packages", label: t`Packages`, value: direct },
          ...(request.removed.length === 0
            ? []
            : [
                {
                  id: "removed",
                  label: t`Takes out`,
                  value: removed,
                },
              ]),
          {
            id: "count",
            label: t`Total`,
            value: plural(count, { one: "# package", other: "# packages" }),
          },
        ]}
      />
      <Findings findings={request.findings} />
      <FailureLine>{failure}</FailureLine>
      <DraftFoot
        name={t`Packages for ${subject}`}
        copy={direct}
        details={{ open: details, onChange: setDetails }}
        cancel={
          <DecisionButton
            disabled={busy}
            label={t`Cancel the package request for ${subject}`}
            onPress={async () => {
              await decide(false);
            }}
            pausedBy={pausedBy}
            variant="ghost"
          >
            <Trans>Cancel</Trans>
          </DecisionButton>
        }
        primary={
          <DecisionButton
            disabled={busy}
            label={t`Approve the packages for ${subject}`}
            onPress={async () => {
              await decide(true);
            }}
            pausedBy={pausedBy}
          >
            <Trans>Approve</Trans>
          </DecisionButton>
        }
      >
        <Facts
          items={[
            {
              id: "registry",
              label: t`Registry`,
              value: request.lock.registry,
            },
            {
              id: "graphHash",
              label: t`Package graph hash`,
              value: request.graphHash,
            },
          ]}
        />
      </DraftFoot>
    </RequestCard>
  );
};

/**
 * The chat's package requests, each with its decision, as core sends
 * them (`ChatWaitingKinds.packages`); none before it has.
 */
export const PackageRequests = ({
  requests,
  pause,
  onApproved,
}: {
  requests: ChatWaitsPart<DependencyRequest[]> | undefined;
  /** The pause the chat's answers share (`useAnswersPause`): each decision here holds them all. */
  pause: AnswersPause;
  /**
   * Once packages are approved: the agent's turn ended asking for them,
   * and only a new one carries on (core's notice starts none).
   */
  onApproved: () => void;
}) => {
  const { t } = useLingui();
  const named = useRequestNames();
  // Decided here: gone at once, whether or not core sends so.
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  if (requests !== undefined && "refused" in requests) {
    // The chat's own requests, read by its person alone.
    return <FailureLine>{failureText(requests.refused, "own")}</FailureLine>;
  }
  const shown = requests?.found.filter(({ id }) => !gone.has(id)) ?? [];
  if (shown.length === 0) {
    return null;
  }
  return (
    <section aria-label={t`Package requests`} {...stylex.props(styles.list)}>
      {named(shown, (each) => each.subject.name).map(({ request, name }) => (
        <PackageRequest
          key={request.id}
          name={name}
          onApproved={onApproved}
          onDecided={(taken) => {
            pause.hold();
            if (taken) {
              // To the set as it is then: another may have gone meanwhile.
              setGone((before) => new Set([...before, request.id]));
            }
          }}
          pause={pause}
          request={request}
        />
      ))}
    </section>
  );
};
