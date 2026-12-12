import {
  PromptInput,
  PromptInputActionMenu,
  PromptInputActionMenuContent,
  PromptInputActionMenuItem,
  PromptInputActionMenuTrigger,
  PromptInputBody,
  PromptInputFooter,
  PromptInputSubmit,
  PromptInputTextarea,
  PromptInputTools,
} from "@grasp-os/ui/components/prompt-input";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useNavigate } from "@tanstack/react-router";
import { useId } from "react";

import { StartColumn, StartRows } from "../make/start-rows.tsx";
import { agentTemplates } from "./agent-templates.ts";

// What the Agents page shows someone who may make an agent while there is
// none to show, as the empty Apps and Workflows pages do (make/start-rows.tsx):
// one line, a box to say what the agent should do, and three of New
// agent's starting points under it (agent-templates.ts). Sending the box,
// or picking a row, opens New agent's chat (`/agents/new?way=chat`) with
// that answered (`job` or `template`), on its next question; the box's +
// offers the other way, setting it up yourself. Nothing here says agents
// already answer anywhere: the page's notice says they don't yet
// (agents-off.tsx).

// The box across the column, so the rows' ends meet its own (start-rows.tsx).
const styles = stylex.create({ box: { maxWidth: "100%" } });

/** Whose agent it offers to make: one of the person's own, or one for the company. */
export type AgentStartScope = "own" | "company";

/** The starting points under the box, by key, for each scope. */
const startersOf: Record<AgentStartScope, readonly string[]> = {
  company: ["invoices", "inbox", "meetings"],
  own: ["inbox", "meetings", "day"],
};

/** The empty Agents page's start for who may make one: `own`, one only they see; `company`, one for the team. */
export const AgentStart = ({ scope }: { scope: AgentStartScope }) => {
  const { t, i18n } = useLingui();
  const id = useId();
  const navigate = useNavigate();
  const starters = agentTemplates.filter(({ key }) =>
    startersOf[scope].includes(key)
  );
  return (
    <StartColumn id={id} line={<Trans>Give a job to an agent</Trans>}>
      <PromptInput
        compact
        style={styles.box}
        onSubmit={({ text }) => {
          if (text.trim() !== "") {
            void navigate({
              to: "/agents/new",
              search: { way: "chat", job: text },
            });
          }
        }}
      >
        <PromptInputBody>
          <PromptInputTextarea
            aria-label={t`What the agent should do`}
            placeholder={t`Describe an agent`}
          />
        </PromptInputBody>
        <PromptInputFooter>
          <PromptInputTools>
            <PromptInputActionMenu>
              <PromptInputActionMenuTrigger aria-label={t`Other ways`} />
              <PromptInputActionMenuContent>
                <PromptInputActionMenuItem asChild>
                  <Link search={{ way: "manual" }} to="/agents/new">
                    {t`Set it up yourself`}
                  </Link>
                </PromptInputActionMenuItem>
              </PromptInputActionMenuContent>
            </PromptInputActionMenu>
          </PromptInputTools>
          <PromptInputTools align="end">
            <PromptInputSubmit />
          </PromptInputTools>
        </PromptInputFooter>
      </PromptInput>
      <StartRows
        busy={false}
        label={t`Ways to start`}
        rows={starters.map((template) => ({
          key: template.key,
          icon: template.icon,
          words: i18n._(template.label),
          onPick: () => {
            void navigate({
              to: "/agents/new",
              search: { way: "chat", template: template.key },
            });
          },
        }))}
      />
    </StartColumn>
  );
};
