import { decisionDecidersMax } from "@grasp-os/shared/binding-approvals";
import type {
  BindingSubject,
  BindingTarget,
  PendingBindings,
} from "@grasp-os/shared/binding-approvals";
import type {
  ListedConnection,
  OfferedCatalog,
} from "@grasp-os/shared/connect";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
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
import type { ReactElement, ReactNode } from "react";

import {
  connectorDisplay,
  parseConnectorContract,
} from "./apps/binding-connect.ts";
import { ProviderMark } from "./connections/provider-mark.tsx";
import { ErrorText } from "./error-text.tsx";
import { formatList } from "./format.ts";
import { roleLabel } from "./labels.ts";
import { peopleApart } from "./people/people-apart.ts";
import type { PeopleApart } from "./people/people-apart.ts";
import {
  PeopleTeamsPicker,
  readPeopleAndTeams,
  subjectKey,
} from "./people/people-teams-picker.tsx";
import type {
  PeopleAndTeams,
  PickedSubject,
} from "./people/people-teams-picker.tsx";
import { useCoreAction } from "./use-core-action.ts";

// The bindings of an App's or a workflow's live version that wait on an
// admin, each approved for that version (core's binding-approvals.ts):
// where core offers targets that would serve it, the choice of one; for a
// decision, the people, teams and roles who answer it, which core can't
// pick; otherwise why nothing can be approved yet. The inbox, an App's
// settings and a workflow's page list them alike, but the inbox has no
// offers for the kind slow to read (a connector), so it leads to the
// subject's own page for those. Core checks every approval again: that
// the person is one of the organization's admins, and that the target
// serves. A workflow's page lists the bindings approved in the same
// frame, each with what it reaches (`targetWords`).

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
  titleRow: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
});

/** One binding that waits. */
export type PendingBinding = PendingBindings["bindings"][number];

type CatalogEntry = OfferedCatalog["entries"][number];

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
  target: BindingTarget,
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
type Approve = (alias: string, target: BindingTarget) => Promise<void>;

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

/** Where `subject`'s own page approves its bindings. */
const SubjectPage = ({ subject }: { subject: BindingSubject }) => {
  const { t } = useLingui();
  return (
    <Link asChild>
      {subject.type === "app" ? (
        <RouterLink
          params={{ app: subject.id }}
          search={{ section: "connections" }}
          to="/apps/$app/settings"
        >
          {t`Approve it on the App's settings`}
        </RouterLink>
      ) : (
        <RouterLink
          params={{ workflow: subject.id }}
          search={{ view: "settings", section: "files" }}
          to="/workflows/$workflow"
        >
          {t`Approve it on the workflow's page`}
        </RouterLink>
      )}
    </Link>
  );
};

/**
 * How one binding of `subject` is approved: its deciders, a target
 * offered, or why not yet. With `elsewhere`, a connector offered nothing
 * leads to the subject's own page, where it is offered targets.
 */
const BindingChoice = ({
  subject,
  binding,
  busy,
  onApprove,
  elsewhere,
  renderEmpty,
}: {
  subject: BindingSubject;
  binding: PendingBinding;
  busy: boolean;
  onApprove: Approve;
  elsewhere: boolean;
  renderEmpty?: ((binding: PendingBinding) => ReactElement | null) | undefined;
}): ReactElement => {
  const { t } = useLingui();
  const { alias, kind, offered } = binding;
  const [first, ...rest] = offered;
  if (kind === "decision") {
    return <DecidersChoice alias={alias} busy={busy} onApprove={onApprove} />;
  }
  // The kind offered its targets on the subject's own page alone.
  const slow = kind === "connector";
  if (first === undefined && slow && elsewhere) {
    return <SubjectPage subject={subject} />;
  }
  if (first === undefined) {
    const custom = renderEmpty?.(binding);
    if (custom !== undefined && custom !== null) {
      return custom;
    }
    return (
      <Text color="muted" size="sm">
        {subject.type === "app"
          ? t`Nothing this App has access to can be used for this. Give the App the access it needs, or try again later.`
          : t`Nothing this workflow has access to can be used for this. Give the workflow the access it needs, or try again later.`}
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
 * the reader may see it, above `children`. Connector contracts display their
 * provider logo and friendly name beside the alias.
 */
export const BindingFrame = ({
  alias,
  kind,
  contractId,
  catalog,
  connections,
  children,
}: {
  alias: string;
  kind: string;
  contractId: string;
  catalog?: readonly CatalogEntry[] | null | undefined;
  connections?: readonly ListedConnection[] | undefined;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const parsed =
    kind === "connector" ? parseConnectorContract(contractId) : null;
  const display =
    parsed === null ? null : connectorDisplay(parsed, catalog, connections);
  return (
    <Item size="sm" variant="outline">
      {parsed !== null && display !== null ? (
        <ItemMedia align="start">
          <ProviderMark
            id={parsed.iconId}
            logo={display.logo}
            name={display.label}
            size="sm"
          />
        </ItemMedia>
      ) : null}
      <ItemContent>
        <div {...stylex.props(styles.frame)}>
          <ItemTitle>
            {display === null ? (
              <code>{alias}</code>
            ) : (
              <span {...stylex.props(styles.titleRow)}>
                <span>{display.label}</span>
                <Badge variant="secondary">
                  <code>{alias}</code>
                </Badge>
              </span>
            )}
          </ItemTitle>
          <ItemDescription>
            {display === null ? t`${kind}: ${contractId}` : contractId}
          </ItemDescription>
          {children}
        </div>
      </ItemContent>
    </Item>
  );
};

/**
 * The bindings of one version of `pending`'s subject that wait, each
 * approved through `onApprove`; `elsewhere` where the subject's own page
 * approves those offered nothing here (the inbox).
 */
export const PendingBindingList = ({
  pending: { subject, bindings },
  busy,
  onApprove,
  elsewhere = false,
  catalog,
  connections,
  renderEmpty,
}: {
  pending: PendingBindings;
  busy: boolean;
  onApprove: Approve;
  elsewhere?: boolean;
  catalog?: readonly CatalogEntry[] | null | undefined;
  connections?: readonly ListedConnection[] | undefined;
  /** Custom fallback when a binding has no offered target yet (e.g. 1-click grant & connect). */
  renderEmpty?: ((binding: PendingBinding) => ReactElement | null) | undefined;
}) => {
  const { t } = useLingui();
  return (
    <ItemGroup aria-label={t`Its bindings`}>
      {bindings.map((binding) => (
        <BindingFrame
          alias={binding.alias}
          catalog={catalog}
          connections={connections}
          contractId={binding.contractId}
          key={binding.alias}
          kind={binding.kind}
        >
          <BindingChoice
            binding={binding}
            busy={busy}
            elsewhere={elsewhere}
            onApprove={onApprove}
            renderEmpty={renderEmpty}
            subject={subject}
          />
        </BindingFrame>
      ))}
    </ItemGroup>
  );
};
