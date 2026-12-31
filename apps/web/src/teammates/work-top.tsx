import type { Profile } from "@grasp-os/shared/teammates";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";

import { BackPill } from "../frame/back-pill.tsx";
import { calmPageStyles } from "../frame/calm-page-styles.ts";
import { BackRow } from "../frame/calm-page.tsx";

const styles = stylex.create({
  root: { flexShrink: 0 },
});

/** Over the work of a Soul: the way back to its own page. */
export const WorkTop = ({
  teammate: { teammateId, name },
}: {
  teammate: Profile;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.root)}>
      <h1 {...stylex.props(visuallyHidden)}>
        <Trans>The work of {name}</Trans>
      </h1>
      <BackRow>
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
      </BackRow>
    </div>
  );
};
