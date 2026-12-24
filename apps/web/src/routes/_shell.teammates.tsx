import type {
  Public,
  Request as OwnRequest,
  Starter,
  TeammatesApi,
} from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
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
import { PageNotLoaded } from "../frame/page-states.tsx";
import { PillTabs } from "../frame/pill-tabs.tsx";
import { waitingFor } from "../inbox/sidebar-inbox.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import { Company } from "../teammates/company.tsx";
import type { Person } from "../teammates/company.tsx";
import { Creator } from "../teammates/creator.tsx";
import { Desk } from "../teammates/desk.tsx";
import { Details, hasDetails } from "../teammates/details.tsx";
import { Directory } from "../teammates/directory.tsx";
import type { WaitingDraft } from "../teammates/draft-words.ts";
import type { Mood } from "../teammates/look.ts";
import { Overview } from "../teammates/overview.tsx";
import { PageBar } from "../teammates/page-bar.tsx";
import { page as pageStyles } from "../teammates/page-styles.ts";
import { listed, usePages } from "../teammates/pages.tsx";
import type { Listed } from "../teammates/pages.tsx";
import { usePeople } from "../teammates/person-select.tsx";
import { Profile } from "../teammates/profile.tsx";
import { SearchField } from "../teammates/search-field.tsx";
import { usePageInStep } from "../teammates/sync.ts";
import { useNarrow } from "../use-narrow.ts";

interface Search {
  view?: "directory" | "company" | "new";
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
  view: z.enum(["directory", "company", "new"]).optional(),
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

/** What of one teammate the person may see; what is behind it, its Details read as they open. */
const readOne = async (api: TeammatesApi, item: string) => {
  const { teammateIdSchema } = await import("@grasp-os/shared/teammates");
  const teammate = await api.get({ teammateId: teammateIdSchema.parse(item) });
  const { teammateId, generation, rights } = teammate;
  const key = { teammateId, generation };
  const works = rights.includes("threads");
  const [threads, closed, requests] = await Promise.all([
    works ? listed(api.threads(key)) : null,
    works ? listed(api.threads({ ...key, state: "closed", limit: 5 })) : null,
    // Whoever sees its work sees what they asked among it.
    works ? null : listed(api.requests({ limit: 20 })),
  ]);
  return {
    view: "one",
    teammate,
    threads,
    closed,
    requests,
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
  if (view === "directory") {
    return { view, directory: await all() } as const;
  }
  if (view === "company") {
    const [directory, people] = await Promise.all([all(), everyone()]);
    return { view, directory, people } as const;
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

/** An address that leads nowhere here, and the way back. */
const Nowhere = () => {
  const { t } = useLingui();
  return (
    <>
      <PageBar title={t`Souls`} />
      <Empty>
        <EmptyHeader>
          <EmptyTitle level={2}>
            <Trans>There is nothing here</Trans>
          </EmptyTitle>
          <EmptyDescription>
            <Trans>This link is wrong, or it isn’t yours to open.</Trans>
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button asChild size="sm" variant="outline">
            <Link to="/teammates">
              <Trans>Back to Souls</Trans>
            </Link>
          </Button>
        </EmptyContent>
      </Empty>
    </>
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
  details,
  linked,
}: {
  teammate: Open<"one">["teammate"];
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

const OpenOne = ({
  open: { teammate, threads, closed, requests },
  draft,
  you,
  admin,
}: Reader & { open: Open<"one">; draft: string | undefined }) => {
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
      details={details}
      linked={draft !== undefined}
      requests={requests ?? { items: [], next: null }}
      teammate={teammate}
    />
  ) : (
    <Desk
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
}: Pick<Reader, "you"> & { open: Open<"directory">; canCreate: boolean }) => {
  const directory = useDirectory(open.directory);
  const { moodOf } = useWaiting();
  return (
    <Directory
      canCreate={canCreate}
      moodOf={moodOf}
      more={directory.button}
      teammates={directory.items}
      whole={directory.whole}
      you={you}
    />
  );
};

const ByPerson = ({
  open,
  canCreate,
  you,
  admin,
}: Reader & { open: Open<"company">; canCreate: boolean }) => {
  const directory = useDirectory(open.directory);
  const people = usePeople(open.people);
  const { moodOf } = useWaiting();
  return (
    <Company
      admin={admin}
      canCreate={canCreate}
      moodOf={moodOf}
      more={
        <>
          {people.button}
          {people.whole || directory.unread ? directory.button : null}
        </>
      }
      people={people.items}
      teammates={directory.items}
      whole={people.whole && directory.whole}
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
  admin,
}: Reader & {
  open: Open<"company" | "directory" | "overview">;
  canCreate: boolean;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const [sought, setSought] = useState("");
  const phone = useNarrow();
  const search = (
    <SearchField
      label={t`Search your Souls`}
      onSeek={setSought}
      placeholder={t`Search`}
      sought={sought}
    />
  );
  const own = open.view === "overview" ? open.mine.items.length : 0;
  return (
    <CalmPage>
      <PageHeader
        actions={
          open.view === "overview" ? (
            <>
              {own > 0 && !phone ? (
                <span {...stylex.props(pageStyles.search)}>{search}</span>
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
          ) : undefined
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
          { value: "directory", label: t`Directory` },
        ]}
        value={open.view}
      >
        <div {...stylex.props(pageStyles.view)}>
          {open.view === "overview" ? (
            <>
              {/* On a phone there is no room beside the title, and few are found at a glance. */}
              {phone && own > MANY ? search : null}
              <First
                canCreate={canCreate}
                open={open}
                sought={sought}
                you={you}
              />
            </>
          ) : null}
          {open.view === "company" ? (
            <ByPerson
              admin={admin}
              canCreate={canCreate}
              open={open}
              you={you}
            />
          ) : null}
          {open.view === "directory" ? (
            <Everyone canCreate={canCreate} open={open} you={you} />
          ) : null}
        </div>
      </PillTabs>
    </CalmPage>
  );
};

/** A page with a bar of its own, which stays as what is under it scrolls. */
const UnderBar = ({ children }: { children: ReactNode }) => (
  <div data-app-shell-self-clip="" {...stylex.props(pageStyles.root)}>
    {children}
  </div>
);

const Pages = ({ data: { canCreate, open } }: { data: Data }) => {
  const search = Route.useSearch();
  const { userId: you, role } = Route.useRouteContext().identity;
  const admin = role === "admin";
  if (search.invalid === true) {
    return (
      <UnderBar>
        <Nowhere />
      </UnderBar>
    );
  }
  if (open.view === "one") {
    return (
      <UnderBar>
        <OpenOne
          admin={admin}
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
    return (
      <UnderBar>
        {canCreate && !(whose && open.owner === undefined) ? (
          <Creator
            admin={admin}
            from={search.from}
            owner={whose ? open.owner : undefined}
            people={open.people}
            you={you}
          />
        ) : (
          <Nowhere />
        )}
      </UnderBar>
    );
  }
  return <Views admin={admin} canCreate={canCreate} open={open} you={you} />;
};

/** What on the page core may still be writing; `waiting`, what waits on the person, stands on the first page alone. */
const workOn = (
  open: Data["open"],
  waiting: readonly WaitingDraft[]
): readonly { state: string }[] => {
  if (open.view === "one") {
    return open.threads?.items ?? open.requests?.items ?? [];
  }
  return open.view === "overview" ? [...open.requests.items, ...waiting] : [];
};

const Teammates = () => {
  const { t } = useLingui();
  const page = Route.useLoaderData();
  const { drafts } = useWaiting();
  const work = page.state === "ready" ? workOn(page.data.open, drafts) : [];
  usePageInStep(work.some(({ state }) => state === "writing"));
  if (page.state === "missing") {
    return (
      <UnderBar>
        <Nowhere />
      </UnderBar>
    );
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
