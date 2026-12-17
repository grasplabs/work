import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { prose } from "../frame/contrast-tray.ts";
import { styles } from "./styles.ts";
import type { Teammates } from "./use-teammates.ts";

export const DevMail = ({ team }: { team: Teammates }) => {
  const { t } = useLingui();
  const [blocked, setBlocked] = useState(false);
  const name = team.page?.mailbox?.display ?? "Nova";
  const labels = {
    reply: t`Femke replies`,
    hostile: t`Hostile outside email`,
    cc: t`CC ${name} on a thread`,
  };
  return (
    <>
      <div {...stylex.props(styles.row)}>
        {(["cc", "reply", "hostile"] as const).map((kind) => (
          <Button
            key={kind}
            size="sm"
            variant="outline"
            disabled={team.busy}
            onClick={async () => {
              setBlocked(false);
              const ok = await team.act({ type: "simulate", kind });
              setBlocked(ok === true && kind === "hostile");
            }}
          >
            {labels[kind]}
          </Button>
        ))}
        {blocked && <Text>{t`Blocked before any action.`}</Text>}
      </div>
      <details>
        <summary {...stylex.props(styles.summary)}>{t`Local outbox`}</summary>
        <Text
          color="muted"
          size="sm"
        >{t`Captured locally. No email leaves this computer.`}</Text>
        {team.page?.items
          .filter((item) => item.status === "sent")
          .map((item) => (
            <div key={item.id}>
              <Text weight="medium">{item.contact}</Text>
              <p {...stylex.props(prose.text)}>{item.body}</p>
            </div>
          ))}
      </details>
    </>
  );
};
