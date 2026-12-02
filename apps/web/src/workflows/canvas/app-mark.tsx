import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { AppWindowIcon, Icon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors, size as sizes, space } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

// An app's own mark (concept/workflow-canvas only): a brand's vector mark
// where Damsko or the repo has it, else its logo from Hunter's logo API by
// the app's domain (only the domain is sent), else a quiet app icon when
// the logo does not load. No mark is drawn by hand.

/** An app: its name, and its vector mark or its domain. */
export interface App {
  name: string;
  /** A vector mark the repo has (brand-logos.ts). */
  logo?: IconData;
  /** Its own domain, for its logo from Hunter. */
  domain?: string;
}

// A mark's sizes: Damsko's icon sizes, then Avatar's xs, then one step (space 1) above it,
// which Damsko has no size token for.
const LG = `calc(${sizes.avatarXs} + ${space["1"]})`;

const styles = stylex.create({
  image: { display: "block", objectFit: "contain", flexShrink: 0 },
  xs: {
    width: sizes.iconSm,
    height: sizes.iconSm,
    [iconVars.size]: sizes.iconSm,
  },
  sm: {
    width: sizes.iconDefault,
    height: sizes.iconDefault,
    [iconVars.size]: sizes.iconDefault,
  },
  md: {
    width: sizes.avatarXs,
    height: sizes.avatarXs,
    [iconVars.size]: sizes.avatarXs,
  },
  lg: { width: LG, height: LG, [iconVars.size]: LG },
  fallback: {
    display: "inline-flex",
    color: colors.mutedForeground,
  },
});

/** BrandIcon's size for a mark's. */
const brandSize = { xs: "xs", sm: "sm", md: "default", lg: "default" } as const;

/** An app's mark, decorative: the words beside it name the app. */
export const AppMark = ({
  app,
  size = "sm",
}: {
  app: App;
  size?: "xs" | "sm" | "md" | "lg";
}) => {
  const [failed, setFailed] = useState(false);
  if (app.logo !== undefined) {
    return (
      <BrandIcon
        decorative
        logo={app.logo}
        name={app.name}
        size={brandSize[size]}
        tile={false}
      />
    );
  }
  if (app.domain === undefined || failed) {
    return (
      <span aria-hidden="true" {...stylex.props(styles.fallback, styles[size])}>
        <Icon icon={AppWindowIcon} />
      </span>
    );
  }
  return (
    <img
      alt=""
      loading="lazy"
      onError={() => {
        setFailed(true);
      }}
      referrerPolicy="no-referrer"
      src={`https://logos.hunter.io/${encodeURIComponent(app.domain)}`}
      {...stylex.props(styles.image, styles[size])}
    />
  );
};

/** The apps the board uses, by name. */
export const apps = {
  outlook: { name: "Outlook", domain: "outlook.com" },
  exact: { name: "Exact", domain: "exact.com" },
  mollie: { name: "Mollie", domain: "mollie.com" },
  sendcloud: { name: "Sendcloud", domain: "sendcloud.com" },
  microsoft: { name: "Microsoft 365", domain: "microsoft.com" },
  slack: { name: "Slack", domain: "slack.com" },
  notion: { name: "Notion", domain: "notion.so" },
  linear: { name: "Linear", domain: "linear.app" },
  anthropic: { name: "Anthropic", domain: "anthropic.com" },
  openai: { name: "OpenAI", domain: "openai.com" },
} satisfies Record<string, App>;
