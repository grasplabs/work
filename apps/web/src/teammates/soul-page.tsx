import type { BlueprintId } from "@grasp-os/shared/ids";
import { nextRoutineTime } from "@grasp-os/shared/routines";
import type { ChatSkill } from "@grasp-os/shared/skills";
import { skillTitleOf } from "@grasp-os/shared/skills";
import type {
  Profile as OpenTeammate,
  Request as OwnRequest,
} from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { focusRingText } from "@grasp-os/ui/lib/styles";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useEffect } from "react";
import type { ReactNode } from "react";

import { canBeAsked, useChatWith } from "../chat/chat-soul.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import { formatNumber } from "../format.ts";
import { BackPill } from "../frame/back-pill.tsx";
import { calmPageStyles } from "../frame/calm-page-styles.ts";
import { BackRow } from "../frame/calm-page.tsx";
import { readUnlessFresh, useKept } from "../frame/frame-read.ts";
import type { FrameRead } from "../frame/frame-read.ts";
import { usePagePanelShown } from "../frame/page-panel.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import { useMinute } from "../use-minute.ts";
import { useRequestStands, useStands } from "./draft-words.ts";
import type { Thread } from "./draft-words.ts";
import { GetSoul, WhiteButton, WhiteLink } from "./get-soul.tsx";
import { isOwnJob, useJobs } from "./jobs.ts";
import { look } from "./look-styles.ts";
import { isGoing } from "./message.ts";
import { Unread } from "./pages.tsx";
import type { Listed } from "./pages.tsx";
import { Failed } from "./parts.tsx";
import { Fact, Facts, OwnWords, Part, wordsButton } from "./plain-parts.tsx";
import type { Line } from "./plain-parts.tsx";
import { nextText, whenText } from "./routine-when.ts";
import { RoutineSwitch, useRoutines } from "./routines.tsx";
import { Running } from "./running.tsx";
import { useApps } from "./soul-apps.tsx";
import type { App } from "./soul-apps.tsx";
import { SoulStage } from "./soul-night.tsx";

// A Soul's own page: an overview of who it is, what it knows and can do, its
// jobs at set times and the apps it can use. Its work is a page of its own
// (desk.tsx), and what is said to it is in a chat.

const PHONE = "@container agents (width < 40rem)";

const styles = stylex.create({
  whole: {
    containerName: "agents",
    containerType: "inline-size",
    width: "100%",
  },
  page: {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: `calc(70rem + 2 * ${size.appShellPageInline})`,
    marginInline: "auto",
    paddingInline: size.appShellPageInline,
    paddingBlockStart: { default: space["10"], [PHONE]: space["8"] },
    paddingBlockEnd: size.appShellPageRoomBelow,
  },
  column: {
    display: "flex",
    flexDirection: "column",
    gap: "4rem",
  },
  lead: {
    margin: 0,
    marginBlockStart: space["4"],
    maxWidth: "34rem",
    fontSize: "1.0625rem",
    lineHeight: "1.75rem",
    textWrap: "pretty",
  },
  // On the stage: its own ink, a little back.
  back: { opacity: 0.78 },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    gap: space["2"],
    // A long name is cut short in its button, not by the edge of a phone.
    maxWidth: "100%",
    marginBlockStart: space["6"],
  },
  none: { margin: 0, fontSize: "1rem", lineHeight: "1.5rem" },
  note: { marginBlockStart: space["4"] },
  onStage: {
    color: "inherit",
    textDecorationColor: "rgb(255 255 255 / 45%)",
  },
  plainLink: {
    color: colors.foreground,
    textDecorationLine: "underline",
    textDecorationColor: colors.border,
    textUnderlineOffset: "0.25em",
  },
  start: { alignSelf: "flex-start" },
  marks: { display: "inline-flex", flexWrap: "wrap", gap: "0.375rem" },
});

/** What the person's chats can follow: a Soul's too. */
const skillsInChat: FrameRead<Loaded<ChatSkill[]>> = {
  name: "chat-skills",
  read: async (core) =>
    await loadFromCore(core, async (session) => await session.skills.forChat()),
};

/** Its job, or `own` where someone put it in their own words. */
const useJobOf = (teammate: OpenTeammate) =>
  isOwnJob(teammate, useJobs()) ? "own" : teammate.starter;

/** What it does, in a sentence or two, by its job. One in someone's own words is said by them already. */
const useLead = (teammate: OpenTeammate, owns: boolean) => {
  const { t } = useLingui();
  const { name, ownerName } = teammate;
  const job = useJobOf(teammate);
  const does = {
    answers: t`Give ${name} a customer’s question. It looks up the answer and writes the reply.`,
    quotes: t`Give ${name} what a customer wants. It works out the quote from your prices.`,
    demos: t`Give ${name} a request for a demo. It finds free times and writes the reply.`,
    own: undefined,
  }[job];
  const checked =
    owns || ownerName === null
      ? t`Nothing goes out before you have checked it.`
      : t`${ownerName} checks it before it goes out.`;
  return does === undefined ? checked : `${does} ${checked}`;
};

const useKnows = (
  teammate: OpenTeammate,
  playbook: string | undefined,
  playbookUnread: boolean
) => {
  const { t } = useLingui();
  const { starter } = teammate;
  const lines: Line[] = [];
  if (playbookUnread) {
    lines.push({
      id: "how",
      name: t`How to work`,
      about: <Unread />,
    });
  } else if (playbook !== undefined && playbook.trim() !== "") {
    lines.push({
      id: "how",
      name: t`How to work`,
      about: <OwnWords>{playbook}</OwnWords>,
    });
  }
  lines.push({
    id: "company",
    name: t({ message: "Your company", context: "on a Soul's page" }),
    about: t`Looks things up in your company’s Brain, and only in what you may see yourself.`,
  });
  if (starter === "quotes") {
    lines.push({
      id: "prices",
      name: t`Your prices`,
      about: t`Reads the price list you give along, and says so when a price isn’t in it.`,
    });
  }
  lines.push({
    id: "limits",
    name: t`What it leaves to you`,
    about: t`Sending. When something is missing or unclear, it asks instead of guessing.`,
  });
  return lines;
};

/** Whether the person can give it work, and talk with it, right now. */
const givesWork = (teammate: OpenTeammate): boolean =>
  teammate.rights.includes("assign") && canBeAsked(teammate);

const useAbilities = (teammate: OpenTeammate) => {
  const { t } = useLingui();
  const { teammateId, rights } = teammate;
  const kind = useJobOf(teammate);
  const core = useCore();
  const skills = useKept(core, skillsInChat);
  useEffect(() => {
    void readUnlessFresh(core, skillsInChat);
  }, [core]);
  const job = {
    answers: {
      name: t`Answer customer questions`,
      about: t`Paste a customer’s message. It finds the answer and writes a reply, with where it found it.`,
    },
    quotes: {
      name: t`Write quotes`,
      about: t`Paste what the customer wants and add your price list. It works out every line and writes the quote.`,
    },
    demos: {
      name: t`Suggest times for a demo`,
      about: t`Paste the request. It offers two free times in the customer’s time zone, and never books by itself.`,
    },
    own: {
      name: t`Do its job`,
      about: t`Give it a task. It does the work and leaves the result for you to check.`,
    },
  }[kind];
  let jobFoot: ReactNode;
  // Who can give it work has that at the top of the page.
  if (rights.includes("threads") && !givesWork(teammate)) {
    jobFoot = (
      <Link
        search={{ item: teammateId, view: "work" }}
        to="/teammates"
        {...stylex.props(look.small, styles.plainLink, focusRingText)}
      >
        <Trans>See earlier work</Trans>
      </Link>
    );
  }
  const lines: Line[] = [
    {
      id: "job",
      ...job,
      foot: jobFoot,
    },
    {
      id: "chat",
      name: t`Think along in a chat`,
      about: t`Ask a question, talk something through, or have it take on a job for every day or week.`,
    },
  ];
  const ready = skills?.state === "ready" ? skills.data : [];
  for (const { id, scope, name: skill, description } of ready) {
    // Grasp's own are for the AI, under names nobody here gave them: the
    // Skills page leaves them out too.
    if (scope !== "grasp") {
      lines.push({ id, name: skillTitleOf(skill), about: description });
    }
  }
  return lines;
};

const NoneYet = ({ name }: { name: string }) => (
  <p {...stylex.props(look.muted, styles.none)}>
    <Trans>
      None yet. {name} can do something for you at a set time, such as every
      Monday at nine.
    </Trans>
  </p>
);

/** Its jobs at set times, which are the person's own: when each asks next, and whether it is on. */
const Jobs = ({
  teammate,
  canAdd,
  routines: { list, known, failed, action, add, change, dialog },
}: {
  teammate: OpenTeammate;
  /** Whether a new routine can be added for this Soul right now. */
  canAdd: boolean;
  routines: ReturnType<typeof useRoutines>;
}) => {
  const { t, i18n } = useLingui();
  const now = useMinute();
  if (failed === undefined && (canAdd ? !known : list.length === 0)) {
    return null;
  }
  return (
    <Part
      lines={list.map((routine) => {
        const { name } = routine;
        const next = routine.on ? nextRoutineTime(routine, now) : undefined;
        return {
          id: routine.id,
          name,
          about: routine.task,
          end: <RoutineSwitch action={action} routine={routine} />,
          foot: (
            <span {...stylex.props(look.row, look.small, look.muted)}>
              <span>
                {whenText(routine, i18n)}
                {next === undefined ? null : ` · ${nextText(next, now, i18n)}`}
              </span>
              <button
                aria-label={t`Change ${name}`}
                onClick={() => {
                  change(routine);
                }}
                type="button"
                {...stylex.props(wordsButton)}
              >
                <Trans>Change</Trans>
              </button>
            </span>
          ),
        };
      })}
      title={t`Jobs that run on their own`}
    >
      {canAdd && known && list.length === 0 ? (
        <NoneYet name={teammate.name} />
      ) : null}
      {canAdd ? (
        <Button onClick={add} size="sm" style={styles.start} variant="outline">
          <Trans>New routine</Trans>
        </Button>
      ) : null}
      <Failed why={failed} />
      {dialog}
    </Part>
  );
};

/** What it works on, or what the person asked of it, each leading to where that is dealt with. */
const Working = ({
  teammate: { teammateId, rights },
  threads,
  requests,
  moreRequests,
}: {
  teammate: OpenTeammate;
  threads: Listed<Thread> | null;
  requests: readonly OwnRequest[];
  moreRequests: ReactNode;
}) => {
  const { t } = useLingui();
  const stands = useStands();
  const requestStands = useRequestStands();
  const seesWork = rights.includes("threads");
  const lines: Line[] = [
    ...(threads?.items ?? []).map(
      ({ draftId, subject, contact, ...thread }) => {
        const { words } = stands(thread);
        return {
          id: draftId,
          name: subject,
          about: contact === null ? words : `${contact} · ${words}`,
          end: (
            <Button asChild size="sm" variant="outline">
              <Link
                aria-label={t`Open ${subject}`}
                search={{ item: teammateId, draft: draftId }}
                to="/teammates"
              >
                <Trans>Open</Trans>
              </Link>
            </Button>
          ),
        };
      }
    ),
    ...requests.map((request) => ({
      id: request.id,
      name: request.subject,
      about:
        request.to === null
          ? requestStands(request)
          : `${request.to} · ${requestStands(request)}`,
    })),
  ];
  const moreThreads = seesWork && threads !== null && threads.next !== null;
  let more: ReactNode = moreRequests;
  if (seesWork) {
    if (threads?.unread === true) {
      more = <Unread />;
    } else if (moreThreads) {
      more = (
        <Button asChild size="sm" style={styles.start} variant="outline">
          <Link search={{ item: teammateId, view: "work" }} to="/teammates">
            <Trans>See all work</Trans>
          </Link>
        </Button>
      );
    } else {
      more = null;
    }
  }
  return lines.length === 0 && more === null ? null : (
    <Part
      lines={lines}
      title={seesWork ? t`Working on` : t`Your requests`}
      whole={!moreThreads}
    >
      {more}
    </Part>
  );
};

const Marks = ({ apps }: { apps: readonly App[] }) => (
  <span {...stylex.props(styles.marks)}>
    {apps.slice(0, 5).map((app) => (
      <ProviderMark {...app} decorative={false} key={app.id} size="xs" />
    ))}
    {apps.length > 5 ? (
      <span {...stylex.props(look.small, look.muted)}>
        +{formatNumber(apps.length - 5)}
      </span>
    ) : null}
  </span>
);

/** What to know of it right now, under its buttons. */
const Now = ({
  teammate,
  threads,
}: {
  teammate: OpenTeammate;
  threads: Listed<Thread> | null;
}) => {
  const { show } = usePagePanelShown();
  const { teammateId, name, state, ownerId, rights } = teammate;
  const manages = rights.includes("update");
  if (ownerId === null) {
    return (
      <div {...stylex.props(look.row, look.small, styles.note)}>
        <span>
          <Trans>{name} has no owner. Nothing runs.</Trans>
        </span>
        {manages ? (
          <Button
            onClick={() => {
              show(true);
            }}
            size="sm"
            variant="outline"
          >
            <Trans>Choose an owner</Trans>
          </Button>
        ) : null}
      </div>
    );
  }
  if (state === "paused") {
    return (
      <div {...stylex.props(look.row, look.small, styles.note)}>
        <span>
          <Trans>{name} is paused. Nothing runs.</Trans>
        </span>
        {manages ? <Running teammate={teammate} /> : null}
      </div>
    );
  }
  const ready = (threads?.items ?? []).filter(
    (thread) => thread.state === "review" && !isGoing(thread)
  );
  const [first] = ready;
  const more = threads !== null && threads.next !== null;
  return first === undefined ? null : (
    <p {...stylex.props(styles.none, styles.note)}>
      <Link
        search={{ item: teammateId, draft: first.draftId }}
        to="/teammates"
        {...stylex.props(styles.plainLink, styles.onStage, focusRingText)}
      >
        {more ? (
          <Trans>Ready for you</Trans>
        ) : (
          plural(ready.length, {
            one: "# reply is ready for you to check",
            other: "# replies are ready for you to check",
          })
        )}
      </Link>
    </p>
  );
};

export const SoulPage = ({
  teammate,
  you,
  playbook,
  playbookUnread,
  threads,
  requests,
  moreRequests,
  blueprint,
  details,
  others,
}: {
  teammate: OpenTeammate;
  you: string;
  /** How it works, for who may read that. */
  playbook: string | undefined;
  /** Whether reading its playbook failed. */
  playbookUnread: boolean;
  /** What it writes or has ready, for who sees its work. */
  threads: Listed<Thread> | null;
  /** What the person asked of it, where they don't. */
  requests: readonly OwnRequest[];
  moreRequests: ReactNode;
  /** What the person can get their own of, where it is shared with them. */
  blueprint: BlueprintId | undefined;
  /** What is behind it, for this person; null where there is nothing. */
  details: ReactNode;
  /** Others to look at. */
  others: ReactNode;
}) => {
  const { t } = useLingui();
  const { busy, chatWith } = useChatWith();
  const { shown, show } = usePagePanelShown();
  const { name, role, rights, ownerId, ownerName, shared, management } =
    teammate;
  const lead = useLead(teammate, ownerId === you);
  const knows = useKnows(teammate, playbook, playbookUnread);
  const abilities = useAbilities(teammate);
  const routines = useRoutines(teammate);
  const apps = useApps(teammate, () => {
    show(true);
  });
  const talks = givesWork(teammate);
  const seesWork = rights.includes("threads");
  const about = shared?.description ?? role;
  return (
    <div {...stylex.props(styles.whole)}>
      <SoulStage
        back={
          <BackRow>
            <BackPill
              label={t`Souls`}
              render={(words) => (
                <Link
                  aria-label={t`Back to Souls`}
                  // Whoever sees its work has it among their own.
                  search={seesWork ? {} : { view: "company" }}
                  to="/teammates"
                >
                  {words}
                </Link>
              )}
              style={calmPageStyles.backPill}
            />
          </BackRow>
        }
        soul={teammate}
      >
        <p {...stylex.props(styles.lead)}>
          {/[.!?…]$/u.test(about) ? about : `${about}.`}{" "}
          <span {...stylex.props(styles.back)}>{lead}</span>
        </p>
        {talks || blueprint !== undefined || details !== null ? (
          <div {...stylex.props(styles.actions)}>
            {blueprint === undefined ? null : (
              <GetSoul blueprint={blueprint} name={name} place="page" />
            )}
            {talks ? (
              <WhiteLink
                quiet={blueprint !== undefined}
                to={{
                  to: "/teammates",
                  search: { item: teammate.teammateId, view: "work" },
                }}
              >
                {t`Give ${name} work`}
              </WhiteLink>
            ) : null}
            {talks ? (
              <WhiteButton
                busy={busy}
                onPress={() => {
                  void chatWith(teammate);
                }}
                quiet
              >
                {t`Chat with ${name}`}
              </WhiteButton>
            ) : null}
            {details === null ? null : (
              <WhiteButton
                expanded={shown}
                onPress={() => {
                  show(!shown);
                }}
                quiet
              >
                <Trans>Details</Trans>
              </WhiteButton>
            )}
          </div>
        ) : null}
        <Now teammate={teammate} threads={threads} />
      </SoulStage>
      <div {...stylex.props(styles.page)}>
        <div {...stylex.props(styles.column)}>
          <Facts>
            <Fact name={t`Works for`}>
              {ownerId === you
                ? t({ message: "You", context: "whom a Soul works for" })
                : (ownerName ?? t`No owner`)}
            </Fact>
            {management === null ? null : (
              <Fact name={t`Writes to`}>
                {management.outsideMail === "review"
                  ? t`Customers`
                  : t`Colleagues only`}
              </Fact>
            )}
            <Fact name={t`Can do`}>{formatNumber(abilities.length)}</Fact>
            {routines.list.length === 0 ? null : (
              <Fact name={t`Routines`}>
                {formatNumber(routines.list.length)}
              </Fact>
            )}
            {apps.length === 0 ? null : (
              <Fact name={t`Apps`}>
                <Marks apps={apps.map(({ app }) => app)} />
              </Fact>
            )}
          </Facts>
          <Part lines={knows} title={t`What ${name} already knows`} />
          <Part lines={abilities} title={t`What ${name} can do`} />
          <Jobs canAdd={talks} routines={routines} teammate={teammate} />
          {apps.length === 0 ? null : (
            <Part lines={apps} title={t`Apps ${name} can use`} />
          )}
          <Working
            moreRequests={moreRequests}
            requests={requests}
            teammate={teammate}
            threads={threads}
          />
          {others}
        </div>
      </div>
      {details}
    </div>
  );
};
