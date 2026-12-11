import { STAGES } from "@grasp-os/shared/admin/onboarding-admin";
import type { Stage } from "@grasp-os/shared/admin/onboarding-admin";
import {
  flowInterviews,
  flowOpening,
  flowWaitsForGo,
} from "@grasp-os/shared/onboarding-flow";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@grasp-os/ui/components/tabs";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute, useNavigate } from "@tanstack/react-router";

import { OrgFlow } from "../../../admin/flow.tsx";
import { GettingStarted } from "../../../admin/getting-started.tsx";
import { useOrganization } from "../../../admin/organization.tsx";
import { OrgSteps } from "../../../admin/steps.tsx";

const styles = stylex.create({
  // Room under the tabs before what each holds; the parts a step further apart.
  panel: {
    display: "flex",
    flexDirection: "column",
    gap: space["10"],
    paddingBlockStart: space["6"],
  },
});

interface StepsSearch {
  /** The step that is open; the one the organization is at when none is. */
  stage?: Stage;
  /** The Flow, how much onboarding the company goes through, in place of its steps. */
  tab?: "flow";
}

const Steps = () => {
  const { admin, view } = useOrganization();
  const { snapshot } = admin;
  const { stage, tab = "steps" } = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  // Its admins finished a flow that opens only on Grasp's go: closing it
  // holds them out too. A Grasp that says no flow opens as they finish.
  const waits =
    snapshot.flow !== undefined &&
    flowWaitsForGo(snapshot.flow.flow, snapshot.place?.done ?? []);
  return (
    <Tabs
      onValueChange={(value) => {
        void navigate({ search: value === "flow" ? { tab: "flow" } : {} });
      }}
      value={tab}
    >
      <TabsList aria-label="Steps" variant="line">
        <TabsTrigger value="steps">Steps</TabsTrigger>
        <TabsTrigger value="flow">Flow</TabsTrigger>
      </TabsList>
      <TabsContent value="steps">
        <div {...stylex.props(styles.panel)}>
          <GettingStarted
            agreements={snapshot.agreements}
            clientId={admin.client.id}
            facts={{
              gate: snapshot.gate,
              onGo:
                snapshot.flow !== undefined &&
                flowOpening(snapshot.flow.flow) === "go",
              waits,
              admins: snapshot.company.admins,
              // A Grasp that says no flow goes through all of it.
              interviews:
                snapshot.flow === undefined ||
                flowInterviews(snapshot.flow.flow),
              roster: snapshot.roster !== null,
              plan: snapshot.plan !== null,
              agreed: snapshot.agreed,
              told: snapshot.told,
              paused: snapshot.paused,
            }}
          />
          <OrgSteps
            clientId={admin.client.id}
            flow={admin.snapshot.flow?.flow}
            gate={admin.snapshot.gate}
            paused={admin.snapshot.paused}
            stage={stage ?? view.stage}
            view={view}
            waits={waits}
          />
        </div>
      </TabsContent>
      <TabsContent value="flow">
        <div {...stylex.props(styles.panel)}>
          <OrgFlow clientId={admin.client.id} flow={admin.snapshot.flow} />
        </div>
      </TabsContent>
    </Tabs>
  );
};

/**
 * An organization's Steps: from the first conversation until Grasp opens,
 * the chosen one opened underneath; and its Flow, which of those steps it
 * goes through at all, as a tab beside them.
 */
export const Route = createFileRoute("/organizations/$clientId/steps")({
  // The router keeps what a search had under a key validated away: a
  // step that isn't one is said to be none, not left out.
  validateSearch: (search: Record<string, unknown>): StepsSearch => ({
    stage: STAGES.find((each) => each === search.stage),
    ...(search.tab === "flow" ? { tab: "flow" as const } : {}),
  }),
  component: Steps,
});
