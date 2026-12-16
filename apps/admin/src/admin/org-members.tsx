/**
 * Everyone in the company's platform, a tab of its Details, as the product
 * lists people: how many seats are taken and where its members stand in a
 * few figures, then each member a row (a card on a phone) with their
 * email, where they stand and their role; a row writes to them. Staff find
 * someone by name, email, title or role, and narrow the list to where
 * they stand.
 *
 * Core sends its members once they made their account, so nobody here
 * is still invited, and it doesn't say which of them is Grasp's own
 * staff. Nor are the prototype's invitation, role change and taking
 * access away here: the admin can't do those in a company's Grasp.
 */
import type { MemberView } from "@grasp-os/shared/admin/admin-account";
import type { MemberRole } from "@grasp-os/shared/admin/onboarding-admin";
import { Button } from "@grasp-os/ui/components/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import {
  Section as Part,
  SectionHeader,
} from "@grasp-os/ui/components/section-header";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, SearchIcon, UsersIcon } from "@grasp-os/ui/lib/icons";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { Choice } from "./choice.tsx";
import { DataRows } from "./data-rows.tsx";
import type { DataColumn, RowLook } from "./data-rows.tsx";
import { useOrganization } from "./organization.tsx";
import { formatDate, plural } from "./words.ts";

const styles = stylex.create({
  parts: { display: "flex", flexDirection: "column", gap: space["10"] },
  part: { display: "flex", flexDirection: "column", gap: space["4"] },
  // The search and the choice of where they stand: one row once there is
  // room, each the page's width on a phone.
  find: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["3"],
  },
  search: { width: { default: "100%", [media.sm]: "16rem" } },
  stands: { width: { default: "100%", [media.sm]: "14rem" } },
});

/** A role in the platform, as the company's own Members page says it. */
const roleWords: Record<MemberRole, string> = {
  owner: "Owner",
  admin: "Admin",
  builder: "Builder",
  user: "User",
  viewer: "Viewer",
};

/** Where someone stands, in one line with its days. */
const standsLine = (member: MemberView): string => {
  const invited = formatDate(member.invited);
  const joined = member.joined === undefined ? "" : formatDate(member.joined);
  if (member.state === "removed") {
    return "Access taken away";
  }
  if (member.state === "invited") {
    return member.resent === null
      ? `Invited on ${invited}`
      : `Invited on ${invited}, and again on ${formatDate(member.resent)}`;
  }
  if (member.state === "ready") {
    return `Ready since ${joined}`;
  }
  return member.seen === null
    ? `In since ${joined}`
    : `In since ${joined}, last in on ${formatDate(member.seen)}`;
};

/** A member by name, or by their email while they have none. */
const nameOf = (member: MemberView): string =>
  member.name === "" ? member.email : member.name;

/** Their email under a name, with their title; nothing for someone known by their email alone. */
const aboutOf = (member: MemberView): string | null => {
  const about = [member.name === "" ? "" : member.email, member.title]
    .filter((part) => part !== "")
    .join(" · ");
  return about === "" ? null : about;
};

const columns: readonly DataColumn<MemberView>[] = [
  {
    id: "about",
    head: "Email",
    cell: (member) => aboutOf(member) ?? "",
    fact: aboutOf,
  },
  { id: "stands", head: "Where they stand", cell: standsLine, wrap: true },
  { id: "role", head: "Role", cell: (member) => roleWords[member.role] },
];

/** A row writes to the member, as their email is all the admin has of them. */
const memberLink = (member: MemberView, look: RowLook) => (
  <a
    aria-label={`Write to ${nameOf(member)}`}
    href={`mailto:${member.email}`}
    {...look}
  />
);

const memberKey = (member: MemberView): string => member.id;

/** How many there are by where they stand. */
const countOf = (
  members: readonly MemberView[],
  state: MemberView["state"]
): number => members.filter((member) => member.state === state).length;

/** Where they stand, as the list can be narrowed to it. */
const standsWords: Record<MemberView["state"], string> = {
  active: "In Grasp",
  ready: "Ready for when Grasp opens",
  invited: "Invited",
  removed: "Access taken away",
};

const standsOrder: readonly MemberView["state"][] = [
  "active",
  "ready",
  "invited",
  "removed",
];

type StandsFilter = MemberView["state"] | "all";

/** Whether `member` is found by `wanted`: their name, email, title or role. */
const matches = (member: MemberView, wanted: string): boolean =>
  wanted === "" ||
  [member.name, member.email, member.title, roleWords[member.role]].some(
    (words) => words.toLowerCase().includes(wanted)
  );

/** Staff finding someone: by what they type, and where they stand. */
const FindMembers = ({
  members,
  query,
  stands,
  onQuery,
  onStands,
}: {
  members: readonly MemberView[];
  query: string;
  stands: StandsFilter;
  onQuery: (query: string) => void;
  onStands: (stands: StandsFilter) => void;
}) => (
  <div {...stylex.props(styles.find)}>
    <InputGroup style={styles.search}>
      <InputGroupInput
        aria-label="Find a member"
        onValueChange={(value: string) => {
          onQuery(value);
        }}
        placeholder="Name, email, title or role"
        type="search"
        value={query}
      />
      <InputGroupAddon>
        <Icon icon={SearchIcon} />
      </InputGroupAddon>
    </InputGroup>
    <span {...stylex.props(styles.stands)}>
      <Choice
        items={[
          { value: "all", label: `Everyone (${members.length})` },
          ...standsOrder.map((state) => {
            const count = countOf(members, state);
            return {
              value: state,
              label: `${standsWords[state]} (${count})`,
              disabled: count === 0,
            };
          }),
        ]}
        label="Where they stand"
        onValueChange={(value) => {
          onStands(standsOrder.find((state) => state === value) ?? "all");
        }}
        size="default"
        value={stands}
      />
    </span>
  </div>
);

/** An organization's Members: its seats and where its people stand, then each of them. */
export const OrgMembers = () => {
  const { view } = useOrganization();
  const { members, seats } = view;
  const [query, setQuery] = useState("");
  const [stands, setStands] = useState<StandsFilter>("all");
  if (members.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia icon={UsersIcon} variant="icon" />
          <EmptyTitle level={2}>Nobody has made an account yet.</EmptyTitle>
          <EmptyDescription>
            Each member is here, with where they stand and their role, once they
            made their account in the company’s Grasp.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  const wanted = query.trim().toLowerCase();
  const shown = members.filter(
    (member) =>
      (stands === "all" || member.state === stands) && matches(member, wanted)
  );
  const narrowed = shown.length !== members.length;
  const ready = countOf(members, "ready");
  const removed = countOf(members, "removed");
  const notIn = [
    ready === 0 ? "" : `${ready} ready for when Grasp opens`,
    removed === 0 ? "" : `${removed} with access taken away`,
  ].filter((part) => part !== "");
  return (
    <div {...stylex.props(styles.parts)}>
      <StatGroup aria-label="Its members" columns={2}>
        <Stat
          // A contract not known yet gives no number of seats either.
          change={
            view.unknown.contract
              ? "No contract known yet"
              : `of ${seats.of} on its contract`
          }
          label="Seats taken"
          value={String(seats.used)}
        />
        <Stat
          change={notIn.length === 0 ? "Everyone" : notIn.join(", ")}
          label="In Grasp"
          value={String(countOf(members, "active"))}
        />
      </StatGroup>
      <Part aria-labelledby="members">
        <SectionHeader
          description="Read only here: invitations, roles and access are changed in the company’s own Grasp."
          id="members"
          size="sm"
          title={`${members.length} ${plural(members.length, "member", "members")}`}
          variant="group"
        />
        <div {...stylex.props(styles.part)}>
          <FindMembers
            members={members}
            onQuery={setQuery}
            onStands={setStands}
            query={query}
            stands={stands}
          />
          <span aria-live="polite">
            {narrowed ? (
              <Text color="muted" size="sm">
                {`Showing ${shown.length} of ${members.length}.`}
              </Text>
            ) : null}
          </span>
          {shown.length === 0 ? (
            <Empty align="start" size="sm">
              <EmptyHeader>
                <EmptyDescription>Nobody matches.</EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button
                  onClick={() => {
                    setQuery("");
                    setStands("all");
                  }}
                  size="sm"
                  variant="outline"
                >
                  Show everyone
                </Button>
              </EmptyContent>
            </Empty>
          ) : (
            <DataRows
              columns={columns}
              label="Its members"
              link={memberLink}
              name={nameOf}
              nameHead="Member"
              rowKey={memberKey}
              rows={shown}
            />
          )}
        </div>
      </Part>
    </div>
  );
};
