import { Badge } from "@grasp-os/ui/components/badge";
import { Heading } from "@grasp-os/ui/components/heading";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { BackPill, useSidebarAway } from "../frame/back-pill.tsx";
import { SiteHeader } from "../frame/site-header.tsx";
import { Why } from "../why-tooltip.tsx";
import { look } from "./look-styles.ts";

// The bar over every page of `/agents-look`, the frame's own: the way back
// where the sidebar that shows it is out of sight, whose page it is, and
// what it can do. The preview says on each of them that it is one.

const styles = stylex.create({
  name: { flexShrink: 1, minWidth: 0 },
  face: { display: "inline-flex", flexShrink: 0 },
  // Beside the name where there is room, else in a row of its own under the bar.
  beside: {
    flexShrink: 0,
    display: {
      default: "flex",
      "@container agents (width < 44rem)": "none",
    },
  },
  under: {
    display: {
      default: "none",
      "@container agents (width < 44rem)": "flex",
    },
    flexShrink: 0,
    flexWrap: "wrap",
    paddingInline: space["4"],
    paddingBlock: space["2"],
  },
});

/** Says that everything here is made up. */
const Made = () => (
  <Why why="These teammates are made up. Nothing here reaches anyone.">
    <Badge variant="secondary">Preview</Badge>
  </Why>
);

export const PageBar = ({
  face,
  title,
  about,
  preview,
  onBack,
  actions,
}: {
  face?: ReactNode;
  title: string;
  /** What else there is to say of it, after its name. */
  about?: ReactNode;
  /** Its teammates are made up. */
  preview: boolean;
  /** To the Chief of Staff; none on that page itself. */
  onBack: (() => void) | undefined;
  actions?: ReactNode;
}) => {
  const away = useSidebarAway();
  const more =
    about === undefined && !preview ? null : (
      <>
        {about}
        {preview ? <Made /> : null}
      </>
    );
  return (
    <>
      <SiteHeader
        actions={actions}
        // Its own way back stands in `lead`.
        back={{ label: "Chat", to: "/" }}
        lead={
          <>
            {away && onBack !== undefined ? (
              <BackPill
                label={<span {...stylex.props(visuallyHidden)}>Teammates</span>}
                render={(words) => (
                  <button
                    aria-label="Back to teammates"
                    onClick={onBack}
                    type="button"
                  >
                    {words}
                  </button>
                )}
              />
            ) : null}
            {face === undefined ? null : (
              <span {...stylex.props(styles.face)}>{face}</span>
            )}
            <Heading level={1} size="xs" style={styles.name}>
              <span title={title} {...stylex.props(look.line)}>
                {title}
              </span>
            </Heading>
            {more === null ? null : (
              <span {...stylex.props(look.row, styles.beside)}>{more}</span>
            )}
          </>
        }
      />
      {more === null ? null : (
        <div {...stylex.props(look.row, styles.under)}>{more}</div>
      )}
    </>
  );
};
