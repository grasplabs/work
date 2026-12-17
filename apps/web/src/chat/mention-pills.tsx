import { faceFrom, firstAgentId, paletteOfFace } from "@grasp-os/shared/agents";
import type { ChatMentionKind, ShownMention } from "@grasp-os/shared/chat";
import { catalogLogoUrl } from "@grasp-os/shared/connect";
import {
  AppWindowIcon,
  CircleUserIcon,
  filledMark,
  Icon,
  LinkIcon,
  WorkflowIcon,
  ZapIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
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

import { miniOrbIcon, orbIcon } from "../agents/orb/orb-icon.ts";
import { paletteFrom, stephensPalette } from "../agents/orb/palette.ts";
import { brands, isBrand } from "../connections/brands.ts";
import { parseIntegrationKey } from "../connections/integrations.ts";
import { logoGround } from "../connections/logo-ground.ts";
import { ProviderMark } from "../connections/provider-mark.tsx";
import { logoOf } from "../connections/saved-logos.ts";
import { linkedText } from "./link-mark.tsx";

export const marks: Record<ChatMentionKind, IconData> = {
  skill: ZapIcon,
  connector: LinkIcon,
  app: AppWindowIcon,
  workflow: WorkflowIcon,
  agent: orbIcon,
  person: CircleUserIcon,
};

const styles = stylex.create({
  inline: {
    display: "inline-flex",
    alignItems: "center",
    maxWidth: "100%",
    boxSizing: "border-box",
  },
  skill: {
    verticalAlign: "baseline",
    gap: `calc(${space["1"]} - ${size.hairline})`,
    color: colors.pine,
    fontWeight: font.weightSemibold,
  },
  slash: {
    flexShrink: 0,
    color: `color-mix(in oklch, ${colors.pine} 52%, transparent)`,
    fontWeight: font.weightMedium,
  },
  skillLogo: { flexShrink: 0, [iconVars.size]: font.textXs, opacity: 0.82 },
  chip: {
    verticalAlign: "middle",
    height: `calc(${size.chip} - ${size.hairline})`,
    gap: space["1"],
    paddingInlineStart: space["2"],
    paddingInlineEnd: space["2"],
    boxShadow: `inset 0 0 0 ${size.hairline} ${colors.border}`,
    backgroundColor: colors.card,
    color: colors.foreground,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
  },
  squircle: { borderRadius: radius.sm, cornerShape: radius.shape },
  person: { borderRadius: radius.full, paddingInlineStart: space["1"] },
  app: {
    backgroundColor: colors.infoSubtle,
    boxShadow: `inset 0 0 0 ${size.hairline} color-mix(in oklch, ${colors.info} 24%, transparent)`,
  },
  workflow: {
    backgroundColor: colors.warningSubtle,
    boxShadow: `inset 0 0 0 ${size.hairline} color-mix(in oklch, ${colors.warning} 28%, transparent)`,
  },
  agent: {
    backgroundColor: colors.successSubtle,
    boxShadow: `inset 0 0 0 ${size.hairline} color-mix(in oklch, ${colors.mint} 36%, transparent)`,
  },
  appIcon: { color: colors.info },
  workflowIcon: { color: colors.warning },
  avatar: {
    borderRadius: radius.circle,
    backgroundColor: colors.lavender,
    color: `light-dark(${colors.primaryForegroundOnColor}, ${colors.brandInk})`,
    fontSize: `calc(${font.textXs} - ${space["1"]} / 2)`,
    fontWeight: font.weightSemibold,
    lineHeight: 1,
    "::before": { content: "attr(data-initial)" },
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
  menuOrb: { [iconVars.size]: size.iconSm },
  logo: { width: size.iconSm, height: size.iconSm, objectFit: "contain" },
  words: { display: "grid", minWidth: 0 },
  line: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  quiet: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
});

/** The same initial in Damsko's token icon slot and the thread. */
const segmenter = new Intl.Segmenter();
const firstLetter = (name: string) =>
  segmenter.segment(name.trim()).containing(0)?.segment.toLocaleUpperCase() ??
  "";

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
        children: firstLetter(name),
      },
    ],
  ]);

/** Only ever load a logo from the deployment itself, including for a restored draft. */
const providerOf = ({ kind, id, provider, hasLogo }: ShownMention) => {
  const entry = kind === "connector" ? parseIntegrationKey(id) : undefined;
  return {
    id: entry?.id ?? provider,
    logo:
      entry === undefined
        ? null
        : logoOf(
            entry.id,
            hasLogo === true ? catalogLogoUrl(entry.source, entry.id) : null
          ),
  };
};

const agentIcon = ({ face, id }: ShownMention) => {
  const known = faceFrom(face);
  if (known !== undefined) {
    return miniOrbIcon(paletteOfFace(known));
  }
  return miniOrbIcon(id === firstAgentId ? stephensPalette : paletteFrom(id));
};

const iconOf = (mention: ShownMention, id: string | undefined) => {
  if (mention.kind === "agent") {
    return agentIcon(mention);
  }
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

const MenuMark = ({ mention }: { mention: ShownMention }) => {
  const { id, logo } = providerOf(mention);
  if (
    id !== undefined &&
    (mention.kind === "connector" || (mention.kind === "skill" && isBrand(id)))
  ) {
    return <ProviderMark id={id} logo={logo} name={mention.label} size="xs" />;
  }
  return (
    <span
      aria-hidden="true"
      {...stylex.props(
        styles.mark,
        styles.menuMark,
        mention.kind === "agent" && styles.menuOrb
      )}
    >
      <Icon icon={iconOf(mention, id)} />
    </span>
  );
};

const ConnectorMark = ({ mention }: { mention: ShownMention }) => {
  const { id, logo } = providerOf(mention);
  const [missing, setMissing] = useState<string>();
  return logo === null || logo === missing ? (
    <Icon icon={iconOf(mention, id)} />
  ) : (
    <img
      alt=""
      onError={() => {
        setMissing(logo);
      }}
      src={logo}
      {...stylex.props(styles.logo, logoGround.bare)}
    />
  );
};

const InlineMention = ({ mention }: { mention: ShownMention }) => {
  const { kind, label, provider } = mention;
  if (kind === "skill") {
    return (
      <span title={`/${label}`} {...stylex.props(styles.inline, styles.skill)}>
        <span {...stylex.props(styles.slash)}>/</span>
        {provider !== undefined && isBrand(provider) && (
          <span aria-hidden="true" {...stylex.props(styles.skillLogo)}>
            <Icon icon={brands[provider].logo} />
          </span>
        )}
        <span {...stylex.props(styles.line)}>{label}</span>
      </span>
    );
  }
  return (
    <span
      title={`@${label}`}
      {...stylex.props(
        styles.inline,
        styles.chip,
        kind === "person" ? styles.person : styles.squircle,
        kind === "app" && styles.app,
        kind === "workflow" && styles.workflow,
        kind === "agent" && styles.agent
      )}
    >
      <span {...stylex.props(visuallyHidden)}>@</span>
      <span
        aria-hidden="true"
        data-initial={kind === "person" ? firstLetter(label) : undefined}
        {...stylex.props(
          styles.mark,
          kind === "person" && styles.avatar,
          kind === "app" && styles.appIcon,
          kind === "workflow" && styles.workflowIcon
        )}
      >
        {kind === "agent" && <Icon icon={agentIcon(mention)} />}
        {kind === "connector" && <ConnectorMark mention={mention} />}
        {(kind === "app" || kind === "workflow") && <Icon icon={marks[kind]} />}
      </span>
      <span {...stylex.props(styles.line)}>{label}</span>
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
    <MenuMark mention={mention} />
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
    <InlineMention key={`${part.kind}:${part.id}:${index}`} mention={part} />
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
