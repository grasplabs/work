import type { TeammatePage } from "@grasp-os/shared/teammate-actions";
import { Button } from "@grasp-os/ui/components/button";
import { CopyButton } from "@grasp-os/ui/components/copy-button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@grasp-os/ui/components/tooltip";
import { Icon, LockIcon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { layout, surface } from "../frame/contrast-tray.ts";
import { Charter } from "./charter.tsx";
import { Review } from "./crossing.tsx";
import { DevMail } from "./dev.tsx";
import { Line } from "./line.tsx";
import { orbState } from "./orb-state.ts";
import type { DeskProps } from "./page.tsx";
import { styles } from "./styles.ts";

const Trust = ({ page, name }: { page: TeammatePage; name: string }) => {
  const { t } = useLingui();
  const stops = {
    shadow: t`Shadow`,
    asks_first: t`Asks first`,
    tells_you: t`Tells you`,
    in_limits: t`In limits`,
  };
  const receipts = page.items
    .filter((item) => item.status === "sent")
    .slice(0, 20);
  const count = receipts.length;
  const clean = receipts.filter((item) => !item.edited).length;
  return (
    <div {...stylex.props(surface.block, surface.raised, styles.pad)}>
      <div {...stylex.props(styles.rail)}>
        {Object.entries(stops).map(([id, label]) =>
          id === page.trust ? (
            <span key={id} {...stylex.props(styles.picked)}>
              {label}
            </span>
          ) : (
            <Tooltip key={id} toggleable>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  {...stylex.props(styles.muted, focusRing)}
                >
                  {(id === "tells_you" || id === "in_limits") && (
                    <Icon icon={LockIcon} />
                  )}
                  {label}
                </button>
              </TooltipTrigger>
              <TooltipContent>
                {id === "shadow"
                  ? t`${name} practices without sending anything.`
                  : t`${name} earns this with approved work.`}
              </TooltipContent>
            </Tooltip>
          )
        )}
      </div>
      <div {...stylex.props(styles.rail)}>
        {Object.keys(stops).map((id) =>
          id === page.trust ? (
            <Line key={id} name={page.manager?.name ?? name} />
          ) : (
            <span key={id} {...stylex.props(styles.rule)} />
          )
        )}
      </div>
      <Text size="sm" color="muted">
        {count
          ? t`${clean} of ${count} approved without a change`
          : t`Every email needs approval.`}
      </Text>
    </div>
  );
};
const Activity = ({ page, team }: DeskProps) => {
  const { t, i18n } = useLingui();
  const { items } = page;
  const paused = page.status === "paused";
  const receipts = {
    held: t`Held until resume`,
    drafting: t`Drafting…`,
    dismissed: t`Dismissed`,
    failed: t`Couldn’t send. Review before retrying.`,
    pending: t`Waiting for approval`,
    approved: t`Sending…`,
    sent: t`Sent`,
    skipped: t`Skipped`,
    unknown_outcome: t`Delivery uncertain. Check before sending again.`,
  };
  return items
    .filter((item) => paused || item.status !== "pending")
    .map(
      ({ id, digest, contact, status, edited, approvedByYou, at, subject }) => (
        <div
          key={id}
          {...stylex.props(surface.block, surface.raised, styles.pad)}
        >
          <div {...stylex.props(styles.row)}>
            <Text weight="medium">{contact}</Text>
            <Text size="sm" color="muted">
              {receipts[status]}
              {status === "sent" && approvedByYou && (
                <> · {t`You approved it`}</>
              )}
              {status === "sent" && edited && (
                <> · {t`Edited before sending`}</>
              )}
            </Text>
            {at > 0 && (
              <time
                dateTime={new Date(at).toISOString()}
                {...stylex.props(styles.end, styles.muted)}
              >
                {new Intl.DateTimeFormat(i18n.locale, {
                  dateStyle: "short",
                  timeStyle: "short",
                }).format(at)}
              </time>
            )}
            {!paused &&
              (status === "failed" || status === "unknown_outcome") && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={team.busy}
                  onClick={() => {
                    void team.act({
                      type: status === "failed" ? "retry" : "dismiss",
                      id,
                      digest,
                    });
                  }}
                >
                  {status === "failed" ? t`Try again` : t`Dismiss`}
                </Button>
              )}
          </div>
          <Text size="sm" color="muted">
            {subject}
          </Text>
        </div>
      )
    );
};
const Status = ({ page }: { page: TeammatePage }) => {
  const { t } = useLingui();
  const paused = page.status === "paused";
  const { items } = page;
  const { word } = orbState(paused, items);
  const labels = {
    paused: t`Paused`,
    check: t`Needs a check`,
    working: t`Working`,
    waiting: t`Waiting for your OK`,
    watching: t`Watching`,
  };
  if (!page.manager) {
    return labels.check;
  }
  return page.sponsor || paused ? labels[word] : t`Active`;
};
export const Office = (
  desk: DeskProps & { mailbox: NonNullable<TeammatePage["mailbox"]> }
) => {
  const {
    page,
    admin,
    team,
    mailbox: { display: name, address },
  } = desk;
  const { t } = useLingui();
  const [charter, setCharter] = useState(false);
  const { principal, generation, items } = page;
  const paused = page.status === "paused";
  const pending = items.filter((item) => item.status === "pending" && !paused);
  const sponsor = page.manager?.name ?? name;
  return (
    <>
      <div {...stylex.props(surface.block, surface.raised, styles.pad)}>
        <div {...stylex.props(styles.row)}>
          <Heading level={2} size="xs">
            {name} · SDR
          </Heading>
          <Text size="sm" color="muted">
            <Status page={page} />
          </Text>
          {principal !== null && (admin || (page.sponsor && !paused)) && (
            <Button
              variant="outline"
              style={styles.end}
              size="sm"
              disabled={team.busy}
              onClick={() => {
                void team.act({
                  type: paused ? "resume" : "pause",
                  principal,
                  generation,
                });
              }}
            >
              {paused ? t`Resume` : t`Pause`}
            </Button>
          )}
        </div>
        <div {...stylex.props(layout.row)}>
          <Text size="sm">{address}</Text>
          <CopyButton size="icon-xs" value={address} />
        </div>
        {!page.manager && (
          <output>
            {admin
              ? t`Mail is on hold. Choose a new sponsor in the charter.`
              : t`Mail is on hold until a new sponsor is assigned.`}
          </output>
        )}
        <ToggleGroup
          size="sm"
          value={[charter ? "charter" : "desk"]}
          onValueChange={([next]) => {
            if (next !== undefined) {
              setCharter(next === "charter");
            }
          }}
        >
          <ToggleGroupItem value="desk">{t`Desk`}</ToggleGroupItem>
          <ToggleGroupItem value="charter">{t`Charter`}</ToggleGroupItem>
        </ToggleGroup>
      </div>
      {charter ? (
        <Charter key={generation} {...desk} />
      ) : (
        <>
          {page.manager && pending.length === 0 && <Line name={sponsor} />}
          {pending.map((item) => (
            <Review
              key={item.digest}
              item={item}
              name={name}
              palette={page.palette}
              sponsor={sponsor}
              team={team}
            />
          ))}
          {page.sponsor && pending.length === 0 && (
            <div {...stylex.props(styles.row, styles.center)}>
              <Text color="muted" size="sm">
                {paused
                  ? t`Incoming mail is held until you resume.`
                  : t`CC ${name} on a thread. Drafting starts when a prospect replies.`}
              </Text>
            </div>
          )}
          <Trust page={page} name={name} />
          <Activity {...desk} />
          {import.meta.env.DEV && page.local && page.sponsor && (
            <DevMail team={team} />
          )}
        </>
      )}
    </>
  );
};
