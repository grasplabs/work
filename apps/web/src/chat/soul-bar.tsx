import type { ChatSummary } from "@grasp-os/shared/chat";
import type { Profile, Public as Soul } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import {
  SidePanel,
  SidePanelContent,
  SidePanelSection,
} from "@grasp-os/ui/components/side-panel";
import { Text } from "@grasp-os/ui/components/text";
import { ChevronRightIcon, Icon, SettingsIcon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useMatch } from "@tanstack/react-router";
import { lazy, Suspense, useRef, useState } from "react";
import type { ComponentProps } from "react";

import type { Session } from "../core/core.ts";
import { loadFromCore } from "../core/load-from-core.tsx";
import { useCore } from "../core/use-core.ts";
import { PagePanel, PagePanelClose } from "../frame/page-panel.tsx";
import { useAdmin } from "../hooks/use-admin.ts";
import { PillHead } from "../souls/pill-head.tsx";
import { SoulHead } from "../souls/soul-head.tsx";
import { useRequestStands, useStands } from "../teammates/draft-words.ts";
import { Routines, useRoutines } from "../teammates/routines.tsx";
import { useDoes } from "../teammates/soul-does.ts";
import { useReadAgain, writingPace } from "../teammates/sync.ts";
import { ChatBar, chatPill } from "./chat-bar.tsx";
import { ChatMoreMenu, SoulMoreMenu } from "./chat-more.tsx";
import { canBeAsked, useChatWith } from "./chat-soul.ts";
import { ConnectionMark } from "./connection-mark.tsx";
import { BackToSouls } from "./stephen-bar.tsx";
import type { SourceName } from "./thread/sources.tsx";

// The bar over a chat with a Soul: the way back to all Souls, and in the
// middle its head and its name on one pill. Behind that, beside the chat, what
// it does and the way to its own page, what it works on, what the person asks
// it at set times, everything its page has under Details, and what the chat
// read. A part with nothing in it isn't there.

const DetailParts = lazy(async () => {
  const { DetailParts: parts } = await import("../teammates/details.tsx");
  return { default: parts };
});

const styles = stylex.create({
  name: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // It comes out from under the name's end as the pill is pointed at.
  more: {
    display: "grid",
    placeItems: "center",
    overflow: "hidden",
    width: {
      default: 0,
      [stylex.when.ancestor(":hover")]: "0.875rem",
      [stylex.when.ancestor(":focus-visible")]: "0.875rem",
    },
    marginInlineStart: {
      default: "-0.5rem",
      [stylex.when.ancestor(":hover")]: "-0.25rem",
      [stylex.when.ancestor(":focus-visible")]: "-0.25rem",
    },
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover")]: 1,
      [stylex.when.ancestor(":focus-visible")]: 1,
    },
    color: colors.mutedForeground,
    transitionProperty: "width, margin-inline-start, opacity",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  who: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["1"],
    textAlign: "center",
    paddingBlock: `${space["8"]} ${space["4"]}`,
  },
  does: {
    margin: 0,
    marginBlockStart: space["2"],
    maxWidth: "20rem",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
    textWrap: "pretty",
  },
  page: { marginBlockStart: space["3"] },
  // The section's card draws its edge.
  list: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    padding: space["1"],
    listStyleType: "none",
  },
  quiet: { padding: space["3"] },
  row: {
    [iconVars.size]: size.iconSm,
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    boxSizing: "border-box",
    minHeight: "2.25rem",
    paddingBlock: space["2"],
    paddingInline: space["2"],
    borderRadius: radius.lg,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
    textDecorationLine: "none",
  },
  leads: {
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.muted },
    },
  },
  what: { flexGrow: 1 },
  stands: {
    flexShrink: 0,
    fontSize: font.textXs,
    color: colors.mutedForeground,
  },
});

/** A piece of its work: what it is about, how it stands, and where it is. */
interface Work {
  id: string;
  subject: string;
  stands: string;
  /** Its draft, for who may look at it. */
  draft?: string;
}

/** What it works on that the person may see: all its work, or what they asked of it. */
const readWork = async ({ teammates }: Session, { teammateId }: Soul) => {
  const profile = await teammates.get({ teammateId });
  const { rights, generation } = profile;
  if (rights.includes("threads")) {
    const { items } = await teammates.threads({ teammateId, generation });
    return { profile, threads: items, requests: [] };
  }
  const { items } = await teammates.requests({ limit: 100 });
  return {
    profile,
    threads: [],
    requests: items.filter(
      (each) =>
        each.teammateId === teammateId &&
        (each.state === "writing" || each.state === "checking")
    ),
  };
};

/** What `soul` works on, as it changes; none before core said. */
const useWork = (
  soul: Soul
): {
  /** The Soul as this person may see it. */
  profile: Profile | undefined;
  work: Work[] | undefined;
  unread: boolean;
} => {
  const core = useCore();
  const threadStands = useStands();
  const requestStands = useRequestStands();
  const [read, setRead] = useState<Awaited<ReturnType<typeof readWork>>>();
  const [unread, setUnread] = useState(false);
  const { threads = [], requests = [] } = read ?? {};
  const everyMs = writingPace([...threads, ...requests]);
  useReadAgain(
    async (signal) => {
      const answer = await loadFromCore(
        core,
        async (session) => await readWork(session, soul),
        signal
      );
      if (signal.aborted) {
        return;
      }
      setUnread(answer.state !== "ready");
      if (answer.state === "ready") {
        setRead(answer.data);
      }
    },
    { onReturn: true, everyMs },
    soul.teammateId
  );
  return {
    profile: read?.profile,
    unread: unread && read === undefined,
    work: read && [
      ...threads.map((thread) => ({
        id: thread.threadId,
        subject: thread.subject,
        stands: threadStands(thread).words,
        draft: thread.draftId,
      })),
      ...requests.map((request) => ({
        id: request.id,
        subject: request.subject,
        stands: requestStands(request),
      })),
    ],
  };
};

const WorksOn = ({
  soul: { teammateId: item },
  work,
  unread,
}: Pick<ReturnType<typeof useWork>, "unread" | "work"> & { soul: Soul }) => {
  const { t } = useLingui();
  if (unread) {
    return (
      <SidePanelSection title={t`Working on`}>
        <div {...stylex.props(styles.quiet)}>
          <Text as="p" color="muted" size="sm">
            <Trans>Its work couldn’t be read just now.</Trans>
          </Text>
        </div>
      </SidePanelSection>
    );
  }
  return work === undefined || work.length === 0 ? null : (
    <SidePanelSection title={t`Working on`}>
      <ul
        // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
        role="list"
        {...stylex.props(styles.list)}
      >
        {work.map(({ id, subject, stands, draft }) => (
          <li key={id}>
            <Link
              search={draft === undefined ? { item } : { item, draft }}
              to="/teammates"
              {...stylex.props(styles.row, styles.leads, focusRing)}
            >
              <span {...stylex.props(styles.name, styles.what)}>{subject}</span>
              <span {...stylex.props(styles.stands)}>{stands}</span>
            </Link>
          </li>
        ))}
      </ul>
    </SidePanelSection>
  );
};

/** What the chat read, by name; what the page can't name stays out. */
const Sources = ({
  ids,
  names,
}: {
  ids: readonly string[];
  names: ReadonlyMap<string, SourceName>;
}) => {
  const { t } = useLingui();
  const known = ids.flatMap((id) => {
    const source = names.get(id);
    return source === undefined ? [] : [{ id, source }];
  });
  return known.length === 0 ? null : (
    <SidePanelSection title={t`Sources`}>
      <ul
        // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
        role="list"
        {...stylex.props(styles.list)}
      >
        {known.map(({ id, source }) => (
          <li key={id} {...stylex.props(styles.row)}>
            <ConnectionMark source={source} />
            <span {...stylex.props(styles.name)}>{source.name}</span>
          </li>
        ))}
      </ul>
    </SidePanelSection>
  );
};

/** Who looks at it; nobody where the frame isn't there. */
const useYou = (): string | undefined =>
  useMatch({ from: "/_shell", shouldThrow: false })?.context.identity.userId;

/** All that is behind the pill, under who it is. */
const Behind = ({
  soul,
  sources,
  sourceNames,
}: {
  soul: Soul;
  /** What the chat read, by ID. */
  sources: readonly string[];
  sourceNames: ReadonlyMap<string, SourceName>;
}) => {
  const { profile, work, unread } = useWork(soul);
  const admin = useAdmin();
  const you = useYou();
  const kept = useRoutines(soul);
  return (
    <>
      <WorksOn soul={soul} unread={unread} work={work} />
      {/* Before all that is read later, which would push it down under the pointer. */}
      <Routines canAdd={canBeAsked(soul)} routines={kept} />
      {profile === undefined || you === undefined ? null : (
        <Suspense>
          <DetailParts admin={admin} open teammate={profile} you={you} />
        </Suspense>
      )}
      <Sources ids={sources} names={sourceNames} />
      {/* Out here one being made stays as the rest comes in around the list. */}
      {kept.dialog}
    </>
  );
};

/** The Soul's pill, and what is behind it. */
const SoulPill = ({ soul, ...read }: ComponentProps<typeof Behind>) => {
  const { t } = useLingui();
  const pill = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { name, role } = soul;
  const mood = soul.state === "paused" ? "paused" : "watching";
  const about = t`About ${name}`;
  const does = useDoes(soul);
  return (
    <>
      <button
        aria-expanded={open}
        aria-label={about}
        onClick={() => {
          setOpen(!open);
        }}
        ref={pill}
        type="button"
        {...stylex.props(chatPill, stylex.defaultMarker(), focusRing)}
      >
        <PillHead look={soul} mood={mood} />
        <span {...stylex.props(styles.name)}>{name}</span>
        <span aria-hidden="true" {...stylex.props(styles.more)}>
          <Icon icon={ChevronRightIcon} />
        </span>
      </button>
      <PagePanel
        byRequest
        finalFocus={() => pill.current}
        label={about}
        onOpenChange={setOpen}
        open={open}
      >
        <SidePanel aria-label={about}>
          <PagePanelClose
            onClose={() => {
              setOpen(false);
            }}
          />
          <SidePanelContent>
            <div {...stylex.props(styles.who)}>
              <SoulHead look={soul} mood={mood} size="xl" />
              <Text size="lg" weight="medium">
                {name}
              </Text>
              <Text color="muted" size="sm">
                {role}
              </Text>
              <p {...stylex.props(styles.does)}>{does}</p>
              <Button asChild size="sm" style={styles.page} variant="secondary">
                <Link search={{ item: soul.teammateId }} to="/teammates">
                  <Icon icon={SettingsIcon} />
                  <Trans>Open {name}’s page</Trans>
                </Link>
              </Button>
            </div>
            <Behind key={soul.teammateId} soul={soul} {...read} />
          </SidePanelContent>
        </SidePanel>
      </PagePanel>
    </>
  );
};

/** The bar over a chat with `soul`. */
export const SoulBar = ({
  summary,
  ...pill
}: ComponentProps<typeof SoulPill> & {
  /** The chat, once it is read. */
  summary: ChatSummary | undefined;
}) => {
  const { chatWith } = useChatWith();
  const { soul, sourceNames } = pill;
  return (
    <ChatBar
      back={<BackToSouls />}
      menu={
        summary === undefined ? (
          <SoulMoreMenu soul={soul} />
        ) : (
          <ChatMoreMenu
            chat={summary}
            key={summary.id}
            {...(canBeAsked(soul)
              ? {
                  onNew: () => {
                    void chatWith(soul, { fresh: true });
                  },
                }
              : {})}
            soul={soul}
            sourceNames={sourceNames}
          />
        )
      }
    >
      <SoulPill {...pill} />
    </ChatBar>
  );
};
