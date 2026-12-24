/**
 * What needs someone at Grasp in one part of an organization's
 * onboarding, the most pressing first (`byUrgency`), each a row to the
 * place where it is settled: a step of its Steps, one team under its
 * Interviews, its Workflows, or its Contract. The overview lists all of
 * them; Steps, Interviews and Workflows each lead with their own, so the
 * page says what to do before what stands.
 *
 * Each row says it in the words the overview uses (`needLine`), which
 * name no finding's text: what was said stays in the company's own Grasp.
 */
import { byUrgency } from "@grasp-os/shared/admin/admin-view";
import type {
  Need,
  OrgView,
  Stage,
} from "@grasp-os/shared/admin/onboarding-admin";
import { Badge } from "@grasp-os/ui/components/badge";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  Section as Part,
  SectionHeader,
} from "@grasp-os/ui/components/section-header";
import { CircleAlertIcon, Icon } from "@grasp-os/ui/lib/icons";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { sectionTo } from "./sections.ts";
import { needLine, plural, stageWords } from "./words.ts";

/** The kinds a part of the onboarding settles. */
export type NeedKinds = ReadonlySet<Need["kind"]>;

/** What Steps settles: the first conversation, the research, the agreements and the go. */
export const stepNeeds: NeedKinds = new Set([
  "paused",
  "go",
  "short",
  "transcript",
  "ask",
  "conflict",
  "agreement",
]);

/** What Interviews settles: leads who haven't talked, quiet teams, and interviews to read. */
export const interviewNeeds: NeedKinds = new Set([
  "paused",
  "lead",
  "quiet",
  "read",
]);

/** What Workflows settles: work held up by a difference, too big, or heard from too few. */
export const workflowNeeds: NeedKinds = new Set(["blocked", "split", "few"]);

/** Where a need is settled, and that place in a few words. */
type Place =
  | { at: "stage"; stage: Stage }
  | { at: "team"; team: string; name: string }
  | { at: "interviews" }
  | { at: "workflows" }
  | { at: "contract" };

const placeOf = (need: Need): Place | null => {
  switch (need.kind) {
    case "paused":
    case "go":
    case "short": {
      return { at: "stage", stage: "open" };
    }
    case "transcript":
    case "ask": {
      return { at: "stage", stage: "conversation" };
    }
    case "conflict": {
      return { at: "stage", stage: "research" };
    }
    case "agreement": {
      return { at: "contract" };
    }
    case "lead":
    case "quiet": {
      return { at: "team", team: need.team.id, name: need.team.name };
    }
    case "read": {
      return { at: "interviews" };
    }
    case "blocked":
    case "split":
    case "few": {
      return { at: "workflows" };
    }
    // Settled outside the onboarding's sections: the overview lists them.
    case "contract":
    case "ending":
    case "overdue":
    case "signin":
    case "jobs":
    case "budget": {
      return null;
    }
    default: {
      return need satisfies never;
    }
  }
};

const placeWords = (place: Place): string => {
  switch (place.at) {
    case "stage": {
      return `Steps › ${stageWords[place.stage]}`;
    }
    case "team": {
      return `Interviews › ${place.name}`;
    }
    case "interviews": {
      return "Interviews";
    }
    case "workflows": {
      return "Workflows";
    }
    case "contract": {
      return "Details › Contract";
    }
    default: {
      return place satisfies never;
    }
  }
};

/** The link to `place`, holding `children`: one element, for an Item to draw as itself. */
const linkTo = (place: Place, clientId: string, children: ReactNode) => {
  switch (place.at) {
    case "stage": {
      return (
        <Link
          params={{ clientId }}
          search={{ stage: place.stage }}
          to={sectionTo.steps}
        >
          {children}
        </Link>
      );
    }
    case "team": {
      return (
        <Link
          params={{ clientId }}
          search={{ team: place.team }}
          to={sectionTo.interviews}
        >
          {children}
        </Link>
      );
    }
    case "interviews": {
      return (
        <Link params={{ clientId }} to={sectionTo.interviews}>
          {children}
        </Link>
      );
    }
    case "workflows": {
      return (
        <Link params={{ clientId }} to={sectionTo.workflows}>
          {children}
        </Link>
      );
    }
    case "contract": {
      return (
        <Link
          params={{ clientId }}
          search={{ tab: "contract" }}
          to={sectionTo.details}
        >
          {children}
        </Link>
      );
    }
    default: {
      return place satisfies never;
    }
  }
};

/** The needs of `view` that `kinds` settles, the most pressing first, each with where. */
export const needsIn = (
  view: OrgView,
  kinds: NeedKinds
): { need: Need; place: Place }[] =>
  view.needs
    .filter((need) => kinds.has(need.kind))
    .toSorted(byUrgency)
    .flatMap((need) => {
      const place = placeOf(need);
      return place === null ? [] : [{ need, place }];
    });

/**
 * What needs Grasp in this part, as rows to where each is settled; the
 * first, the most pressing, marked so. Nothing while nothing waits.
 */
export const NeedsHere = ({
  view,
  clientId,
  kinds,
  id,
}: {
  view: OrgView;
  clientId: string;
  kinds: NeedKinds;
  /** The section's id on the page, for its title. */
  id: string;
}) => {
  const needs = needsIn(view, kinds);
  if (needs.length === 0) {
    return null;
  }
  return (
    <Part aria-labelledby={id}>
      <SectionHeader
        description={`${needs.length} ${plural(needs.length, "action", "actions")} for Grasp, most urgent first.`}
        id={id}
        size="sm"
        title="Needs attention"
        variant="group"
      />
      <ItemGroup aria-labelledby={id} separated>
        {/* The same kind can stand twice, for two teams. */}
        {needs.map(({ need, place }, at) => (
          <Item asChild key={`${need.kind}-${String(at)}`} size="sm">
            {/* Its parts as a list, not a fragment: the row reads them one by one. */}
            {linkTo(place, clientId, [
              <ItemMedia key="media" variant="icon">
                <Icon icon={CircleAlertIcon} />
              </ItemMedia>,
              <ItemContent key="content">
                <ItemTitle>{needLine(need, view)}</ItemTitle>
                <ItemDescription>
                  {placeWords(place)}
                  {at === 0 && needs.length > 1 ? (
                    <>
                      {" "}
                      <Badge variant="warning">Top priority</Badge>
                    </>
                  ) : null}
                </ItemDescription>
              </ItemContent>,
            ])}
          </Item>
        ))}
      </ItemGroup>
    </Part>
  );
};
