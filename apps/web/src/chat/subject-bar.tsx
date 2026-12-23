import type { ChatSubjectKind } from "@grasp-os/shared/subject";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { Link } from "@grasp-os/ui/components/link";
import { Shimmer } from "@grasp-os/ui/components/shimmer";
import { Icon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link as RouterLink } from "@tanstack/react-router";
import type { ComponentProps, MouseEvent, ReactNode } from "react";

import { TeammateAvatar } from "../teammates/teammate-avatar.tsx";
import { showPageChat } from "./active-chat.ts";
import type { NamedWork } from "./builds.tsx";
import type { ChatBound, ChatScope } from "./chat-scope.ts";
import { slotOf } from "./chat-subject.ts";
import type { SubjectBar } from "./composer.tsx";
import { marks } from "./mention-pills.tsx";
import { useMentionKinds } from "./mentions.tsx";

// What the chat is about and what it worked on, on the band above its box
// (the box's PromptInputBanner, tucked under its top, as #2503's
// ComposerSurface), in one line with "+N" at its end (chat-scope.ts). What
// it is about for good stands as a label nothing takes away, a way to it
// from anywhere but where it is built; what the person has open beside
// their own chat stands as "Viewing …", which they take away to keep it out
// of their questions. With neither, the App or workflow the chat changed
// last, a way to its page. Anything else it worked on waits behind "+N",
// the latest first. Each says "Building…" while the running turn writes its
// draft. A chat about nothing that worked on nothing: no bar.
//
// A link carries the chat on beside the page (`?chat=`) only where the chat
// is about what it leads to: any other stays the person's own, one press
// away in the dock's head (chat-panel.tsx).

const styles = stylex.create({
  // The labels side by side on the band's one line, each cut to fit.
  scope: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
  },
  // A face and its name in the badge's one line: the name alone is cut.
  teammate: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    maxWidth: "100%",
    height: "100%",
    verticalAlign: "top",
  },
  name: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" },
});

/** One thing on the bar: of a kind, by ID and name. */
interface Worked {
  kind: ChatSubjectKind;
  id: string;
  name: string;
}

/** What the chat worked on, what it changed last first. */
const latestFirst = (work: readonly NamedWork[]): NamedWork[] =>
  work.toSorted((a, b) => b.work.updatedAt.localeCompare(a.work.updatedAt));

const workedOn = ({ work, name }: NamedWork): Worked => ({
  kind: work.kind,
  id: work.id,
  name,
});

/** Where `worked` is built; with `chatId`, a chat about it, which goes along. */
const WorkedLink = ({
  worked,
  chatId,
  onClick,
  ...props
}: Omit<ComponentProps<"a">, "href"> & {
  worked: Pick<Worked, "kind" | "id">;
  chatId?: string | undefined;
}) => {
  const link = {
    ...props,
    // On its page already, the dock turns to its chat instead.
    onClick: (event: MouseEvent<HTMLAnchorElement>) => {
      onClick?.(event);
      showPageChat(slotOf(worked));
    },
    search: chatId === undefined ? {} : { chat: chatId },
  };
  return worked.kind === "app" ? (
    <RouterLink
      {...link}
      params={{ app: worked.id }}
      search={{ ...link.search, env: "draft" }}
      to="/apps/$app"
    />
  ) : (
    <RouterLink
      {...link}
      params={{ workflow: worked.id }}
      to="/workflows/$workflow"
    />
  );
};

/** What the chat is about, or the teammate it is with: a label that stays, a link to it from anywhere else. */
export const BoundBadge = ({
  bound,
  chatId,
}: {
  bound: ChatBound;
  chatId: string | undefined;
}) => {
  if (bound.kind === "teammate") {
    return (
      <Badge asChild size="sm" variant="secondary">
        <RouterLink search={{ item: bound.id }} to="/teammates">
          <span {...stylex.props(styles.teammate)}>
            <TeammateAvatar look={bound.look} size="2xs" />
            <span {...stylex.props(styles.name)}>{bound.name}</span>
          </span>
        </RouterLink>
      </Badge>
    );
  }
  const icon = marks[bound.kind];
  return bound.here || bound.kind === "agent" || bound.id === undefined ? (
    <Badge icon={icon} size="sm" variant="secondary">
      {bound.name}
    </Badge>
  ) : (
    <Badge asChild size="sm" variant="secondary">
      <WorkedLink worked={{ kind: bound.kind, id: bound.id }} chatId={chatId}>
        <Icon icon={icon} /> {bound.name}
      </WorkedLink>
    </Badge>
  );
};

/** What a chat about nothing changed last, a way to its page. */
const LastWorked = ({ worked }: { worked: Worked }) => {
  const { name } = worked;
  return (
    <Trans>
      Worked on{" "}
      <Link asChild variant="plain">
        <WorkedLink worked={worked}>{name}</WorkedLink>
      </Link>
    </Trans>
  );
};

/** What the person has open, said with each question until they take it away. */
const ViewingBadge = ({
  viewing: { kind, name, onStop },
}: {
  viewing: NonNullable<ChatScope["viewing"]>;
}) => {
  const { t } = useLingui();
  return (
    <Badge
      icon={useMentionKinds()[kind].icon}
      onRemove={onStop}
      size="sm"
      variant="outline"
    >
      {t({
        message: `Viewing ${name}`,
        comment:
          "On a small label over the chat's box: the App or workflow open beside the chat, which Grasp is told with each question until the person takes the label away. {name} is its name.",
      })}
    </Badge>
  );
};

/**
 * The band's line and its "+N": what the chat is about (`bound`) and what
 * the person has open beside it (`viewing`), or else the latest of `work`,
 * and the rest behind "+N"; each building where the running turn, begun at
 * `since`, wrote its draft. None where there is none of them.
 */
export const useSubjectBar = ({
  bound,
  viewing,
  work,
  chatId,
  since,
}: ChatScope & {
  work: readonly NamedWork[];
  chatId: string | undefined;
  /** When the running turn began (ISO 8601); none while nothing runs. */
  since: string | undefined;
}): SubjectBar | undefined => {
  const { t } = useLingui();
  const kinds = useMentionKinds();
  const scoped = bound !== undefined || viewing !== undefined;
  const worked = latestFirst(work)
    .map(workedOn)
    .filter(({ kind, id }) => kind !== bound?.kind || id !== bound.id);
  const [latest] = worked;
  if (!scoped && latest === undefined) {
    return undefined;
  }
  const others = scoped ? worked : worked.slice(1);
  // What the running turn wrote: their checkpoints of this chat moved
  // since it began.
  const written = new Set(
    since === undefined
      ? []
      : work
          .filter((each) => each.work.updatedAt >= since)
          .map((each) => `${each.work.kind}:${each.work.id}`)
  );
  const building = (
    kind: string,
    id: string | undefined,
    before = " "
  ): ReactNode =>
    id !== undefined && written.has(`${kind}:${id}`) ? (
      <>
        {before}
        <Shimmer>{t`Building…`}</Shimmer>
      </>
    ) : null;
  const count = others.length;
  return {
    scoped,
    icon: scoped || latest === undefined ? false : kinds[latest.kind].icon,
    line:
      scoped || latest === undefined ? (
        <span {...stylex.props(styles.scope)}>
          {bound === undefined ? null : (
            <>
              <BoundBadge bound={bound} chatId={chatId} />
              {building(bound.kind, bound.id)}
            </>
          )}
          {viewing === undefined ? null : <ViewingBadge viewing={viewing} />}
        </span>
      ) : (
        <>
          <LastWorked worked={latest} />
          {building(latest.kind, latest.id, " · ")}
        </>
      ),
    more:
      count === 0 ? undefined : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              aria-label={t`${plural(count, {
                one: "# more thing this chat worked on",
                other: "# more things this chat worked on",
              })}`}
              size="xs"
              variant="ghost"
            >
              +{count}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuGroup>
              <DropdownMenuLabel>
                <Trans>Also worked on</Trans>
              </DropdownMenuLabel>
              {others.map((each) => (
                <DropdownMenuItem
                  asChild
                  icon={kinds[each.kind].icon}
                  key={`${each.kind}:${each.id}`}
                >
                  <WorkedLink worked={each}>
                    {each.name}
                    {building(each.kind, each.id)}
                  </WorkedLink>
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      ),
  };
};
