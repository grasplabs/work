import { decidersPattern, decisionLimits } from "@grasp-os/shared/decisions";
import { isRecord } from "@grasp-os/shared/json";
import {
  CircleAlertIcon,
  CircleUserIcon,
  TagIcon,
  UsersIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRef } from "react";

import {
  PeopleTeamsPicker,
  subjectKey,
} from "../people/people-teams-picker.tsx";
import type { PeopleAndTeams } from "../people/people-teams-picker.tsx";
import { corners } from "./corners.stylex.ts";
import { isExpressionNode, parsedExpression } from "./expression-reads.ts";
import { AddButton, FieldHead, HeadRow, RemoveButton } from "./field-parts.tsx";
import { useFocusLanding } from "./focus-landing.ts";
import { DataPicker } from "./insert-data.tsx";
import type { ShownData } from "./insert-data.tsx";
import {
  useSubjectNames,
  useUnnamed,
  useWorkflowPeople,
} from "./people-names.ts";
import type { WorkflowPeople } from "./people-names.ts";
import { RunReadFailed } from "./run-detail.tsx";
import { Word } from "./sentence.tsx";
import { dataOf } from "./step-data.ts";
import type { StepData } from "./step-data.ts";

// Who a step asks, picked from the organization's people, teams and roles
// and kept as a decision names them (`person:<id>`, `team:<id>`,
// `role:<role>`). The names are whom the workflow's builders may name
// (`workflowResources.members.candidates`): active people of the
// organization, for any of its builders, not only an admin. One whose name
// can't be read here stays chosen, and says so; only its own remove takes it
// out.

const styles = stylex.create({
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: 0,
    outline: "none",
  },
  // One field: whom it holds, then what adds someone, on as many lines as
  // they need. Its corner runs round those of who stands in it.
  box: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["3"],
    rowGap: space["1"],
    boxSizing: "border-box",
    minWidth: 0,
    // A field's height: a finger's on a touch screen, as the fields under it.
    minHeight: {
      default: size.controlDefault,
      [media.pointerCoarse]: size.tapTarget,
    },
    padding: space["1"],
    paddingInlineEnd: space["3"],
    borderWidth: { default: 0, [media.forcedColors]: 1 },
    borderStyle: "solid",
    borderColor: "currentColor",
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: colors.inputBg,
    boxShadow: `inset 0 0 0 1px ${colors.input}`,
  },
  // Nobody in it yet: its words start where any field's do.
  bare: { paddingInlineStart: space["3"] },
  chosen: {
    // Its well's corner less the room round them, so they run round its middle.
    "--damsko-radius-xl": `calc(${corners.field} - ${space["1"]})`,
    display: "flex",
    flexWrap: "wrap",
    gap: space["1"],
    minWidth: 0,
    margin: 0,
    padding: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    listStyle: "none",
  },
  // Someone, and their way out in the same piece.
  person: {
    display: "inline-flex",
    alignItems: "center",
    minWidth: 0,
    maxWidth: "100%",
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    // A tint over the panel, as a rule's words are, so it lifts off a dark card too.
    backgroundColor: colors.accent,
  },
});

/** `node`, an item of the list `expression`, as its own item: a decider, or a person the run holds. */
const itemOf = (
  node: unknown,
  expression: string,
  data: readonly StepData[]
): unknown => {
  if (!isExpressionNode(node)) {
    return undefined;
  }
  if (node.type === "Literal") {
    return typeof node.value === "string" && decidersPattern.test(node.value)
      ? node.value
      : undefined;
  }
  const read = expression.slice(node.start, node.end);
  return dataOf(data, read)?.kind === "person" ? { $expr: read } : undefined;
};

/**
 * Who a step's `recipients` ask, one by one, as the picker shows them: a
 * list as it is, and an expression that only lists people the run holds
 * and deciders (`[args.approver]`), which the format takes for the same
 * list. None for one that works them out in any other way: that is shown
 * and kept as the formula it is.
 */
export const askedIn = (
  recipients: unknown,
  data: readonly StepData[]
): readonly unknown[] | undefined => {
  if (!isRecord(recipients) || typeof recipients.$expr !== "string") {
    const list: readonly unknown[] = Array.isArray(recipients)
      ? recipients
      : [];
    return list;
  }
  const expression = recipients.$expr;
  const node = parsedExpression(expression)?.node;
  if (
    node?.type !== "ArrayExpression" ||
    !Array.isArray(node.elements) ||
    node.elements.length === 0
  ) {
    return undefined;
  }
  const items = node.elements.map((each) => itemOf(each, expression, data));
  return items.includes(undefined) ? undefined : items;
};

/** Nobody but the roles to offer, where no names can be had. */
const nobody: PeopleAndTeams = { people: [], teams: [] };

/** One of those asked, as its button says it. */
interface Asked {
  name: string;
  icon: IconData;
}

const useAsked = (
  people: PeopleAndTeams | null,
  data: readonly ShownData[]
): ((value: unknown) => Asked) => {
  const { t } = useLingui();
  const nameOf = useSubjectNames(people);
  const unnamed = useUnnamed();
  return (value) => {
    if (typeof value !== "string") {
      const source = isRecord(value) ? value.$expr : undefined;
      const item =
        typeof source === "string" ? dataOf(data, source) : undefined;
      return {
        name:
          item === undefined
            ? t`Worked out by a formula`
            : `${item.label} · ${item.from}`,
        icon: TagIcon,
      };
    }
    if (!decidersPattern.test(value)) {
      // An address or a name typed before there was a picker: it asks nobody.
      return {
        name: t`${value} (not in Grasp)`,
        icon: CircleAlertIcon,
      };
    }
    return {
      name: nameOf(value) ?? unnamed(value),
      icon: value.startsWith("person:") ? CircleUserIcon : UsersIcon,
    };
  };
};

interface PeopleProps {
  /** Who is asked: each a decision's name for them, or an expression. */
  asked: readonly unknown[];
  label: string;
  /** Data of the run that may name a person. */
  data: readonly ShownData[];
  locked: boolean;
  onAsked: (asked: readonly unknown[]) => void;
}

const PeopleChosen = ({
  asked,
  label,
  data,
  locked,
  onAsked,
  names,
}: PeopleProps & {
  /** Whom to show and offer by name; none for a workflow core doesn't know yet. */
  names?: WorkflowPeople;
}) => {
  const { t } = useLingui();
  const unread = names?.unread === true;
  // Roles are offered whether or not the names can be read.
  const people = names === undefined || unread ? nobody : names.people;
  const wordsOf = useAsked(people, data);
  const shown = useRef<HTMLDivElement>(null);
  // Try again goes with the names it brought.
  useFocusLanding(names?.regained, () => shown.current);
  // Only one who is always there: a list of deciders holds nobody missing.
  const persons = data.filter(
    ({ kind, maybe, expression }) =>
      kind === "person" &&
      !maybe &&
      !asked.some((each) => isRecord(each) && each.$expr === expression)
  );
  const full = asked.length >= decisionLimits.recipients;
  const holding = new Set(
    asked.filter((each): each is string => typeof each === "string")
  );
  // One person's answer is the only one there is; a team's or a role's isn't.
  const [first] = asked;
  const onePerson =
    asked.length === 1 &&
    (typeof first !== "string" || first.startsWith("person:"));
  const add = asked.length === 0 ? t`Choose who decides` : t`Add someone`;
  // Who may answer, behind the mark beside its name: once someone is asked.
  let who: string | undefined;
  if (asked.length > 0) {
    who = onePerson
      ? t`They can't answer their own request.`
      : t`The first answer counts. People can't answer their own request.`;
  }
  return (
    <div ref={shown} tabIndex={-1} {...stylex.props(styles.stack)}>
      <HeadRow head={<FieldHead info={who} label={label} />} />
      <div {...stylex.props(styles.box, asked.length === 0 && styles.bare)}>
        {asked.length === 0 ? null : (
          <ul aria-label={label} {...stylex.props(styles.chosen)}>
            {asked.map((each, index) => {
              const { name, icon } = wordsOf(each);
              return (
                // Its place, so focus stays on the button as another is chosen.
                <li key={index} {...stylex.props(styles.person)}>
                  <PeopleTeamsPicker
                    candidates={people}
                    disabled={locked}
                    holding={holding}
                    label={t`Change ${name}`}
                    onPick={(picked) => {
                      onAsked(asked.with(index, subjectKey(picked)));
                    }}
                    trigger={
                      <Word
                        aria-label={t`Change ${name}`}
                        disabled={locked}
                        icon={icon}
                        inWell
                      >
                        {name}
                      </Word>
                    }
                  />
                  {/* Alone, someone is only swapped: nobody asked is never saved. */}
                  {asked.length === 1 ? null : (
                    <RemoveButton
                      label={t`Remove ${name}`}
                      locked={locked}
                      onRemove={() => {
                        onAsked(asked.toSpliced(index, 1));
                      }}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <PeopleTeamsPicker
          candidates={people}
          disabled={locked || full}
          holding={holding}
          label={add}
          onPick={(picked) => {
            onAsked([...asked, subjectKey(picked)]);
          }}
          trigger={
            <AddButton aria-label={add} disabled={locked || full} inline>
              {asked.length === 0 ? add : t`Add`}
            </AddButton>
          }
        />
        {persons.length === 0 ? null : (
          <DataPicker
            align="start"
            data={persons}
            locked={locked || full}
            onPick={(item) => {
              onAsked([...asked, { $expr: item.expression }]);
            }}
            trigger={
              <AddButton disabled={locked || full} icon={TagIcon} inline>
                {t`From the run`}
              </AddButton>
            }
          />
        )}
      </div>
      <RunReadFailed
        failure={
          unread
            ? t`Grasp couldn't read people's names just now. Who is chosen stays as it is.`
            : undefined
        }
        retry={names?.again}
      />
    </div>
  );
};

/** With the names read for `workflow`, by whoever builds it. */
const PeopleRead = ({
  workflow,
  ...rest
}: PeopleProps & { workflow: string }) => {
  const names = useWorkflowPeople(workflow, true);
  return <PeopleChosen {...rest} names={names} />;
};

/** Who is asked, to add and take out; one alone is swapped for another. */
export const PeopleField = ({
  workflow,
  ...rest
}: PeopleProps & { workflow: string | undefined }) =>
  workflow === undefined ? (
    <PeopleChosen {...rest} />
  ) : (
    <PeopleRead {...rest} workflow={workflow} />
  );
