import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Icon, InfoIcon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { BackPill, useSidebarAway } from "../frame/back-pill.tsx";
import { usePagePanelShown } from "../frame/page-panel.tsx";
import { SiteHeader } from "../frame/site-header.tsx";
import { look } from "./look-styles.ts";

// The bar over every page about teammates, the frame's own: the way back
// where the sidebar that shows it is out of sight, whose page it is, and
// what it can do.

const styles = stylex.create({
  name: { flexShrink: 1, minWidth: 0 },
  face: { display: "inline-flex", flexShrink: 0 },
  // Beside the name where there is room, else in a row of its own under the bar.
  beside: {
    flexShrink: 0,
    display: {
      default: "flex",
      "@container agents (width < 44rem)": "none",
    },
  },
  under: {
    display: {
      default: "none",
      "@container agents (width < 44rem)": "flex",
    },
    flexShrink: 0,
    flexWrap: "wrap",
    paddingInline: space["4"],
    paddingBlock: space["2"],
  },
});

/** A page's way back, name and tools. `back` stands only where the sidebar is out of sight. */
export const PageBar = ({
  face,
  title,
  about,
  back = true,
  actions,
}: {
  face?: ReactNode;
  title: string;
  /** What else there is to say of it, after its name. */
  about?: ReactNode;
  /** Whether it leads back to the first of these pages; not on that page itself. */
  back?: boolean;
  actions?: ReactNode;
}) => {
  const { t } = useLingui();
  const away = useSidebarAway();
  return (
    <>
      <SiteHeader
        actions={actions}
        // Its own way back stands in `lead`.
        back={{ label: t`Teammates`, to: "/teammates" }}
        lead={
          <>
            {away && back ? (
              <BackPill
                label={
                  <span {...stylex.props(visuallyHidden)}>
                    <Trans>Teammates</Trans>
                  </span>
                }
                render={(words) => (
                  <Link aria-label={t`Back to Teammates`} to="/teammates">
                    {words}
                  </Link>
                )}
              />
            ) : null}
            {face === undefined ? null : (
              <span {...stylex.props(styles.face)}>{face}</span>
            )}
            <Heading level={1} size="xs" style={styles.name}>
              <span title={title} {...stylex.props(look.line)}>
                {title}
              </span>
            </Heading>
            {about === undefined ? null : (
              <span {...stylex.props(look.row, styles.beside)}>{about}</span>
            )}
          </>
        }
      />
      {about === undefined ? null : (
        <div {...stylex.props(look.row, styles.under)}>{about}</div>
      )}
    </>
  );
};

/** Shows or hides what is behind the teammate, at the bar's end. */
export const DetailsToggle = () => {
  const { t } = useLingui();
  const { shown, show } = usePagePanelShown();
  return (
    <Button
      aria-expanded={shown}
      aria-label={t`Details`}
      onClick={() => {
        show(!shown);
      }}
      size="icon-sm"
      tooltip={shown ? t`Hide details` : t`Show details`}
      variant="ghost"
    >
      <Icon icon={InfoIcon} />
    </Button>
  );
};
