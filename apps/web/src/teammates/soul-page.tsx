import type { BlueprintId } from "@grasp-os/shared/ids";
import {
  playbookFilledIn,
  playbookRead,
} from "@grasp-os/shared/playbook-parts";
import { nextRoutineTime } from "@grasp-os/shared/routines";
import type { ChatSkill } from "@grasp-os/shared/skills";
import { skillTitleOf } from "@grasp-os/shared/skills";
import type {
  Profile as OpenTeammate,
  Request as OwnRequest,
} from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import { focusRing, focusRingText } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useEffect } from "react";
import type { ReactNode } from "react";

import { canBeAsked, useChatWith } from "../chat/chat-soul.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import { loadFromCore } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { useCore } from "../core/use-core.ts";
import { formatNumber } from "../format.ts";
import { BackPill } from "../frame/back-pill.tsx";
import { calmPageStyles } from "../frame/calm-page-styles.ts";
import { BackRow } from "../frame/calm-page.tsx";
import { readUnlessFresh, useKept } from "../frame/frame-read.ts";
import type { FrameRead } from "../frame/frame-read.ts";
import { usePagePanelShown } from "../frame/page-panel.tsx";
import { useMinute } from "../hooks/use-minute.ts";
import { useRequestStands, useStands } from "./draft-words.ts";
import type { Thread } from "./draft-words.ts";
import { GetSoul, WhiteButton } from "./get-soul.tsx";
import { useRoleWords } from "./jobs.ts";
import { look } from "./look-styles.ts";
import { isGoing } from "./message.ts";
import { Unread } from "./pages.tsx";
import type { Listed } from "./pages.tsx";
import { Failed } from "./parts.tsx";
import { Running } from "./pause-toggle.tsx";
import { Fact, Facts, OwnWords, Part, wordsButton } from "./plain-parts.tsx";
import type { Line } from "./plain-parts.tsx";
import { nextText, whenText } from "./routine-when.ts";
import { RoutineSwitch, useRoutines } from "./routines.tsx";
import { either, useApps } from "./soul-apps.tsx";
import type { AppLine } from "./soul-apps.tsx";
import { useDoes, useJobOf } from "./soul-does.ts";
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
  marks: {
    display: "inline-flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  app: {
    display: "inline-flex",
    borderRadius: radius.base,
    transitionProperty: "transform",
    transitionDuration: duration.ui,
    transform: {
      default: "none",
      ":hover": { default: "translateY(-2px)", [media.reducedMotion]: "none" },
    },
  },
});

/** What the person's chats can follow: a Soul's too. */
const skillsInChat: FrameRead<Loaded<ChatSkill[]>> = {
  name: "chat-skills",
  read: async (core) =>
    await loadFromCore(core, async (session) => await session.skills.forChat()),
};

/** Asks for what nobody told it yet: each reply is written without the lines left empty. */
const StillEmpty = () => {
  const { show } = usePagePanelShown();
  return (
    <span {...stylex.props(look.small, look.muted)}>
      <Trans>
        Some lines are still empty.{" "}
        <button
          onClick={() => {
            show(true);
          }}
          type="button"
          {...stylex.props(wordsButton)}
        >
          Fill in what you know.
        </button>
      </Trans>
    </span>
  );
};

const useKnows = (
  teammate: OpenTeammate,
  playbook: string | undefined,
  playbookUnread: boolean
) => {
  const { t } = useLingui();
  const { starter, rights } = teammate;
  const lines: Line[] = [];
  if (playbookUnread) {
    lines.push({
      id: "how",
      name: t`How to work`,
      about: <Unread />,
    });
  } else if (playbook !== undefined) {
    // Its notes still empty are only for who can fill them in: it works without them.
    const filledIn = playbookFilledIn(playbook);
    const canFill = rights.includes("savePlaybook");
    const { rules, notes, start } = playbookRead(canFill ? playbook : filledIn);
    if (rules !== "") {
      lines.push({
        id: "how",
        name: t`How to work`,
        about: <OwnWords>{rules}</OwnWords>,
      });
    }
    if (notes !== "") {
      lines.push({
        id: "notes",
        name: t`Good to know`,
        about: <OwnWords>{notes}</OwnWords>,
        foot:
          playbookRead(filledIn).notes === notes ? undefined : <StillEmpty />,
      });
    }
    if (start !== "") {
      lines.push({
        id: "start",
        name: t`First chat`,
        about: <OwnWords>{start}</OwnWords>,
      });
    }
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

const useAbilities = (
  teammate: OpenTeammate,
  earlier: boolean,
  playbook: string | undefined
) => {
  const { t } = useLingui();
  const { teammateId } = teammate;
  const { role } = teammate;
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
      name: role,
      about: t`Give it a task. It does the work and leaves the result for you to check.`,
    },
  }[kind];
  const jobFoot = earlier ? (
    <Link
      search={{ item: teammateId, view: "work" }}
      to="/souls"
      {...stylex.props(look.small, styles.plainLink, focusRingText)}
    >
      <Trans>See earlier work</Trans>
    </Link>
  ) : undefined;
  const lines: Line[] = [
    ...(role === "" ? [] : [{ id: "job", ...job, foot: jobFoot }]),
    {
      id: "chat",
      name: t`Think along in a chat`,
      about: t`Ask a question, talk something through, or have it take on a job for every day or week.`,
    },
  ];
  const own = playbook === undefined ? [] : playbookRead(playbook).skills;
  lines.push(
    ...own.map(({ when, how }, n) => ({
      id: `own-${n}`,
      name: t({
        message: `When ${when}`,
        comment:
          "A skill of a Soul's own, by the request it is for, in its owner's words: When an order is late.",
      }),
      ...(how === "" ? {} : { about: <OwnWords>{how}</OwnWords> }),
    }))
  );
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
  routines: { list, known, failed, action, add, look: open, dialog },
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
                aria-label={t`Open ${name}`}
                onClick={() => {
                  open(routine);
                }}
                type="button"
                {...stylex.props(wordsButton)}
              >
                <Trans>Open</Trans>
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
                to="/souls"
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
          <Link search={{ item: teammateId, view: "work" }} to="/souls">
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

/** Its apps at a glance: each says its name under the pointer, and leads to its page. */
const Marks = ({ apps }: { apps: readonly AppLine[] }) => {
  // One left over is shown itself: a "+1" takes as much room and says less.
  const marked = apps.length === 6 ? 6 : 5;
  return (
    <span {...stylex.props(styles.marks)}>
      {apps.slice(0, marked).map(({ id, name, leads, app }) => (
        <Tooltip key={id}>
          <TooltipTrigger asChild>
            <Link
              aria-label={name}
              {...(leads === undefined
                ? { to: "/connectors" }
                : {
                    to: "/connectors/$connector",
                    params: { connector: leads },
                  })}
              {...stylex.props(styles.app, focusRing)}
            >
              <ProviderMark {...app} size="sm" />
            </Link>
          </TooltipTrigger>
          <TooltipContent>{name}</TooltipContent>
        </Tooltip>
      ))}
      {apps.length > marked ? (
        <span {...stylex.props(look.small, look.muted)}>
          +{formatNumber(apps.length - marked)}
        </span>
      ) : null}
    </span>
  );
};

/** Somebody's own words, with the full stop they may have left out. */
const sentence = (words: string): string =>
  /[.!?…。！？؟]["'”’»)\]]*$/u.test(words) ? words : `${words}.`;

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
  const count = ready.length;
  const more = threads !== null && threads.next !== null;
  return first === undefined ? null : (
    <p {...stylex.props(styles.none, styles.note)}>
      <Link
        search={{ item: teammateId, draft: first.draftId }}
        to="/souls"
        {...stylex.props(styles.plainLink, styles.onStage, focusRingText)}
      >
        {more ? (
          <Trans>Ready for you</Trans>
        ) : (
          plural(count, {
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
  earlier,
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
  /** Whether they can look back at what it did before. */
  earlier: boolean;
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
  const does = useDoes(teammate);
  const roleWords = useRoleWords();
  const knows = useKnows(teammate, playbook, playbookUnread);
  const abilities = useAbilities(teammate, earlier, playbook);
  const routines = useRoutines(teammate);
  const apps = useApps(teammate, () => {
    show(true);
  });
  // What is still to be connected or chosen isn't used yet.
  const used = apps.filter(
    ({ end, app }) => end === undefined && app.id !== either
  );
  const talks = canBeAsked(teammate);
  const seesWork = rights.includes("threads");
  const about = shared?.description ?? roleWords(role);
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
                  to="/souls"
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
          {sentence(about)} <span {...stylex.props(styles.back)}>{does}</span>
        </p>
        {talks || blueprint !== undefined || details !== null ? (
          <div {...stylex.props(styles.actions)}>
            {blueprint === undefined ? null : (
              <GetSoul blueprint={blueprint} name={name} place="page" />
            )}
            {talks ? (
              <WhiteButton
                busy={busy}
                onPress={() => {
                  void chatWith(teammate);
                }}
                quiet={blueprint !== undefined}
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
              <Fact name={t`May write to`}>
                {management.outsideMail === "review"
                  ? t`Anyone`
                  : t`Colleagues only`}
              </Fact>
            )}
            {routines.list.length === 0 ? null : (
              <Fact name={t`Routines`}>
                {formatNumber(routines.list.length)}
              </Fact>
            )}
            {used.length === 0 ? null : (
              <Fact name={t`Apps`}>
                <Marks apps={used} />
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
