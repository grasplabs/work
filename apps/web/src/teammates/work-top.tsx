import type { Profile } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";

import { BackPill } from "../frame/back-pill.tsx";
import { calmPageStyles } from "../frame/calm-page-styles.ts";
import { BackRow } from "../frame/calm-page.tsx";
import { usePagePanelShown } from "../frame/page-panel.tsx";

const styles = stylex.create({
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    flexGrow: 1,
  },
  root: { flexShrink: 0 },
});

/** Over the work of a Soul: the way back to its own page, and what is behind it. */
export const WorkTop = ({
  teammate: { teammateId, name },
  detailed,
}: {
  teammate: Profile;
  /** There is something behind it for this person. */
  detailed: boolean;
}) => {
  const { t } = useLingui();
  const { shown, show } = usePagePanelShown();
  return (
    <div {...stylex.props(styles.root)}>
      <h1 {...stylex.props(visuallyHidden)}>
        <Trans>The work of {name}</Trans>
      </h1>
      <BackRow>
        <div {...stylex.props(styles.row)}>
          <BackPill
            label={name}
            render={(words) => (
              <Link
                aria-label={t`Back to ${name}`}
                search={{ item: teammateId }}
                to="/teammates"
              >
                {words}
              </Link>
            )}
            style={calmPageStyles.backPill}
          />
          {detailed ? (
            <span {...stylex.props(calmPageStyles.heading)}>
              <Button
                aria-expanded={shown}
                onClick={() => {
                  show(!shown);
                }}
                size="xs"
                variant="ghost"
              >
                <Trans>Details</Trans>
              </Button>
            </span>
          ) : null}
        </div>
      </BackRow>
    </div>
  );
};
