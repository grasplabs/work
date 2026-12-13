import { Container } from "@grasp-os/ui/components/container";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { PageCrumbs } from "../frame/page-crumbs.tsx";

const styles = stylex.create({
  parent: { flexShrink: 0, marginBlockEnd: space["2"] },
});

/** Back to the map, aligned with the section's heading while it loads and once it opens. */
export const BrainCrumb = () => {
  const { t } = useLingui();
  return (
    <Container size="lg" style={styles.parent}>
      <PageCrumbs crumbs={[{ label: t`Brain`, to: "/brain" }]} />
    </Container>
  );
};
