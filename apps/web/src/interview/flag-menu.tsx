import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { languageOptions } from "../frame/language-options.ts";
import { chooseLocale, isLocale, localeNames } from "../i18n.ts";
import type { Locale } from "../i18n.ts";
import { face } from "./face.stylex.ts";
import { RoundFlag } from "./round-flag.tsx";

// The language in the interview's header: its flag alone. A press opens the
// five languages right there, and whatever they were doing goes on in the
// one they pick.

const styles = stylex.create({
  button: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: "3rem",
    height: "3rem",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: "50%",
    cursor: "pointer",
    touchAction: "manipulation",
    backgroundColor: {
      default: "transparent",
      ":is([data-open], [aria-expanded=true])": face.glass,
      [media.hover]: { default: null, ":hover": face.glass },
    },
    transform: { default: null, ":active": "scale(0.94)" },
    transitionProperty: "background-color, transform",
    transitionDuration: motionVars.hover,
  },
  flag: { display: "block", width: "1.75rem", height: "1.75rem" },
  row: { display: "inline-flex", alignItems: "center", gap: space["3"] },
  small: { display: "block", width: "1.375rem", height: "1.375rem" },
});

export const FlagMenu = () => {
  const { t, i18n } = useLingui();
  const locale: Locale = isLocale(i18n.locale) ? i18n.locale : "en";
  const language = localeNames[locale];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          aria-label={t`Language: ${language}`}
          type="button"
          {...stylex.props(styles.button, focusRing)}
        >
          <span {...stylex.props(styles.flag)}>
            <RoundFlag locale={locale} />
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          onValueChange={(value) => {
            if (isLocale(value)) {
              void chooseLocale(value);
            }
          }}
          value={locale}
        >
          {languageOptions.map(({ code, name }) => (
            <DropdownMenuRadioItem
              closeOnSelect
              key={code}
              label={name}
              value={code}
            >
              <span lang={code} {...stylex.props(styles.row)}>
                <span {...stylex.props(styles.small)}>
                  <RoundFlag locale={code} />
                </span>
                {name}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
