import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Icon, InfoIcon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { BackPill } from "../frame/back-pill.tsx";
import { usePagePanelShown } from "../frame/page-panel.tsx";
import { SiteHeader } from "../frame/site-header.tsx";
import { look } from "./look-styles.ts";

// The bar over every page about Souls, the frame's own: the way back, whose
// page it is, and what it can do.

const styles = stylex.create({
  name: { flexShrink: 1, minWidth: 0 },
});

/** Where a page about one leads back to: the person's own, or the company's. */
export interface Back {
  view?: "company";
}

/** The way back, then the page's name. */
export const PageBar = ({
  title,
  back,
  actions,
  named = false,
}: {
  title: string;
  back?: Back;
  actions?: ReactNode;
  /** The page has its name in a heading already: here it is for the eye alone. */
  named?: boolean;
}) => {
  const { t } = useLingui();
  const words = (
    <span title={title} {...stylex.props(look.line)}>
      {title}
    </span>
  );
  return (
    <SiteHeader
      actions={actions}
      // Its own way back stands in `lead`.
      back={{ label: t`Souls`, to: "/teammates" }}
      lead={
        <>
          <BackPill
            label={
              <span {...stylex.props(visuallyHidden)}>
                <Trans>Souls</Trans>
              </span>
            }
            render={(label) => (
              <Link
                aria-label={t`Back to Souls`}
                search={back ?? {}}
                to="/teammates"
              >
                {label}
              </Link>
            )}
          />
          {named ? (
            <span
              aria-hidden="true"
              {...stylex.props(look.small, look.medium, styles.name)}
            >
              {words}
            </span>
          ) : (
            <Heading level={1} size="xs" style={styles.name}>
              {words}
            </Heading>
          )}
        </>
      }
    />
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
