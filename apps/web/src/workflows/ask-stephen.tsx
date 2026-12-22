import { FieldStatus } from "@grasp-os/ui/components/field";
import { Switch } from "@grasp-os/ui/components/switch";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { SettingRow } from "../frame/setting-row.tsx";
import { useCoreAction } from "../use-core-action.ts";

// Whether people may ask Stephen to start a workflow in their chat app
// (core's channels/workflow-offers.ts): for its owner only, off until
// they turn it on. He offers it on a card to anyone who could start it
// themselves, and it starts, as them, only when they press Start.

const styles = stylex.create({
  // On the row's end edge, under its name too, as on a phone.
  end: { marginInlineStart: "auto" },
});

/** The owner's switch for letting people start `workflow` from Teams, where Stephen answers them. */
export const AskStephen = ({
  workflow,
  askable,
}: {
  workflow: string;
  askable: boolean;
}) => {
  const { t } = useLingui();
  const [on, setOn] = useState(askable);
  const { busy, failure, run } = useCoreAction();
  const change = async (next: boolean) => {
    const done = await run(async (session) => {
      await session.workflowResources.setAskable(workflow, next);
      return true;
    });
    if (done === true) {
      setOn(next);
    }
  };
  return (
    <SettingRow
      error={failure}
      info={t`Stephen, Grasp in Microsoft Teams, can offer it to anyone who may start it. It starts only when they press Start, and runs as them.`}
      label={t`Start from Microsoft Teams`}
    >
      <>
        <Switch
          checked={on}
          disabled={busy}
          style={styles.end}
          onCheckedChange={(next) => {
            void change(next);
          }}
        />
        <FieldStatus status={busy ? "loading" : "idle"} />
      </>
    </SettingRow>
  );
};
