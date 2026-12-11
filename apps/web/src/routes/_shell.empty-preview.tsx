// TEMPORARY in-app preview route for empty states; remove before committing.
import type { ChatPlanKind } from "@grasp-os/shared/chat";
import type { Opportunity } from "@grasp-os/shared/opportunities";
import { Button } from "@grasp-os/ui/components/button";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";

import { AgentStart } from "../agents/agent-start.tsx";
import { ChatStart } from "../chat/chat-start.tsx";
import type { HomeFacts } from "../chat/home-starters.ts";
import { CalmPage } from "../frame/calm-page.tsx";
import { MakeStart } from "../make/make-start.tsx";

type Kind = ChatPlanKind | "agents" | "home";
type Scenario = "full" | "seen" | "none";
type AgentScope = "company" | "own";

const styles = stylex.create({
  controls: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space[2],
  },
  group: {
    display: "flex",
    alignItems: "center",
    gap: space[1],
  },
  homeFrame: {
    position: "relative",
    minHeight: "36rem",
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    borderRadius: "1rem",
  },
});

const base = (
  kind: ChatPlanKind,
  routine: string,
  change: Partial<Opportunity>
): Opportunity => ({
  routine,
  evidence: `e-${routine}`,
  name: routine,
  team: "team-1",
  steps: [],
  casesPerWeek: null,
  hoursPerWeek: null,
  basis: "described",
  seen: null,
  differs: null,
  form: kind,
  covers: null,
  setup: [],
  personApproves: [],
  dismissed: false,
  ...change,
});

const fixturesFor = (kind: ChatPlanKind, scenario: Scenario): Opportunity[] => {
  if (scenario === "none") {
    return [];
  }
  if (scenario === "seen") {
    return [
      base(kind, "Exact invoices.read → Google Sheets rows.add", {
        basis: "observed",
        seen: {
          steps: [
            {
              system: "Exact",
              step: "invoices.read",
              hoursAfter: null,
              copied: false,
            },
            {
              system: "Google Sheets",
              step: "rows.add",
              hoursAfter: 1,
              copied: true,
            },
          ],
          variants: [],
        },
      }),
    ];
  }
  if (kind === "workflow") {
    return [
      base(kind, "weekly hours check", {
        hoursPerWeek: 3,
        casesPerWeek: 18,
        basis: "both",
        setup: ["Exact Online"],
      }),
      base(kind, "chasing missing receipts", { hoursPerWeek: 0.4 }),
    ];
  }
  return [
    base(kind, "answering client requests", {
      hoursPerWeek: 20.8,
      casesPerWeek: 50,
      basis: "both",
      setup: ["Exact Online"],
    }),
    base(kind, "filing receipts", { hoursPerWeek: 0.3 }),
  ];
};

const sampleHomeFacts: HomeFacts = {
  brainNotes: 18,
  brainTeams: 5,
  topOpportunity: base("app", "chasing missing mortgage documents", {
    hoursPerWeek: 14.5,
    casesPerWeek: 32,
    basis: "both",
    setup: ["Microsoft 365"],
  }),
  hasMail: true,
  canBuild: true,
  appCount: 6,
};

const kindOf = (value: unknown): Kind => {
  if (value === "workflow" || value === "agents" || value === "home") {
    return value;
  }
  return "app";
};

const scenarioOf = (value: unknown): Scenario => {
  if (value === "seen" || value === "full") {
    return value;
  }
  return "none";
};

const titles: Record<Kind, string> = {
  app: "Apps",
  workflow: "Workflows",
  agents: "Agents",
  home: "Home",
};

const EmptyPreviewPage = () => {
  const initial = Route.useSearch();
  const [kind, setKind] = useState<Kind>(initial.kind);
  const [scenario, setScenario] = useState<Scenario>(initial.s);
  const [agentScope, setAgentScope] = useState<AgentScope>("company");
  const [dismissed, setDismissed] = useState<readonly string[]>([]);

  const findings =
    kind === "app" || kind === "workflow"
      ? fixturesFor(kind, scenario).filter(
          (item) => !dismissed.includes(item.routine)
        )
      : [];

  const pickKind = (next: Kind) => {
    setKind(next);
    setDismissed([]);
  };

  const pickScenario = (next: Scenario) => {
    setScenario(next);
    setDismissed([]);
  };

  return (
    <CalmPage>
      <PageHeader
        actions={
          <div {...stylex.props(styles.controls)}>
            <div {...stylex.props(styles.group)}>
              <Button
                onClick={() => {
                  pickKind("app");
                }}
                size="sm"
                variant={kind === "app" ? "default" : "outline"}
              >
                Apps
              </Button>
              <Button
                onClick={() => {
                  pickKind("workflow");
                }}
                size="sm"
                variant={kind === "workflow" ? "default" : "outline"}
              >
                Workflows
              </Button>
              <Button
                onClick={() => {
                  pickKind("agents");
                }}
                size="sm"
                variant={kind === "agents" ? "default" : "outline"}
              >
                Agents
              </Button>
              <Button
                onClick={() => {
                  pickKind("home");
                }}
                size="sm"
                variant={kind === "home" ? "default" : "outline"}
              >
                Home
              </Button>
            </div>
            {kind === "app" || kind === "workflow" ? (
              <div {...stylex.props(styles.group)}>
                <Button
                  onClick={() => {
                    pickScenario("full");
                  }}
                  size="sm"
                  variant={scenario === "full" ? "secondary" : "ghost"}
                >
                  Brain
                </Button>
                <Button
                  onClick={() => {
                    pickScenario("seen");
                  }}
                  size="sm"
                  variant={scenario === "seen" ? "secondary" : "ghost"}
                >
                  Activity
                </Button>
                <Button
                  onClick={() => {
                    pickScenario("none");
                  }}
                  size="sm"
                  variant={scenario === "none" ? "secondary" : "ghost"}
                >
                  Plain
                </Button>
              </div>
            ) : null}
            {kind === "agents" ? (
              <div {...stylex.props(styles.group)}>
                <Button
                  onClick={() => {
                    setAgentScope("company");
                  }}
                  size="sm"
                  variant={agentScope === "company" ? "secondary" : "ghost"}
                >
                  Company
                </Button>
                <Button
                  onClick={() => {
                    setAgentScope("own");
                  }}
                  size="sm"
                  variant={agentScope === "own" ? "secondary" : "ghost"}
                >
                  Personal
                </Button>
              </div>
            ) : null}
          </div>
        }
        title={titles[kind]}
      />
      {kind === "app" || kind === "workflow" ? (
        <MakeStart
          findings={findings}
          kind={kind}
          onDismiss={(item) => {
            setDismissed((prev) => [...prev, item.routine]);
          }}
        />
      ) : null}
      {kind === "agents" ? <AgentStart scope={agentScope} /> : null}
      {kind === "home" ? (
        <div {...stylex.props(styles.homeFrame)}>
          <ChatStart
            firstRunFacts={sampleHomeFacts}
            ideas={undefined}
            make={undefined}
          />
        </div>
      ) : null}
    </CalmPage>
  );
};

export const Route = createFileRoute("/_shell/empty-preview")({
  validateSearch: (search: Record<string, unknown>) => ({
    kind: kindOf(search.kind),
    s: scenarioOf(search.s),
  }),
  component: EmptyPreviewPage,
});
