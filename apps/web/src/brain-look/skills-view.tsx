import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import {
  ArrowRightIcon,
  CircleUserIcon,
  Icon,
  ScaleIcon,
  SparklesIcon,
  UsersIcon,
  WorkflowIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import { useToday } from "../use-minute.ts";
import { skills } from "./fixtures.ts";
import type { Block, Skill, SkillShelf, Worker } from "./fixtures.ts";
import type { Leave } from "./leave.ts";
import { layout, prose, surface } from "./look-styles.ts";
import { Row, RowGroup, Section, TrayHead } from "./parts.tsx";
import { daySays, skillKeeps, workersOf } from "./reading.ts";

// How the company wants things done: its policies, its teams' skills, the
// person's own, and the playbooks its teammates work by. One open is a
// document to read, with who follows it.

const styles = stylex.create({
  list: { display: "flex", flexDirection: "column", gap: space["5"] },
  tile: {
    [iconVars.size]: size.iconSm,
    display: "inline-grid",
    placeItems: "center",
    boxSizing: "border-box",
    width: size.avatarSm,
    height: size.avatarSm,
    borderRadius: radius.base,
    cornerShape: radius.shape,
    boxShadow: size.borderStrong,
    backgroundColor: colors.card,
    color: colors.mutedForeground,
  },
  waits: {
    [iconVars.size]: size.iconSm,
    display: "flex",
    flexWrap: { default: "nowrap", [media.maxSm]: "wrap" },
    alignItems: "center",
    gap: space["3"],
    paddingBlock: space["2"],
    color: colors.warning,
  },
  doc: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    maxWidth: "38rem",
    paddingBlock: space["5"],
  },
  steps: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyleType: "none",
    counterReset: "step",
  },
  step: {
    display: "grid",
    gridTemplateColumns: `${space["6"]} minmax(0, 1fr)`,
    counterIncrement: "step",
    "::before": {
      content: "counter(step)",
      fontFamily: font.sans,
      fontSize: font.textSm,
      lineHeight: font.textBaseLine,
      fontVariantNumeric: "tabular-nums",
      color: colors.mutedForeground,
    },
  },
  follower: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    paddingBlock: space["2"],
  },
  nobody: { paddingBlock: space["3"] },
});

const shelves: readonly { shelf: SkillShelf; name: string; icon: IconData }[] =
  [
    { shelf: "policy", name: "Company policies", icon: ScaleIcon },
    { shelf: "team", name: "Team skills", icon: UsersIcon },
    { shelf: "you", name: "Your skills", icon: CircleUserIcon },
    { shelf: "playbook", name: "Teammate playbooks", icon: SparklesIcon },
  ];

const kinds: Record<SkillShelf, string> = {
  policy: "Company policy",
  team: "Team skill",
  you: "Your skill",
  playbook: "Teammate playbook",
};

const Tile = ({ icon }: { icon: IconData }) => (
  <span aria-hidden="true" {...stylex.props(styles.tile)}>
    <Icon icon={icon} />
  </span>
);

/** A teammate's Orb, or a workflow's tile. */
const WorkerMark = ({ worker }: { worker: Worker }) =>
  worker.palette === undefined ? (
    <Tile icon={WorkflowIcon} />
  ) : (
    <span {...stylex.props(layout.orb)}>
      <AgentOrb palette={worker.palette} size="sm" />
    </span>
  );

/** A skill's mark: for a playbook the teammate's who works by it, else its shelf's. */
const SkillMark = ({ skill }: { skill: Skill }) => {
  const [first] = workersOf(skill.followedBy);
  if (skill.shelf === "playbook" && first !== undefined) {
    return <WorkerMark worker={first} />;
  }
  const icon = shelves.find(({ shelf }) => shelf === skill.shelf)?.icon;
  return <Tile icon={icon ?? ScaleIcon} />;
};

export const SkillList = ({
  query,
  selected,
  onChoose,
}: {
  query: string;
  selected: string | undefined;
  onChoose: (id: string) => void;
}) => {
  const groups = shelves
    .map(({ shelf, name }) => ({
      name,
      rows: skills.filter(
        (skill) => skill.shelf === shelf && skillKeeps(query, skill)
      ),
    }))
    .filter(({ rows }) => rows.length > 0);
  return (
    <div {...stylex.props(styles.list)}>
      {groups.map(({ name, rows }) => (
        <RowGroup key={name} name={name}>
          {rows.map((skill) => (
            <Row
              key={skill.id}
              line={skill.line}
              mark={<SkillMark skill={skill} />}
              onChoose={() => {
                onChoose(skill.id);
              }}
              selected={skill.id === selected}
              title={skill.name}
            />
          ))}
        </RowGroup>
      ))}
      {groups.length === 0 ? (
        <Text color="muted" size="sm">
          No skill is called that.
        </Text>
      ) : null}
    </div>
  );
};

const DocBlock = ({ block }: { block: Block }) => {
  switch (block.kind) {
    case "heading": {
      return (
        <Heading level={4} size="2xs">
          {block.text}
        </Heading>
      );
    }
    case "text": {
      return <p {...stylex.props(prose.text)}>{block.text}</p>;
    }
    case "steps": {
      return (
        <ol {...stylex.props(styles.steps)}>
          {block.items.map((item) => (
            <li key={item} {...stylex.props(styles.step)}>
              <span {...stylex.props(prose.text)}>{item}</span>
            </li>
          ))}
        </ol>
      );
    }
    default: {
      return block satisfies never;
    }
  }
};

export const SkillTray = ({ skill, leave }: { skill: Skill; leave: Leave }) => {
  const today = useToday();
  const followers = workersOf(skill.followedBy);
  return (
    <article aria-label={skill.name} {...stylex.props(surface.tray)}>
      <TrayHead
        about={kinds[skill.shelf]}
        mark={<SkillMark skill={skill} />}
        name={skill.name}
        readers={skill.readers}
      />
      {skill.proposal === undefined ? null : (
        <section
          aria-label="A change waits"
          {...stylex.props(styles.waits, layout.onTray)}
        >
          <Icon icon={SparklesIcon} />
          <div {...stylex.props(layout.grow)}>
            <Text color="muted" size="sm">
              {skill.proposal}
            </Text>
          </div>
          <Button
            onClick={() => {
              leave.home();
            }}
            size="xs"
            variant="outline"
          >
            Review on Home
            <Icon icon={ArrowRightIcon} />
          </Button>
        </section>
      )}
      <Section
        end={`Changed ${daySays(skill.daysAgo, today)}`}
        name="What it says"
      >
        <div {...stylex.props(styles.doc, layout.edge)}>
          {skill.doc.map((block) => (
            <DocBlock
              block={block}
              key={block.kind === "steps" ? block.items.join(",") : block.text}
            />
          ))}
        </div>
      </Section>
      <Section name="Who follows it">
        {followers.length === 0 ? (
          <div {...stylex.props(styles.nobody, layout.edge)}>
            <Text color="muted" size="sm">
              {skill.shelf === "you"
                ? "Grasp uses it in your own chats."
                : "People only, and Grasp when someone asks."}
            </Text>
          </div>
        ) : (
          <ul {...stylex.props(layout.list)}>
            {followers.map((worker) => (
              <li
                key={worker.id}
                {...stylex.props(styles.follower, layout.edge, surface.ruled)}
              >
                <WorkerMark worker={worker} />
                <div {...stylex.props(layout.grow)}>
                  <Text color="default" size="sm">
                    {worker.kind === "teammate"
                      ? `${worker.name} · ${worker.role}`
                      : worker.name}
                  </Text>
                  <Text color="muted" size="xs">
                    {worker.kind === "teammate" ? "Teammate" : "Workflow"}
                  </Text>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <div {...stylex.props(layout.foot)}>
        <Button
          onClick={() => {
            leave.ask(`Explain the skill “${skill.name}” to me.`);
          }}
          size="sm"
          variant="outline"
        >
          Ask about this
        </Button>
      </div>
    </article>
  );
};
