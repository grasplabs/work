import type { DecisionAsks } from "@grasp-os/shared/binding-approvals";
import { Text } from "@grasp-os/ui/components/text";
import { useLingui } from "@lingui/react/macro";

import { formatList } from "../format.ts";
import { roleLabel } from "../labels.ts";
import type { PickedSubject } from "../people/people-teams-picker.tsx";
import { useSubjectNames } from "../workflows/people-names.ts";

// Whom a workflow's live version asks to decide, for the admin who approves
// who answers (binding-approvals.tsx, on Home and on the workflow's page
// alike) and for whoever reads what was approved (workflows/files-and-apps.tsx):
// as core says it, by the rule a run asks by. It explains and offers; only
// Approve approves.

/** Of `asks`, those no approval covers: a run that asks them stops. */
export const uncoveredOf = (asks: DecisionAsks): string[] =>
  asks.asked.flatMap(({ decider, state }) =>
    state === "uncovered" ? [decider] : []
  );

/** Whether `asks` names someone who answers no decision any more: a run that asks them stops, whatever is approved. */
export const asksGone = (asks: DecisionAsks): boolean =>
  asks.asked.some(({ state }) => state === "gone");

/** `decider` (`person:`, `team:` or `role:` and an ID) as the picker picks one, called `name`. */
export const pickedOf = (
  decider: string,
  name: (id: string) => string
): PickedSubject => {
  const [type, id = ""] = decider.split(":");
  if (type === "role") {
    return { type, id, name: roleLabel(id) };
  }
  return { type: type === "team" ? type : "person", id, name: name(id) };
};

/** The name of each of those `asks` names, as people read it: a role as everyone with it. */
export const useAskedNames = (
  asks: DecisionAsks | undefined
): ((decider: string) => string) => {
  const named = (asks?.asked ?? []).flatMap(({ decider, name }) => {
    const [type, id = ""] = decider.split(":");
    return name === null ? [] : [{ type, id, name }];
  });
  const nameOf = useSubjectNames({
    people: named.filter(({ type }) => type === "person"),
    teams: named.filter(({ type }) => type === "team"),
  });
  return (decider) => nameOf(decider) ?? decider;
};

/** What whoever approves can't settle by picking from the names: people a run picks, and those who can't answer any more. */
export const AsksNotes = ({ asks }: { asks: DecisionAsks }) => {
  const { t } = useLingui();
  return (
    <>
      {asks.chosenByRun ? (
        <Text color="muted" size="sm">
          {t`Some people are chosen only as it runs. Runs stop if they aren't among those who answer, so include everyone it may choose.`}
        </Text>
      ) : null}
      {asksGone(asks) ? (
        <Text color="muted" size="sm">
          {t`It also asks someone who can no longer answer. Change who decides in the workflow, or runs stop when they ask them.`}
        </Text>
      ) : null}
    </>
  );
};

/** Whom the workflow asks, by name; nothing where its steps name nobody who can answer. */
export const AsksNamed = ({ asks }: { asks: DecisionAsks }) => {
  const { t } = useLingui();
  const nameOf = useAskedNames(asks);
  const asked = asks.asked.filter(({ state }) => state !== "gone");
  const names = formatList(asked.map(({ decider }) => nameOf(decider)));
  return asked.length === 0 ? null : (
    <Text size="sm">{t`This workflow asks: ${names}`}</Text>
  );
};
