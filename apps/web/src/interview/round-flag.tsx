import * as stylex from "@stylexjs/stylex";

import { flagAddress } from "../frame/flag.tsx";
import type { FlagData } from "../frame/flag.tsx";
import { languageOptions } from "../frame/language-options.ts";
import type { Locale } from "../i18n.ts";

// A language's flag as a round button face: filled to its edge, a rim of
// white light round it. Hidden from a screen reader: the language's own
// name says it.

const styles = stylex.create({
  flag: {
    display: "block",
    width: "100%",
    height: "100%",
    borderRadius: "50%",
    objectFit: "cover",
    boxShadow: "0 0 0 2px rgb(255 255 255 / 0.9)",
    pointerEvents: "none",
    userSelect: "none",
  },
  large: {
    boxShadow:
      "0 0 0 4px rgb(255 255 255 / 0.85), 0 14px 26px -14px rgb(30 30 120 / 0.6)",
  },
});

const flags = new Map<Locale, FlagData>(
  languageOptions.map(({ code, flag }) => [code, flag])
);

export const RoundFlag = ({
  locale,
  large = false,
}: {
  locale: Locale;
  large?: boolean;
}) => (
  <img
    alt=""
    draggable={false}
    src={flagAddress(flags.get(locale) ?? "")}
    {...stylex.props(styles.flag, large && styles.large)}
  />
);
