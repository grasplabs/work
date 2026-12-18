import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { surface } from "../home/home-mail-styles.ts";
import { look } from "./look-styles.ts";
import { PageBar } from "./page-bar.tsx";
import { page as pageStyles } from "./page-styles.ts";
import { TeammateMark, TrustPill } from "./parts.tsx";
import type { Person, Teammate } from "./teammates.ts";

// A colleague's teammate, for someone it doesn't work for: who it is, what
// it does, for whom, and where to reach it. What it wrote, its playbook and
// what it was given are its own person's.

const styles = stylex.create({
  root: { padding: space["4"], paddingBlockStart: space["8"] },
  card: {
    alignItems: "center",
    gap: space["4"],
    padding: space["6"],
    textAlign: "center",
  },
  words: { alignItems: "center", gap: space["1"] },
  address: { overflowWrap: "anywhere" },
});

export const Profile = ({
  teammate,
  owner,
  preview,
  onBack,
}: {
  teammate: Teammate;
  owner: Person | undefined;
  preview: boolean;
  onBack: () => void;
}) => {
  const { name, role, address } = teammate;
  return (
    <>
      <PageBar onBack={onBack} preview={preview} title={name} />
      <div {...stylex.props(pageStyles.scroll)}>
        <div {...stylex.props(pageStyles.column, styles.root)}>
          <section aria-label={`About ${name}`} {...stylex.props(surface.tray)}>
            <div
              {...stylex.props(
                look.stack,
                surface.block,
                surface.raised,
                styles.card
              )}
            >
              <TeammateMark owner={owner} size="lg" teammate={teammate} />
              <div {...stylex.props(look.stack, styles.words)}>
                <Heading level={2} size="lg">
                  {name}
                </Heading>
                <Text as="p" color="muted" size="sm">
                  {role}
                </Text>
              </div>
              <TrustPill teammate={teammate} />
              <div {...stylex.props(look.stack, look.small, styles.words)}>
                {owner === undefined ? null : (
                  <span>{`Works for ${owner.name}`}</span>
                )}
                <span {...stylex.props(look.muted, styles.address)}>
                  {address}
                </span>
              </div>
            </div>
          </section>
        </div>
      </div>
    </>
  );
};
