import { decisionDecidersMax } from "@grasp-os/shared/workflow-resources";
import type {
  PendingWorkflowBindings,
  WorkflowBindingTarget,
} from "@grasp-os/shared/workflow-resources";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Link } from "@grasp-os/ui/components/link";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link as RouterLink } from "@tanstack/react-router";
import { useState } from "react";
import type { ReactNode } from "react";

import { ErrorText } from "../error-text.tsx";
import { formatList } from "../format.ts";
import { roleLabel } from "../labels.ts";
import { peopleApart } from "../people/people-apart.ts";
import type { PeopleApart } from "../people/people-apart.ts";
import {
  PeopleTeamsPicker,
  readPeopleAndTeams,
  subjectKey,
} from "../people/people-teams-picker.tsx";
import type {
  PeopleAndTeams,
  PickedSubject,
} from "../people/people-teams-picker.tsx";
import { useCoreAction } from "../use-core-action.ts";

// A workflow version's bindings that wait on an admin, each approved for
// that version: where core offers targets that would serve it, the choice
// of one; for a decision, the people, teams and roles who answer it, which core
// can't pick; otherwise why nothing can be approved yet. The inbox and the
// workflow's own page list them alike, but the inbox has no offers for the
// kind slow to read (a connector), so it
// leads to the workflow's page for those. Core checks every approval
// again: that the person is one of the organization's admins, and that the
// target serves. The workflow's page lists the bindings approved in the
// same frame, each with what it reaches (`targetWords`).

const styles = stylex.create({
  choice: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  deciders: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
  },
  tags: {
    display: "flex",
    flexWrap: "wrap",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  frame: { display: "flex", flexDirection: "column", gap: space["2"] },
});

/** One binding that waits. */
type PendingBinding = PendingWorkflowBindings["bindings"][number];

type Offered = PendingBinding["offered"][number];

/** The names of people and teams, by ID, where they are known. */
interface KnownNames {
  people: ReadonlyMap<string, string>;
  teams: ReadonlyMap<string, string>;
}

const noNames: KnownNames = { people: new Map(), teams: new Map() };

/**
 * A decision's decider (`person:`, `team:` or `role:` and an ID), in
 * words: a person told apart from another decider of the same name.
 */
const deciderWords = (
  decider: string,
  known: KnownNames,
  apart: PeopleApart
): string => {
  const [type, id = ""] = decider.split(":");
  if (type === "person") {
    const name = known.people.get(id);
    return name === undefined ? id : apart.named({ id, name });
  }
  if (type === "team") {
    return known.teams.get(id) ?? id;
  }
  return roleLabel(id);
};

/**
 * What `target` reaches, in words: `label` where core named it (an offer's),
 * else what the target itself names, a decision's deciders by the names
 * `known` holds.
 */
export const targetWords = (
  target: WorkflowBindingTarget,
  label = "",
  known: KnownNames = noNames
): string => {
  if (label !== "") {
    return label;
  }
  switch (target.kind) {
    case "model": {
      return target.model;
    }
    case "connector": {
      return target.contract;
    }
    case "decision": {
      const apart = peopleApart(
        target.deciders.flatMap((decider) => {
          const [type, id = ""] = decider.split(":");
          const name = type === "person" ? known.people.get(id) : undefined;
          return name === undefined ? [] : [{ id, name }];
        })
      );
      const deciders = formatList(
        target.deciders.map((decider) => deciderWords(decider, known, apart))
      );
      return i18n._(msg`Answered by ${deciders}`);
    }
    case "brain": {
      return i18n._(
        msg`What everyone in the company may read in the Brain, read only`
      );
    }
    case "event": {
      if (target.permissionId !== undefined) {
        return i18n._(
          msg`Any event its connection reports of the types its contract admits`
        );
      }
      return target.source === undefined
        ? i18n._(msg`The events its contract admits`)
        : i18n._(
            msg`Any event its webhook source sends of the types its contract admits`
          );
    }
    case "files": {
      return i18n._(msg`The run's own files`);
    }
    default: {
      return target satisfies never;
    }
  }
};

/** Approves `alias` with `target`, for the version listed. */
type Approve = (alias: string, target: WorkflowBindingTarget) => Promise<void>;

/** The choice of a target core offers, and Approve. */
const OfferedChoice = ({
  alias,
  offered,
  busy,
  onApprove,
}: {
  alias: string;
  offered: [Offered, ...Offered[]];
  busy: boolean;
  onApprove: Approve;
}) => {
  const { t } = useLingui();
  const [chosen, setChosen] = useState(0);
  const choice = offered[chosen] ?? offered[0];
  const wordsOf = ({ target, label }: Offered) => targetWords(target, label);
  return (
    <div {...stylex.props(styles.choice)}>
      {offered.length === 1 ? (
        <span>{wordsOf(choice)}</span>
      ) : (
        <Select
          items={offered.map((each, at) => ({
            value: String(at),
            label: wordsOf(each),
          }))}
          onValueChange={(value) => {
            if (value !== null) {
              setChosen(Number(value));
            }
          }}
          value={String(chosen)}
        >
          <SelectTrigger aria-label={t`What ${alias} reaches`} size="sm">
            <SelectValue />
          </SelectTrigger>
          <SelectContent />
        </Select>
      )}
      <Button
        aria-label={t`Approve ${alias}`}
        disabled={busy}
        onClick={() => {
          void onApprove(alias, choice.target);
        }}
        size="sm"
        variant="success"
      >
        {t`Approve`}
      </Button>
    </div>
  );
};

/** Who answers a decision, picked from the organization's people, teams and roles, and Approve. */
const DecidersChoice = ({
  alias,
  busy,
  onApprove,
}: {
  alias: string;
  busy: boolean;
  onApprove: Approve;
}) => {
  const { t } = useLingui();
  const { busy: reading, failure, run } = useCoreAction();
  const [candidates, setCandidates] = useState<PeopleAndTeams | null>(null);
  const [deciders, setDeciders] = useState<PickedSubject[]>([]);
  const holding = new Set(deciders.map((each) => subjectKey(each)));
  const readCandidates = async (): Promise<void> => {
    if (candidates !== null) {
      return;
    }
    const read = await run(readPeopleAndTeams);
    if (read !== undefined) {
      setCandidates(read);
    }
  };
  return (
    <div {...stylex.props(styles.deciders)}>
      <ul aria-label={t`Who answers ${alias}`} {...stylex.props(styles.tags)}>
        {deciders.map((decider) => {
          const { name } = decider;
          return (
            <li key={subjectKey(decider)}>
              <Badge
                onRemove={() => {
                  setDeciders(
                    deciders.filter(
                      (each) => subjectKey(each) !== subjectKey(decider)
                    )
                  );
                }}
                variant="secondary"
              >
                {name}
              </Badge>
            </li>
          );
        })}
      </ul>
      <div {...stylex.props(styles.choice)}>
        <PeopleTeamsPicker
          candidates={candidates}
          disabled={busy || reading || deciders.length >= decisionDecidersMax}
          holding={holding}
          label={t`Add who answers`}
          onOpen={() => {
            void readCandidates();
          }}
          onPick={(picked) => {
            setDeciders([...deciders, picked]);
          }}
        />
        <Button
          aria-label={t`Approve ${alias}`}
          disabled={busy || deciders.length === 0}
          onClick={() => {
            void onApprove(alias, {
              kind: "decision",
              deciders: deciders.map((each) => subjectKey(each)),
            });
          }}
          size="sm"
          variant="success"
        >
          {t`Approve`}
        </Button>
      </div>
      <ErrorText>{failure}</ErrorText>
    </div>
  );
};

/**
 * How one binding is approved: its deciders, a target offered, or why not
 * yet. With `elsewhere`, a connector offered nothing leads to the
 * workflow's page, where it is offered targets.
 */
const BindingChoice = ({
  binding: { alias, kind, offered },
  busy,
  onApprove,
  elsewhere,
}: {
  binding: PendingBinding;
  busy: boolean;
  onApprove: Approve;
  elsewhere: string | undefined;
}) => {
  const { t } = useLingui();
  const [first, ...rest] = offered;
  if (kind === "decision") {
    return <DecidersChoice alias={alias} busy={busy} onApprove={onApprove} />;
  }
  // The kind offered its targets on the workflow's page alone.
  const slow = kind === "connector";
  if (first === undefined && slow && elsewhere !== undefined) {
    return (
      <Link asChild>
        <RouterLink
          params={{ workflow: elsewhere }}
          search={{ view: "settings", section: "files" }}
          to="/workflows/$workflow"
        >
          {t`Approve it on the workflow's page`}
        </RouterLink>
      </Link>
    );
  }
  if (first === undefined) {
    return (
      <Text color="muted" size="sm">
        {t`Nothing this workflow has access to can be used for this. Give the workflow the access it needs, or try again later.`}
      </Text>
    );
  }
  return (
    <OfferedChoice
      alias={alias}
      busy={busy}
      offered={[first, ...rest]}
      onApprove={onApprove}
    />
  );
};

/**
 * One binding of a version: its alias and kind, with its contract where
 * the reader may see it, above `children`.
 */
export const BindingFrame = ({
  alias,
  kind,
  contractId,
  children,
}: {
  alias: string;
  kind: string;
  contractId: string;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  return (
    <Item size="sm" variant="outline">
      <ItemContent>
        <div {...stylex.props(styles.frame)}>
          <ItemTitle>
            <code>{alias}</code>
          </ItemTitle>
          <ItemDescription>{t`${kind}: ${contractId}`}</ItemDescription>
          {children}
        </div>
      </ItemContent>
    </Item>
  );
};

/** One binding that waits: what it reaches, and how it is approved. */
const BindingRow = ({
  binding,
  busy,
  onApprove,
  elsewhere,
}: {
  binding: PendingBinding;
  busy: boolean;
  onApprove: Approve;
  elsewhere: string | undefined;
}) => (
  <BindingFrame
    alias={binding.alias}
    contractId={binding.contractId}
    kind={binding.kind}
  >
    <BindingChoice
      binding={binding}
      busy={busy}
      elsewhere={elsewhere}
      onApprove={onApprove}
    />
  </BindingFrame>
);

/**
 * The bindings of one version that wait, each approved through
 * `onApprove`; `elsewhere` the workflow whose page approves those offered
 * nothing here (the inbox's).
 */
export const PendingBindingList = ({
  bindings,
  busy,
  onApprove,
  elsewhere,
}: {
  bindings: readonly PendingBinding[];
  busy: boolean;
  onApprove: Approve;
  elsewhere?: string;
}) => {
  const { t } = useLingui();
  return (
    <ItemGroup aria-label={t`Its bindings`}>
      {bindings.map((binding) => (
        <BindingRow
          binding={binding}
          busy={busy}
          elsewhere={elsewhere}
          key={binding.alias}
          onApprove={onApprove}
        />
      ))}
    </ItemGroup>
  );
};
