import type { Agent } from "@grasp-os/shared/agents";
import { FieldGroup } from "@grasp-os/ui/components/field";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { media } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { SettingRow } from "../frame/setting-row.tsx";
import { SettingsGroup } from "../frame/settings-group.tsx";
import { AgentOrb } from "./orb/agent-orb.tsx";
import { agentPalettes, faceOf, paletteOf } from "./orb/palette.ts";
import type { AgentFace, AgentPalette } from "./orb/palette.ts";

// An agent's look on its page (Ruben, 21 November: "adjust your agent
// figure and color"): its Orb as it looks now beside its colours, chosen by
// name, so the Orb shows what is chosen. Every agent is the Orb (orb/);
// its colour is kept in the agent's `face` (orb/palette.ts). Never on the
// company's first agent: its page offers no Look, and Grasp ships it in the
// Orb's own evergreen.

const styles = stylex.create({
  control: { width: { default: "12rem", [media.maxSm]: "100%" } },
});

/** The words each palette is said in. */
export const usePaletteNames = (): Record<AgentPalette, string> => {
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

/** The Look card: the agent's colours, picked to change it. */
export const AgentLook = ({
  agent,
  can,
  pick,
}: {
  agent: Agent;
  /** Whether it may be changed now. */
  can: boolean;
  /** Takes the face picked, for the Edit dialog to save with the rest. */
  pick: (face: AgentFace) => void;
}) => {
  const { t } = useLingui();
  const palette = paletteOf(agent);
  const paletteNames = usePaletteNames();
  return (
    <SettingsGroup
      // The agent as it looks now, beside the card's name: it changes as
      // its colours are chosen.
      aside={<AgentOrb palette={palette} size="sm" />}
      title={t`Look`}
    >
      <FieldGroup controls="fit">
        <SettingRow label={t`Colours`}>
          {(field) => (
            <Select
              disabled={!can}
              items={agentPalettes.map((each) => ({
                value: each,
                label: paletteNames[each],
              }))}
              onValueChange={(value) => {
                const chosen = agentPalettes.find((each) => each === value);
                if (chosen !== undefined) {
                  pick(faceOf(chosen));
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
    </SettingsGroup>
  );
};
