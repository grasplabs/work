import { PageHeader } from "@grasp-os/ui/components/page-header";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode, Ref } from "react";

// The heads of the Brain's shelf pages (Memories, Sources, Skills), known
// before the Brain is read: the read page's and the waiting one's alike
// (brain-pending.tsx), so a module of its own, which imports nothing of the
// pages.

const styles = stylex.create({
  // The title, and the line under it close below.
  head: { display: "grid", rowGap: space["1"] },
});

/**
 * A shelf page's head: its title, which takes focus where what had it
 * went and nothing on the shelf takes its place (`heading`), with the page's
 * `actions` on its line, and a quiet line under it.
 */
const ShelfHead = ({
  title,
  line,
  heading,
  actions,
}: {
  title: ReactNode;
  line: ReactNode;
  heading?: Ref<HTMLSpanElement> | undefined;
  actions?: ReactNode;
}) => (
  <div {...stylex.props(styles.head)}>
    <PageHeader
      actions={actions}
      title={
        <span ref={heading} tabIndex={-1}>
          {title}
        </span>
      }
    />
    <Text color="muted">{line}</Text>
  </div>
);

interface HeadProps {
  /** Where focus goes when what had it went; none while the page waits. */
  heading?: Ref<HTMLSpanElement>;
}

export const MemoriesHead = ({ heading }: HeadProps) => (
  <ShelfHead
    heading={heading}
    line={<Trans>What the Brain remembers, and where sources disagree.</Trans>}
    title={<Trans context="the Brain's memories page">Memories</Trans>}
  />
);

export const SourcesHead = ({ heading }: HeadProps) => (
  <ShelfHead
    heading={heading}
    line={
      <Trans>
        What the Brain learns from, and who it may answer with each for.
      </Trans>
    }
    title={<Trans context="the Brain's sources page">Sources</Trans>}
  />
);

export const SkillsHead = ({ actions }: { actions?: ReactNode }) => (
  <ShelfHead
    actions={actions}
    line={
      <Trans>
        How things are done here: guidance that never grants access.
      </Trans>
    }
    title={<Trans context="the Brain's skills page">Skills</Trans>}
  />
);
