import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { HoldButton } from "@grasp-os/ui/components/hold-button";
import { Text } from "@grasp-os/ui/components/text";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { surface } from "../frame/contrast-tray.ts";
import type { DeskProps } from "./page.tsx";
import { Mission, Sponsor } from "./sentence.tsx";
import { styles } from "./styles.ts";

export const Charter = ({ team, admin, page }: DeskProps) => {
  const { t } = useLingui();
  const { principal, generation, manager, mailbox } = page;
  const [sponsor, setSponsor] = useState(manager?.id ?? "");
  const [brief, setBrief] = useState(page.brief);
  if (principal === null || !mailbox) {
    return null;
  }
  const { display: name, address } = mailbox;
  const never = [
    [
      t`Never pays, shares files or changes access.`,
      t`The reply writer has no tools.`,
    ],
    [
      t`Never uses a person’s own connection.`,
      t`Only shared connections are available.`,
    ],
    [
      t`Never mails someone outside a known conversation.`,
      t`The recipient must match the conversation.`,
    ],
    [
      t`Never sends a text you didn’t approve.`,
      t`Approval is tied to the exact message.`,
    ],
  ] as const;
  return (
    <>
      <section {...stylex.props(surface.block, surface.raised, styles.pad)}>
        <Heading level={3} size="xs">{t`Mission`}</Heading>
        <Mission brief={brief} change={admin ? setBrief : undefined} />
        {admin &&
          (brief.focus !== page.brief.focus ||
            brief.tone !== page.brief.tone) && (
            <Button
              disabled={team.busy}
              onClick={() => {
                void team.act({ type: "brief", principal, brief });
              }}
            >{t`Save`}</Button>
          )}
      </section>
      <section {...stylex.props(surface.block, surface.raised, styles.pad)}>
        {[
          [
            t`Watches`,
            t`Replies to ${address} in threads shared by colleagues.`,
          ],
          [t`Does alone`, t`Reads replies and writes drafts.`],
          [t`Asks you first`, t`Every email that goes out.`],
        ].map(([title, line]) => (
          <div key={title}>
            <Heading level={3} size="2xs">
              {title}
            </Heading>
            <Text color="muted">{line}</Text>
          </div>
        ))}
        <Heading level={3} size="2xs">{t`Never`}</Heading>
        {never.map(([rule, how]) => (
          <details key={rule}>
            <summary {...stylex.props(styles.summary)}>{rule}</summary>
            <Text size="sm" color="muted">
              {how}
            </Text>
          </details>
        ))}
      </section>
      <section {...stylex.props(surface.block, surface.raised, styles.pad)}>
        {admin ? (
          <>
            <Sponsor members={page.members} value={sponsor} pick={setSponsor} />
            {sponsor && sponsor !== manager?.id && (
              <Button
                disabled={team.busy}
                onClick={() => {
                  void team.act({
                    type: "reassignSponsor",
                    principal,
                    generation,
                    sponsor,
                  });
                }}
              >{t`Change sponsor`}</Button>
            )}
            <Text
              color="muted"
              size="sm"
            >{t`Letting ${name} go retires the address permanently.`}</Text>
            <HoldButton
              variant="destructive"
              disabled={team.busy}
              onConfirm={() => {
                void team.act({ type: "revoke", principal, generation });
              }}
            >{t`Let ${name} go`}</HoldButton>
          </>
        ) : (
          <Text>
            {t`Sponsor`} · {manager?.name}
          </Text>
        )}
      </section>
    </>
  );
};
