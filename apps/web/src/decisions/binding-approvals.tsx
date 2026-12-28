import type {
  BindingSubject,
  BindingTarget,
  DecisionAsks,
  PendingBindings,
} from "@grasp-os/shared/binding-approvals";
import type { ListedConnection } from "@grasp-os/shared/connections";
import type { OfferedCatalog } from "@grasp-os/shared/connector-catalog";
import { decisionLimits } from "@grasp-os/shared/decisions";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { Link } from "@grasp-os/ui/components/link";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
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
} from "../apps/binding-connect.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import { useCoreAction } from "../core/use-core-action.ts";
import { ErrorText } from "../errors/error-text.tsx";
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
import {
  AsksNamed,
  AsksNotes,
  pickedOf,
  useAskedNames,
} from "./decision-asks.tsx";

// The bindings of an App's or a workflow's live version that wait on an
// admin, each approved for that version (core's bindings/approvals.ts):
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
export interface KnownNames {
  people: ReadonlyMap<string, string>;
  teams: ReadonlyMap<string, string>;
}

/** Nobody picked yet. */
const nobody: readonly PickedSubject[] = [];

const noNames: KnownNames = { people: new Map(), teams: new Map() };

/**
 * A decision's decider (`person:`, `team:` or `role:` and an ID), in
 * words: a person told apart from another decider of the same name; never
 * an ID, which says nothing to anyone.
 */
const deciderWords = (
  decider: string,
  known: KnownNames,
  apart: PeopleApart
): string => {
  const [type, id = ""] = decider.split(":");
  if (type === "person") {
    const name = known.people.get(id);
    return name === undefined
      ? i18n._(msg`Someone whose name isn't shown here`)
      : apart.named({ id, name });
  }
  if (type === "team") {
    return (
      known.teams.get(id) ?? i18n._(msg`A team whose name isn't shown here`)
    );
  }
  return roleLabel(id);
};

/** Each of `deciders` in words, in their order, by the names `known` holds. */
export const deciderNames = (
  deciders: readonly string[],
  known: KnownNames
): string[] => {
  const apart = peopleApart(
    deciders.flatMap((decider) => {
      const [type, id = ""] = decider.split(":");
      const name = type === "person" ? known.people.get(id) : undefined;
      return name === undefined ? [] : [{ id, name }];
    })
  );
  return deciders.map((decider) => deciderWords(decider, known, apart));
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
      const deciders = formatList(deciderNames(target.deciders, known));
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
  called,
  offered,
  busy,
  onApprove,
}: {
  alias: string;
  /** What the page calls it, in its controls' names. */
  called: string;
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
          <SelectTrigger
            aria-label={t`What ${{ alias: called }} reaches`}
            size="sm"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent />
        </Select>
      )}
      <Button
        aria-label={t`Approve permission for ${{ alias: called }}`}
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

/**
 * Who answers a decision, picked from the organization's people, teams and
 * roles, and Approve. With `asks`, whom the workflow asks, added in one
 * press; leaving someone out stays the admin's to choose, and says what
 * comes of it.
 */
export const DecidersChoice = ({
  alias,
  called,
  asks,
  chosen = nobody,
  busy,
  onApprove,
}: {
  alias: string;
  /** What the page calls it, in its controls' names. */
  called: string;
  asks?: DecisionAsks | undefined;
  /** Who answers as it opens: those approved already. */
  chosen?: readonly PickedSubject[];
  busy: boolean;
  onApprove: Approve;
}) => {
  const { t } = useLingui();
  const nameOf = useAskedNames(asks);
  const { busy: reading, failure, run } = useCoreAction();
  const [candidates, setCandidates] = useState<PeopleAndTeams | null>(null);
  const [deciders, setDeciders] = useState(chosen);
  const holding = new Set(deciders.map((each) => subjectKey(each)));
  const room = decisionLimits.recipients - deciders.length;
  // Core says whom those approved cover: true only while all of them stay.
  const kept = chosen.every((each) => holding.has(subjectKey(each)));
  // Approving the same again would only stop the runs that wait under it.
  const same = chosen.length > 0 && kept && deciders.length === chosen.length;
  const left = (asks?.asked ?? []).flatMap(({ decider, state }) =>
    holding.has(decider) || state === "gone" || (state === "covered" && kept)
      ? []
      : [decider]
  );
  // Surely left out: a team or role answers only by its own name, while a
  // person may be in a team or role picked.
  const out = left.filter(
    (decider) =>
      !decider.startsWith("person:") ||
      deciders.every(({ type }) => type === "person")
  );
  const names = formatList(out.map(nameOf));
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
      {asks === undefined ? null : (
        <>
          <AsksNamed asks={asks} />
          <AsksNotes asks={asks} />
        </>
      )}
      <ul
        aria-label={t`Who answers ${{ alias: called }}`}
        {...stylex.props(styles.tags)}
      >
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
        {/* Everyone, or not offered: whoever fits is picked by hand. */}
        {left.length === 0 || left.length > room ? null : (
          <Button
            disabled={busy}
            onClick={() => {
              setDeciders([
                ...deciders,
                ...left.map((decider) =>
                  pickedOf(decider, () => nameOf(decider))
                ),
              ]);
            }}
            size="sm"
            variant="outline"
          >
            <Icon icon={PlusIcon} />
            {t`Add everyone it asks`}
          </Button>
        )}
        <PeopleTeamsPicker
          candidates={candidates}
          disabled={busy || reading || room <= 0}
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
          aria-label={t`Approve permission for ${{ alias: called }}`}
          disabled={busy || deciders.length === 0 || same}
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
      {deciders.length === 0 || out.length === 0 ? null : (
        <Text color="muted" size="sm">
          {t`Not included: ${names}. Runs stop when they ask someone who isn't included.`}
        </Text>
      )}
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
  called,
  busy,
  onApprove,
  elsewhere,
  renderEmpty,
}: {
  subject: BindingSubject;
  binding: PendingBinding;
  called: string;
  busy: boolean;
  onApprove: Approve;
  elsewhere: boolean;
  renderEmpty?: ((binding: PendingBinding) => ReactElement | null) | undefined;
}): ReactElement => {
  const { t } = useLingui();
  const { alias, kind, offered } = binding;
  const [first, ...rest] = offered;
  if (kind === "decision") {
    return (
      <DecidersChoice
        alias={alias}
        asks={binding.asks}
        busy={busy}
        called={called}
        onApprove={onApprove}
      />
    );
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
      called={called}
      offered={[first, ...rest]}
      onApprove={onApprove}
    />
  );
};

/**
 * One binding of a version: its alias and kind, with its contract where
 * the reader may see it, above `children`. Connector contracts display their
 * provider logo and friendly name beside the alias. With `purpose`, what it
 * is for stands in their place, and its alias, kind and contract under its
 * details.
 */
export const BindingFrame = ({
  alias,
  kind,
  contractId,
  purpose,
  catalog,
  connections,
  children,
}: {
  alias: string;
  kind: string;
  contractId: string;
  /** What it is for, in words. */
  purpose?: string | undefined;
  catalog?: readonly CatalogEntry[] | null | undefined;
  connections?: readonly ListedConnection[] | undefined;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const parsed =
    kind === "connector" ? parseConnectorContract(contractId) : null;
  const display =
    parsed === null ? null : connectorDisplay(parsed, catalog, connections);
  const declared = t`${kind}: ${contractId}`;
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
          {purpose === undefined ? (
            <>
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
                {display === null ? declared : contractId}
              </ItemDescription>
            </>
          ) : (
            <ItemTitle>{purpose}</ItemTitle>
          )}
          {children}
          {purpose === undefined ? null : (
            <Collapsible fitContent variant="plain">
              <CollapsibleTrigger>{t`Technical details`}</CollapsibleTrigger>
              <CollapsibleContent>
                <KeyValueList
                  items={[
                    {
                      id: "alias",
                      label: t`Name in the workflow`,
                      value: alias,
                      mono: true,
                    },
                    {
                      id: "contract",
                      label: t`Contract`,
                      value: declared,
                      mono: true,
                    },
                  ]}
                />
              </CollapsibleContent>
            </Collapsible>
          )}
        </div>
      </ItemContent>
    </Item>
  );
};

/**
 * The bindings of one version of `pending`'s subject that wait, each
 * approved through `onApprove`; `elsewhere` where the subject's own page
 * approves those offered nothing here (the inbox). With `purposes`, each by
 * what it is for (workflows/binding-purposes.ts).
 */
export const PendingBindingList = ({
  pending: { subject, bindings },
  busy,
  onApprove,
  elsewhere = false,
  purposes,
  catalog,
  connections,
  renderEmpty,
}: {
  pending: PendingBindings;
  busy: boolean;
  onApprove: Approve;
  elsewhere?: boolean;
  /** What each is for, and what its controls call it. */
  purposes?:
    | ((binding: PendingBinding) => { title: string; called: string })
    | undefined;
  catalog?: readonly CatalogEntry[] | null | undefined;
  connections?: readonly ListedConnection[] | undefined;
  /** Custom fallback when a binding has no offered target yet (e.g. 1-click grant & connect). */
  renderEmpty?: ((binding: PendingBinding) => ReactElement | null) | undefined;
}) => {
  const { t } = useLingui();
  return (
    <ItemGroup
      aria-label={purposes === undefined ? t`Its bindings` : t`Permissions`}
    >
      {bindings.map((binding) => (
        <BindingFrame
          alias={binding.alias}
          catalog={catalog}
          connections={connections}
          contractId={binding.contractId}
          key={binding.alias}
          kind={binding.kind}
          purpose={purposes?.(binding).title}
        >
          <BindingChoice
            binding={binding}
            busy={busy}
            called={purposes?.(binding).called ?? binding.alias}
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
