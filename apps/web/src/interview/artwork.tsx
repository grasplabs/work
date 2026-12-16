import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import type { Locale } from "../i18n.ts";
import de from "./assets/flag-de.png";
import en from "./assets/flag-en.png";
import es from "./assets/flag-es.png";
import fr from "./assets/flag-fr.png";
import nl from "./assets/flag-nl.png";
import envelope from "./assets/interview-done.png";
import notebook from "./assets/summary-notes.png";

const flags = { de, en, es, fr, nl };
const styles = stylex.create({
  flag: { display: "block", width: "1.5rem", height: "auto" },
  large: { width: "3.5rem" },
  prop: {
    display: "block",
    width: "clamp(7rem, 24svh, 14rem)",
    height: "auto",
    flexShrink: 0,
    marginBlock: "-1rem",
    filter: `drop-shadow(0 0.5rem 0.5rem ${colors.shadowColorSoft})`,
  },
  notes: {
    width: "clamp(5rem, 26svh, 14rem)",
  },
});

export const InterviewFlag = ({
  locale,
  large = false,
}: {
  locale: Locale;
  large?: boolean;
}) => (
  <img
    alt=""
    src={flags[locale]}
    width={384}
    height={288}
    {...stylex.props(styles.flag, large && styles.large)}
  />
);

export const InterviewProp = ({ kind }: { kind: "notes" | "envelope" }) => (
  <img
    alt=""
    src={kind === "notes" ? notebook : envelope}
    width={768}
    height={768}
    {...stylex.props(styles.prop, kind === "notes" && styles.notes)}
  />
);
