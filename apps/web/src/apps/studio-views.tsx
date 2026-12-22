import {
  AppWindowIcon,
  CodeIcon,
  DatabaseIcon,
  SettingsIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";

import { StudioTabs } from "../frame/studio-tabs.tsx";
import { preloadAppCode } from "./app-code-load.ts";
import type { WorkspaceView } from "./app-workspace.tsx";
import { useWorkspaceSearch } from "./workspace-search.ts";

// An App's workspace views at the start of its studio's bar
// (studio-frame.tsx), as Bolt's are: Preview, Code, Data and General, the
// App's settings, whose own tabs open its sections (app-settings.tsx). The
// sidebar stays the product's own the whole time. Each view is the
// workspace's own address (`?view=`), so a link to one opens it; switching
// keeps which version shows (`env`) and how wide the preview is drawn.
// Each has its icon and its word; where the bar is narrow (beside the
// docked chat, on a phone) the icons alone, each still named by its word.

/** The views, in the bar's order. */
const order: readonly WorkspaceView[] = ["preview", "code", "data", "settings"];

const icons: Readonly<Record<WorkspaceView, IconData>> = {
  preview: AppWindowIcon,
  code: CodeIcon,
  data: DatabaseIcon,
  settings: SettingsIcon,
};

/** The workspace's views, the one shown (`view`) pressed. */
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
  const names: Readonly<Record<WorkspaceView, string>> = {
    preview: t({ message: "Preview", context: "an app's workspace view" }),
    code: t({ message: "Code", context: "an app's workspace view" }),
    data: t({ message: "Data", context: "an app's workspace view" }),
    settings: t({ message: "General", context: "an app's workspace view" }),
  };
  return (
    <StudioTabs
      order={order}
      icons={icons}
      names={names}
      view={view}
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
