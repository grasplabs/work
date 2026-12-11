import type { Agent } from "@grasp-os/shared/agents";
import { FieldGroup } from "@grasp-os/ui/components/field";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { AgentFigure } from "./figure/agent-figure.tsx";
import { agentFigurePalettes, faceOf, lookOf } from "./figure/look.ts";
import type { AgentFigurePalette } from "./figure/look.ts";
import { SectionCard } from "./section-card.tsx";
import { SettingRow } from "./setting-row.tsx";

// An agent's look on its page: its orb as it looks now, beside its
// colours, chosen by name, so the orb shows what is chosen. Every agent is
// the one eyeless orb (Ruben, 10 Dec 2026: no other shapes); only its
// colours are its own, kept in the agent's `face` (figure/look.ts). Never
// on the company's first agent, whose look is fixed.

const styles = stylex.create({
  control: { width: "12rem", maxWidth: "100%" },
});

/** Each palette's name, as a person picks it. */
export const usePaletteNames = (): Record<AgentFigurePalette, string> => {
  const { t } = useLingui();
  return {
    evergreen: t`Evergreen`,
    meadow: t`Meadow`,
    ember: t`Ember`,
    amber: t`Amber`,
    ocean: t`Ocean`,
    moon: t`Moon`,
    dusk: t`Dusk`,
    sage: t`Sage`,
    clay: t`Clay`,
  };
};

/** The Look card: the agent's colours, picked to change them. */
export const AgentLook = ({
  agent,
  can,
  pick,
}: {
  agent: Agent;
  /** Whether it may be changed now. */
  can: boolean;
  /** Takes the face picked, for the Edit dialog to save with the rest. */
  pick: (face: string) => void;
}) => {
  const { t } = useLingui();
  const { palette } = lookOf(agent);
  const paletteNames = usePaletteNames();
  return (
    <SectionCard
      // The agent as it looks now, beside the card's name: it changes as
      // colours are chosen.
      aside={<AgentFigure look={{ shape: "orb", palette }} size="sm" />}
      flush
      title={t`Look`}
    >
      <FieldGroup>
        <SettingRow label={t`Colours`}>
          {(field) => (
            <Select
              disabled={!can}
              items={agentFigurePalettes.map((each) => ({
                value: each,
                label: paletteNames[each],
              }))}
              onValueChange={(value) => {
                const chosen = agentFigurePalettes.find(
                  (each) => each === value
                );
                if (chosen !== undefined) {
                  pick(faceOf({ shape: "orb", palette: chosen }));
                }
              }}
              value={palette}
            >
              <SelectTrigger {...field} style={styles.control} size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent />
            </Select>
          )}
        </SettingRow>
      </FieldGroup>
    </SectionCard>
  );
};
