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
import type { ReactNode } from "react";

import { brands, isBrand } from "../connections/brands.ts";
import { parseIntegrationKey } from "../connections/integrations.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";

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

export const tokenMark = (mention: ShownMention) => {
  const { id, logo } = providerOf(mention);
  if (logo !== null) {
    return { logo };
  }
  if (id !== undefined && isBrand(id)) {
    return { icon: brands[id].logo };
  }
  return {
    icon:
      mention.kind === "person" || mention.kind === "connector"
        ? initial(mention.label)
        : marks[mention.kind],
  };
};

const Mark = ({
  mention,
  menu = false,
}: {
  mention: ShownMention;
  menu?: boolean;
}) => {
  const { id, logo } = providerOf(mention);
  if (menu && id !== undefined) {
    return <ProviderMark id={id} logo={logo} name={mention.label} size="xs" />;
  }
  const mark = tokenMark(mention);
  return (
    <span
      aria-hidden="true"
      {...stylex.props(styles.mark, menu && styles.menuMark)}
    >
      {mark.logo === undefined ? (
        <Icon icon={mark.icon} />
      ) : (
        <img alt="" src={mark.logo} {...stylex.props(styles.logo)} />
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

/** Split only at the resolved names, in pick order. Keep all other text intact. */
export const partsOf = (text: string, mentions: readonly ShownMention[]) => {
  const parts: (string | ShownMention)[] = [];
  let from = 0;
  for (const mention of mentions) {
    const written = `${triggerOf(mention.kind)}${mention.label}`;
    const at = text.indexOf(written, from);
    if (at !== -1) {
      if (at > from) {
        parts.push(text.slice(from, at));
      }
      parts.push(mention);
      from = at + written.length;
    }
  }
  if (from < text.length) {
    parts.push(text.slice(from));
  }
  return parts;
};

export const MentionText = ({
  text,
  mentions,
}: {
  text: string;
  mentions: readonly ShownMention[] | undefined;
}): ReactNode => {
  if (mentions === undefined || mentions.length === 0) {
    return text;
  }
  return partsOf(text, mentions).map((part, index) =>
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
    )
  );
};
