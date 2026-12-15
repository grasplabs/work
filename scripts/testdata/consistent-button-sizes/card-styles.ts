// Stand-in for StyleX's `create`: root's package doesn't depend on
// `@stylexjs/stylex`, and consistent-button-sizes reads the `stylex.create` AST.
const stylex = { create: <T>(styles: T): T => styles };

export const cardStyles = stylex.create({
  column: {
    display: "flex",
    flexDirection: "column",
  },
  singleGrid: {
    display: "grid",
    gap: "8px",
  },
  twoColumnGrid: {
    display: "grid",
    gridTemplateColumns: "1fr 1fr",
  },
  row: {
    display: "flex",
    flexDirection: "row",
  },
});
