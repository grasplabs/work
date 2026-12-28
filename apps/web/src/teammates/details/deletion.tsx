import type { Profile } from "@grasp-os/shared/teammates";
import { SidePanelSection } from "@grasp-os/ui/components/side-panel";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate } from "@tanstack/react-router";

import { useCore } from "../../core/use-core.ts";
import { Asks } from "../asks.tsx";
import { look } from "../look-styles.ts";
import { letGoOf } from "../sending.ts";
import { tellDesks } from "../sync.ts";
import { forget } from "../unsent-drafts.ts";
import { keyOf } from "./profile.ts";
import { section } from "./section-styles.ts";

/** Its end, and that of all its work. */
export const Deletion = ({ teammate }: { teammate: Profile }) => {
  const { t } = useLingui();
  const core = useCore();
  const navigate = useNavigate();
  const { teammateId, name } = teammate;
  return (
    <SidePanelSection title={t`Delete`}>
      <div {...stylex.props(look.stack, section.box)}>
        <Asks
          about={t`All the work ${name} did goes with it. You can’t undo this.`}
          ask={<Trans>Delete {name}</Trans>}
          onYes={async (session) => {
            await session.teammates.delete(keyOf(teammate));
            // Nothing written for it can go anywhere now: leaving loses nothing.
            letGoOf(core, teammateId);
            forget(core, teammateId);
            await navigate({ to: "/teammates" });
            await tellDesks();
          }}
          title={t`Delete ${name}?`}
          yes={t`Delete`}
        />
      </div>
    </SidePanelSection>
  );
};
