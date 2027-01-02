import type { ChatSummary } from "@grasp-os/shared/chat";
import type { Profile, Public as Soul } from "@grasp-os/shared/teammates";
import { SidePanelSection } from "@grasp-os/ui/components/side-panel";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, SettingsIcon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useMatch } from "@tanstack/react-router";
import { lazy, Suspense, useState } from "react";
import type { ComponentProps } from "react";

import type { Session } from "../core/core.ts";
import { loadFromCore } from "../core/load-from-core.tsx";
import { useCore } from "../core/use-core.ts";
import { useAdmin } from "../hooks/use-admin.ts";
import { useRequestStands, useStands } from "../teammates/draft-words.ts";
import { useRoleWords } from "../teammates/jobs.ts";
import { Routines, useRoutines } from "../teammates/routines.tsx";
import { useDoes } from "../teammates/soul-does.ts";
import { useReadAgain, writingPace } from "../teammates/sync.ts";
import { ChatBar } from "./chat-bar.tsx";
import { ChatMoreMenu, SoulMoreMenu } from "./chat-more.tsx";
import { canBeAsked, useChatWith } from "./chat-soul.ts";
import { PillPanel, ReadSources, rows } from "./pill-panel.tsx";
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
  quiet: { padding: space["3"] },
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
        {...stylex.props(rows.list)}
      >
        {work.map(({ id, subject, stands, draft }) => (
          <li key={id}>
            <Link
              search={draft === undefined ? { item } : { item, draft }}
              to="/souls"
              {...stylex.props(rows.row, rows.leads, focusRing)}
            >
              <span {...stylex.props(rows.name, rows.what)}>{subject}</span>
              <span {...stylex.props(rows.stands)}>{stands}</span>
            </Link>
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
      <ReadSources ids={sources} names={sourceNames} />
      {/* Out here one being made stays as the rest comes in around the list. */}
      {kept.dialog}
    </>
  );
};

/** The Soul's pill, and what is behind it. */
const SoulPill = ({ soul, ...read }: ComponentProps<typeof Behind>) => {
  const { name, role } = soul;
  const does = useDoes(soul);
  const roleWords = useRoleWords();
  return (
    <PillPanel
      action={
        <Link search={{ item: soul.teammateId }} to="/souls">
          <Icon icon={SettingsIcon} />
          <Trans>Open {name}’s page</Trans>
        </Link>
      }
      does={does}
      look={soul}
      mood={soul.state === "paused" ? "paused" : "watching"}
      name={name}
      role={roleWords(role)}
    >
      <Behind key={soul.teammateId} soul={soul} {...read} />
    </PillPanel>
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
