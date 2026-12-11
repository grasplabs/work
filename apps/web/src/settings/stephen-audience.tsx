import type { AgentAudience } from "@grasp-os/shared/agents";
import type { ToolClassAudience } from "@grasp-os/shared/connect";
import type {
  AppClassAudience,
  PlaceAudience,
  StephenReach,
} from "@grasp-os/shared/stephen-reach";
import { Button } from "@grasp-os/ui/components/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupClear,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { Text } from "@grasp-os/ui/components/text";
import { Toggle } from "@grasp-os/ui/components/toggle";
import { CheckIcon, Icon, SearchIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

// Who a setting of Settings › Stephen reaches (stephen-settings.tsx,
// stephen-card.tsx), or an agent (agent-page.tsx): as the layer above,
// everyone, some teams, or nobody. A layer only ever narrows the one above
// it; core holds it to that. Some teams are picked as pills that wrap, each
// pressed on or off, a quiet search over them once there are many, and how
// many are picked under them.

/** Past this many teams, a search stands over the pills. */
const searchFrom = 6;

/**
 * Who a control may choose: as the layer above, everyone, some teams, or
 * nobody; for one of the company's agents, its maker alone too.
 */
type Who = "same" | "everyone" | "teams" | "nobody" | "maker";

/** An audience of any layer, as a control holds it. */
interface Chosen {
  who: Who;
  teams: string[];
}

export const chosenOf = (
  audience: AgentAudience | PlaceAudience | AppClassAudience
): Chosen => {
  if (audience.who === "teams") {
    return { who: "teams", teams: audience.teams };
  }
  if (audience.who === "asStephen" || audience.who === "asClass") {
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
    // Its own width where a narrow row lays its name and control side by
    // side (a flex row, FieldGroup `fit`), as the old setting row held its
    // control; the whole control column elsewhere (a sheet's rows).
    flexBasis: "content",
  },
  fill: { width: "100%" },
  // The teams' pills, wrapping onto as many lines as they need.
  teams: {
    display: "flex",
    flexWrap: "wrap",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  // How many are picked, and Clear beside it.
  summary: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
  },
});

const whoLabels = {
  everyone: msg`Everyone`,
  teams: msg`Chosen teams`,
  nobody: msg`Nobody yet`,
  maker: msg`Only whoever made it`,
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
  editable,
  onSave,
}: {
  label: string;
  value: Chosen;
  offers: readonly Who[];
  /** What "as the layer above" is called here, when it is offered. */
  same?: string;
  teams: StephenReach["teams"];
  editable: boolean;
  onSave: (chosen: Chosen) => Promise<void>;
}) => {
  const { t, i18n } = useLingui();
  const [who, setWho] = useState<Who>(value.who);
  const [query, setQuery] = useState("");
  const save = async (chosen: Chosen): Promise<void> => {
    await onSave(
      chosen.who === "teams" && chosen.teams.length === 0
        ? { who: "nobody", teams: [] }
        : chosen
    );
  };
  const picked = value.teams.length;
  const sought = query.trim().toLocaleLowerCase();
  const shown =
    teams.length > searchFrom && sought !== ""
      ? teams.filter(({ name }) => name.toLocaleLowerCase().includes(sought))
      : teams;
  const items = offers.map((one) => ({
    value: one,
    label: one === "same" ? (same ?? "") : i18n._(whoLabels[one]),
  }));
  return (
    <div {...stylex.props(styles.control)}>
      <Select
        disabled={!editable}
        items={items}
        onValueChange={(chosen) => {
          const next = offers.find((one) => one === chosen);
          if (next === undefined) {
            return;
          }
          setWho(next);
          if (next !== "teams") {
            void save({ who: next, teams: [] });
          }
        }}
        value={who}
      >
        <SelectTrigger aria-label={label} style={styles.fill} size="sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent />
      </Select>
      {who === "teams" ? (
        <>
          {teams.length > searchFrom ? (
            <InputGroup size="sm">
              <InputGroupAddon>
                <Icon icon={SearchIcon} />
              </InputGroupAddon>
              <InputGroupInput
                aria-label={t`Search teams for ${label}`}
                onValueChange={(typed) => {
                  setQuery(typed);
                }}
                placeholder={t`Search teams`}
                type="search"
                value={query}
              />
              <InputGroupClear aria-label={t`Clear search`} />
            </InputGroup>
          ) : null}
          <ul
            aria-label={t`Teams for ${label}`}
            {...stylex.props(styles.teams)}
          >
            {shown.map(({ teamId, name }) => {
              const on = value.teams.includes(teamId);
              return (
                <li key={teamId}>
                  <Toggle
                    disabled={!editable}
                    onPressedChange={(pressed) => {
                      const rest = value.teams.filter((one) => one !== teamId);
                      void save({
                        who: "teams",
                        teams: pressed ? [...rest, teamId] : rest,
                      });
                    }}
                    pressed={on}
                    size="sm"
                    variant="outline"
                  >
                    {on ? <Icon icon={CheckIcon} /> : null}
                    {name}
                  </Toggle>
                </li>
              );
            })}
          </ul>
          {shown.length === 0 ? (
            <Text color="muted" size="sm">
              {t`No team is called that.`}
            </Text>
          ) : null}
          {picked > 0 ? (
            <div {...stylex.props(styles.summary)}>
              <Text color="muted" size="sm">
                {plural(picked, {
                  one: "# team selected",
                  other: "# teams selected",
                })}
              </Text>
              {picked >= 2 && editable ? (
                <Button
                  onClick={() => {
                    void save({ who: "teams", teams: [] });
                  }}
                  size="xs"
                  variant="ghost"
                >
                  {t`Clear`}
                </Button>
              ) : null}
            </div>
          ) : null}
        </>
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

/** An agent's audience as core takes it. */
export const agentAudienceOf = (chosen: Chosen): AgentAudience =>
  chosen.who === "maker" ? { who: "maker" } : audienceOf(chosen);

/** A place's audience as core takes it. */
export const placeAudienceOf = (chosen: Chosen): PlaceAudience =>
  chosen.who === "same" ? { who: "asStephen" } : audienceOf(chosen);

/** An app's audience for a class as core takes it. */
export const appAudienceOf = (chosen: Chosen): AppClassAudience =>
  chosen.who === "same" ? { who: "asClass" } : audienceOf(chosen);
