import type {
  PlaceAudience,
  StephenReach,
} from "@grasp-os/shared/stephen-reach";
import type { ToolClassAudience } from "@grasp-os/shared/tool-classes";
import { Checkbox } from "@grasp-os/ui/components/checkbox";
import { Field, FieldContent, FieldLabel } from "@grasp-os/ui/components/field";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

// Who can talk to Stephen, in every chat app (stephen-card.tsx) or in one
// (chat-apps-settings.tsx): one only ever narrows them all; core holds it
// to that.

/** Who a control may choose: as in every chat app, everyone, some teams, or nobody. */
type Who = "same" | "everyone" | "teams" | "nobody";

/** An audience, as a control holds it. */
interface Chosen {
  who: Who;
  teams: string[];
}

export const chosenOf = (
  audience: ToolClassAudience | PlaceAudience
): Chosen => {
  if (audience.who === "teams") {
    return { who: "teams", teams: audience.teams };
  }
  if (audience.who === "asStephen") {
    return { who: "same", teams: [] };
  }
  return { who: audience.who, teams: [] };
};

const styles = stylex.create({
  // The choice, then its teams under it, both on the row's control edge.
  control: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: 0,
    width: "100%",
  },
  fill: { width: "100%" },
  teams: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
});

const whoLabels = {
  everyone: msg`Everyone`,
  teams: msg`Selected teams`,
  nobody: msg`Nobody`,
} as const satisfies Record<Exclude<Who, "same">, MessageDescriptor>;

/**
 * Who a setting reaches: a choice, then the teams when it is some teams.
 * It saves once it is whole: a choice of teams waits for its first team,
 * and taking the last one away leaves nobody.
 */
export const AudienceControl = ({
  label,
  value,
  offers,
  same,
  teams,
  busy,
  onSave,
}: {
  label: string;
  value: Chosen;
  offers: readonly Who[];
  /** What "as in every chat app" is called, when it is offered. */
  same?: string;
  teams: StephenReach["teams"];
  /** Whether a change is being saved: nothing can be chosen, and the focus stays. */
  busy: boolean;
  onSave: (chosen: Chosen) => Promise<void>;
}) => {
  const { t, i18n } = useLingui();
  // What was chosen and isn't saved yet; dropped once core holds another.
  const [choosing, setChoosing] = useState<Who>();
  const [held, setHeld] = useState(value.who);
  if (held !== value.who) {
    setHeld(value.who);
    setChoosing(undefined);
  }
  const who = choosing ?? value.who;
  const save = async (chosen: Chosen): Promise<void> => {
    await onSave(
      chosen.who === "teams" && chosen.teams.length === 0
        ? { who: "nobody", teams: [] }
        : chosen
    );
    setChoosing(undefined);
  };
  const items = offers
    .filter(
      (one) => one !== "teams" || teams.length > 0 || value.who === "teams"
    )
    .map((one) => ({
      value: one,
      label: one === "same" ? (same ?? "") : i18n._(whoLabels[one]),
    }));
  return (
    <div {...stylex.props(styles.control)}>
      <Select
        items={items}
        onValueChange={(chosen) => {
          const next = offers.find((one) => one === chosen);
          if (next === undefined) {
            return;
          }
          setChoosing(next);
          if (next !== "teams") {
            void save({ who: next, teams: [] });
          }
        }}
        readOnly={busy}
        value={who}
      >
        <SelectTrigger aria-label={label} style={styles.fill} size="sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent />
      </Select>
      {who === "teams" && teams.length > 0 ? (
        <ul aria-label={t`Teams for ${label}`} {...stylex.props(styles.teams)}>
          {teams.map(({ teamId, name }) => (
            <li key={teamId}>
              <Field orientation="horizontal">
                <Checkbox
                  checked={value.teams.includes(teamId)}
                  onCheckedChange={(checked) => {
                    // Of the teams there are: one deleted since is still stored.
                    const chosen = teams
                      .map((team) => team.teamId)
                      .filter((one) =>
                        one === teamId
                          ? checked === true
                          : value.teams.includes(one)
                      );
                    void save({ who: "teams", teams: chosen });
                  }}
                  readOnly={busy}
                />
                <FieldContent>
                  <FieldLabel>{name}</FieldLabel>
                </FieldContent>
              </Field>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
};

/** A company-wide audience as core takes it. */
export const audienceOf = ({ who, teams }: Chosen): ToolClassAudience => {
  if (who === "teams") {
    return { who, teams };
  }
  return { who: who === "everyone" ? "everyone" : "nobody" };
};

/** A place's audience as core takes it. */
export const placeAudienceOf = (chosen: Chosen): PlaceAudience =>
  chosen.who === "same" ? { who: "asStephen" } : audienceOf(chosen);
