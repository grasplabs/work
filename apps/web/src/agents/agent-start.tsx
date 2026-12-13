import { colors, font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";

import { AgentCard, agentCardStyles, NewAgentCard } from "./agent-card.tsx";
import { agentTemplates } from "./agent-templates.ts";
import { lookFromName } from "./figure/look.ts";

const styles = stylex.create({
  start: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: { default: space[8], [media.maxSm]: space[6] },
    minWidth: 0,
  },
  heading: {
    margin: 0,
    marginBlockEnd: space[3],
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightNormal,
    color: colors.mutedForeground,
  },
});

export type AgentStartScope = "own" | "company";

const startersOf: Record<AgentStartScope, readonly string[]> = {
  company: ["invoices", "inbox", "meetings"],
  own: ["inbox", "meetings", "day"],
};

/** The first cell stays in place when the first agent joins it. */
export const MakeCard = ({ scope }: { scope: AgentStartScope }) => {
  const { t } = useLingui();
  return (
    <li data-slot="agent-new">
      <NewAgentCard
        line={
          scope === "own"
            ? t`Set it up for yourself.`
            : t`Set it up for your team.`
        }
        title={t`New agent`}
      />
    </li>
  );
};

/** A template answers the first question in New agent. The person can still change it. */
export const AgentStart = ({ scope }: { scope: AgentStartScope }) => {
  const { t, i18n } = useLingui();
  const id = useId();
  const starters = agentTemplates.filter(({ key }) =>
    startersOf[scope].includes(key)
  );
  return (
    <div {...stylex.props(styles.start)}>
      <ul
        aria-label={scope === "own" ? t`Your agents` : t`Agents`}
        {...stylex.props(agentCardStyles.grid)}
      >
        <MakeCard scope={scope} />
      </ul>
      <section>
        <h2 id={id} {...stylex.props(styles.heading)}>
          <Trans>Start from a template</Trans>
        </h2>
        <ul aria-labelledby={id} {...stylex.props(agentCardStyles.grid)}>
          {starters.map((template) => (
            <li key={template.key}>
              <AgentCard
                audience={t`Template`}
                headingLevel={3}
                job={i18n._(template.description)}
                look={{
                  shape: "orb",
                  palette: lookFromName(template.key).palette,
                }}
                name={i18n._(template.names[0])}
                opens={{ template: template.key }}
              />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
};
