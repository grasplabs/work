import type { Profile as OpenTeammate } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate } from "@tanstack/react-router";

import { Composer } from "./composer.tsx";
import { look } from "./look-styles.ts";
import type { Before } from "./request-draft.ts";

const styles = stylex.create({
  root: { gap: space["2"], padding: space["2"] },
});

/** A request written again in the place of the one before it, so nothing begun in the box below is in its way. */
export const Anew = ({
  before,
  teammate,
  onCancel,
  onSent,
}: {
  before: Before;
  teammate: OpenTeammate;
  onCancel: () => void;
  onSent: () => void;
}) => {
  const navigate = useNavigate();
  return (
    <div {...stylex.props(look.stack, styles.root)}>
      <Composer
        instead={before}
        onCalendars={() => {
          void navigate({
            to: "/teammates",
            search: { item: teammate.teammateId, open: "calendars" },
          });
        }}
        onSent={onSent}
        teammate={teammate}
      />
      <span>
        <Button onClick={onCancel} size="sm" variant="ghost">
          <Trans>Cancel</Trans>
        </Button>
      </span>
    </div>
  );
};
