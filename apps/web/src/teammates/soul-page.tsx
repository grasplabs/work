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
import type { ReactNode } from "react";

import { canBeAsked, useChatWith } from "../chat/chat-soul.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import { formatNumber } from "../format.ts";
import { BackPill } from "../frame/back-pill.tsx";
import { calmPageStyles } from "../frame/calm-page-styles.ts";
import { BackRow } from "../frame/calm-page.tsx";
import { useFrameRead } from "../frame/frame-read.ts";
import type { FrameRead } from "../frame/frame-read.ts";
import { usePagePanelShown } from "../frame/page-panel.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useMinute } from "../use-minute.ts";
import { useRequestStands, useStands } from "./draft-words.ts";
import type { Thread } from "./draft-words.ts";
import { GetSoul, WhiteButton } from "./get-soul.tsx";
import { look } from "./look-styles.ts";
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
  marks: { display: "inline-flex", flexWrap: "wrap", gap: "0.375rem" },
});

/** What the person's chats can follow: a Soul's too. */
const skillsInChat: FrameRead<Loaded<ChatSkill[]>> = {
  name: "chat-skills",
  read: async (core) =>
    await loadFromCore(core, async (session) => await session.skills.forChat()),
};

/** What it does, in a sentence or two, by its job. */
const useLead = ({ name, starter, ownerName }: OpenTeammate, owns: boolean) => {
  const { t } = useLingui();
  const does = {
    answers: t`Give ${name} a customer’s question. It looks up the answer and writes the reply.`,
    quotes: t`Give ${name} what a customer wants. It works out the quote from your prices.`,
    demos: t`Give ${name} a request for a demo. It finds free times and writes the reply.`,
  }[starter];
  if (owns || ownerName === null) {
    return `${does} ${t`Nothing goes out before you have checked it.`}`;
  }
  return `${does} ${t`${ownerName} checks it before it goes out.`}`;
};

const useKnows = (teammate: OpenTeammate, playbook: string | undefined) => {
  const { t } = useLingui();
  const { starter } = teammate;
  const lines: Line[] = [];
  if (playbook !== undefined && playbook.trim() !== "") {
    lines.push({
      id: "how",
      name: t`How to work`,
      about: <OwnWords>{playbook}</OwnWords>,
    });
  }
  lines.push({
    id: "company",
    name: t`Your company`,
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

const useAbilities = ({ teammateId, name, starter, rights }: OpenTeammate) => {
  const { t } = useLingui();
  const { value: skills } = useFrameRead(skillsInChat);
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
  }[starter];
  const lines: Line[] = [
    {
      id: "job",
      ...job,
      foot: rights.includes("assign") ? (
        <Link
          search={{ item: teammateId, view: "work" }}
          to="/teammates"
          {...stylex.props(look.small, styles.plainLink, focusRingText)}
        >
          <Trans>Give {name} one</Trans>
        </Link>
      ) : undefined,
    },
    {
      id: "chat",
      name: t`Think along in a chat`,
      about: t`Ask a question, talk something through, or have it take on a job for every day or week.`,
    },
  ];
  for (const { id, name: skill, description } of skills?.state === "ready"
    ? skills.data
    : []) {
    lines.push({ id, name: skillTitleOf(skill), about: description });
  }
  return lines;
};

/** Its jobs at set times, which are the person's own: when each asks next, and whether it is on. */
const Jobs = ({
  teammate: { name },
  routines: { list, failed, action, add, change, dialog },
}: {
  teammate: OpenTeammate;
  routines: ReturnType<typeof useRoutines>;
}) => {
  const { t, i18n } = useLingui();
  const now = useMinute();
  return (
    <Part
      lines={list.map((routine) => {
        const next = routine.on ? nextRoutineTime(routine, now) : undefined;
        return {
          id: routine.id,
          name: routine.name,
          about: routine.task,
          end: <RoutineSwitch action={action} routine={routine} />,
          foot: (
            <span {...stylex.props(look.row, look.small, look.muted)}>
              <span>
                {whenText(routine, i18n)}
                {next === undefined ? null : ` · ${nextText(next, now, i18n)}`}
              </span>
              <button
                aria-label={t`Change ${routine.name}`}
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
      {list.length === 0 ? (
        <p {...stylex.props(look.muted, styles.none)}>
          <Trans>
            None yet. {name} can do something for you at a set time, such as
            every Monday at nine.
          </Trans>
        </p>
      ) : null}
      <span>
        <Button onClick={add} size="sm" variant="outline">
          <Trans>New routine</Trans>
        </Button>
      </span>
      <Failed why={failed} />
      {dialog}
    </Part>
  );
};

/** What it works on, or what the person asked of it, each leading to where that is dealt with. */
const Working = ({
  teammate: { teammateId },
  threads,
  requests,
  more,
}: {
  teammate: OpenTeammate;
  threads: readonly Thread[];
  requests: readonly OwnRequest[];
  more: ReactNode;
}) => {
  const { t } = useLingui();
  const stands = useStands();
  const requestStands = useRequestStands();
  const lines: Line[] = [
    ...threads.map(({ draftId, subject, contact, ...thread }) => ({
      id: draftId,
      name: subject,
      about: `${contact} · ${stands(thread).words}`,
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
    })),
    ...requests.map((request) => ({
      id: request.id,
      name: request.subject,
      about: `${request.to} · ${requestStands(request)}`,
    })),
  ];
  return lines.length === 0 && more === null ? null : (
    <Part
      lines={lines}
      title={threads.length > 0 ? t`Working on` : t`Your requests`}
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
  ready,
}: {
  teammate: OpenTeammate;
  ready: readonly Thread[];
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
  const [first] = ready;
  return first === undefined ? null : (
    <p {...stylex.props(styles.none, styles.note)}>
      <Link
        search={{ item: teammateId, draft: first.draftId }}
        to="/teammates"
        {...stylex.props(styles.plainLink, styles.onStage, focusRingText)}
      >
        {plural(ready.length, {
          one: "# reply is ready for you to check",
          other: "# replies are ready for you to check",
        })}
      </Link>
    </p>
  );
};

export const SoulPage = ({
  teammate,
  you,
  playbook,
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
  /** What it writes or has ready, for who sees its work. */
  threads: readonly Thread[];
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
  const knows = useKnows(teammate, playbook);
  const abilities = useAbilities(teammate);
  const routines = useRoutines(teammate);
  const apps = useApps(teammate, () => {
    show(true);
  });
  const asks = rights.includes("assign");
  const talks = asks && canBeAsked(teammate);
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
        // What lies over its corner is on the panel while that is open.
        covered={shown}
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
        <Now
          ready={threads.filter(({ state }) => state === "review")}
          teammate={teammate}
        />
      </SoulStage>
      <div {...stylex.props(styles.page)}>
        <div {...stylex.props(styles.column)}>
          <Facts>
            <Fact name={t`Works for`}>
              {ownerId === you ? t`You` : (ownerName ?? t`No owner`)}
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
          {asks && routines.known ? (
            <Jobs routines={routines} teammate={teammate} />
          ) : null}
          {apps.length === 0 ? null : (
            <Part lines={apps} title={t`Apps ${name} can use`} />
          )}
          <Working
            more={moreRequests}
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
