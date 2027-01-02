import { Badge } from "@grasp-os/ui/components/badge";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { Icon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { formatNumber } from "../format.ts";

/**
 * Beside a docked chat the bar keeps its room for the name: in German the
 * words alone would take it.
 */
const ICONS_ALONE = "@container bar (width < 64rem)";
/**
 * With the version switch in the bar's middle the words need more room: the
 * widest, Spanish beside the folded sidebar's button on a touch screen, takes
 * just over 69rem.
 */
const ICONS_WITH_VERSION = "@container bar (width < 70rem)";
/** The smallest phones' bar, whose parts stand closer (site-header.tsx). */
const SMALL_PHONE_BAR = "@container bar (width < 24rem)";

const styles = stylex.create({
  // One row whatever the room: the bar's start gives way round it.
  views: { flexShrink: 0 },
  withVersion: {
    display: { default: "inline", [ICONS_WITH_VERSION]: "none" },
  },
  // A view's word, which gives way to its icon where the bar is narrow.
  word: {
    display: {
      default: "inline",
      [ICONS_ALONE]: "none",
    },
  },
  view: { width: { default: null, [SMALL_PHONE_BAR]: space["6"] } },
  // On its view's icon alone it stands on the corner, taking no room of its
  // own, and clear of the top the bar is cut at (studio-frame.tsx).
  count: {
    position: { default: "static", [ICONS_ALONE]: "absolute" },
    display: "flex",
    insetBlockStart: `calc(-1 * ${space["2"]})`,
    insetInlineStart: "50%",
    zIndex: 1,
  },
});

export const StudioTabs = <View extends string>({
  order,
  icons,
  names,
  view,
  withVersion,
  waiting,
  onPick,
  preload,
}: {
  order: readonly View[];
  icons: Readonly<Record<View, IconData>>;
  names: Readonly<Record<View, string>>;
  /** The view shown; none where the page shows something else, and no view is pressed. */
  view: View | undefined;
  withVersion?: boolean;
  /** What waits for the reader in a view: how many, and the view's name with that said. */
  waiting?: { view: View; count: number; label: string } | undefined;
  onPick: (view: View) => void;
  preload?: Partial<Record<View, () => void>>;
}) => {
  const { t } = useLingui();
  return (
    <ToggleGroup
      aria-label={t({ message: "Views", context: "an app's workspace views" })}
      onValueChange={(value) => {
        const picked = order.find((each) => each === value[0]);
        // Pressing the view shown again lifts it: it stays.
        if (picked === undefined || picked === view) {
          return;
        }
        onPick(picked);
      }}
      style={styles.views}
      value={view === undefined ? [] : [view]}
    >
      {order.map((each) => {
        const waits =
          waiting?.view === each && waiting.count > 0 ? waiting : undefined;
        const name = waits?.label ?? names[each];
        return (
          <ToggleGroupItem
            aria-label={name}
            key={each}
            // Its word may give way to its icon: said under a pointer and on focus.
            style={styles.view}
            tooltip={name}
            value={each}
            // A view can preload on pointer or keyboard intent.
            {...(preload?.[each] === undefined
              ? {}
              : { onFocus: preload[each], onPointerEnter: preload[each] })}
          >
            <Icon icon={icons[each]} />
            <span
              {...stylex.props(
                withVersion === true ? styles.withVersion : styles.word
              )}
            >
              {names[each]}
            </span>
            {waits === undefined ? null : (
              <span {...stylex.props(styles.count)}>
                <Badge size="sm" variant="warning">
                  {formatNumber(waits.count)}
                </Badge>
              </span>
            )}
          </ToggleGroupItem>
        );
      })}
    </ToggleGroup>
  );
};
