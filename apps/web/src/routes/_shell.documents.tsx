import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  createFileRoute,
  useNavigate,
  useRouteContext,
} from "@tanstack/react-router";

import { brainStyles } from "../brain/brain-styles.ts";
import { DocumentsPage } from "../documents/documents-page.tsx";
import {
  documentsSearchFor,
  documentsSearchOf,
  documentsViewOf,
} from "../documents/documents-view.ts";
import { WorkspaceTabsProvider } from "../frame/artifact-viewer/workspace-tabs.ts";
import { SiteHeader } from "../frame/site-header.tsx";

// Documents (documents/documents-page.tsx): its first screen under the
// bar, or a document open, or a new one written, in the Artifact
// workspace, which is then the whole window, its bar the card's top row,
// as it is in the Brain. The address names what is shown
// (documents-view.ts), so a link opens it.

const Documents = () => {
  const { t } = useLingui();
  const { identity } = useRouteContext({ from: "/_shell" });
  const navigate = useNavigate();
  const view = documentsViewOf(Route.useSearch());
  const open = view.kind !== "home";
  return (
    <WorkspaceTabsProvider full={open}>
      {open ? null : <SiteHeader crumbs={[{ label: t`Documents` }]} />}
      <div {...stylex.props(open ? brainStyles.canvasBody : brainStyles.page)}>
        <DocumentsPage
          onView={(next) => {
            void navigate({
              to: "/documents",
              search: documentsSearchFor(next),
            });
          }}
          teams={identity.teams}
          view={view}
        />
      </div>
    </WorkspaceTabsProvider>
  );
};

export const Route = createFileRoute("/_shell/documents")({
  validateSearch: documentsSearchOf,
  component: Documents,
});
