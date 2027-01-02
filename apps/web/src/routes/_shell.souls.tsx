import { errorCodeOf } from "@grasp-os/shared/errors";
import type {
  Card,
  Public,
  Request as OwnRequest,
  TeammatesApi,
} from "@grasp-os/shared/teammates";
import { AppShellPage } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { Button } from "@grasp-os/ui/components/button";
import { Icon, PlusIcon, SearchIcon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { nothing } from "@grasp-os/ui/lib/utils";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  createFileRoute,
  Link,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { useEffect, useEffectEvent, useState } from "react";
import type { ReactNode } from "react";
import { z } from "zod";

import { readWithin } from "../core/core-connection.ts";
import type { Session } from "../core/core.ts";
import { loadFromCore } from "../core/load-from-core.tsx";
import { useCore } from "../core/use-core.ts";
import { calmPageStyles } from "../frame/calm-page-styles.ts";
import { CalmSkeleton } from "../frame/calm-page.tsx";
import { useFrameRead } from "../frame/frame-read.ts";
import { usePagePanelShown } from "../frame/page-panel.tsx";
import { NotFound, PageNotLoaded } from "../frame/page-states.tsx";
import { PillTabs } from "../frame/pill-tabs.tsx";
import { waitingFor } from "../home/waiting-feed.tsx";
import { useNarrow } from "../hooks/use-narrow.ts";
import { SoulIcon } from "../souls/soul-icon.ts";
import { Company, MoreSouls } from "../teammates/company.tsx";
import type { Teams } from "../teammates/company.tsx";
import { Desk } from "../teammates/desk.tsx";
import { Details, hasDetails } from "../teammates/details.tsx";
import type { Thread, WaitingDraft } from "../teammates/draft-words.ts";
import type { Mood } from "../teammates/look.ts";
import { isGoing } from "../teammates/message.ts";
import { NewSoulDialog } from "../teammates/new-soul-dialog.tsx";
import { Overview } from "../teammates/overview.tsx";
import { page as pageStyles } from "../teammates/page-styles.ts";
import { listed, usePages } from "../teammates/pages.tsx";
import type { Listed } from "../teammates/pages.tsx";
import { Profile } from "../teammates/profile.tsx";
import { makes } from "../teammates/quiet-rows.tsx";
import { ReadyPage } from "../teammates/ready-page.tsx";
import { readySouls } from "../teammates/ready-souls.ts";
import type { Making } from "../teammates/ready-souls.ts";
import { useToTake } from "../teammates/ready.ts";
import type { Ready } from "../teammates/ready.ts";
import { SearchField } from "../teammates/search-field.tsx";
import { SoulPage } from "../teammates/soul-page.tsx";
import {
  tellDesks,
  usePageInStep,
  writingMs,
  writingPace,
} from "../teammates/sync.ts";
import type { Person } from "../teammates/whom.ts";

interface Search {
  /** With `item`, `work` is that one's work. */
  view?: "company" | "ready" | "work" | undefined;
  /** The team whose people's Souls the company's page lists. */
  team?: string | undefined;
  /** New Soul is open over the page, for this. */
  make?: Making | undefined;
  /** With `make`, whom an admin makes it for. */
  for?: string | undefined;
  item?: string | undefined;
  /** The piece of `item`'s work that is open. */
  draft?: string | undefined;
}
const idOf = (prefix: string) =>
  z.string().regex(new RegExp(`^${prefix}_[a-f0-9-]{36}$`, "u"));
const views = z.enum(["company", "ready", "work"]);
const named = z.string().min(1);
const makingOf = (asked: unknown): Making | undefined =>
  asked === "new" ? asked : readySouls.find(({ id }) => id === asked)?.id;
/**
 * What the address asks for, where a Soul it names comes first. A value it
 * doesn't know, or one of another of these pages, is left out: every key is
 * named, or the router would keep what the address said.
 */
const validateSearch = (search: Record<string, unknown>): Search => {
  const item = idOf("tm").safeParse(search.item).data;
  const asked = views.safeParse(search.view).data;
  // "work" is a Soul's own, and the only page beside its own that names one.
  const view = (asked === "work") === (item !== undefined) ? asked : undefined;
  const make = item === undefined ? makingOf(search.make) : undefined;
  return {
    view,
    item,
    draft:
      item === undefined
        ? undefined
        : idOf("tmdraft").safeParse(search.draft).data,
    team: view === "company" ? named.safeParse(search.team).data : undefined,
    make,
    for: make === undefined ? undefined : named.safeParse(search.for).data,
  };
};

/** With more Souls than this a person looks for one among their own, and among the company's on a phone too. */
const MANY = 5;

/** Which page of Teammates is read, and for whom. */
interface Asked {
  view: Search["view"];
  item: string | undefined;
  /** A piece of its work is named: that is on the page of its work. */
  work: boolean;
  you: string;
  /** Whom a Soul is made for, where that is somebody else. */
  whose: string | undefined;
}

/** Whom a Soul is made for, by the name they have here; nobody who isn't. */
const personNamed = async (
  api: TeammatesApi,
  userId: string
): Promise<Person | undefined> => {
  let cursor: string | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page names the next
    const page = await api.people({
      limit: 100,
      ...(cursor === undefined ? {} : { cursor }),
    });
    const found = page.items.find((person) => person.userId === userId);
    if (found !== undefined) {
      return found;
    }
    cursor = page.next ?? undefined;
  } while (cursor !== undefined);
  return undefined;
};

/** So many pages of people are read for their teams: past them a person's team is only not said. */
const PEOPLE_PAGES = 20;

/** The teams each person here is in; none of who couldn't be read, whom no filter then finds. */
const teamsOfPeople = async (api: TeammatesApi): Promise<Teams> => {
  const teams = new Map<string, readonly string[]>();
  let cursor: string | undefined;
  for (let page = 0; page < PEOPLE_PAGES; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each page names the next
    const { items, next } = await listed(
      api.people({ limit: 100, ...(cursor === undefined ? {} : { cursor }) })
    );
    for (const { userId, teamNames } of items) {
      teams.set(userId, teamNames);
    }
    if (next === null) {
      break;
    }
    cursor = next;
  }
  return teams;
};

/** All of the person's own, however many pages they are: what they have isn't offered to them again. */
const allMine = async (api: TeammatesApi): Promise<Listed<Public>> => {
  const items: Public[] = [];
  let cursor: string | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page names the next
    const page = await listed(
      api.list({
        view: "mine",
        limit: 100,
        ...(cursor === undefined ? {} : { cursor }),
      })
    );
    if (page.unread === true) {
      return page;
    }
    items.push(...page.items);
    cursor = page.next ?? undefined;
  } while (cursor !== undefined);
  return { items, next: null };
};

/** So many others stand on a Soul's page. */
const OTHERS = 6;

/** One teammate as the person may have it now, and what they use to ask after it. */
const readTeammate = async (api: TeammatesApi, item: string) => {
  const { teammateIdSchema } = await import("@grasp-os/shared/teammates");
  const teammate = await api.get({ teammateId: teammateIdSchema.parse(item) });
  const { teammateId, generation, rights } = teammate;
  return {
    teammate,
    key: { teammateId, generation },
    works: rights.includes("threads"),
  };
};

/** Others to look at beside `teammate`: what else a colleague shares, or, beside the person's own or an ownerless one, colleagues' Souls, those with the same job first. */
const othersLike = (
  { teammateId, ownerId, starter }: Public,
  all: readonly Public[],
  you: string
): Public[] => {
  const like = (each: Public) =>
    Number(each.starter === starter) * 2 + Number(each.shared !== null);
  const moreLike = ownerId === you || ownerId === null;
  return all
    .filter(
      (each) =>
        each.teammateId !== teammateId &&
        (moreLike
          ? each.ownerId !== you &&
            each.ownerId !== null &&
            each.state === "active"
          : each.shared !== null)
    )
    .toSorted((a, b) => like(b) - like(a))
    .slice(0, OTHERS);
};

/** What a teammate's own page shows of it; what is behind it, its Details read as they open. */
const readOne = async (api: TeammatesApi, item: string, you: string) => {
  const { teammate, key, works } = await readTeammate(api, item);
  const { rights, ownerId } = teammate;
  const own = ownerId === you;
  const [threads, closed, requests, books, all] = await Promise.all([
    works ? listed(api.threads(key)) : null,
    works ? listed(api.threads({ ...key, state: "closed", limit: 1 })) : null,
    // Whoever sees its work sees what they asked among it.
    works ? null : listed(api.requests({ limit: 20 })),
    rights.includes("playbook")
      ? listed(api.playbook({ ...key, limit: 1 }))
      : null,
    listed(
      api.list({
        view: "directory",
        ...(own || ownerId === null ? {} : { ownerId }),
        limit: 100,
      })
    ),
  ]);
  return {
    view: "one",
    teammate,
    threads,
    earlier: closed !== null && closed.items.length > 0,
    requests,
    playbook: books?.items.at(0)?.body,
    playbookUnread: books?.unread === true,
    others: othersLike(teammate, all.items, you),
  } as const;
};

/** What a page of a teammate's work shows. */
const readWork = async (api: TeammatesApi, item: string) => {
  const { teammate, key, works } = await readTeammate(api, item);
  const [threads, closed, requests] = await Promise.all([
    works ? listed(api.threads(key)) : null,
    works ? listed(api.threads({ ...key, state: "closed", limit: 5 })) : null,
    works ? null : listed(api.requests({ limit: 20 })),
  ]);
  return { view: "work", teammate, threads, closed, requests } as const;
};

/** What the page open in Teammates shows, and none of what the others do. */
const readView = async (
  api: TeammatesApi,
  { view, item, work, you }: Asked
) => {
  if (item !== undefined) {
    return work ? await readWork(api, item) : await readOne(api, item, you);
  }
  if (view === "company") {
    const [directory, mine, teams] = await Promise.all([
      listed(api.list({ view: "directory", limit: 100 })),
      allMine(api),
      teamsOfPeople(api),
    ]);
    return { view, directory, mine, teams } as const;
  }
  if (view === "ready") {
    return {
      view,
      mine: await allMine(api),
    } as const;
  }
  const [mine, requests] = await Promise.all([
    listed(api.list({ view: "mine", limit: 100 })),
    listed(api.requests({ limit: 20 })),
  ]);
  return { view: "overview", mine, requests } as const;
};

const read = async (session: Session, asked: Asked) => {
  const api = session.teammates;
  const [{ canCreate }, open, whose] = await Promise.all([
    api.capabilities(),
    readView(api, asked),
    asked.whose === undefined ? undefined : personNamed(api, asked.whose),
  ]);
  return { canCreate, open, whose };
};

/** What its head shows: that it sleeps, or is writing something for the person. */
const moodFrom =
  (waiting: readonly WaitingDraft[]) =>
  ({ teammateId, state }: Public): Mood => {
    if (state === "paused") {
      return "paused";
    }
    return waiting.some(
      (each) => each.teammateId === teammateId && each.state === "writing"
    )
      ? "working"
      : "watching";
  };

/** An address that leads nowhere here, said as on every page. */
const Nowhere = () => {
  const { t } = useLingui();
  return (
    <NotFound
      crumbs={[{ label: t`Souls`, to: "/souls" }, { label: t`Not found` }]}
      icon={SoulIcon}
    />
  );
};

type Data = Awaited<ReturnType<typeof read>>;
/** What was read for the page open in Teammates. */
type Open<View extends Data["open"]["view"]> = Extract<
  Data["open"],
  { view: View }
>;
/** Who looks at it. */
interface Reader {
  you: string;
  admin: boolean;
}

/** What the person asked of teammates, as far as it was read, and the way to the rest. */
const useRequests = (first: Listed<OwnRequest>) =>
  usePages(
    first,
    ({ id }) => id,
    async ({ teammates }, cursor) =>
      await teammates.requests({ cursor, limit: 20 }),
    <Trans>Show earlier requests</Trans>
  );

const useDirectory = (first: Listed<Public>) =>
  usePages(
    first,
    ({ teammateId }) => teammateId,
    async ({ teammates }, cursor) =>
      await teammates.list({ view: "directory", cursor, limit: 100 })
  );

/** What of the teammates' work waits on the person, as the frame last read it. */
const useWaiting = () => {
  const { identity } = Route.useRouteContext();
  const { value: feed, failed } = useFrameRead(waitingFor(identity.role));
  const items = (feed?.items ?? []).filter(
    (item) => item.kind === "teammateDraft"
  );
  const drafts = items.map(({ draft }) => draft);
  const unread =
    failed || feed?.unread.some(({ part }) => part === "teammates") === true;
  const more = feed?.teammateDrafts?.whole === false;
  return { items, unread, more, drafts, moodOf: moodFrom(drafts) };
};

/** The work of one whose work isn't the person's to see: what they asked of it. */
const Colleague = ({
  teammate,
  requests: first,
  details,
  linked,
}: {
  teammate: Open<"work">["teammate"];
  requests: Listed<OwnRequest>;
  details: ReactNode;
  linked: boolean;
}) => {
  const requests = useRequests(first);
  return (
    <Profile
      details={details}
      linked={linked}
      more={requests.button}
      requests={requests.items.filter(
        ({ teammateId }) => teammateId === teammate.teammateId
      )}
      teammate={teammate}
    />
  );
};

/** What is behind a teammate, in the page's own panel; none where the person has nothing there. */
const useDetails = (
  teammate: Open<"one">["teammate"],
  { you, admin }: Reader
): ReactNode => {
  // Behind its button, unless it has nobody to check it: then choosing who does is all there is to do.
  const [detailed, setDetailed] = useState(admin && teammate.ownerId === null);
  return hasDetails(teammate) ? (
    <Details
      admin={admin}
      onOpen={setDetailed}
      open={detailed}
      teammate={teammate}
      you={you}
    />
  ) : null;
};

const none: Listed<OwnRequest> = { items: [], next: null };

const threadStamp = (items: readonly Thread[]): string =>
  items
    .map(
      ({ draftId, state, waiting, delivery, failure }) =>
        `${draftId}:${state}:${waiting ?? ""}:${delivery?.state ?? ""}:${failure ?? ""}`
    )
    .join("|");

const requestStamp = (items: readonly OwnRequest[]): string =>
  items
    .map(({ id, state, waiting }) => `${id}:${state}:${waiting ?? ""}`)
    .join("|");

/** A piece of work, as far as it says whether core is at it. */
type Piece = Pick<Card, "delivery"> & { state: string; waiting?: boolean };

/** How often to look again at `work`: quickly also while any is on its way. */
const paceOf = (work: readonly Piece[]): number | undefined =>
  work.some(isGoing) ? writingMs : writingPace(work);

const staleWork = new Set([
  "teammate.conflict",
  "teammate.not_found",
  "teammate.forbidden",
]);

const OpenOne = ({
  open: {
    teammate,
    threads,
    earlier,
    requests: first,
    playbook,
    playbookUnread,
    others,
  },
  canCreate,
  ...reader
}: Reader & {
  open: Open<"one">;
  canCreate: boolean;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const { you } = reader;
  const { ownerId, ownerName, name, shared, teammateId, generation } = teammate;
  const own = ownerId === you;
  const requests = useRequests(first ?? none);
  const details = useDetails(teammate, reader);
  const asked = requests.items.filter((each) => each.teammateId === teammateId);
  const everyMs = paceOf(threads === null ? asked : threads.items);
  // While this Soul writes or sends, watch only its work rather than re-reading
  // its playbook, the company directory and skills on every tick.
  const check = useEffectEvent(async () => {
    try {
      const changed = await readWithin(core, async ({ teammates }) => {
        if (threads !== null) {
          const next = await teammates.threads({ teammateId, generation });
          return threadStamp(next.items) !== threadStamp(threads.items);
        }
        const next = await teammates.requests({ limit: 20 });
        const nextAsked = next.items.filter(
          (each) => each.teammateId === teammateId
        );
        const firstAsked = (first?.items ?? []).filter(
          (each) => each.teammateId === teammateId
        );
        return requestStamp(nextAsked) !== requestStamp(firstAsked);
      });
      if (changed) {
        void tellDesks();
      }
    } catch (error) {
      const code = errorCodeOf(error);
      if (code !== undefined && staleWork.has(code)) {
        void tellDesks();
      }
    }
  });
  useEffect(() => {
    if (everyMs === undefined) {
      return nothing;
    }
    let busy = false;
    const poll = async () => {
      busy = true;
      await check();
      busy = false;
    };
    const timer = setInterval(() => {
      if (!busy && document.visibilityState === "visible") {
        void poll();
      }
    }, everyMs);
    return () => {
      clearInterval(timer);
    };
  }, [everyMs]);
  return (
    <SoulPage
      blueprint={canCreate && !own ? shared?.id : undefined}
      details={details}
      earlier={earlier}
      moreRequests={requests.button}
      others={
        others.length === 0 ? null : (
          <MoreSouls
            canGet={canCreate}
            name={
              own || ownerName === null
                ? t`More like ${name}`
                : t`More from ${ownerName}`
            }
            souls={others}
            whose={own || ownerName === null}
          />
        )
      }
      playbook={playbook}
      playbookUnread={playbookUnread}
      requests={asked}
      teammate={teammate}
      threads={threads}
      you={you}
    />
  );
};

const OpenWork = ({
  open: { teammate, threads, closed, requests },
  draft,
  ...reader
}: Reader & {
  open: Open<"work">;
  draft: string | undefined;
}) => {
  const details = useDetails(teammate, reader);
  return threads === null || closed === null ? (
    <Colleague
      details={details}
      linked={draft !== undefined}
      requests={requests ?? none}
      teammate={teammate}
    />
  ) : (
    <Desk
      closed={closed}
      details={details}
      draft={draft}
      teammate={teammate}
      threads={threads}
      you={reader.you}
    />
  );
};

const Everyone = ({
  open,
  ready,
  canCreate,
  you,
  sought,
}: Pick<Reader, "you"> & {
  open: Open<"company">;
  ready: readonly Ready[] | undefined;
  canCreate: boolean;
  sought: string;
}) => {
  const directory = useDirectory(open.directory);
  const { moodOf } = useWaiting();
  const { team } = Route.useSearch();
  const navigate = useNavigate();
  return (
    <Company
      moodOf={moodOf}
      more={directory.button}
      canGet={canCreate}
      ready={ready}
      onTeam={(chosen) => {
        void navigate({
          to: "/souls",
          search: {
            view: "company",
            ...(chosen === undefined ? {} : { team: chosen }),
          },
          replace: true,
          resetScroll: false,
        });
      }}
      sought={sought}
      team={team}
      teammates={directory.items}
      teams={open.teams}
      whole={directory.whole}
      you={you}
    />
  );
};

const First = ({
  open,
  canCreate,
  sought,
}: {
  open: Open<"overview">;
  canCreate: boolean;
  sought: string;
}) => {
  const mine = usePages(
    open.mine,
    ({ teammateId }) => teammateId,
    async ({ teammates }, cursor) =>
      await teammates.list({ view: "mine", cursor, limit: 100 })
  );
  const requests = useRequests(open.requests);
  const { items, unread, more, moodOf } = useWaiting();
  const own = new Set(mine.items.map(({ teammateId }) => teammateId));
  return (
    <Overview
      canCreate={canCreate}
      mine={mine.items}
      moodOf={moodOf}
      moreMine={mine.button}
      moreRequests={requests.button}
      moreWaiting={more}
      requests={requests.items.filter(({ teammateId }) => !own.has(teammateId))}
      sought={sought}
      unread={unread}
      waiting={items}
      whole={mine.whole}
    />
  );
};

const styles = stylex.create({
  // The page as high as its card, so that the box on it stands in the middle.
  high: { display: "grid", flexGrow: 1 },
  controls: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space["3"],
    minHeight: size.controlDefault,
    marginInlineStart: "auto",
  },
});

/** How many Souls there are to look among on the page, and the ready-made ones there: none for whoever can't have one of their own. */
const useChoice = (open: Open<"company" | "overview">, canCreate: boolean) => {
  const toTake = useToTake(open.mine);
  const company = open.view === "company";
  const ready = company && canCreate ? toTake : [];
  const { items } = company ? open.directory : open.mine;
  return { ready, length: items.length + (ready?.length ?? 0) };
};

/** The first pages of Souls, each a pill in the one line over them. */
const Views = ({
  open,
  canCreate,
  you,
}: Pick<Reader, "you"> & {
  open: Open<"company" | "overview">;
  canCreate: boolean;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  // What is looked for in the one is nothing to the other.
  const [search, setSearch] = useState({ view: open.view, words: "" });
  const sought = search.view === open.view ? search.words : "";
  /** The person asked for the field to look among their own. */
  const [seeking, setSeeking] = useState(false);
  const phone = useNarrow();
  const company = open.view === "company";
  const { ready, length } = useChoice(open, canCreate);
  const many = length > MANY || sought !== "";
  // While something is looked for the field stays, also as the window gets narrow.
  const seeks = company
    ? many || (length > 0 && !phone)
    : many && (seeking || sought !== "");
  return (
    <AppShellPage>
      <h1 {...stylex.props(visuallyHidden)}>{t`Souls`}</h1>
      <PillTabs
        label={t`Souls`}
        onChange={(view) => {
          setSeeking(false);
          void navigate({
            to: "/souls",
            search: view === "overview" ? {} : { view },
          });
        }}
        panelStyle={styles.high}
        style={[calmPageStyles.tabs, seeks && calmPageStyles.tabsAlone]}
        tabs={[
          { value: "overview", label: t`My Souls` },
          { value: "company", label: t`Company` },
        ]}
        trailing={
          <div
            {...stylex.props(
              styles.controls,
              seeks && calmPageStyles.underTabs
            )}
          >
            {seeks ? (
              <span
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget)) {
                    setSeeking(false);
                  }
                }}
                onFocus={() => {
                  if (!company) {
                    setSeeking(true);
                  }
                }}
                {...stylex.props(pageStyles.search)}
              >
                <SearchField
                  autoFocus={seeking}
                  label={
                    company ? t`Search Souls or people` : t`Search your Souls`
                  }
                  onSeek={(words) => {
                    setSearch({ view: open.view, words });
                  }}
                  placeholder={t`Search`}
                  sought={sought}
                />
              </span>
            ) : null}
            {!company && many && !seeks ? (
              <Button
                aria-label={t`Search your Souls`}
                onClick={() => {
                  setSeeking(true);
                }}
                size="icon"
                variant="ghost"
              >
                <Icon icon={SearchIcon} />
              </Button>
            ) : null}
            {company && canCreate ? (
              <Button asChild>
                <Link {...makes("new")}>
                  <Icon icon={PlusIcon} />
                  {t`New Soul`}
                </Link>
              </Button>
            ) : null}
          </div>
        }
        value={open.view}
        wrap
      >
        <div {...stylex.props(pageStyles.view)}>
          {open.view === "company" ? (
            <Everyone
              canCreate={canCreate}
              open={open}
              ready={ready}
              sought={sought}
              you={you}
            />
          ) : (
            <First canCreate={canCreate} open={open} sought={sought} />
          )}
        </div>
      </PillTabs>
    </AppShellPage>
  );
};

/** A page as high as its card, which scrolls what is in it itself. */
const Whole = ({ children }: { children: ReactNode }) => {
  const { shown } = usePagePanelShown();
  return (
    <div
      data-app-shell-self-clip=""
      {...stylex.props(pageStyles.root, !shown && pageStyles.rounded)}
    >
      {children}
    </div>
  );
};

const AllReady = ({ open }: { open: Open<"ready"> }) => (
  <ReadyPage ready={useToTake(open.mine)} />
);

/** New Soul, over the page it was pressed on; closed, that page is there as it was. */
const New = ({
  making,
  whose,
}: {
  making: Making | undefined;
  whose: Person | undefined;
}) => {
  const navigate = Route.useNavigate();
  const { history } = useRouter();
  const pressed = useLocation({ select: ({ state }) => state.overSouls });
  return (
    <NewSoulDialog
      making={making}
      whose={whose}
      onClose={() => {
        if (pressed === true) {
          history.back();
          return;
        }
        // Come to by its address, there is nothing behind it to go back to.
        void navigate({
          search: (was) => ({ ...was, make: undefined, for: undefined }),
          replace: true,
          resetScroll: false,
        });
      }}
    />
  );
};

const Pages = ({ data: { canCreate, open, whose } }: { data: Data }) => {
  const search = Route.useSearch();
  const { userId: you, role } = Route.useRouteContext().identity;
  const admin = role === "admin";
  if (open.view === "one") {
    return (
      <OpenOne
        admin={admin}
        canCreate={canCreate}
        key={open.teammate.teammateId}
        open={open}
        you={you}
      />
    );
  }
  if (open.view === "work") {
    return (
      <Whole>
        <OpenWork
          admin={admin}
          draft={search.draft}
          key={open.teammate.teammateId}
          open={open}
          you={you}
        />
      </Whole>
    );
  }
  const forOther = search.for !== undefined && search.for !== you;
  // Only an admin makes one for somebody else, and only for somebody here: it
  // is never made for whoever asked in their place.
  const mayMake = canCreate && (!forOther || (admin && whose !== undefined));
  if (
    (open.view === "ready" && !canCreate) ||
    (search.make !== undefined && !mayMake)
  ) {
    return <Nowhere />;
  }
  return (
    <>
      {open.view === "ready" ? (
        <AllReady open={open} />
      ) : (
        <Views canCreate={canCreate} open={open} you={you} />
      )}
      {canCreate ? (
        <New making={search.make} whose={forOther ? whose : undefined} />
      ) : null}
    </>
  );
};

/** What on the page core may still be writing, sending or learning from; `waiting`, what waits on the person, stands on the first page alone. */
const workOn = (
  open: Data["open"],
  waiting: readonly WaitingDraft[]
): readonly Piece[] => {
  if (open.view === "work") {
    const { threads, requests } = open;
    const learning = threads !== null && "learning" in threads;
    return [
      ...(threads?.items ?? requests?.items ?? []),
      // What it asks its owner comes a moment after the reply it learned from went out.
      ...(learning ? [{ state: "writing" }] : []),
    ];
  }
  return open.view === "overview" ? [...open.requests.items, ...waiting] : [];
};

const Teammates = () => {
  const { t } = useLingui();
  const page = Route.useLoaderData();
  const { drafts } = useWaiting();
  usePageInStep(
    paceOf(page.state === "ready" ? workOn(page.data.open, drafts) : [])
  );
  if (page.state === "missing") {
    return <Nowhere />;
  }
  if (page.state !== "ready") {
    return <PageNotLoaded crumbs={[{ label: t`Souls` }]} page={page} />;
  }
  return <Pages data={page.data} />;
};

export const Route = createFileRoute("/_shell/souls")({
  validateSearch,
  codeSplitGroupings: [["loader", "component"]],
  preload: false,
  pendingComponent: CalmSkeleton,
  component: Teammates,
  loaderDeps: ({ search }) => ({
    view: search.item === undefined ? search.view : undefined,
    item: search.item,
    work: search.view === "work" || search.draft !== undefined,
    whose: search.for,
  }),
  loader: async ({ context: { core, identity }, deps, abortController }) =>
    await loadFromCore(
      core,
      async (session) =>
        await read(session, {
          ...deps,
          you: identity.userId,
          whose:
            identity.role === "admin" && deps.whose !== identity.userId
              ? deps.whose
              : undefined,
        }),
      abortController.signal
    ),
});
