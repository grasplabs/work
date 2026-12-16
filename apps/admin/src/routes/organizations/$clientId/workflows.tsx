import {
  Section as Part,
  SectionHeader,
} from "@grasp-os/ui/components/section-header";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute } from "@tanstack/react-router";

import { WaitingOnConnectionsRows } from "../../../admin/connections.tsx";
import { NeedsHere, workflowNeeds } from "../../../admin/onboarding-needs.tsx";
import { useOrganization } from "../../../admin/organization.tsx";
import { OrgWorkflows } from "../../../admin/workflows.tsx";

const styles = stylex.create({
  // The page's parts, a step further apart than the lines within each.
  parts: { display: "flex", flexDirection: "column", gap: space["10"] },
});

/**
 * An organization's Workflows: what in them needs Grasp, the most
 * pressing first; how far each piece of work is known, and what it still
 * lacks; then, once core reports it, the workflows the company built that
 * wait on a connection.
 */
const Workflows = () => {
  const { view, admin } = useOrganization();
  const { integrations } = admin.snapshot;
  return (
    <div {...stylex.props(styles.parts)}>
      <NeedsHere
        clientId={admin.client.id}
        id="workflow-needs"
        kinds={workflowNeeds}
        view={view}
      />
      <OrgWorkflows clientId={admin.client.id} view={view} />
      {integrations === null ? null : (
        <Part aria-labelledby="waiting">
          <SectionHeader
            description="Workflows built by the organization that can’t run yet because an app isn’t connected, stopped working or lacks an approved connection."
            id="waiting"
            title="Waiting on a connection"
            variant="group"
          />
          <WaitingOnConnectionsRows integrations={integrations} />
        </Part>
      )}
    </div>
  );
};

export const Route = createFileRoute("/organizations/$clientId/workflows")({
  component: Workflows,
});
