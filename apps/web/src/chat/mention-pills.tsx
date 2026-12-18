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
import type { ReactNode } from "react";

import { miniOrbIcon, orbIcon } from "../agents/orb/orb-icon.ts";
import { paletteFrom, stephensPalette } from "../agents/orb/palette.ts";
import { BareLogo } from "../connections/bare-logo.tsx";
import { brands, isBrand } from "../connections/brands.ts";
import { parseIntegrationKey } from "../connections/integrations.ts";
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
    fontWeight: font.weightNormal,
  },
  slash: {
    flexShrink: 0,
    color: `color-mix(in oklch, ${colors.pine} 52%, transparent)`,
    fontWeight: font.weightNormal,
  },
  skillLogo: { flexShrink: 0, [iconVars.size]: font.textXs, opacity: 0.82 },
  chip: {
    verticalAlign: "middle",
    height: `calc(${size.chip} - ${size.hairline})`,
    gap: space["1"],
    // Round at both ends in every browser, whatever their corners' shape.
    borderRadius: radius.full,
    cornerShape: "round",
    // With the room an icon keeps round its own lines, as wide as the end's.
    paddingInlineStart: `calc(${space["2"]} - ${space["1"]} / 2)`,
    paddingInlineEnd: space["2"],
    boxShadow: `inset 0 0 0 ${size.hairline} ${colors.border}`,
    backgroundColor: colors.card,
    color: colors.foreground,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
  },
  // A face is as round as the end it stands in, so it sits closer to it.
  face: { paddingInlineStart: space["1"] },
  app: {
    backgroundColor: colors.infoSubtle,
    boxShadow: `inset 0 0 0 ${size.hairline} color-mix(in oklch, ${colors.info} 24%, transparent)`,
  },
  workflow: {
    backgroundColor: colors.warningSubtle,
    boxShadow: `inset 0 0 0 ${size.hairline} color-mix(in oklch, ${colors.warning} 28%, transparent)`,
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
  words: { display: "grid", minWidth: 0, flexGrow: 1 },
  name: { fontWeight: font.weightMedium },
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
  const known = entry?.id ?? provider;
  return {
    id: known,
    logo:
      known === undefined
        ? null
        : logoOf(
            known,
            entry?.source === "connector" && hasLogo === true
              ? catalogLogoUrl(entry.id)
              : null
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
    (mention.kind === "connector" ||
      (mention.kind === "skill" && (logo !== null || isBrand(id))))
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
  const icon = <Icon icon={iconOf(mention, id)} />;
  return logo === null ? icon : <BareLogo fallback={icon} src={logo} />;
};

const InlineMention = ({ mention }: { mention: ShownMention }) => {
  const { kind, label, provider } = mention;
  if (kind === "skill") {
    const { logo } = providerOf(mention);
    return (
      <span title={`/${label}`} {...stylex.props(styles.inline, styles.skill)}>
        <span {...stylex.props(styles.slash)}>/</span>
        {logo === null && provider !== undefined && isBrand(provider) && (
          <span aria-hidden="true" {...stylex.props(styles.skillLogo)}>
            <Icon icon={brands[provider].logo} />
          </span>
        )}
        {logo === null ? null : <BareLogo fallback={null} src={logo} />}
        <span {...stylex.props(styles.line)}>{label}</span>
      </span>
    );
  }
  return (
    <span
      data-slot="mention"
      title={`@${label}`}
      {...stylex.props(
        styles.inline,
        styles.chip,
        (kind === "person" || kind === "agent") && styles.face,
        kind === "app" && styles.app,
        kind === "workflow" && styles.workflow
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
      <span {...stylex.props(styles.line, styles.name)}>{mention.label}</span>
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
