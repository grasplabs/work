import type { RequestedConnector } from "@grasp-os/shared/connections";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Card } from "@grasp-os/ui/components/card";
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
import { Empty, EmptyHeader, EmptyTitle } from "@grasp-os/ui/components/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, InboxIcon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Await } from "@tanstack/react-router";
import { useState } from "react";

import type { Loaded } from "../core/load-from-core.tsx";
import { formatDate, formatDayMonth } from "../format.ts";
import { PartNotLoaded } from "../frame/part-not-loaded.tsx";
import { useMinute } from "../hooks/use-minute.ts";
import { EmptySoul } from "../souls/empty-soul.tsx";
import { isBrand } from "./brands.ts";
import { ProviderMark } from "./provider-mark.tsx";
import { logoOf } from "./saved-logos.ts";

// The apps people asked Grasp to add, until Grasp adds them: one icon
// button beside the search on the Connectors page, with a dot while any
// wait, that opens them in a dialog (Ruben, 15 Dec 2026: the list on the
// page itself cluttered the catalog). Core lists them for everyone in the
// organization (staff/connector-requests.ts), latest first.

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
  title: { display: "flex", alignItems: "center", gap: space["2"] },
  monogram: {
    display: "inline-grid",
    placeItems: "center",
    width: size.avatarSm,
    height: size.avatarSm,
    borderRadius: radius.base,
    cornerShape: radius.shape,
    backgroundColor: "color-mix(in oklab, currentColor 14%, transparent)",
    fontSize: font.textBase,
    fontWeight: font.weightSemibold,
    lineHeight: 1,
    userSelect: "none",
  },
  green: { color: colors.success },
  blue: { color: colors.info },
  amber: { color: colors.warning },
  violet: { color: colors.lavender },
  coral: { color: colors.destructive },
  // On phones, let the requester wrap before the date drops to its own line.
  words: { flexBasis: "6rem" },
  // Start the note under the name, past the mark and the row's gap.
  note: { marginInlineStart: `calc(${size.avatarSm} + ${space["3"]})` },
});

const inks = [
  styles.green,
  styles.blue,
  styles.amber,
  styles.violet,
  styles.coral,
];
const letters = new Intl.Segmenter();

const RequestedMark = ({ name }: { name: string }) => {
  const id = name.toLowerCase();
  const logo = logoOf(id, null);
  if (logo !== null || isBrand(id)) {
    return <ProviderMark id={id} logo={logo} name={name} />;
  }
  let ink = 0;
  for (const letter of id) {
    ink = (ink * 32 + (letter.codePointAt(0) ?? 0)) % inks.length;
  }
  const [first] = letters.segment(name);
  return (
    <span aria-hidden="true" {...stylex.props(styles.monogram, inks[ink])}>
      {first?.segment.toUpperCase()}
    </span>
  );
};

const RequestedRow = ({ request }: { request: RequestedConnector }) => {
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
    <Item size="xs">
      <ItemMedia align="center">
        <RequestedMark name={request.name} />
      </ItemMedia>
      <ItemContent style={styles.words}>
        <ItemTitle>{request.name}</ItemTitle>
        <ItemDescription>
          {asker === null ? t`Asked by a former member` : t`Asked by ${asker}`}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Badge>{t`Requested ${date}`}</Badge>
      </ItemActions>
      {request.why === null ? null : (
        <ItemFooter style={styles.note}>
          <Text size="sm" wrap="anywhere">
            {request.why}
          </Text>
        </ItemFooter>
      )}
    </Item>
  );
};

const RequestedList = ({
  requests,
}: {
  requests: Loaded<RequestedConnector[]>;
}) => {
  const { t } = useLingui();
  if (requests.state !== "ready") {
    return <PartNotLoaded page={requests} />;
  }
  if (requests.data.length === 0) {
    return (
      <Empty size="sm">
        <EmptyHeader>
          <EmptySoul mood="done" size="sm" />
          <EmptyTitle>{t`No requested apps right now.`}</EmptyTitle>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <Card padding="none" variant="outline">
      <ItemGroup aria-label={t`Requested apps`} separated>
        {requests.data.map((request) => (
          <RequestedRow key={request.id} request={request} />
        ))}
      </ItemGroup>
    </Card>
  );
};

const RequestedButton = ({
  requests,
}: {
  requests: Loaded<RequestedConnector[]>;
}) => {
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
          <DialogTitle>
            <span {...stylex.props(styles.title)}>
              <Icon icon={InboxIcon} />
              {t`Requested apps`}
            </span>
          </DialogTitle>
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
export const RequestedConnectors = ({
  requests,
}: {
  /** Read on its own, so the catalog never waits for it. */
  requests: Promise<Loaded<RequestedConnector[]>>;
}) => (
  <Await fallback={null} promise={requests}>
    {(loaded) => <RequestedButton requests={loaded} />}
  </Await>
);
