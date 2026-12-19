import { Button } from "@grasp-os/ui/components/button";
import { Card, CardDescription, CardTitle } from "@grasp-os/ui/components/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  colors,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { EmptyOrb } from "../agents/orb/empty-orb.tsx";

// An App that doesn't work, in its place: one calm card in the middle of
// the canvas, Grasp's broken Orb over it. Grasp draws it outside the App's
// frame, so no App can stand in for it or for what it offers: the frame is
// gone (frame-failure.tsx) or covered, unseen and inert (call-failed.tsx).

const styles = stylex.create({
  // The canvas's soft ground. It grows with the card and never shrinks
  // under it, so the canvas scrolls where the card is taller.
  ground: {
    display: "flex",
    flexGrow: 1,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    boxSizing: "border-box",
    padding: { default: space[6], [media.maxSm]: space[4] },
    backgroundColor: `light-dark(${colors.muted}, ${colors.background})`,
  },
  card: { width: "100%", maxWidth: "26rem" },
  said: {
    display: "grid",
    justifyItems: "center",
    rowGap: space[4],
    padding: space[5],
    fontFamily: font.sans,
    textAlign: "center",
  },
  words: { display: "grid", rowGap: space[1] },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: space[2],
  },
  // The card's foot, under a hairline of its own.
  foot: {
    borderTopWidth: size.hairline,
    borderTopStyle: "solid",
    borderTopColor: colors.border,
    paddingInline: space[5],
    paddingBlock: space[2],
  },
});

/**
 * The card for an App that doesn't work: what happened (`title`), why
 * (`sentence`, when there is more to say than that), what helps
 * (`actions`, the one that helps most first), a quiet way past it
 * (`onShowAnyway`) where the App still runs under it, and, for who builds
 * it, the technical details folded at its foot (`children`).
 */
export const PreviewFailed = ({
  title,
  sentence,
  actions,
  onShowAnyway,
  children,
}: {
  title: string;
  sentence: string | undefined;
  actions?: ReactNode;
  onShowAnyway?: (() => void) | undefined;
  children?: ReactNode;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.ground)}>
      <Card asChild padding="none" style={styles.card}>
        <section>
          <div {...stylex.props(styles.said)}>
            <EmptyOrb mood="broken" />
            {/* Said as it appears: the App failed while the person was at
                work elsewhere on the page. */}
            <div role="alert" {...stylex.props(styles.words)}>
              <CardTitle level={2}>{title}</CardTitle>
              {sentence === undefined ? null : (
                <CardDescription>{sentence}</CardDescription>
              )}
            </div>
            {actions === undefined || actions === null ? null : (
              <div {...stylex.props(styles.actions)}>{actions}</div>
            )}
            {onShowAnyway === undefined ? null : (
              <Button onClick={onShowAnyway} size="xs" variant="ghost">
                {t`Show the app anyway`}
              </Button>
            )}
          </div>
          {children === undefined ? null : (
            <div {...stylex.props(styles.foot)}>
              <Collapsible>
                <CollapsibleTrigger>{t`Technical details`}</CollapsibleTrigger>
                <CollapsibleContent>{children}</CollapsibleContent>
              </Collapsible>
            </div>
          )}
        </section>
      </Card>
    </div>
  );
};
