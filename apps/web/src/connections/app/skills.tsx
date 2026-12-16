import type { ConnectorSkill } from "@grasp-os/shared/skills";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Markdown } from "@grasp-os/ui/components/markdown";
import { Text } from "@grasp-os/ui/components/text";
import {
  colors,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Fragment, useState } from "react";

import {
  parseSkillDoc,
  skillTitleOf,
} from "../../brain/skill-card/parse-skill-doc.ts";
import { formatList } from "../../format.ts";
import type { Integration } from "../integrations.ts";
import { ProviderMark } from "../provider-mark.tsx";
import { PageSection } from "./page.tsx";
import { StephenPerch } from "./stephen-perch.tsx";

const styles = stylex.create({
  line: {
    display: "block",
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
  // Touch readers can't hover for the full description. Keep room for
  // the instructions even for the longest skill descriptions.
  description: {
    display: "block",
    overflowX: "hidden",
    overflowY: { default: "hidden", [media.maxSmOrCoarse]: "auto" },
    maxHeight: "min(6lh, 24dvh)",
    whiteSpace: { default: "nowrap", [media.maxSmOrCoarse]: "normal" },
    textOverflow: "ellipsis",
  },
  panel: {
    width: {
      default: `min(40rem, 100% - 2 * ${size.dialogGutter})`,
      [media.maxSm]: "100%",
    },
  },
  heading: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["1"],
    marginInlineEnd: { default: space["8"], [media.maxSm]: 0 },
  },
  title: {
    fontSize: font.headingMd,
    lineHeight: font.headingMdLine,
    fontWeight: font.weightSemibold,
  },
  label: {
    display: "flex",
    alignItems: "end",
    justifyContent: "space-between",
    gap: space["3"],
    minWidth: 0,
  },
  kind: {
    margin: 0,
    paddingBlockEnd: space["2"],
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
  },
  // Offset the body's focus gutter so the top border meets Stephen's feet.
  body: { marginBlockStart: `calc(-1 * ${space["2"]})` },
  paper: {
    minWidth: 0,
    padding: space["5"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
  },
});

const titleOf = ({ name, team }: ConnectorSkill, provider: string) => {
  const title = skillTitleOf(
    name.startsWith(`${provider}-`) ? name.slice(provider.length + 1) : name
  );
  return team === undefined ? title : `${title} · ${team.name}`;
};

const Instructions = ({ text }: { text: string }) => {
  const { body } = parseSkillDoc(text);
  return (
    <div {...stylex.props(styles.paper)}>
      {body === "" ? (
        <Text size="sm" color="muted">
          <Trans>This skill has no instructions yet.</Trans>
        </Text>
      ) : (
        <Markdown headingLevel={3} size="sm">
          {body}
        </Markdown>
      )}
    </div>
  );
};

const SkillRow = ({
  skill,
  integration,
}: {
  skill: ConnectorSkill;
  integration: Integration;
}) => {
  const [open, setOpen] = useState(false);
  const title = titleOf(skill, integration.id);
  const { id, name, logo } = integration;
  return (
    <>
      <Item
        onClick={() => {
          setOpen(true);
        }}
        size="xs"
      >
        <ItemMedia>
          <ProviderMark id={id} logo={logo} name={name} size="sm" />
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{title}</ItemTitle>
          <ItemDescription>
            <span {...stylex.props(styles.line)}>{skill.description}</span>
          </ItemDescription>
        </ItemContent>
      </Item>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent style={styles.panel}>
          <DialogHeader>
            <ProviderMark id={id} logo={logo} name={name} size="default" />
            <div {...stylex.props(styles.heading)}>
              <DialogTitle>
                <span {...stylex.props(styles.title)}>{title}</span>
              </DialogTitle>
              <DialogDescription>
                <span
                  title={skill.description}
                  {...stylex.props(styles.description)}
                >
                  {skill.description}
                </span>
              </DialogDescription>
            </div>
            <div {...stylex.props(styles.label)}>
              <h2 {...stylex.props(styles.kind)}>
                <Trans>Skill</Trans>
              </h2>
              <StephenPerch connector={name} />
            </div>
          </DialogHeader>
          <DialogBody style={styles.body}>
            <Instructions text={skill.text} />
          </DialogBody>
          <DialogFooter>
            <DialogClose>
              <Trans>Close</Trans>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};

const initialCount = 5;

export const ConnectorSkills = ({
  skills,
  integration,
}: {
  skills: readonly ConnectorSkill[];
  integration: Integration;
}) => {
  const { t } = useLingui();
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? skills : skills.slice(0, initialCount);
  const hidden = skills.slice(shown.length);
  const labels = hidden
    .slice(0, 2)
    .map((skill) => titleOf(skill, integration.id));
  const rest = hidden.length - labels.length;
  if (rest > 0) {
    labels.push(t`${plural(rest, { one: "# more", other: "# more" })}`);
  }
  const names = formatList(labels);
  return (
    <PageSection title={t`Skills`} count={skills.length}>
      <ItemGroup aria-label={t`Skills`}>
        {shown.map((skill, index) => (
          <Fragment key={`${skill.team?.id ?? skill.source}:${skill.name}`}>
            {index > 0 && <ItemSeparator />}
            <SkillRow integration={integration} skill={skill} />
          </Fragment>
        ))}
        {hidden.length > 0 ? (
          <>
            <ItemSeparator />
            <Item
              onClick={() => {
                setExpanded(true);
              }}
              size="xs"
            >
              <ItemContent>
                <ItemTitle>{t`See ${names}`}</ItemTitle>
              </ItemContent>
            </Item>
          </>
        ) : null}
      </ItemGroup>
    </PageSection>
  );
};
