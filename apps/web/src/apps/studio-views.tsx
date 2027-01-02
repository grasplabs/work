import { AppWindowIcon, CodeIcon, DatabaseIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";

import { StudioTabs } from "../frame/studio-tabs.tsx";
import { preloadAppCode } from "./app-code-load.ts";
import type { WorkspaceView } from "./app-workspace.tsx";
import { useWorkspaceSearch } from "./workspace-search.ts";

// An App's workspace views at the start of its studio's bar
// (studio-frame.tsx), as Bolt's are: Preview, Code and Data; its settings
// open by their own icon at the bar's end (app-workspace.tsx). The sidebar
// stays the product's own the whole time. Each view is the workspace's own
// address (`?view=`), so a link to one opens it; switching keeps which
// version shows (`env`) and how wide the preview is drawn.
// Each has its icon and its word; where the bar is narrow (beside the
// docked chat, on a phone) the icons alone, each still named by its word.

/** The views, in the bar's order. */
const order = ["preview", "code", "data"] as const;

type StudioView = (typeof order)[number];

const icons: Readonly<Record<StudioView, IconData>> = {
  preview: AppWindowIcon,
  code: CodeIcon,
  data: DatabaseIcon,
};

/** The workspace's views, the one shown (`view`) pressed; none of them while its settings show. */
export const StudioViews = ({
  view,
  withVersion,
}: {
  view: WorkspaceView;
  withVersion: boolean;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate({ from: "/apps/$app" });
  const held = useWorkspaceSearch();
  const names: Readonly<Record<StudioView, string>> = {
    preview: t({ message: "Preview", context: "an app's workspace view" }),
    code: t({ message: "Code", context: "an app's workspace view" }),
    data: t({ message: "Data", context: "an app's workspace view" }),
  };
  return (
    <StudioTabs
      order={order}
      icons={icons}
      names={names}
      view={view === "settings" ? undefined : view}
      withVersion={withVersion}
      preload={{ code: preloadAppCode }}
      onPick={(picked) => {
        void navigate({
          replace: true,
          search: {
            env: held.env,
            width: held.width,
            view: picked === "preview" ? undefined : picked,
          },
        });
      }}
    />
  );
};
