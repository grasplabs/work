import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { Icon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

const styles = stylex.create({
  // One row whatever the room: the bar's start gives way round it.
  views: { flexShrink: 0 },
  withVersion: {
    display: { default: "inline", "@container bar (width < 84rem)": "none" },
  },
  // A view's word, which gives way to its icon where the bar is narrow.
  fourViews: {
    display: { default: "inline", "@container bar (width < 64rem)": "none" },
  },
  word: {
    display: {
      default: "inline",
      // Three short words fit beside a docked chat on a laptop.
      "@container bar (width < 47rem)": "none",
    },
  },
});

export const StudioTabs = <View extends string>({
  order,
  icons,
  names,
  view,
  withVersion,
  onPick,
  preload,
}: {
  order: readonly View[];
  icons: Readonly<Record<View, IconData>>;
  names: Readonly<Record<View, string>>;
  view: View;
  withVersion?: boolean;
  onPick: (view: View) => void;
  preload?: Partial<Record<View, () => void>>;
}) => {
  const { t } = useLingui();
  const word = order.length > 3 ? styles.fourViews : styles.word;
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
      value={[view]}
    >
      {order.map((each) => (
        <ToggleGroupItem
          aria-label={names[each]}
          key={each}
          value={each}
          // A view can preload on pointer or keyboard intent.
          {...(preload?.[each] === undefined
            ? {}
            : { onFocus: preload[each], onPointerEnter: preload[each] })}
        >
          <Icon icon={icons[each]} />
          <span
            {...stylex.props(withVersion === true ? styles.withVersion : word)}
          >
            {names[each]}
          </span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
};
