import {
  Alert,
  AlertAction,
  AlertDescription,
} from "@grasp-os/ui/components/alert";
import type { AlertVariant } from "@grasp-os/ui/components/alert";
import { colors, size as sizes, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

// The rows of an app's settings cards that Damsko's responsive Field
// doesn't draw: a notice across the card (`RowAlert`), its sides on the
// table's inset (Damsko's field row), and the rows of one card, one under
// the other.

const styles = stylex.create({
  rows: { display: "flex", flexDirection: "column", minWidth: 0 },
  // A hairline over every notice but a card's first: the rows of one card, apart.
  alertRow: {
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
    borderBlockStartWidth: { default: sizes.hairline, ":first-child": 0 },
    paddingBlock: space["2"],
    paddingInline: space.tableCellInline,
  },
});

/** The rows of one card, a hairline between them and no frame. */
export const SettingsRows = ({ children }: { children: ReactNode }) => (
  <div data-slot="settings-rows" {...stylex.props(styles.rows)}>
    {children}
  </div>
);

/** A notice across a settings card, in a row of its own, with what to do about it where there is something. */
export const RowAlert = ({
  variant = "default",
  action,
  children,
}: {
  variant?: AlertVariant;
  /** One Button of size `xs`. */
  action?: ReactNode;
  children: ReactNode;
}) => (
  <div data-slot="row-alert" {...stylex.props(styles.alertRow)}>
    <Alert variant={variant}>
      <AlertDescription>{children}</AlertDescription>
      {action === undefined ? null : <AlertAction>{action}</AlertAction>}
    </Alert>
  </div>
);
