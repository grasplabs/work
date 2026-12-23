import type { Profile as OpenTeammate } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { usePagePanelShown } from "../frame/page-panel.tsx";
import type { Before } from "./begun.ts";
import { Composer } from "./composer.tsx";
import type { Thread } from "./draft-words.ts";
import { look } from "./look-styles.ts";

const styles = stylex.create({
  root: { gap: space["2"], padding: space["2"] },
});

/** A request written again in the place of the one before it, so nothing begun in the box below is in its way. */
export const Anew = ({
  before,
  teammate,
  threads,
  onCancel,
  onOpen,
  onSent,
}: {
  before: Before;
  teammate: OpenTeammate;
  threads: readonly Thread[];
  onCancel: () => void;
  onOpen: (draftId: string) => void;
  onSent: () => void;
}) => {
  const { show } = usePagePanelShown();
  return (
    <div {...stylex.props(look.stack, styles.root)}>
      <Composer
        instead={before}
        onCalendars={() => {
          show(true);
        }}
        onOpen={onOpen}
        onSent={onSent}
        teammate={teammate}
        threads={threads}
      />
      <span>
        <Button onClick={onCancel} size="sm" variant="ghost">
          <Trans>Cancel</Trans>
        </Button>
      </span>
    </div>
  );
};
