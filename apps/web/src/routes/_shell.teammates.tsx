import type { BlueprintId } from "@grasp-os/shared/ids";
import type {
  Card,
  Public,
  Request as OwnRequest,
  Starter,
  TeammatesApi,
} from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import type { ReactNode } from "react";
import { z } from "zod";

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
import { Company, MoreFrom } from "../teammates/company.tsx";
import { Creator } from "../teammates/creator.tsx";
import { Desk } from "../teammates/desk.tsx";
import { Details, hasDetails } from "../teammates/details.tsx";
import type { WaitingDraft } from "../teammates/draft-words.ts";
import type { Mood } from "../teammates/look.ts";
import { isGoing } from "../teammates/message.ts";
import { Overview } from "../teammates/overview.tsx";
import { page as pageStyles } from "../teammates/page-styles.ts";
import { listed, usePages } from "../teammates/pages.tsx";
import type { Listed } from "../teammates/pages.tsx";
import { Profile } from "../teammates/profile.tsx";
import { SearchField } from "../teammates/search-field.tsx";
import { usePageInStep } from "../teammates/sync.ts";
import type { Person } from "../teammates/whom.ts";
import { useNarrow } from "../use-narrow.ts";

interface Search {
  view?: "company" | "new";
  from?: Starter;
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
  view: z.enum(["company", "new"]).optional(),
  from: z.enum(["answers", "quotes", "demos"]).optional(),
  for: z.string().min(1).optional(),
  item: idOf("tm"),
  draft: idOf("tmdraft"),
});
const validateSearch = (value: Record<string, unknown>): Search => {
  const { success, data } = searchSchema.safeParse(value);
  if (
    !success ||
    (data.view !== undefined && data.item !== undefined) ||
    (data.draft !== undefined && data.item === undefined) ||
    (data.view !== "new" && (data.from !== undefined || data.for !== undefined))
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
  owner: string | undefined;
  admin: boolean;
}

/** The people, for a page that lets nobody be chosen. */
const nobody: Listed<Person> = { items: [], next: null };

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

/** So many others of its owner's stand on a colleague's Soul's page. */
const OTHERS = 6;

/** What of one teammate the person may see; what is behind it, its Details read as they open. */
const readOne = async (api: TeammatesApi, item: string) => {
  const { teammateIdSchema } = await import("@grasp-os/shared/teammates");
  const teammate = await api.get({ teammateId: teammateIdSchema.parse(item) });
  const { teammateId, generation, rights, ownerId } = teammate;
  const key = { teammateId, generation };
  const works = rights.includes("threads");
  const [threads, closed, requests, theirs] = await Promise.all([
    works ? listed(api.threads(key)) : null,
    works ? listed(api.threads({ ...key, state: "closed", limit: 5 })) : null,
    // Whoever sees its work sees what they asked among it.
    works ? null : listed(api.requests({ limit: 20 })),
    works || ownerId === null
      ? null
      : listed(api.list({ view: "directory", ownerId, limit: 100 })),
  ]);
  return {
    view: "one",
    teammate,
    threads,
    closed,
    requests,
    others: (theirs?.items ?? [])
      .filter((each) => each.shared !== null && each.teammateId !== teammateId)
      .slice(0, OTHERS),
  } as const;
};

/** What the page open in Teammates shows, and none of what the others do. */
const readView = async (
  api: TeammatesApi,
  { view, item, owner, admin }: Asked
) => {
  if (item !== undefined) {
    return await readOne(api, item);
  }
  const all = async () =>
    await listed(api.list({ view: "directory", limit: 100 }));
  const everyone = async () => await listed(api.people({ limit: 100 }));
  if (view === "company") {
    return { view, directory: await all() } as const;
  }
  if (view === "new") {
    const [people, person] = await Promise.all([
      // Only an admin makes one for someone else.
      admin ? everyone() : nobody,
      admin && owner !== undefined ? personNamed(api, owner) : undefined,
    ]);
    return { view, people, owner: person } as const;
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

/** One whose work isn't the person's to see: who it is, and what they asked of it. */
const Colleague = ({
  teammate,
  requests: first,
  blueprint,
  others,
  details,
  linked,
}: {
  teammate: Open<"one">["teammate"];
  blueprint: BlueprintId | undefined;
  others: ReactNode;
  requests: Listed<OwnRequest>;
  details: ReactNode;
  linked: boolean;
}) => {
  const requests = useRequests(first);
  return (
    <Profile
      blueprint={blueprint}
      details={details}
      linked={linked}
      more={requests.button}
      others={others}
      requests={requests.items.filter(
        ({ teammateId }) => teammateId === teammate.teammateId
      )}
      teammate={teammate}
    />
  );
};

const OpenOne = ({
  open: { teammate, threads, closed, requests, others },
  draft,
  canCreate,
  you,
  admin,
}: Reader & {
  open: Open<"one">;
  draft: string | undefined;
  canCreate: boolean;
}) => {
  const blueprint =
    canCreate && teammate.ownerId !== you ? teammate.shared?.id : undefined;
  // Behind its button: the work is what the page opens on.
  // Unless it has nobody to check it: then choosing who does is all there is to do.
  const [detailed, setDetailed] = useState(admin && teammate.ownerId === null);
  const details = hasDetails(teammate) ? (
    <Details
      admin={admin}
      onOpen={setDetailed}
      open={detailed}
      teammate={teammate}
      you={you}
    />
  ) : null;
  return threads === null || closed === null ? (
    <Colleague
      blueprint={blueprint}
      details={details}
      linked={draft !== undefined}
      others={
        others.length === 0 || teammate.ownerName === null ? null : (
          <MoreFrom
            canGet={canCreate}
            owner={teammate.ownerName}
            souls={others}
          />
        )
      }
      requests={requests ?? { items: [], next: null }}
      teammate={teammate}
    />
  ) : (
    <Desk
      blueprint={blueprint}
      closed={closed}
      details={details}
      draft={draft}
      teammate={teammate}
      threads={threads}
      you={you}
    />
  );
};

const Everyone = ({
  open,
  canCreate,
  you,
  sought,
}: Pick<Reader, "you"> & {
  open: Open<"company">;
  canCreate: boolean;
  sought: string;
}) => {
  const directory = useDirectory(open.directory);
  const { moodOf } = useWaiting();
  return (
    <Company
      moodOf={moodOf}
      more={directory.button}
      canGet={canCreate}
      sought={sought}
      teammates={directory.items}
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
  return (
    <CalmPage>
      <PageHeader
        actions={
          <>
            {length > 0 && !phone ? (
              <span {...stylex.props(pageStyles.search)}>{field}</span>
            ) : null}
            {canCreate && !company ? (
              <Button asChild>
                <Link search={{ view: "new" }} to="/teammates">
                  <Icon icon={PlusIcon} />
                  {t`New Soul`}
                </Link>
              </Button>
            ) : null}
          </>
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
          {phone && length > MANY ? field : null}
          {open.view === "company" ? (
            <Everyone
              canCreate={canCreate}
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

/** A page with a bar of its own, which stays as what is under it scrolls. */
const UnderBar = ({ children }: { children: ReactNode }) => {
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
      <UnderBar>
        <OpenOne
          admin={admin}
          canCreate={canCreate}
          draft={search.draft}
          key={open.teammate.teammateId}
          open={open}
          you={you}
        />
      </UnderBar>
    );
  }
  if (open.view === "new") {
    const whose = search.for !== undefined && search.for !== you;
    if (!canCreate || (whose && open.owner === undefined)) {
      return <Nowhere />;
    }
    return (
      <UnderBar>
        <Creator
          admin={admin}
          from={search.from}
          owner={whose ? open.owner : undefined}
          people={open.people}
          you={you}
        />
      </UnderBar>
    );
  }
  return <Views canCreate={canCreate} open={open} you={you} />;
};

/** What on the page core may still be writing or sending; `waiting`, what waits on the person, stands on the first page alone. */
const workOn = (
  open: Data["open"],
  waiting: readonly WaitingDraft[]
): readonly (Pick<Card, "delivery" | "teammateId"> & { state: string })[] => {
  if (open.view === "one") {
    const { teammateId } = open.teammate;
    const items = open.threads?.items ?? open.requests?.items ?? [];
    return items.map((each) => ({ ...each, teammateId }));
  }
  return open.view === "overview" ? [...open.requests.items, ...waiting] : [];
};

const Teammates = () => {
  const { t } = useLingui();
  const page = Route.useLoaderData();
  const { drafts } = useWaiting();
  const work = page.state === "ready" ? workOn(page.data.open, drafts) : [];
  // What a correction taught it is worked out as the reply went out.
  const learning =
    page.state === "ready" &&
    page.data.open.view === "one" &&
    page.data.open.threads !== null &&
    "learning" in page.data.open.threads
      ? [page.data.open.teammate.teammateId]
      : [];
  usePageInStep([
    ...learning,
    ...work
      .filter((each) => each.state === "writing" || isGoing(each))
      .map(({ teammateId }) => teammateId),
  ]);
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
    view: search.view,
    item: search.item,
    owner: search.for,
  }),
  loader: async ({ context: { core, identity }, deps, abortController }) =>
    await loadFromCore(
      core,
      async (session) =>
        await read(session, {
          ...deps,
          admin: identity.role === "admin",
        }),
      abortController.signal
    ),
});
