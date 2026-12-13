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

import { AgentOrb } from "./orb/agent-orb.tsx";
import { agentPalettes, faceOf, paletteOf } from "./orb/palette.ts";
import type { AgentPalette } from "./orb/palette.ts";
import { SectionCard } from "./section-card.tsx";
import { SettingRow } from "./setting-row.tsx";

// An agent's look on its page (Ruben, 21 November: "adjust your agent
// figure and color"): its Orb as it looks now beside its colours, chosen by
// name, so the Orb shows what is chosen. Every agent is the Orb (orb/);
// its colour is kept in the agent's `face` (orb/palette.ts). Never on the
// company's first agent, whose look is fixed. An agent whose colours were
// not kept (a face from before the Orb) is asked for them again: nothing
// is picked for it, and its Edit dialog saves once they are.

const styles = stylex.create({
  control: { width: "12rem", maxWidth: "100%" },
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
  pick: (face: string) => void;
}) => {
  const { t } = useLingui();
  const palette = paletteOf(agent);
  const paletteNames = usePaletteNames();
  return (
    <SectionCard
      // The agent as it looks now, beside the card's name: it changes as
      // its colours are chosen.
      aside={<AgentOrb palette={palette} size="sm" />}
      flush
      title={t`Look`}
    >
      <FieldGroup>
        <SettingRow
          help={
            palette === undefined
              ? t`Its colours weren't kept. Pick them again to save.`
              : undefined
          }
          label={t`Colours`}
        >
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
              value={palette ?? null}
            >
              <SelectTrigger {...field} style={styles.control} size="sm">
                <SelectValue placeholder={t`Pick colours`} />
              </SelectTrigger>
              <SelectContent />
            </Select>
          )}
        </SettingRow>
      </FieldGroup>
    </SectionCard>
  );
};
