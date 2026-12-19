import type { Public, Starter, TeammatesApi } from "@grasp-os/shared/teammates";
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
import { usePages } from "../teammates/pages.tsx";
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

const read = async (
  session: Session,
  { item, owner }: { item?: string; owner?: string }
) => {
  const api = session.teammates;
  const [{ canCreate }, mine, directory, people, requests] = await Promise.all([
    api.capabilities(),
    api.list({ view: "mine", limit: 100 }),
    api.list({ view: "directory", limit: 100 }),
    api.people({ limit: 100 }),
    api.requests({ limit: 20 }),
  ]);
  const data = {
    canCreate,
    mine,
    directory,
    people,
    requests,
    owner: owner === undefined ? undefined : await personNamed(api, owner),
  };
  if (item === undefined) {
    return { ...data, open: undefined };
  }
  const { teammateIdSchema } = await import("@grasp-os/shared/teammates");
  const teammate = await api.get({ teammateId: teammateIdSchema.parse(item) });
  const { teammateId, generation, rights } = teammate;
  const key = { teammateId, generation };
  const [threads, closed, books] = await Promise.all([
    rights.includes("threads") ? api.threads(key) : null,
    rights.includes("threads")
      ? api.threads({ ...key, state: "closed", limit: 5 })
      : null,
    rights.includes("playbook") ? api.playbook(key) : null,
  ]);
  return { ...data, open: { teammate, threads, closed, books } };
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

/** What the person asked of teammates, as far as it was read, and the way to the rest. */
const useRequests = (first: Data["requests"]) =>
  usePages(
    first,
    ({ id }) => id,
    async (api, cursor) => await api.requests({ cursor, limit: 20 }),
    <Trans>Show earlier requests</Trans>
  );

const OpenOne = ({
  data: { open, people, requests: first },
  draft,
  you,
  admin,
}: {
  data: Data & { open: NonNullable<Data["open"]> };
  draft: string | undefined;
  you: string;
  admin: boolean;
}) => {
  const { teammate, threads, closed, books } = open;
  const requests = useRequests(first);
  // Behind its button: the work is what the page opens on.
  // Unless it has nobody to check it: then choosing who does is all there is to do.
  const [detailed, setDetailed] = useState(admin && teammate.ownerId === null);
  const details = hasDetails(teammate) ? (
    <Details
      admin={admin}
      books={books}
      people={people}
      onOpen={setDetailed}
      open={detailed}
      teammate={teammate}
      you={you}
    />
  ) : null;
  return threads === null || closed === null ? (
    <Profile
      details={details}
      linked={draft !== undefined}
      more={requests.button}
      requests={requests.items.filter(
        ({ teammateId }) => teammateId === teammate.teammateId
      )}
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

const Pages = ({ data }: { data: Data }) => {
  const search = Route.useSearch();
  const { identity } = Route.useRouteContext();
  const { userId: you, role } = identity;
  const admin = role === "admin";
  const feed = useWaitingFeed(identity);
  const { canCreate, open, owner } = data;
  const mine = usePages(
    data.mine,
    ({ teammateId }) => teammateId,
    async (api, cursor) => await api.list({ view: "mine", cursor, limit: 100 })
  );
  const requests = useRequests(data.requests);
  const directory = usePages(
    data.directory,
    ({ teammateId }) => teammateId,
    async (api, cursor) =>
      await api.list({ view: "directory", cursor, limit: 100 })
  );
  const people = usePeople(data.people);
  const drafts = (feed?.items ?? []).flatMap((item) =>
    item.kind === "teammateDraft" ? [item.draft] : []
  );
  const moodOf = moodFrom(drafts);
  if (search.invalid === true) {
    return <Nowhere />;
  }
  if (open !== undefined) {
    return (
      <OpenOne
        admin={admin}
        data={{ ...data, open }}
        draft={search.draft}
        key={open.teammate.teammateId}
        you={you}
      />
    );
  }
  if (search.view === "new") {
    const whose = search.for !== undefined && search.for !== you;
    return canCreate && !(whose && (!admin || owner === undefined)) ? (
      <Creator
        admin={admin}
        from={search.from}
        owner={whose ? owner : undefined}
        people={data.people}
        you={you}
      />
    ) : (
      <Nowhere />
    );
  }
  if (search.view === "company") {
    return (
      <Company
        admin={admin}
        canCreate={canCreate}
        moodOf={moodOf}
        more={
          <>
            {people.button}
            {people.whole ? directory.button : null}
          </>
        }
        people={people.items}
        teammates={directory.items}
        whole={people.whole && directory.whole}
        you={you}
      />
    );
  }
  if (search.view === "directory") {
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
  }
  const own = new Set(mine.items.map(({ teammateId }) => teammateId));
  return (
    <Overview
      canCreate={canCreate}
      mine={mine.items}
      moreMine={mine.button}
      moreRequests={requests.button}
      moodOf={moodOf}
      others={directory.items.filter(({ teammateId }) => !own.has(teammateId))}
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

const Teammates = () => {
  const { t } = useLingui();
  const page = Route.useLoaderData();
  const work =
    page.state === "ready"
      ? [...page.data.requests.items, ...(page.data.open?.threads?.items ?? [])]
      : [];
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
  loaderDeps: ({ search }) => ({ item: search.item, owner: search.for }),
  loader: async ({ context: { core }, deps, abortController }) => {
    const page = await loadFromCore(
      core,
      async (session) => await read(session, deps),
      abortController.signal
    );
    // The sidebar draws each in its row; the drawings come with the page.
    return {
      ...page,
      icons: { of: teammateIcon, stephen: miniOrbIcon(stephensPalette) },
    };
  },
});
