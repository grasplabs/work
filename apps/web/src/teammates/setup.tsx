import type { Identity } from "@grasp-os/shared/rpc";
import type { Hue, Public, Setup, Starter } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Input } from "@grasp-os/ui/components/input";
import { Label } from "@grasp-os/ui/components/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";
import { Switch } from "@grasp-os/ui/components/switch";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { useCoreAction } from "../use-core-action.ts";
import { styles as s } from "./styles.ts";

export interface Person {
  userId: string;
  name: string;
  teamNames: string[];
}
export const Face = ({ starter, hue }: Pick<Public, "starter" | "hue">) => (
  <span aria-hidden="true" {...stylex.props(s.face, s[starter], s[hue])}>
    <span {...stylex.props(s.eye)} />
    <span {...stylex.props(s.eye)} />
  </span>
);
export const useStarters = () => {
  const { t } = useLingui();
  return [
    {
      starter: "answers",
      name: "Ada",
      hue: "leaf",
      role: t`Answer Writer`,
      about: t`Answers questions using company reference documents.`,
      playbook: t`Answer directly. Check the policy and ask for missing details.`,
      message: t`Can I move our subscription to another team?`,
    },
    {
      starter: "quotes",
      name: "Mira",
      hue: "coral",
      role: t`Quotes & Proposals`,
      about: t`Drafts itemized quotes from confirmed prices.`,
      playbook: t`Match quantities to current prices. Explain terms and flag gaps.`,
      message: t`Could you quote twelve seats for one year?`,
    },
    {
      starter: "demos",
      name: "Finn",
      hue: "cobalt",
      role: t`Demo Desk`,
      about: t`Suggests suitable times for product demos.`,
      playbook: t`Offer two verified times with the time zone. Never book.`,
      message: t`Can we meet for half an hour next week?`,
    },
  ] as const;
};
export const Starters = () => {
  const choices = useStarters();
  return (
    <div {...stylex.props(s.cards)}>
      {choices.map((choice) => (
        <section key={choice.starter} {...stylex.props(s.panel, s.stack)}>
          <Face {...choice} />
          <strong>{choice.role}</strong>
          <p {...stylex.props(s.hint)}>{choice.about}</p>
          <Button asChild variant="outline">
            <Link
              search={{ view: "new", from: choice.starter }}
              to="/teammates"
            >
              <Trans>New teammate</Trans>
            </Link>
          </Button>
        </section>
      ))}
    </div>
  );
};
export const PersonPicker = ({
  label,
  value,
  people,
  optional = false,
  onChange,
}: {
  label: string;
  value: string;
  people: Person[];
  optional?: boolean;
  onChange: (value: string) => void;
}) => {
  const { t } = useLingui();
  return (
    <Label style={s.field}>
      {label}
      <NativeSelect
        onChange={(event) => {
          onChange(event.target.value);
        }}
        value={value}
      >
        {optional ? (
          <NativeSelectOption value="">{t`None`}</NativeSelectOption>
        ) : null}
        {people.map((person) => (
          <NativeSelectOption key={person.userId} value={person.userId}>
            {person.name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </Label>
  );
};
export const BackupNote = () => (
  <p {...stylex.props(s.hint)}>
    <Trans>
      The backup can read all business correspondence and offered times at this
      Desk.
    </Trans>
  </p>
);
type Look = Pick<Setup, "name" | "role" | "hue" | "shape">;
export const Appearance = ({
  setup,
  setSetup,
}: {
  setup: Look;
  setSetup: (value: Look) => void;
}) => {
  const { t } = useLingui();
  const hues: Record<Hue, string> = {
    espresso: t`Espresso`,
    mint: t`Mint`,
    tangerine: t`Tangerine`,
    slate: t`Slate`,
    leaf: t`Leaf`,
    coral: t`Coral`,
    cobalt: t`Cobalt`,
    violet: t`Violet`,
    amber: t`Amber`,
    rose: t`Rose`,
  };
  return (
    <>
      {" "}
      <Label style={s.field}>
        <Trans>Color</Trans>
        <NativeSelect
          onChange={(event) => {
            const choices: Hue[] = [
              "coral",
              "espresso",
              "mint",
              "tangerine",
              "slate",
              "leaf",
              "cobalt",
              "violet",
              "amber",
              "rose",
            ];
            const hue = choices.find((value) => value === event.target.value);
            if (hue !== undefined) {
              setSetup({ ...setup, hue });
            }
          }}
          value={setup.hue}
        >
          {Object.entries(hues).map(([id, label]) => (
            <NativeSelectOption key={id} value={id}>
              {label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </Label>
      <Label style={s.field}>
        <Trans>Name</Trans>
        <Input
          onChange={(event) => {
            setSetup({ ...setup, name: event.target.value });
          }}
          value={setup.name}
        />
      </Label>
      <Label style={s.field}>
        <Trans>Role</Trans>
        <Input
          onChange={(event) => {
            setSetup({ ...setup, role: event.target.value });
          }}
          value={setup.role}
        />
      </Label>
    </>
  );
};
export const Creator = ({
  from,
  people,
  viewer,
  owner,
}: {
  from: Starter;
  people: Person[];
  viewer: Identity;
  owner: string;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const starters = useStarters();
  const initial =
    starters.find((option) => option.starter === from) ?? starters[0];
  const [setup, setSetup] = useState<Setup>({
    name: initial.name,
    hue: initial.hue,
    shape: ({ answers: "oval", quotes: "drop", demos: "squircle" } as const)[
      initial.starter
    ],
    role: initial.role,
    starter: initial.starter,
    playbook: initial.playbook,
    outsideMail: "review",
  });
  const [ownerId, setOwnerId] = useState(owner);
  const [backupId, setBackupId] = useState("");
  const [sample, setSample] = useState({
    to: "buyer@example.com",
    subject: initial.role,
    message: initial.message,
  });
  const [preview, setPreview] = useState<{ body: string; key: string }>();
  const { busy, run, failure } = useCoreAction();
  const [unavailable, setUnavailable] = useState(false);
  const reset = () => {
    setPreview(undefined);
    setUnavailable(false);
  };
  return (
    <div {...stylex.props(s.grid)}>
      <fieldset
        disabled={busy}
        onChange={reset}
        {...stylex.props(s.stack, s.panel)}
      >
        <Face {...setup} />
        <Appearance
          setup={setup}
          setSetup={(fields) => {
            reset();
            setSetup({ ...setup, ...fields });
          }}
        />{" "}
        <PersonPicker
          label={t`Owner`}
          onChange={(value) => {
            setOwnerId(value);
            setBackupId("");
          }}
          people={
            viewer.role === "admin"
              ? people
              : people.filter((person) => person.userId === viewer.userId)
          }
          value={ownerId}
        />
        {ownerId === viewer.userId ? (
          <>
            <PersonPicker
              label={t`Backup approver`}
              onChange={setBackupId}
              optional
              people={people.filter((person) => person.userId !== ownerId)}
              value={backupId}
            />
            <BackupNote />
          </>
        ) : null}
        <Label style={s.field}>
          <Switch
            checked={setup.outsideMail === "review"}
            onCheckedChange={(on) => {
              reset();
              setSetup({ ...setup, outsideMail: on ? "review" : "off" });
            }}
          />
          <Trans>Allow outside email</Trans>
        </Label>
        <Label style={s.field}>
          <Trans>Playbook</Trans>
          <Textarea
            onChange={(event) => {
              setSetup({ ...setup, playbook: event.target.value });
            }}
            rows={5}
            value={setup.playbook}
          />
        </Label>
        <p {...stylex.props(s.hint)}>
          <Trans>
            Everyone can see the profile. Only the owner and backup can review
            drafts.
          </Trans>
        </p>
      </fieldset>
      <section {...stylex.props(s.panel, s.stack)}>
        <strong {...stylex.props(s.title)}>
          <Trans>Try a sample</Trans>
        </strong>
        {from === "demos" ? (
          <p>
            <Trans>Example times</Trans>
          </p>
        ) : null}
        <fieldset disabled={busy} onChange={reset} {...stylex.props(s.stack)}>
          <Label style={s.field}>
            <Trans>To</Trans>
            <Input
              onChange={(event) => {
                setSample({ ...sample, to: event.target.value });
              }}
              type="email"
              value={sample.to}
            />
          </Label>
          <Label style={s.field}>
            <Trans>Subject</Trans>
            <Input
              onChange={(event) => {
                setSample({ ...sample, subject: event.target.value });
              }}
              value={sample.subject}
            />
          </Label>
          <Label style={s.field}>
            <Trans>What do you need?</Trans>
            <Textarea
              onChange={(event) => {
                setSample({ ...sample, message: event.target.value });
              }}
              rows={3}
              value={sample.message}
            />
          </Label>
        </fieldset>
        <Button
          disabled={busy}
          onClick={() => {
            reset();
            void run(async (session) => {
              const result = await session.teammates.rehearse({
                setup,
                sample,
              });
              if (result.outcome === "written") {
                setPreview({ body: result.body, key: crypto.randomUUID() });
              } else {
                setUnavailable(true);
              }
            });
          }}
          variant="outline"
        >
          {preview || unavailable ? t`Try again` : t`Try a sample`}
        </Button>
        <output {...stylex.props(s.body)}>
          {failure ?? preview?.body}
          {unavailable ? t`Couldn’t write a draft. Try again.` : null}
        </output>
        <div {...stylex.props(s.sticky)}>
          <Button
            disabled={!preview || busy}
            onClick={() => {
              if (preview) {
                void run(async (session) => {
                  const created = await session.teammates.create({
                    ...setup,
                    ownerId,
                    ...(backupId ? { backupId } : {}),
                    key: preview.key,
                  });
                  await navigate({
                    to: "/teammates",
                    search: { item: created.teammateId },
                  });
                });
              }
            }}
          >
            <Trans>Create teammate</Trans>
          </Button>
        </div>
      </section>
    </div>
  );
};
