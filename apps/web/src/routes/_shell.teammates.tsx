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
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import type { ReactNode } from "react";
import { z } from "zod";

import { miniOrbIcon } from "../agents/orb/orb-icon.ts";
import { stephensPalette } from "../agents/orb/palette.ts";
import type { Session } from "../core.ts";
import { CalmSkeleton } from "../frame/calm-page.tsx";
import { PageNotLoaded } from "../frame/page-states.tsx";
import { useWaitingFeed } from "../inbox/sidebar-inbox.tsx";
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
import { usePageInStep } from "../teammates/sync.ts";
import { teammateIcon } from "../teammates/teammate-icon.ts";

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

/** Which page of Teammates is read, and for whom. */
interface Asked {
  view: Search["view"];
  item: string | undefined;
  owner: string | undefined;
  admin: boolean;
  you: string;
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

/** What of one teammate the person may see. */
const readOne = async (
  api: TeammatesApi,
  item: string,
  { admin, you }: { admin: boolean; you: string }
) => {
  const { teammateIdSchema } = await import("@grasp-os/shared/teammates");
  const teammate = await api.get({ teammateId: teammateIdSchema.parse(item) });
  const { teammateId, generation, rights, ownerId } = teammate;
  const key = { teammateId, generation };
  const works = rights.includes("threads");
  const [threads, closed, books, people, requests] = await Promise.all([
    works ? listed(api.threads(key)) : null,
    works ? listed(api.threads({ ...key, state: "closed", limit: 5 })) : null,
    rights.includes("playbook") ? listed(api.playbook(key)) : null,
    // For choosing its owner, and for its owner its backup.
    admin || ownerId === you ? listed(api.people({ limit: 100 })) : nobody,
    // Whoever sees its work sees what they asked among it.
    works ? null : listed(api.requests({ limit: 20 })),
  ]);
  return {
    view: "one",
    teammate,
    threads,
    closed,
    books,
    people,
    requests,
  } as const;
};

/** What the page open in Teammates shows, and none of what the others do. */
const readView = async (
  api: TeammatesApi,
  { view, item, owner, admin, you }: Asked
) => {
  if (item !== undefined) {
    return await readOne(api, item, { admin, you });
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
  const [directory, requests] = await Promise.all([
    all(),
    listed(api.requests({ limit: 20 })),
  ]);
  return { view: "overview", directory, requests } as const;
};

const read = async (session: Session, asked: Asked) => {
  const api = session.teammates;
  // The sidebar shows the person's own, and whether they can make one, beside every page.
  const [{ canCreate }, mine, open] = await Promise.all([
    api.capabilities(),
    listed(api.list({ view: "mine", limit: 100 })),
    readView(api, asked),
  ]);
  return { canCreate, mine, open };
};

/** What a teammate's eyes show: what of its work waits on the person, or is being written. */
const moodFrom =
  (waiting: readonly WaitingDraft[]) =>
  ({ teammateId, state }: Public): Mood => {
    if (state === "paused") {
      return "paused";
    }
    const its = waiting.filter((each) => each.teammateId === teammateId);
    if (its.some((each) => each.state === "review")) {
      return "needs_yes";
    }
    return its.length > 0 ? "working" : "watching";
  };

/** An address that leads nowhere here, and the way back. */
const Nowhere = () => {
  const { t } = useLingui();
  return (
    <>
      <PageBar title={t`Teammates`} />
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
              <Trans>Back to Teammates</Trans>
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
  const feed = useWaitingFeed(identity);
  const drafts = (feed?.items ?? []).flatMap((item) =>
    item.kind === "teammateDraft" ? [item.draft] : []
  );
  return { feed, drafts, moodOf: moodFrom(drafts) };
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
  open: { teammate, threads, closed, books, people, requests },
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
      books={books}
      onOpen={setDetailed}
      open={detailed}
      people={people}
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
  mine: ownFirst,
  canCreate,
  you,
}: Pick<Reader, "you"> & {
  open: Open<"overview">;
  mine: Data["mine"];
  canCreate: boolean;
}) => {
  const mine = usePages(
    ownFirst,
    ({ teammateId }) => teammateId,
    async (api, cursor) => await api.list({ view: "mine", cursor, limit: 100 })
  );
  const requests = useRequests(open.requests);
  const directory = useDirectory(open.directory);
  const { feed, drafts, moodOf } = useWaiting();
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
      waiting={{
        drafts,
        failed:
          feed === undefined ||
          feed.unread.some(({ part }) => part === "teammates"),
        more: feed?.teammateDrafts?.whole === false,
      }}
      you={you}
    />
  );
};

const Pages = ({ data: { canCreate, mine, open } }: { data: Data }) => {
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
        draft={search.draft}
        key={open.teammate.teammateId}
        open={open}
        you={you}
      />
    );
  }
  if (open.view === "new") {
    const whose = search.for !== undefined && search.for !== you;
    return canCreate && !(whose && open.owner === undefined) ? (
      <Creator
        admin={admin}
        from={search.from}
        owner={whose ? open.owner : undefined}
        people={open.people}
        you={you}
      />
    ) : (
      <Nowhere />
    );
  }
  if (open.view === "company") {
    return (
      <ByPerson admin={admin} canCreate={canCreate} open={open} you={you} />
    );
  }
  return open.view === "directory" ? (
    <Everyone canCreate={canCreate} open={open} you={you} />
  ) : (
    <First canCreate={canCreate} mine={mine} open={open} you={you} />
  );
};

/** What on the page core may still be writing. */
const workOn = (open: Data["open"]): readonly { state: string }[] => {
  if (open.view === "one") {
    return open.threads?.items ?? open.requests?.items ?? [];
  }
  return open.view === "overview" ? open.requests.items : [];
};

const Teammates = () => {
  const { t } = useLingui();
  const page = Route.useLoaderData();
  const work = page.state === "ready" ? workOn(page.data.open) : [];
  usePageInStep(work.some(({ state }) => state === "writing"));
  if (page.state === "missing") {
    return (
      <div {...stylex.props(pageStyles.root)}>
        <Nowhere />
      </div>
    );
  }
  if (page.state !== "ready") {
    return <PageNotLoaded crumbs={[{ label: t`Teammates` }]} page={page} />;
  }
  return (
    <div data-app-shell-self-clip="" {...stylex.props(pageStyles.root)}>
      <Pages data={page.data} />
    </div>
  );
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
  loader: async ({ context: { core, identity }, deps, abortController }) => {
    const page = await loadFromCore(
      core,
      async (session) =>
        await read(session, {
          ...deps,
          admin: identity.role === "admin",
          you: identity.userId,
        }),
      abortController.signal
    );
    // The sidebar draws each in its row; the drawings come with the page.
    return {
      ...page,
      icons: { of: teammateIcon, stephen: miniOrbIcon(stephensPalette) },
    };
  },
});
