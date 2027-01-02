import * as stylex from "@stylexjs/stylex";

const styles = stylex.create({
  cut: {
    display: "block",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});

/**
 * Words on one line, in the type round them, that end in an ellipsis where
 * they don't fit, whole under the pointer. Plain words, so not Damsko's
 * truncated Text: its tooltip describes a control, which needs a name, and
 * words that are pressed or copied beside them have none of their own.
 */
export const CutLine = ({ children }: { children: string }) => (
  <span title={children} {...stylex.props(styles.cut)}>
    {children}
  </span>
);
