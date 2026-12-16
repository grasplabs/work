import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  AppWindowIcon,
  CodeIcon,
  DatabaseIcon,
  Icon,
  SettingsIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate } from "@tanstack/react-router";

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

const styles = stylex.create({
  // One row whatever the room: the bar's start gives way round it.
  views: { flexShrink: 0 },
  withVersion: {
    display: { default: "inline", "@container bar (width < 84rem)": "none" },
  },
  // A view's word, which gives way to its icon where the bar is narrow.
  word: {
    display: {
      default: "inline",
      "@container bar (width < 64rem)": "none",
    },
  },
});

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
    <ToggleGroup
      aria-label={t({ message: "Views", context: "an app's workspace views" })}
      onValueChange={(value) => {
        const picked = order.find((each) => each === value[0]);
        // Pressing the view shown again lifts it: it stays.
        if (picked === undefined || picked === view) {
          return;
        }
        void navigate({
          replace: true,
          search: {
            env: held.env,
            width: held.width,
            view: picked === "preview" ? undefined : picked,
          },
        });
      }}
      style={styles.views}
      value={[view]}
    >
      {order.map((each) => (
        <ToggleGroupItem
          aria-label={names[each]}
          key={each}
          value={each}
          // Code's file comes as its view is pointed at, ahead of the press.
          {...(each === "code"
            ? { onFocus: preloadAppCode, onPointerEnter: preloadAppCode }
            : {})}
        >
          <Icon icon={icons[each]} />
          <span
            {...stylex.props(withVersion ? styles.withVersion : styles.word)}
          >
            {names[each]}
          </span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
};
