import type { AppRequest } from "@grasp-os/shared/connect";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@grasp-os/ui/components/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, InboxIcon } from "@grasp-os/ui/lib/icons";
import { colors, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Await } from "@tanstack/react-router";
import { useState } from "react";

import { formatDate, formatDayMonth } from "../format.ts";
import { PartNotLoaded } from "../frame/part-not-loaded.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useMinute } from "../use-minute.ts";
import { ProviderMark } from "./provider-mark.tsx";

// The apps people asked Grasp to add, until Grasp adds them: one icon
// button beside the search on the Connectors page, with a dot while any
// wait, that opens them in a dialog (Ruben, 15 Dec 2026: the list on the
// page itself cluttered the catalog). Core lists them for everyone in the
// organization (catalog-requests.ts), latest first.

const styles = stylex.create({
  // What the dot stands on: the button's own box, no larger.
  trigger: { position: "relative", display: "inline-flex", flexShrink: 0 },
  // On the round button's edge at the top end, cut out of it by a ring in
  // the page's own ground. A press on it is a press on the button.
  dot: {
    position: "absolute",
    top: "1px",
    insetInlineEnd: "1px",
    width: space["2"],
    height: space["2"],
    borderRadius: radius.circle,
    boxShadow: `0 0 0 2px ${colors.sidebarCard}`,
    pointerEvents: "none",
  },
  waiting: { backgroundColor: colors.primary },
  notLoaded: { backgroundColor: colors.mutedForeground },
});

const RequestedRow = ({ request }: { request: AppRequest }) => {
  const { t } = useLingui();
  const asker = request.requestedBy.name;
  // Without the year while it is this year's, so recent ones stay short.
  const now = useMinute();
  const sameYear =
    new Date(request.requestedAt).getFullYear() === now.getFullYear();
  const date = sameYear
    ? formatDayMonth(request.requestedAt)
    : formatDate(request.requestedAt);
  return (
    <Item size="sm">
      <ItemMedia align="center">
        <ProviderMark id={request.name} logo={null} name={request.name} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{request.name}</ItemTitle>
        <ItemDescription>
          {asker === null ? t`Asked by a former member` : t`Asked by ${asker}`}
        </ItemDescription>
        {request.why === null ? null : (
          <ItemDescription>{request.why}</ItemDescription>
        )}
      </ItemContent>
      <ItemActions>
        <Badge>{t`Requested ${date}`}</Badge>
      </ItemActions>
    </Item>
  );
};

const RequestedList = ({ requests }: { requests: Loaded<AppRequest[]> }) => {
  const { t } = useLingui();
  if (requests.state !== "ready") {
    return <PartNotLoaded page={requests} />;
  }
  if (requests.data.length === 0) {
    return (
      <Text color="muted" size="sm">
        {t`No requested apps right now.`}
      </Text>
    );
  }
  return (
    <ItemGroup aria-label={t`Requested apps`} separated>
      {requests.data.map((request) => (
        <RequestedRow key={request.id} request={request} />
      ))}
    </ItemGroup>
  );
};

const RequestedButton = ({ requests }: { requests: Loaded<AppRequest[]> }) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const ready = requests.state === "ready";
  const count = ready ? requests.data.length : 0;
  // An open dialog stays when a read again (its own Try again) finds none.
  if (ready && count === 0 && !open) {
    return null;
  }
  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <span {...stylex.props(styles.trigger)}>
        <DialogTrigger asChild>
          <Button
            aria-label={
              count === 0
                ? t`Requested apps`
                : t`${plural(count, { one: "# requested app", other: "# requested apps" })}`
            }
            size="icon"
            variant="outline"
          >
            <Icon icon={InboxIcon} />
          </Button>
        </DialogTrigger>
        {ready && count === 0 ? null : (
          <span
            aria-hidden="true"
            {...stylex.props(
              styles.dot,
              ready ? styles.waiting : styles.notLoaded
            )}
          />
        )}
      </span>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`Requested apps`}</DialogTitle>
          <DialogDescription>
            {t`Grasp checks what it takes to connect each app.`}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <RequestedList requests={requests} />
        </DialogBody>
        <DialogFooter>
          <DialogClose>{t`Close`}</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/**
 * The button that opens the apps asked for; nothing while they load or
 * when nobody asked. When the read failed its dot is grey, and the dialog
 * says why.
 */
export const RequestedApps = ({
  requests,
}: {
  /** Read on its own, so the catalog never waits for it. */
  requests: Promise<Loaded<AppRequest[]>>;
}) => (
  <Await fallback={null} promise={requests}>
    {(loaded) => <RequestedButton requests={loaded} />}
  </Await>
);
