import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { AppWindowIcon, Icon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors } from "@grasp-os/ui/lib/tokens.stylex";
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

const styles = stylex.create({
  image: { display: "block", objectFit: "contain", flexShrink: 0 },
  xs: { width: 16, height: 16 },
  sm: { width: 20, height: 20 },
  md: { width: 24, height: 24 },
  lg: { width: 28, height: 28 },
  fallback: {
    display: "inline-flex",
    color: colors.mutedForeground,
  },
  fallbackXs: { [iconVars.size]: "16px" },
  fallbackSm: { [iconVars.size]: "20px" },
  fallbackMd: { [iconVars.size]: "24px" },
  fallbackLg: { [iconVars.size]: "28px" },
});

/** BrandIcon's size for a mark's. */
const brandSize = { xs: "xs", sm: "sm", md: "default", lg: "default" } as const;
const fallbackSize = {
  xs: styles.fallbackXs,
  sm: styles.fallbackSm,
  md: styles.fallbackMd,
  lg: styles.fallbackLg,
};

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
      <span
        aria-hidden="true"
        {...stylex.props(styles.fallback, fallbackSize[size])}
      >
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
