import type { Starter, Public } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Input } from "@grasp-os/ui/components/input";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";

import type { Session } from "../core.ts";
import { FirstRunFigure } from "../first-run-figure.tsx";
import { CalmPage, CalmSkeleton } from "../frame/calm-page.tsx";
import { PageNotLoaded } from "../frame/page-states.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import { Desk } from "../teammates/desk.tsx";
import { usePages } from "../teammates/pages.tsx";
import { useDeskSync } from "../teammates/review.tsx";
import { Creator, Face, Starters } from "../teammates/setup.tsx";
import type { Person } from "../teammates/setup.tsx";
import { styles as s } from "../teammates/styles.ts";

interface Search {
  view?: "directory" | "company" | "new";
  from?: Starter;
  for?: string;
  item?: string;
  invalid?: boolean;
}
const validateSearch = (value: Record<string, unknown>): Search => {
  const result = z
    .strictObject({
      view: z.enum(["directory", "company", "new"]).optional(),
      from: z.enum(["answers", "quotes", "demos"]).optional(),
      for: z.string().min(1).optional(),
      item: z
        .string()
        .regex(/^tm_[a-f0-9-]{36}$/u)
        .optional(),
    })
    .safeParse(value);
  if (!result.success) {
    return { invalid: true };
  }
  const query = result.data;
  if (
    (query.view !== undefined && query.item !== undefined) ||
    (query.view !== "new" &&
      (query.from !== undefined || query.for !== undefined))
  ) {
    return { invalid: true };
  }
  return query;
};
const read = async (session: Session, item?: string) => {
  const api = session.teammates;
  const [capabilities, mine, directory, people] = await Promise.all([
    api.capabilities(),
    api.list({ view: "mine", limit: 100 }),
    api.list({ view: "directory", limit: 100 }),
    api.people({ limit: 100 }),
  ]);
  const data = {
    canCreate: capabilities.canCreate,
    mine: mine.items,
    directory,
    people,
  };
  if (item === undefined) {
    return { ...data, desk: null };
  }
  const { teammateIdSchema } = await import("@grasp-os/shared/teammates");
  const profile = await api.get({ teammateId: teammateIdSchema.parse(item) });
  const key = {
    teammateId: profile.teammateId,
    generation: profile.generation,
  };
  const [threads, books] = await Promise.all([
    profile.rights.includes("threads") ? api.threads(key) : null,
    profile.rights.includes("playbook") ? api.playbook(key) : null,
  ]);
  return {
    ...data,
    desk: { profile, threads, books },
  };
};
const Tile = ({ person, people }: { person: Public; people: Person[] }) => {
  const { t } = useLingui();
  return (
    <section {...stylex.props(s.panel, s.stack)}>
      <div {...stylex.props(s.row)}>
        <Face {...person} />
        <strong>{person.name}</strong>
      </div>
      <p>{person.role}</p>
      <p {...stylex.props(s.hint)}>
        <Trans>Owner</Trans>{" "}
        {people.find((item) => item.userId === person.ownerId)?.name ??
          t`Needs a new owner`}
      </p>
      <Button asChild variant="outline">
        <Link search={{ item: person.teammateId }} to="/teammates">
          {person.state === "active" ? t`Assign work` : t`Paused`}
        </Link>
      </Button>
    </section>
  );
};
const Browse = ({
  company,
  people,
  profiles,
  admin,
  create,
}: {
  company: boolean;
  people: Person[];
  profiles: Public[];
  admin: boolean;
  create: boolean;
}) => {
  const { t } = useLingui();
  const [query, setQuery] = useState("");
  const matches = (name: string) =>
    name.toLowerCase().includes(query.trim().toLowerCase());
  const tiles = (list: Public[]) => (
    <div {...stylex.props(s.cards)}>
      {list.map((person) => (
        <Tile key={person.teammateId} people={people} person={person} />
      ))}
    </div>
  );
  const unowned = profiles.filter(
    (item) => item.ownerId === null && matches(item.name)
  );
  return (
    <>
      {!company && create ? <Starters /> : null}
      <Input
        aria-label={t`Find a person or teammate`}
        onChange={(event) => {
          setQuery(event.target.value);
        }}
        placeholder={t`Find a person or teammate`}
        type="search"
        value={query}
      />
      {company
        ? people.map((person) => {
            const list = profiles.filter(
              (item) =>
                item.ownerId === person.userId &&
                (matches(person.name) || matches(item.name))
            );
            if (!list.length && !matches(person.name)) {
              return null;
            }
            return (
              <section key={person.userId} {...stylex.props(s.stack)}>
                <div {...stylex.props(s.row)}>
                  <strong>{person.name}</strong>
                  {admin ? (
                    <Button asChild variant="ghost">
                      <Link
                        search={{ view: "new", for: person.userId }}
                        to="/teammates"
                      >
                        <Trans>New teammate</Trans>
                      </Link>
                    </Button>
                  ) : null}
                </div>
                {tiles(list)}
              </section>
            );
          })
        : tiles(
            profiles.filter((item) => matches(item.name) || matches(item.role))
          )}
      {company && admin && unowned.length > 0 ? (
        <>
          <strong>
            <Trans>Needs a new owner</Trans>
          </strong>
          {tiles(unowned)}
        </>
      ) : null}
    </>
  );
};
const Teammates = () => {
  const { t } = useLingui();
  const page = Route.useLoaderData();
  const search = Route.useSearch();
  const { identity } = Route.useRouteContext();
  useDeskSync();
  const peoplePages = usePages(
    page.state === "ready" ? page.data.people : null,
    async (api, cursor) => await api.people({ cursor, limit: 100 })
  );
  const directoryPages = usePages(
    page.state === "ready" ? page.data.directory : null,
    async (api, cursor) =>
      await api.list({ view: "directory", cursor, limit: 100 })
  );
  if (page.state !== "ready") {
    return <PageNotLoaded crumbs={[{ label: t`Teammates` }]} page={page} />;
  }
  const { desk, canCreate } = page.data;
  const people = peoplePages.items;
  const admin = identity.role === "admin";
  const title = {
    new: t`New teammate`,
    company: t`Company`,
    directory: t`Directory`,
  };
  const back = (
    <Button asChild variant="outline">
      <Link to="/teammates">
        <Trans>Back to Teammates</Trans>
      </Link>
    </Button>
  );
  const content = () => {
    if (search.invalid === true) {
      return back;
    }
    if (desk) {
      return (
        <Desk
          {...desk}
          key={desk.profile.teammateId}
          people={people}
          viewer={identity}
        />
      );
    }
    if (search.view === "new") {
      if (!canCreate || (!admin && search.for !== undefined)) {
        return back;
      }
      return (
        <Creator
          from={search.from ?? "answers"}
          key={JSON.stringify(search)}
          owner={search.for ?? identity.userId}
          people={people}
          viewer={identity}
        />
      );
    }
    if (search.view) {
      return (
        <Browse
          admin={admin}
          company={search.view === "company"}
          create={canCreate}
          people={people}
          profiles={directoryPages.items}
        />
      );
    }
    return (
      <div {...stylex.props(s.hero)}>
        <FirstRunFigure />
        <strong {...stylex.props(s.title)}>
          <Trans>Stephen</Trans>
        </strong>
        <p>
          <Trans>Chief of Staff</Trans>
        </p>
        <Button asChild>
          <Link to="/">
            <Trans>Open the chat</Trans>
          </Link>
        </Button>
        {admin ? (
          <Button asChild variant="ghost">
            <Link to="/settings/stephen">
              <Trans>Stephen settings</Trans>
            </Link>
          </Button>
        ) : null}
      </div>
    );
  };
  return (
    <CalmPage>
      <div {...stylex.props(s.page)}>
        <PageHeader
          title={
            desk?.profile.name ??
            (search.view ? title[search.view] : t`Teammates`)
          }
        />
        <p {...stylex.props(s.hint)}>
          <Trans>You can review and copy drafts.</Trans>
        </p>
        {content()}
        {search.view !== undefined || desk ? peoplePages.button : null}
        {search.view === "directory" || search.view === "company"
          ? directoryPages.button
          : null}
      </div>
    </CalmPage>
  );
};
export const Route = createFileRoute("/_shell/teammates")({
  validateSearch,
  codeSplitGroupings: [["loader", "component"]],
  preload: false,
  pendingComponent: CalmSkeleton,
  component: Teammates,
  loaderDeps: ({ search }) => ({ item: search.item }),
  loader: async ({ context: { core }, deps, abortController }) =>
    await loadFromCore(
      core,
      async (session) => await read(session, deps.item),
      abortController.signal
    ),
});
