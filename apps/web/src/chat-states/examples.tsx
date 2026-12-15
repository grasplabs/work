import { MessageAfter } from "@grasp-os/ui/components/message";
import { Icon, LinkIcon } from "@grasp-os/ui/lib/icons";
import { tileEdge } from "@grasp-os/ui/lib/styles";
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

import { SourceMarks } from "../chat/sources.tsx";
import type { SourceName } from "../chat/sources.tsx";
import { brands, isBrand } from "../connections/brands.ts";

import looks from "./examples.css?inline";

// Looks to choose from, beside the one the chat has now. Local only: the
// one chosen is built into the chat, the others go.

// As a sheet of the page's own: the build keeps the app to one stylesheet.
const sheet = new CSSStyleSheet();
sheet.replaceSync(looks);
document.adoptedStyleSheets.push(sheet);

const styles = stylex.create({
  chips: { display: "flex", flexWrap: "wrap", gap: space["2"] },
  chip: {
    [iconVars.size]: space["3"],
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    height: size.controlXs,
    paddingInline: space["2"],
    borderRadius: radius.full,
    backgroundColor: colors.muted,
    color: colors.bodyForeground,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
  line: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    color: colors.mutedForeground,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
});

interface Sources {
  sources: readonly string[];
  names: ReadonlyMap<string, SourceName>;
}

/** Sources, B: each by its name, in tiny round chips under the words. */
export const SourceChips = ({ sources, names }: Sources) => (
  <MessageAfter>
    <div {...stylex.props(styles.chips)}>
      {sources.map((id) => {
        const source = names.get(id);
        return (
          <span key={id} {...stylex.props(styles.chip, tileEdge)}>
            <Icon
              icon={
                source !== undefined && isBrand(source.provider)
                  ? brands[source.provider].logo
                  : LinkIcon
              }
            />
            {source?.name}
          </span>
        );
      })}
    </div>
  </MessageAfter>
);

/** Sources, C: one quiet line under the words. */
export const SourceLine = ({ sources, names }: Sources) => (
  <MessageAfter>
    <div {...stylex.props(styles.line)}>
      <SourceMarks names={names} sources={sources} />
      {`From ${sources.map((id) => names.get(id)?.name ?? "").join(" and ")}`}
    </div>
  </MessageAfter>
);

/** A table in another look: `examples.css`. */
export const TableLook = ({
  look,
  children,
}: {
  look: "lines" | "inset";
  children: ReactNode;
}) => <div data-look={look}>{children}</div>;
