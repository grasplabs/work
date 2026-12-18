import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { focusRingInset } from "@grasp-os/ui/lib/styles";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { CollapsibleSection } from "../home/collapsible-section.tsx";
import { Chevron } from "../home/home-mail-parts.tsx";
import { layout } from "../home/home-mail-styles.ts";
import { mailTime } from "../home/home-mail-words.ts";
import { useMinute } from "../use-minute.ts";
import { look } from "./look-styles.ts";
import type { Playbook as PlaybookOf } from "./teammates.ts";
import { ruleLine } from "./writing.ts";

// The skill a teammate works by, read in place: its rules as they are now,
// the ones the last change made marked, and every version with who changed
// what. The Brain keeps it, beside the company's other skills.

const styles = stylex.create({
  open: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    paddingBlock: space["4"],
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  rules: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  rule: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: space["3"],
    minWidth: 0,
  },
  part: { display: "flex", flexDirection: "column", gap: space["2"] },
  version: { display: "flex", alignItems: "baseline", gap: space["3"] },
  when: { flexShrink: 0, width: "5.5rem" },
});

export const Playbook = ({
  playbook: { name, version, rules, history },
  open,
  onOpen,
  onBrain,
}: {
  playbook: PlaybookOf;
  open: boolean;
  onOpen: (open: boolean) => void;
  /** To the company's skills in the Brain. */
  onBrain: () => void;
}) => {
  const now = useMinute();
  const [latest] = history;
  const did = version === 1 ? "written" : "changed";
  return (
    <>
      <button
        aria-expanded={open}
        onClick={() => {
          onOpen(!open);
        }}
        type="button"
        {...stylex.props(look.press, layout.edge, focusRingInset)}
      >
        <span {...stylex.props(layout.grow)}>
          <Text as="span" color="default" size="sm" style={layout.inline}>
            {name}
          </Text>
          <Text as="span" color="muted" size="xs" style={layout.inline}>
            {latest === undefined
              ? `Playbook, version ${version}`
              : `Playbook, version ${version} · ${did} by ${latest.by}, ${mailTime(latest.at, now)}`}
          </Text>
        </span>
        <Chevron turned={open} />
      </button>
      <CollapsibleSection open={open}>
        <div {...stylex.props(styles.open, layout.edge)}>
          <ol {...stylex.props(styles.rules)}>
            {rules.map((rule) => (
              <li key={rule.id} {...stylex.props(styles.rule)}>
                <Text color="default" size="sm">
                  {ruleLine(rule)}
                </Text>
                {rule.since === version && version > 1 ? (
                  <Badge size="sm" variant="success">
                    Latest
                  </Badge>
                ) : null}
              </li>
            ))}
          </ol>
          <section aria-label="Versions" {...stylex.props(styles.part)}>
            <Heading level={4} size="2xs">
              Versions
            </Heading>
            <ol {...stylex.props(styles.rules)}>
              {history.map(({ number, at, by, what }) => (
                <li key={number} {...stylex.props(styles.version)}>
                  <span {...stylex.props(styles.when)}>
                    <Text as="span" color="muted" size="xs">
                      {`${number} · ${mailTime(at, now)}`}
                    </Text>
                  </span>
                  <Text as="span" color="muted" size="sm">
                    {`${what} (${by})`}
                  </Text>
                </li>
              ))}
            </ol>
          </section>
          <div>
            <Button onClick={onBrain} size="sm" variant="outline">
              All skills in the Brain
            </Button>
          </div>
        </div>
      </CollapsibleSection>
    </>
  );
};
