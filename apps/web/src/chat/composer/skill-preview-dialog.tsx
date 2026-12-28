import type { ChatSkill } from "@grasp-os/shared/skills";
import { Button } from "@grasp-os/ui/components/button";
import { DialogBody, DialogFooter } from "@grasp-os/ui/components/dialog";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import { Text } from "@grasp-os/ui/components/text";
import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";

import type { Skills } from "../../brain/compose-skill.ts";
import {
  DocHeader,
  SkillDocFrame,
  SkillInstructions,
  TopBar,
} from "../../brain/skill-doc-dialog.tsx";
import type { Read } from "../../brain/skill-doc-dialog.tsx";
import { brands, isBrand } from "../../connections/brands.ts";
import { ProviderMark } from "../../connections/provider-mark.tsx";
import { logoOf } from "../../connections/saved-logos.ts";
import { loadFromCore, notLoadedText } from "../../core/load-from-core.tsx";
import { useCore } from "../../core/use-core.ts";
import { marks } from "./mention-pills.tsx";
import { useSkillSource } from "./mentions.tsx";
import type { Mentionable } from "./mentions.tsx";

// A skill looked at from the chat's box before it is used
// (mention-panel.tsx), as the skills library draws one: what it is for,
// whose it is, and its instructions where this person may read them. Use
// skill puts it in the question being written; it sends nothing and starts
// no other chat.

/**
 * The instructions of exactly `skill`, at the version the chat would use;
 * null where core gives this person none to read. Never another skill's of
 * the same name.
 */
const readInstructions = async (
  skills: Skills,
  { scope, name, version, team, provider }: ChatSkill
): Promise<string | null> => {
  if (scope === "person" || scope === "company") {
    const read = await skills.read(scope === "person" ? "own" : scope, name);
    return read.version === version ? read.text : null;
  }
  if (provider === undefined) {
    return null;
  }
  const listed = await skills.forConnector(provider);
  return (
    listed.find(
      (each) =>
        each.source === scope &&
        each.name === name &&
        each.version === version &&
        each.team?.id === team
    )?.text ?? null
  );
};

const Preview = ({
  mention,
  skill,
  onUse,
  onRetry,
}: {
  mention: Mentionable;
  skill: ChatSkill;
  onUse: () => void;
  onRetry: () => void;
}) => {
  const { i18n } = useLingui();
  const core = useCore();
  const sourceOf = useSkillSource();
  const [text, setText] = useState<Read<string | null>>({ state: "loading" });
  useEffect(() => {
    const left = new AbortController();
    void (async () => {
      const read = await loadFromCore(
        core,
        async (session) => await readInstructions(session.skills, skill),
        left.signal
      );
      if (!left.signal.aborted) {
        setText(
          read.state === "ready"
            ? read
            : { state: "refused", message: notLoadedText(read, i18n) ?? "" }
        );
      }
    })();
    return () => {
      left.abort();
    };
  }, [core, i18n, skill]);
  const { provider, name, version } = skill;
  const brand =
    provider !== undefined && isBrand(provider) ? brands[provider] : undefined;
  const logo = provider === undefined ? null : logoOf(provider, null);
  const source = sourceOf(skill);
  return (
    <>
      <TopBar
        mark={
          provider === undefined || (brand === undefined && logo === null) ? (
            <IconTile icon={marks.skill} variant="tinted" />
          ) : (
            <ProviderMark
              id={provider}
              logo={logo}
              name={brand?.name ?? provider}
              size="default"
            />
          )
        }
        more={[]}
        title={mention.label}
      />
      <DocHeader description={skill.description} skill title={mention.label} />
      <DialogBody>
        {text.state === "ready" && text.data === null ? (
          <Text size="sm" color="muted">
            <Trans>
              The full instructions can&apos;t be opened here. Grasp follows
              them when you use the skill.
            </Trans>
          </Text>
        ) : (
          <SkillInstructions
            retry={onRetry}
            text={
              text.state === "ready"
                ? { state: "ready", data: text.data ?? "" }
                : text
            }
          />
        )}
        <Text size="sm" color="muted">
          {name}
          {" · "}
          {source}
          {" · "}
          <Trans>Version {version}</Trans>
          {brand === undefined ? null : ` · ${brand.name}`}
        </Text>
      </DialogBody>
      <DialogFooter>
        <Button onClick={onUse} size="sm" type="button">
          <Trans>Use skill</Trans>
        </Button>
      </DialogFooter>
    </>
  );
};

/** The dialog over the panel. `mention` stays drawn while it closes. */
export const SkillPreviewDialog = ({
  open,
  mention,
  onClose,
  onUse,
  finalFocus,
}: {
  open: boolean;
  mention: Mentionable;
  onClose: () => void;
  onUse: () => void;
  finalFocus: () => HTMLElement | null | undefined;
}) => {
  // Each try reads the instructions anew.
  const [attempt, setAttempt] = useState(0);
  return (
    <SkillDocFrame finalFocus={finalFocus} onClose={onClose} open={open}>
      {mention.skill === undefined ? null : (
        <Preview
          key={`${mention.id} ${attempt}`}
          mention={mention}
          onRetry={() => {
            setAttempt(attempt + 1);
          }}
          onUse={onUse}
          skill={mention.skill}
        />
      )}
    </SkillDocFrame>
  );
};
