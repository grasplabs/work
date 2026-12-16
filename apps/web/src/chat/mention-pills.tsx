import type { ChatMentionKind, ShownMention } from "@grasp-os/shared/chat";
import { catalogLogoUrl } from "@grasp-os/shared/connect";
import {
  AppWindowIcon,
  CircleUserIcon,
  filledMark,
  Icon,
  LinkIcon,
  UserSparklesIcon,
  WorkflowIcon,
  ZapIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { brands, isBrand } from "../connections/brands.ts";
import { parseIntegrationKey } from "../connections/integrations.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import { linkedText } from "./link-mark.tsx";

export const marks: Record<ChatMentionKind, IconData> = {
  skill: ZapIcon,
  connector: LinkIcon,
  app: AppWindowIcon,
  workflow: WorkflowIcon,
  agent: UserSparklesIcon,
  person: CircleUserIcon,
};

const styles = stylex.create({
  pill: {
    display: "inline-flex",
    alignItems: "center",
    verticalAlign: "middle",
    maxWidth: "100%",
    height: size.chip,
    gap: space["1"],
    paddingInline: space["2"],
    borderRadius: radius.full,
    boxShadow: `inset 0 0 0 ${size.hairline} ${colors.border}`,
    backgroundColor: colors.card,
    color: colors.foreground,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
  },
  mark: {
    display: "inline-grid",
    placeItems: "center",
    flexShrink: 0,
    width: size.iconSm,
    height: size.iconSm,
    [iconVars.size]: size.iconSm,
    [iconVars.stroke]: size.iconStroke,
  },
  menuMark: {
    width: size.avatarXs,
    height: size.avatarXs,
    [iconVars.size]: size.iconDefault,
  },
  logo: { width: size.iconSm, height: size.iconSm, objectFit: "contain" },
  words: { display: "grid", minWidth: 0 },
  line: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  quiet: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
});

/** The same initial in Damsko's token icon slot and the thread. */
const segmenter = new Intl.Segmenter();
const initial = (name: string): IconData =>
  filledMark([
    [
      "circle",
      {
        cx: "12",
        cy: "12",
        r: "12",
        fill: "currentColor",
        fillOpacity: "0.12",
      },
    ],
    [
      "text",
      {
        x: "12",
        y: "17",
        textAnchor: "middle",
        fontSize: "15",
        fontWeight: "600",
        fill: "currentColor",
        children:
          segmenter
            .segment(name.trim())
            .containing(0)
            ?.segment.toLocaleUpperCase() ?? "",
      },
    ],
  ]);

/** Only ever load a catalog logo through core, including for a restored draft. */
const providerOf = ({ kind, id, provider, hasLogo }: ShownMention) => {
  const entry = kind === "connector" ? parseIntegrationKey(id) : undefined;
  return {
    id: entry?.id ?? provider,
    logo:
      entry !== undefined && hasLogo === true
        ? catalogLogoUrl(entry.source, entry.id)
        : null,
  };
};

const iconOf = (mention: ShownMention, id: string | undefined) => {
  if (id !== undefined && isBrand(id)) {
    return brands[id].logo;
  }
  return mention.kind === "person" || mention.kind === "connector"
    ? initial(mention.label)
    : marks[mention.kind];
};

export const tokenMark = (mention: ShownMention) => {
  const { id, logo } = providerOf(mention);
  return logo === null ? { icon: iconOf(mention, id) } : { logo };
};

const Mark = ({
  mention,
  menu = false,
}: {
  mention: ShownMention;
  menu?: boolean;
}) => {
  const { id, logo } = providerOf(mention);
  const [missing, setMissing] = useState<string>();
  if (
    menu &&
    id !== undefined &&
    (mention.kind !== "skill" || logo !== null || isBrand(id))
  ) {
    return <ProviderMark id={id} logo={logo} name={mention.label} size="xs" />;
  }
  return (
    <span
      aria-hidden="true"
      {...stylex.props(styles.mark, menu && styles.menuMark)}
    >
      {logo === null || logo === missing ? (
        <Icon icon={iconOf(mention, id)} />
      ) : (
        <img
          alt=""
          onError={() => {
            setMissing(logo);
          }}
          src={logo}
          {...stylex.props(styles.logo)}
        />
      )}
    </span>
  );
};

export const MentionRow = ({
  mention,
  description,
}: {
  mention: ShownMention;
  description: string | undefined;
}) => (
  <>
    <Mark mention={mention} menu />
    <span {...stylex.props(styles.words)}>
      <span {...stylex.props(styles.line)}>{mention.label}</span>
      {description === undefined ? null : (
        <span {...stylex.props(styles.line, styles.quiet)}>{description}</span>
      )}
    </span>
  </>
);

export const triggerOf = (kind: string) => (kind === "skill" ? "/" : "@");

const triggers = /(?<![\p{L}\p{M}\p{N}_])[@/]/gu;
const continuesName = /^[\p{L}\p{M}\p{N}_]/u;

/** Prefer the longest whole name. Drafts can carry distinct picks with
 * identical names in order, while history lists each ID only once. */
const namesOf = (mentions: readonly ShownMention[]) => {
  const names = Map.groupBy(
    mentions,
    (mention) => `${triggerOf(mention.kind)}${mention.label}`
  );
  return [...names].toSorted(([a], [b]) => b.length - a.length);
};

const splitMentions = (
  text: string,
  candidates: ReturnType<typeof namesOf>
) => {
  const parts: (string | ShownMention)[] = [];
  let from = 0;
  for (const { index: at } of text.matchAll(triggers)) {
    if (at < from) {
      continue;
    }
    const match = candidates.find(
      ([name]) =>
        text.startsWith(name, at) &&
        !continuesName.test(text.slice(at + name.length))
    );
    if (match === undefined) {
      continue;
    }
    const [name, picks] = match;
    const mention = picks.shift();
    if (mention === undefined) {
      continue;
    }
    picks.push(mention);
    if (at > from) {
      parts.push(text.slice(from, at));
    }
    parts.push(mention);
    from = at + name.length;
  }
  if (from < text.length) {
    parts.push(text.slice(from));
  }
  return parts;
};

export const partsOf = (text: string, mentions: readonly ShownMention[]) =>
  splitMentions(text, namesOf(mentions));

const renderPart = (part: string | ShownMention, index: number) =>
  typeof part === "string" ? (
    part
  ) : (
    <span
      key={`${part.kind}:${part.id}:${index}`}
      {...stylex.props(styles.pill)}
    >
      {part.kind === "skill" ? (
        <span {...stylex.props(styles.quiet)}>/</span>
      ) : null}
      <Mark mention={part} />
      <span {...stylex.props(styles.line)}>{part.label}</span>
    </span>
  );

export const MentionText = ({
  text,
  mentions,
}: {
  text: string;
  mentions: readonly ShownMention[] | undefined;
}): ReactNode => {
  if (mentions === undefined || mentions.length === 0) {
    return linkedText(text);
  }
  const names = namesOf(mentions);
  return linkedText(text, (words) =>
    splitMentions(words, names).map(renderPart)
  );
};
