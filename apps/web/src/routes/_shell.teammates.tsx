import { errorCodeOf } from "@grasp-os/shared/errors";
import type {
  Card,
  Public,
  Request as OwnRequest,
  TeammatesApi,
} from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { nothing } from "@grasp-os/ui/lib/utils";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useState } from "react";
import type { ReactNode } from "react";
import { z } from "zod";

import { readWithin } from "../core-connection.ts";
import type { Session } from "../core.ts";
import { calmPageStyles } from "../frame/calm-page-styles.ts";
import { CalmPage, CalmSkeleton } from "../frame/calm-page.tsx";
import { useFrameRead } from "../frame/frame-read.ts";
import { usePagePanelShown } from "../frame/page-panel.tsx";
import { NotFound, PageNotLoaded } from "../frame/page-states.tsx";
import { PillTabs } from "../frame/pill-tabs.tsx";
import { waitingFor } from "../inbox/sidebar-inbox.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import { SoulIcon } from "../souls/soul-icon.ts";
import { Company, MoreSouls } from "../teammates/company.tsx";
import type { Teams } from "../teammates/company.tsx";
import { Creator } from "../teammates/creator.tsx";
import { Desk } from "../teammates/desk.tsx";
import { Details, hasDetails } from "../teammates/details.tsx";
import type { Thread, WaitingDraft } from "../teammates/draft-words.ts";
import type { Mood } from "../teammates/look.ts";
import { isGoing } from "../teammates/message.ts";
import { Overview } from "../teammates/overview.tsx";
import { page as pageStyles } from "../teammates/page-styles.ts";
import { listed, usePages } from "../teammates/pages.tsx";
import type { Listed } from "../teammates/pages.tsx";
import { Profile } from "../teammates/profile.tsx";
import { SearchField } from "../teammates/search-field.tsx";
import { SoulPage } from "../teammates/soul-page.tsx";
import {
  tellDesks,
  usePageInStep,
  writingMs,
  writingPace,
} from "../teammates/sync.ts";
import type { Person } from "../teammates/whom.ts";
import { useCore } from "../use-core.ts";
import { useNarrow } from "../use-narrow.ts";

interface Search {
  /** With `item`, `work` is that one's work. */
  view?: "company" | "new" | "work";
  /** The team whose people's Souls the company's page lists. */
  team?: string;
  for?: string;
  item?: string;
  /** The piece of `item`'s work that is open. */
  draft?: string;
  invalid?: boolean;
}
const idOf = (prefix: string) =>
  z
    .string()
    .regex(new RegExp(`^${prefix}_[a-f0-9-]{36}$`, "u"))
    .optional();
const searchSchema = z.strictObject({
  view: z.enum(["company", "new", "work"]).optional(),
  team: z.string().min(1).optional(),
  for: z.string().min(1).optional(),
  item: idOf("tm"),
  draft: idOf("tmdraft"),
});
const validateSearch = (value: Record<string, unknown>): Search => {
  const { success, data } = searchSchema.safeParse(value);
  if (
    !success ||
    (data.view === "work"
      ? data.item === undefined
      : data.view !== undefined && data.item !== undefined) ||
    (data.draft !== undefined && data.item === undefined) ||
    (data.view !== "company" && data.team !== undefined) ||
    (data.view !== "new" && data.for !== undefined)
  ) {
    return { invalid: true };
  }
  return data;
};

/** With more Souls of their own than this a person looks for one, on a phone too. */
const MANY = 5;

/** Which page of Teammates is read, and for whom. */
interface Asked {
  view: Search["view"];
  item: string | undefined;
  /** A piece of its work is named: that is on the page of its work. */
  work: boolean;
  you: string;
  owner: string | undefined;
  admin: boolean;
}

/** Whom a teammate is made for, by the name they have here; nobody who isn't. */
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
  const [threads, requests, books, all] = await Promise.all([
    works ? listed(api.threads(key)) : null,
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
  { view, item, work, you, owner, admin }: Asked
) => {
  if (item !== undefined) {
    return work ? await readWork(api, item) : await readOne(api, item, you);
  }
  const all = async () =>
    await listed(api.list({ view: "directory", limit: 100 }));
  if (view === "company") {
    const [directory, teams] = await Promise.all([all(), teamsOfPeople(api)]);
    return { view, directory, teams } as const;
  }
  if (view === "new") {
    // Only an admin makes one for someone else.
    const person =
      admin && owner !== undefined ? await personNamed(api, owner) : undefined;
    return { view, owner: person } as const;
  }
  const [mine, directory, requests] = await Promise.all([
    listed(api.list({ view: "mine", limit: 100 })),
    all(),
    listed(api.requests({ limit: 20 })),
  ]);
  return { view: "overview", mine, directory, requests } as const;
};

const read = async (session: Session, asked: Asked) => {
  const api = session.teammates;
  const [{ canCreate }, open] = await Promise.all([
    api.capabilities(),
    readView(api, asked),
  ]);
  return { canCreate, open };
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
      crumbs={[{ label: t`Souls`, to: "/teammates" }, { label: t`Not found` }]}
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
    async (api, cursor) => await api.requests({ cursor, limit: 20 }),
    <Trans>Show earlier requests</Trans>
  );

const useDirectory = (first: Listed<Public>) =>
  usePages(
    first,
    ({ teammateId }) => teammateId,
    async (api, cursor) =>
      await api.list({ view: "directory", cursor, limit: 100 })
  );

/** What of the teammates' work waits on the person, as the frame last read it. */
const useWaiting = () => {
  const { identity } = Route.useRouteContext();
  const { value: feed, failed } = useFrameRead(waitingFor(identity.role));
  const items = (feed?.items ?? []).filter(
    (item) => item.kind === "teammateDraft"
  );
  const drafts = items.map(({ draft }) => draft);
  return { feed, failed, items, drafts, moodOf: moodFrom(drafts) };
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
  canCreate,
  you,
  sought,
  field,
}: Pick<Reader, "you"> & {
  open: Open<"company">;
  canCreate: boolean;
  sought: string;
  field: ReactNode;
}) => {
  const directory = useDirectory(open.directory);
  const { moodOf } = useWaiting();
  const { team } = Route.useSearch();
  const navigate = useNavigate();
  return (
    <Company
      field={field}
      moodOf={moodOf}
      more={directory.button}
      canGet={canCreate}
      onTeam={(chosen) => {
        void navigate({
          to: "/teammates",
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
  you,
  sought,
}: Pick<Reader, "you"> & {
  open: Open<"overview">;
  canCreate: boolean;
  sought: string;
}) => {
  const mine = usePages(
    open.mine,
    ({ teammateId }) => teammateId,
    async (api, cursor) => await api.list({ view: "mine", cursor, limit: 100 })
  );
  const requests = useRequests(open.requests);
  const directory = useDirectory(open.directory);
  const { feed, failed, items, moodOf } = useWaiting();
  const own = new Set(mine.items.map(({ teammateId }) => teammateId));
  return (
    <Overview
      canCreate={canCreate}
      mine={mine.items}
      moodOf={moodOf}
      moreMine={mine.button}
      moreOthers={directory.unread ? directory.button : null}
      moreRequests={requests.button}
      others={directory.items.filter(
        ({ teammateId, ownerId }) => !own.has(teammateId) && ownerId !== you
      )}
      requests={requests.items.filter(({ teammateId }) => !own.has(teammateId))}
      sought={sought}
      waiting={{
        items,
        failed:
          failed ||
          feed?.unread.some(({ part }) => part === "teammates") === true,
        more: feed?.teammateDrafts?.whole === false,
      }}
      whole={mine.whole}
      you={you}
    />
  );
};

/** The first pages of Souls, each a pill under the one title. */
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
  const phone = useNarrow();
  const company = open.view === "company";
  const field = (
    <SearchField
      label={company ? t`Search Souls or people` : t`Search your Souls`}
      onSeek={(words) => {
        setSearch({ view: open.view, words });
      }}
      placeholder={t`Search`}
      sought={sought}
    />
  );
  const { length } = (company ? open.directory : open.mine).items;
  // While something is looked for the field stays, also as the window gets narrow.
  const seeks = phone ? length > MANY || sought !== "" : length > 0;
  return (
    <CalmPage>
      <PageHeader
        // No empty row for them on the company's page: its tabs would stand lower.
        actions={
          company ? undefined : (
            <>
              {seeks && !phone ? (
                <span {...stylex.props(pageStyles.search)}>{field}</span>
              ) : null}
              {canCreate ? (
                <Button asChild>
                  <Link search={{ view: "new" }} to="/teammates">
                    <Icon icon={PlusIcon} />
                    {t`New Soul`}
                  </Link>
                </Button>
              ) : null}
            </>
          )
        }
        style={calmPageStyles.heading}
        title={t`Souls`}
      />
      <PillTabs
        label={t`Souls`}
        onChange={(view) => {
          void navigate({
            to: "/teammates",
            search: view === "overview" ? {} : { view },
          });
        }}
        tabs={[
          { value: "overview", label: t`My Souls` },
          { value: "company", label: t`Company` },
        ]}
        value={open.view}
      >
        <div {...stylex.props(pageStyles.view)}>
          {/* On a phone there is no room beside the title, and few are found at a glance. */}
          {phone && !company && seeks ? field : null}
          {open.view === "company" ? (
            <Everyone
              canCreate={canCreate}
              field={
                seeks ? (
                  <span {...stylex.props(pageStyles.search)}>{field}</span>
                ) : null
              }
              open={open}
              sought={sought}
              you={you}
            />
          ) : (
            <First
              canCreate={canCreate}
              open={open}
              sought={sought}
              you={you}
            />
          )}
        </div>
      </PillTabs>
    </CalmPage>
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

const Pages = ({ data: { canCreate, open } }: { data: Data }) => {
  const search = Route.useSearch();
  const { userId: you, role } = Route.useRouteContext().identity;
  const admin = role === "admin";
  if (search.invalid === true) {
    return <Nowhere />;
  }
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
  if (open.view === "new") {
    const whose = search.for !== undefined && search.for !== you;
    if (!canCreate || (whose && open.owner === undefined)) {
      return <Nowhere />;
    }
    return (
      <Whole>
        <Creator owner={whose ? open.owner : undefined} you={you} />
      </Whole>
    );
  }
  return <Views canCreate={canCreate} open={open} you={you} />;
};

/** What on the page core may still be writing or sending; `waiting`, what waits on the person, stands on the first page alone. */
const workOn = (
  open: Data["open"],
  waiting: readonly WaitingDraft[]
): readonly Piece[] => {
  if (open.view === "work") {
    return open.threads?.items ?? open.requests?.items ?? [];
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

export const Route = createFileRoute("/_shell/teammates")({
  validateSearch,
  codeSplitGroupings: [["loader", "component"]],
  preload: false,
  pendingComponent: CalmSkeleton,
  component: Teammates,
  loaderDeps: ({ search }) => ({
    view: search.item === undefined ? search.view : undefined,
    item: search.item,
    work: search.view === "work" || search.draft !== undefined,
    owner: search.for,
  }),
  loader: async ({ context: { core, identity }, deps, abortController }) =>
    await loadFromCore(
      core,
      async (session) =>
        await read(session, {
          ...deps,
          you: identity.userId,
          admin: identity.role === "admin",
        }),
      abortController.signal
    ),
});
