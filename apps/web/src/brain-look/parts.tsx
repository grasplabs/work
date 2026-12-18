import { Badge } from "@grasp-os/ui/components/badge";
import { Heading } from "@grasp-os/ui/components/heading";
import {
  Item,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import {
  BuildingIcon,
  CircleUserIcon,
  FilePdfIcon,
  Icon,
  LockIcon,
  UsersIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  radius,
  size as sizes,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { ProviderMark } from "../connections/provider-mark.tsx";
import { listStyles } from "../home/home-list-styles.ts";
import { appNames, sources } from "./fixtures.ts";
import type { AppId, Audience, Topic } from "./fixtures.ts";
import { layout, surface } from "./look-styles.ts";
import { appsOf, factsOf, readersSay } from "./reading.ts";

// The small parts every view of `/brain-look` is made of: the mark of where
// something came from, the list's row, and a tray's head and headings.

const styles = stylex.create({
  // ProviderMark's own tile, for what no company makes: a file, a talk, a team.
  tile: {
    [iconVars.size]: sizes.iconSm,
    display: "inline-grid",
    placeItems: "center",
    flexShrink: 0,
    boxSizing: "border-box",
    overflow: "hidden",
    borderRadius: radius.base,
    cornerShape: radius.shape,
    boxShadow: sizes.borderStrong,
    backgroundColor: colors.card,
    color: colors.mutedForeground,
  },
  xs: {
    width: sizes.avatarXs,
    height: sizes.avatarXs,
    borderRadius: radius.sm,
  },
  sm: { width: sizes.avatarSm, height: sizes.avatarSm },
  stephen: { width: "78%", height: "78%" },
  group: { display: "flex", flexDirection: "column", gap: space["1"] },
  head: {
    display: "flex",
    alignItems: "flex-start",
    gap: space["3"],
    minWidth: 0,
    paddingBlock: space["3"],
  },
  headMark: { display: "inline-flex", paddingBlockStart: space["1"] },
  headEnd: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    gap: space["1"],
  },
  // The head's hairline, from edge to edge of the blocks under it.
  rule: {
    borderBlockEndWidth: sizes.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  section: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    minWidth: 0,
  },
  sectionName: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: space["3"],
    paddingBlockStart: space["2"],
  },
});

/** The logos the connectors' catalog gives these, as core serves them. */
const served: Partial<Record<AppId, string>> = {
  "google-drive": "/logos/google-drive.svg",
  notion: "/logos/notion.svg",
  slack: "/logos/slack.svg",
};

/** The mark of where something came from: the app's own logo, a file's, or Stephen's for a talk. */
export const SourceMark = ({
  app,
  size = "sm",
}: {
  app: AppId;
  size?: "xs" | "sm";
}) => {
  if (app === "upload") {
    return (
      <span aria-hidden="true" {...stylex.props(styles.tile, styles[size])}>
        <Icon icon={FilePdfIcon} />
      </span>
    );
  }
  if (app === "interview") {
    return (
      <span aria-hidden="true" {...stylex.props(styles.tile, styles[size])}>
        <img alt="" src="/mail/stephen.png" {...stylex.props(styles.stephen)} />
      </span>
    );
  }
  return (
    <ProviderMark
      id={app}
      logo={served[app] ?? null}
      name={appNames[app]}
      size={size}
    />
  );
};

/** The mark of a source by its id. */
export const MarkOf = ({
  source,
  size,
}: {
  source: string;
  size?: "xs" | "sm";
}) => {
  const app = sources.find(({ id }) => id === source)?.app;
  return app === undefined ? null : <SourceMark app={app} size={size} />;
};

const TileOf = ({ icon }: { icon: IconData }) => (
  <span aria-hidden="true" {...stylex.props(styles.tile, styles.sm)}>
    <Icon icon={icon} />
  </span>
);

/** A topic's mark: the company's, the person's or a team's own, else that of the app most of it came from. */
export const TopicMark = ({ topic }: { topic: Topic }) => {
  if (topic.shelf === "company") {
    return <TileOf icon={BuildingIcon} />;
  }
  if (topic.shelf === "you") {
    return <TileOf icon={CircleUserIcon} />;
  }
  if (topic.shelf === "team") {
    return <TileOf icon={UsersIcon} />;
  }
  const [app] = appsOf(factsOf(topic.id));
  return app === undefined ? null : <SourceMark app={app} />;
};

/** Who can read something: in words, or as the crisp pill where it is the person alone. */
export const OnlyYou = () => (
  <Badge icon={LockIcon} size="sm" variant="secondary">
    Only you
  </Badge>
);

/** One row of a view's list: what it is, and one line of what is in it. */
export const Row = ({
  mark,
  title,
  line,
  end,
  selected,
  onChoose,
}: {
  mark: ReactNode;
  title: string;
  line: string;
  end?: ReactNode;
  selected: boolean;
  onChoose: () => void;
}) => (
  <li>
    <Item active={selected} asChild showChevron={false} size="sm">
      <button
        aria-current={selected ? "true" : undefined}
        onClick={onChoose}
        type="button"
      >
        <ItemMedia>{mark}</ItemMedia>
        <ItemContent style={layout.grow}>
          <ItemTitle>
            <span {...stylex.props(listStyles.rowTitle, listStyles.rowChosen)}>
              {title}
            </span>
          </ItemTitle>
          <Text
            as="span"
            color="muted"
            size="sm"
            style={layout.inline}
            truncate
          >
            {line}
          </Text>
        </ItemContent>
        {end}
      </button>
    </Item>
  </li>
);

/** Rows that belong together, under their name when they have one. */
export const RowGroup = ({
  name,
  label,
  children,
}: {
  name?: string;
  /** What the rows are, to a screen reader, where no name stands over them. */
  label?: string;
  children: ReactNode;
}) => (
  <section aria-label={name ?? label} {...stylex.props(styles.group)}>
    {name === undefined ? null : (
      <Text as="span" color="muted" size="xs">
        {name}
      </Text>
    )}
    <ul
      // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
      role="list"
      {...stylex.props(listStyles.list, listStyles.listOutset)}
    >
      {children}
    </ul>
  </section>
);

/** The head of a tray: what it is about, what kind of thing that is, and who can read it. */
export const TrayHead = ({
  mark,
  name,
  about,
  readers,
  end,
}: {
  mark: ReactNode;
  name: string;
  about: string;
  readers: Audience;
  end?: ReactNode;
}) => (
  <header {...stylex.props(styles.rule)}>
    <div {...stylex.props(styles.head, layout.onTray)}>
      <span {...stylex.props(styles.headMark)}>{mark}</span>
      <div {...stylex.props(layout.grow)}>
        <Heading level={2} size="xs">
          {name}
        </Heading>
        <Text color="muted" size="sm">
          {`${about} · ${readersSay(readers)}`}
        </Text>
      </div>
      {end === undefined ? null : (
        <div {...stylex.props(styles.headEnd)}>{end}</div>
      )}
    </div>
  </header>
);

/** A part of a tray: its name on the tray's ground, and one white block under it. */
export const Section = ({
  name,
  end,
  children,
}: {
  name: string;
  /** What stands at the end of its name's line. */
  end?: ReactNode;
  children: ReactNode;
}) => (
  <section aria-label={name} {...stylex.props(styles.section)}>
    <div {...stylex.props(styles.sectionName, layout.onTray)}>
      <Heading level={3} size="2xs">
        {name}
      </Heading>
      {end === undefined ? null : (
        <Text as="span" color="muted" size="xs">
          {end}
        </Text>
      )}
    </div>
    <div {...stylex.props(surface.block, surface.raised)}>{children}</div>
  </section>
);
