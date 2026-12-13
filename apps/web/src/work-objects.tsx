import * as stylex from "@stylexjs/stylex";

const styles = stylex.create({
  art: { display: "block", width: "100%", height: "100%" },
});
const marks = {
  calendar: "calendar",
  mail: "envelope",
  bell: "bell",
  files: "files",
};
type MarkKind = keyof typeof marks;
export const WorkMark = ({ kind }: { kind: MarkKind }) => (
  <img
    alt=""
    aria-hidden="true"
    src={`/first-run/${marks[kind]}.webp`}
    width={256}
    height={256}
    {...stylex.props(styles.art)}
  />
);
