import type { App } from "@grasp-os/shared/apps";
import type { ChatSubject } from "@grasp-os/shared/subject";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import {
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  CheckIcon,
  Icon,
  LinkIcon,
  LockIcon,
  UploadIcon,
  UsersIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouteContext } from "@tanstack/react-router";
import { useState } from "react";
import type { ReactNode } from "react";

import { useCopy } from "../copy.ts";
import { LoadingLines } from "../frame/page-states.tsx";
import { PartNotLoaded } from "../frame/part-not-loaded.tsx";
import { CutLine } from "./cut-line.tsx";
import {
  membersKnown,
  ShareMembersAccess,
  StopSharingWithEveryone,
} from "./sharing.tsx";
import type { MembersRead } from "./sharing.tsx";

// Share, for the bar of an App's workspace and for Publish
// (share-with-team.tsx): who can open it, its owner alone or the people and
// teams it is shared with, its link to copy, an App's own link and where it
// stands, and whom it is shared with, as its Sharing settings list them
// (sharing.tsx). It hangs off the bar's Share button; Publish, the
// only way to it where the bar is narrow or has no Share, goes on to it as
// a dialog. Every change is saved as it is made, so there is nothing to
// confirm on the way out: Escape and the close button leave.

/** What is shared: the subject, its name, owner and live version. */
export interface Shared {
  subject: ChatSubject;
  name: string;
  /** Its owner, who has it always: never offered. */
  owner: string;
  /** The version live now; null before the first. */
  live: number | null;
  /** The live version's label (`YY.MM.N`); null before the first. */
  liveLabel: string | null;
}

const styles = stylex.create({
  // Wide enough for a member's row, and as tall as the window has room for
  // before its list scrolls.
  popover: {
    width: "min(27rem, calc(100vw - 2rem))",
    maxHeight: "min(40rem, var(--available-height, 40rem))",
  },
  // The close button level with the title, its cross on the content's edge.
  top: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[2],
    marginBlock: `calc(-1 * ${space[1]})`,
    marginInlineEnd: `calc(-1 * ${space[2]})`,
  },
  // No footer under it, so the body keeps the panel's own room below.
  body: { marginBlockEnd: space[4] },
  audience: { display: "grid", gap: space[3], minWidth: 0 },
  // A choice's icon and words, centred as one in its share of the track.
  choice: { display: "flex", alignItems: "center", gap: space[2] },
  // The button's round end sits inside the bar's, the same room all round.
  link: {
    display: "flex",
    alignItems: "center",
    gap: space[2],
    minWidth: 0,
    padding: space[1],
    paddingInlineStart: space[4],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.full,
    backgroundColor: colors.muted,
    color: colors.mutedForeground,
  },
  address: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 },
  card: {
    minWidth: 0,
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
  },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space[3],
    minWidth: 0,
    // As tall with a value as with a button.
    minHeight: `calc(${size.controlXs} + 2 * ${space[3]} + ${size.hairline})`,
    paddingInline: space[4],
    paddingBlock: space[3],
    borderBlockStartWidth: { default: size.hairline, ":first-child": 0 },
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  label: {
    display: "inline-flex",
    flexShrink: 0,
    alignItems: "center",
    gap: space[2],
    color: colors.mutedForeground,
  },
  // A long link gives way, never the row's own words.
  action: { minWidth: 0, flexShrink: 1 },
  // Fades in as People & teams is chosen; it is there at once otherwise.
  access: {
    display: "grid",
    gap: space[2],
    minWidth: 0,
    opacity: { default: 1, "@starting-style": 0 },
    transitionProperty: "opacity",
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  members: { display: "grid", gap: space[3], padding: space[4] },
});

/** What whom it is shared with will find, for its kind, live or not yet. */
const useFoundUnder = ({ subject, live }: Shared): string => {
  const { t } = useLingui();
  if (subject.kind === "app") {
    return live === null
      ? t`They'll find it under Apps once it is published.`
      : t`They'll find it under Apps, and see it as it is now.`;
  }
  return live === null
    ? t`They'll find it under Workflows once it is published.`
    : t`They'll find it under Workflows, and run it as it is now.`;
};

/** Its address, to copy: an App's own link when it has one. A workflow's Who can use it has it too (workflow-settings.tsx). */
export const LinkBar = ({ path }: { path: string }) => {
  const { t } = useLingui();
  const { copied, copy } = useCopy();
  return (
    <div {...stylex.props(styles.link)}>
      <Icon icon={LinkIcon} />
      <Text as="span" size="sm" style={styles.address}>
        <CutLine>{`${window.location.host}${path}`}</CutLine>
      </Text>
      <Button
        onClick={() => {
          void copy(`${window.location.origin}${path}`);
        }}
        size="sm"
      >
        {copied ? <Icon icon={CheckIcon} /> : null}
        {copied ? t`Copied` : t`Copy link`}
      </Button>
    </div>
  );
};

/** One of an App's options: what it is, then its value or its action. */
const OptionRow = ({
  icon,
  label,
  children,
}: {
  icon: IconData;
  label: string;
  children: ReactNode;
}) => (
  <div {...stylex.props(styles.row)}>
    <span {...stylex.props(styles.label)}>
      <Icon icon={icon} />
      <Text as="span" color="default" size="sm">
        {label}
      </Text>
    </span>
    {children}
  </div>
);

/** An App's own link and where it stands, each leading to its own dialog. */
const AppOptions = ({
  app,
  shared: { live, liveLabel },
  onLink,
  onOpenPublish,
}: {
  app: App;
  shared: Shared;
  onLink: () => void;
  onOpenPublish: () => void;
}) => {
  const { t } = useLingui();
  const { link } = app;
  const version = live;
  return (
    <div {...stylex.props(styles.card)}>
      <OptionRow icon={LinkIcon} label={t`Custom link`}>
        {link === null ? (
          <Button onClick={onLink} size="xs" variant="outline">
            {t`Set link`}
          </Button>
        ) : (
          <Button
            aria-label={t`Change the link /${link}`}
            onClick={onLink}
            size="xs"
            style={styles.action}
            truncate
            variant="outline"
          >
            {`/${link}`}
          </Button>
        )}
      </OptionRow>
      {live === null ? (
        <OptionRow icon={UploadIcon} label={t`Not published yet`}>
          <Button onClick={onOpenPublish} size="xs" variant="outline">
            {t`Publish`}
          </Button>
        </OptionRow>
      ) : (
        <OptionRow
          icon={CheckIcon}
          label={t({ message: "Published", context: "an App's status" })}
        >
          <Text as="span" color="muted" size="sm">
            {liveLabel ?? t`Version ${version}`}
          </Text>
        </OptionRow>
      )}
    </div>
  );
};

/** What Share takes from the bar, besides whether it is open. */
export interface SharePanelProps {
  shared: Shared;
  /** The App, for its own link; none for a workflow. */
  app: App | undefined;
  /** Whom it is shared with, as the page read it. */
  members: MembersRead;
  /** Told once whom it is shared with changed, and to read it again where it couldn't be read. */
  onShared: () => void;
  onLink: () => void;
  onOpenPublish: () => void;
}

/**
 * What Share holds. Who can open it follows whom it is shared with:
 * People & teams while there is anyone, or once chosen, to add the first;
 * Not shared otherwise, which asks before it takes anyone's access away.
 * Until that is known as it is since it opened, it says neither: its link
 * and options alone, with the read under way, or why it failed and a way to
 * read it again. Read again once it is, what is being added stays.
 */
const SharePanel = ({
  shared,
  app,
  members: read,
  onShared,
  onLink,
  onOpenPublish,
}: SharePanelProps) => {
  const { t } = useLingui();
  const { identity } = useRouteContext({ from: "/_shell" });
  const { subject, owner } = shared;
  const found = useFoundUnder(shared);
  const [adding, setAdding] = useState(false);
  const [stopping, setStopping] = useState(false);
  // Whether whom it is shared with was read, or couldn't be, since it opened.
  const [known, setKnown] = useState(false);
  const reading = read === undefined || read.reading === true;
  if (!known && !reading) {
    setKnown(true);
  }
  const link = app?.link ?? null;
  const path =
    subject.kind === "app" ? `/apps/${subject.id}` : `/workflows/${subject.id}`;
  // What doesn't depend on whom it is shared with.
  const ways = (
    <>
      <LinkBar path={link === null ? path : `/${link}`} />
      {app === undefined ? null : (
        <AppOptions
          app={app}
          onLink={onLink}
          onOpenPublish={onOpenPublish}
          shared={shared}
        />
      )}
    </>
  );
  const members = reading && !known ? undefined : membersKnown(read);
  if (members === undefined) {
    return (
      <>
        {read === undefined || reading ? (
          <LoadingLines lines={2} />
        ) : (
          <PartNotLoaded
            onRetry={onShared}
            page={read}
            what={t`Grasp couldn't read who can open it.`}
          />
        )}
        {ways}
      </>
    );
  }
  const open = adding || members.length > 0;
  // An admin, or a builder it is shared with, shares it too: with nobody
  // else on it, it is its owner's, not theirs. The admins build every App
  // and workflow, shared with them or not.
  const owns = owner === identity.userId;
  const alone = owns
    ? t`Only you and the admins can open it.`
    : t`Only its owner and the admins can open it.`;
  const choose = (audience: string | undefined): void => {
    if (audience === "shared") {
      setAdding(true);
    } else if (audience === "private" && members.length > 0) {
      setStopping(true);
    } else if (audience === "private") {
      setAdding(false);
    }
  };
  return (
    <>
      <div {...stylex.props(styles.audience)}>
        <ToggleGroup
          aria-label={t`Who can open it`}
          fullWidth
          onValueChange={([audience]) => {
            choose(audience);
          }}
          size="default"
          value={[open ? "shared" : "private"]}
        >
          <ToggleGroupItem value="private">
            <span {...stylex.props(styles.choice)}>
              <Icon icon={LockIcon} />
              {t`Not shared`}
            </span>
          </ToggleGroupItem>
          <ToggleGroupItem value="shared">
            <span {...stylex.props(styles.choice)}>
              <Icon icon={UsersIcon} />
              {t`People & teams`}
            </span>
          </ToggleGroupItem>
        </ToggleGroup>
        <Text color="muted" size="sm">
          {open ? found : alone}
        </Text>
      </div>
      {ways}
      {open ? (
        <section aria-label={t`Access`} {...stylex.props(styles.access)}>
          <Text color="muted" size="xs">
            {t`Access`}
          </Text>
          <div {...stylex.props(styles.card, styles.members)}>
            <ShareMembersAccess
              members={members}
              onChanged={onShared}
              owner={owner}
              subject={subject}
            />
          </div>
        </section>
      ) : null}
      <StopSharingWithEveryone
        members={members}
        onChanged={onShared}
        onOpenChange={setStopping}
        onStopped={() => {
          setAdding(false);
        }}
        open={stopping}
        owner={owner}
        subject={subject}
        viewer={identity}
      />
    </>
  );
};

interface OpenProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Share, hanging off the button in the bar that opens it (`children`). */
export const SharePopover = ({
  open,
  onOpenChange,
  children,
  ...panel
}: SharePanelProps &
  OpenProps & {
    /** The button it opens from. */
    children: ReactNode;
  }) => {
  const { t } = useLingui();
  const { name } = panel.shared;
  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      {/* Focus starts on the panel, not on Close: who can open it is read as it opens. */}
      <PopoverContent align="end" initialFocus="content" style={styles.popover}>
        <div {...stylex.props(styles.top)}>
          <PopoverHeader>
            <PopoverTitle>{t`Share ${name}`}</PopoverTitle>
          </PopoverHeader>
          <PopoverClose asChild>
            <Button aria-label={t`Close`} size="icon-sm" variant="ghost">
              <Icon icon={XIcon} />
            </Button>
          </PopoverClose>
        </div>
        <SharePanel {...panel} />
      </PopoverContent>
    </Popover>
  );
};

/** Share as a dialog, where Publish goes on to it. */
export const ShareDialog = ({
  open,
  onOpenChange,
  onClosed,
  ...panel
}: SharePanelProps &
  OpenProps & {
    /** Told once it is gone and gave focus back, for what opens after it. */
    onClosed: () => void;
  }) => {
  const { t } = useLingui();
  const { name } = panel.shared;
  return (
    <Dialog
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(opened) => {
        if (!opened) {
          onClosed();
        }
      }}
      open={open}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`Share ${name}`}</DialogTitle>
        </DialogHeader>
        <DialogBody style={styles.body}>
          <SharePanel {...panel} />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
};
