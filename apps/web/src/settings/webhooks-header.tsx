import { PageHeader } from "@grasp-os/ui/components/page-header";
import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";

import { PageCrumbs } from "../frame/page-crumbs.tsx";

/**
 * The Webhooks page's header, the same while its list is read and after
 * (event-sources.tsx). In a file of its own: the pending page needs it
 * before the page's code has come.
 */
export const WebhooksHeader = ({ actions }: { actions?: ReactNode }) => {
  const { t } = useLingui();
  return (
    <PageHeader
      actions={actions}
      breadcrumb={
        <PageCrumbs crumbs={[{ label: t`Workflows`, to: "/workflows" }]} />
      }
      description={t`URLs external systems call to start workflows.`}
      title={t`Webhooks`}
    />
  );
};
