import { connectionIdSchema } from "@grasp-os/shared/ids";
import type { Profile, TeammatesApi } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { SidePanelSection } from "@grasp-os/ui/components/side-panel";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { readWithin } from "../../core/core-connection.ts";
import { changeFailureText } from "../../core/core-dropped-error.ts";
import { useCore } from "../../core/use-core.ts";
import { look } from "../look-styles.ts";
import { Failed } from "../parts.tsx";
import { useReadAgain } from "../sync.ts";
import { useChange } from "../use-change.ts";
import { section } from "./section-styles.ts";

const styles = stylex.create({
  grows: { overflowWrap: "anywhere" },
});

type Calendar = Awaited<
  ReturnType<TeammatesApi["calendarOptions"]>
>["items"][number];

/** The calendars it looks in for free times: the person's own to give, and for its owner those colleagues share. */
export const Calendars = ({
  teammate,
  owns,
  open,
}: {
  teammate: Profile;
  owns: boolean;
  open: boolean;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const { busy, failure, change } = useChange();
  const { teammateId, generation, name } = teammate;
  const [options, setOptions] = useState<readonly Calendar[]>();
  const [unread, setUnread] = useState<string>();
  const read = async (signal: AbortSignal) => {
    if (!open) {
      return;
    }
    try {
      const all: Calendar[] = [];
      let cursor: string | undefined;
      do {
        // oxlint-disable-next-line no-await-in-loop -- each page names the next
        const page = await readWithin(
          core,
          // oxlint-disable-next-line no-loop-func -- read before the next turn
          async (session) =>
            await session.teammates.calendarOptions({
              teammateId,
              generation,
              ...(cursor === undefined ? {} : { cursor }),
            })
        );
        all.push(...page.items);
        cursor = page.next ?? undefined;
      } while (cursor !== undefined && !signal.aborted);
      if (!signal.aborted) {
        setOptions(all);
        setUnread(undefined);
      }
    } catch (error) {
      if (!signal.aborted) {
        setUnread(changeFailureText(error));
      }
    }
  };
  useReadAgain(
    read,
    {
      // Tried again by itself only while they couldn't be read.
      everyMs: open && unread !== undefined ? 60_000 : undefined,
      onReturn: open,
    },
    `${teammateId} ${generation} ${open}`
  );
  const turn = async ({ connectionId: id, status }: Calendar, on: boolean) => {
    const connectionId = connectionIdSchema.parse(id);
    const key = { teammateId, generation };
    await change(async (session) => {
      if (!on) {
        return await session.teammates.calendar(
          owns
            ? { ...key, remove: connectionId }
            : { ...key, revoke: connectionId }
        );
      }
      const shared =
        status === "available"
          ? await session.teammates.calendar({ ...key, share: connectionId })
          : undefined;
      // The owner's own yes is the second half of it.
      return owns
        ? await session.teammates.calendar({
            teammateId,
            generation: shared?.generation ?? generation,
            include: connectionId,
          })
        : shared;
    });
  };
  return (
    <SidePanelSection title={t`Calendars`}>
      <div {...stylex.props(look.stack, section.box)}>
        {options?.length === 0 ? (
          <>
            <Text as="p" color="muted" size="sm">
              <Trans>
                {name} looks in your calendar for free times. It isn’t connected
                yet.
              </Trans>
            </Text>
            <span>
              <Button asChild size="sm" variant="outline">
                <Link to="/connectors">
                  <Trans>Connect your calendar</Trans>
                </Link>
              </Button>
            </span>
          </>
        ) : null}
        {options?.map((each) => {
          const { connectionId, label, status } = each;
          const asked = status === "requested";
          return (
            <div
              key={connectionId}
              {...stylex.props(look.row, look.small, section.line)}
            >
              <span {...stylex.props(look.stack, styles.grows)}>
                <span>{label}</span>
                {asked ? (
                  <span {...stylex.props(look.tiny, look.muted)}>
                    {owns
                      ? t`Wants to share it with ${name}`
                      : t`Shared. The owner still has to say yes.`}
                  </span>
                ) : null}
              </span>
              <Switch
                aria-label={t`Let ${name} look in ${label}`}
                checked={status === "active" || (asked && !owns)}
                disabled={busy}
                onCheckedChange={(on) => {
                  void turn(each, on);
                }}
              />
            </div>
          );
        })}
        {options !== undefined && options.length > 0 ? (
          <Text as="p" color="muted" size="sm">
            <Trans>{name} only sees when you are free or busy.</Trans>
          </Text>
        ) : null}
        <Failed why={failure ?? unread} />
      </div>
    </SidePanelSection>
  );
};
