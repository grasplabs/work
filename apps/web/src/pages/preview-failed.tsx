import { Button } from "@grasp-os/ui/components/button";
import { Card, CardDescription, CardTitle } from "@grasp-os/ui/components/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Icon, SparklesIcon, TriangleAlertIcon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

// A preview that failed, in its place in the App's workspace: one quiet
// card in the middle of the canvas, rather than the failed page a page of
// its own gets (frame/page-states.tsx), as the workspace's bar and chat
// stand around it and the person is at work on the App.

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
    justifyItems: "start",
    rowGap: space[4],
    padding: space[5],
    fontFamily: font.sans,
  },
  mark: {
    [iconVars.size]: size.iconTileIcon,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: size.iconTile,
    height: size.iconTile,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.warningSubtle,
    color: colors.warning,
  },
  words: { display: "grid", rowGap: space[1] },
  actions: { display: "flex", flexWrap: "wrap", gap: space[2] },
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
 * The card for a preview that failed: what happened (`title`), why
 * (`sentence`, when there is more to say than that), Try again
 * (`onRetry`) and Fix with Grasp (`onFix`) where each can help, and the
 * technical details folded at its foot (`children`).
 */
export const PreviewFailed = ({
  title,
  sentence,
  onRetry,
  onFix,
  children,
}: {
  title: string;
  sentence: string | undefined;
  onRetry: (() => void) | undefined;
  onFix: (() => void) | undefined;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.ground)}>
      <Card asChild padding="none" style={styles.card}>
        <section>
          <div {...stylex.props(styles.said)}>
            <span aria-hidden="true" {...stylex.props(styles.mark)}>
              <Icon icon={TriangleAlertIcon} />
            </span>
            {/* Said as it appears: the preview failed while the person was
                at work elsewhere in the workspace. */}
            <div role="alert" {...stylex.props(styles.words)}>
              <CardTitle level={2}>{title}</CardTitle>
              {sentence === undefined ? null : (
                <CardDescription>{sentence}</CardDescription>
              )}
            </div>
            {onRetry === undefined && onFix === undefined ? null : (
              <div {...stylex.props(styles.actions)}>
                {onRetry === undefined ? null : (
                  <Button onClick={onRetry}>{t`Try again`}</Button>
                )}
                {onFix === undefined ? null : (
                  <Button onClick={onFix} variant="outline">
                    <Icon icon={SparklesIcon} />
                    {t`Fix with Grasp`}
                  </Button>
                )}
              </div>
            )}
          </div>
          <div {...stylex.props(styles.foot)}>
            <Collapsible>
              <CollapsibleTrigger>{t`Technical details`}</CollapsibleTrigger>
              <CollapsibleContent>{children}</CollapsibleContent>
            </Collapsible>
          </div>
        </section>
      </Card>
    </div>
  );
};
