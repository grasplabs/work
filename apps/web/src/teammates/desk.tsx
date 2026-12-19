import { chatFilesPerQuestionMax } from "@grasp-os/shared/chat";
import { readAtMost } from "@grasp-os/shared/http";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import { referenceBytes } from "@grasp-os/shared/teammates";
import type { Input, Profile, TeammatesApi } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Input as TextInput } from "@grasp-os/ui/components/input";
import { Label } from "@grasp-os/ui/components/label";
import { Switch } from "@grasp-os/ui/components/switch";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { useNarrow } from "../onboarding/use-narrow.ts";
import { useCoreAction } from "../use-core-action.ts";
import { usePages } from "./pages.tsx";
import { DraftReview, useRefreshDesk } from "./review.tsx";
import { Appearance, PersonPicker, BackupNote, Face } from "./setup.tsx";
import type { Person } from "./setup.tsx";
import { styles as s } from "./styles.ts";

type Threads = Awaited<ReturnType<TeammatesApi["threads"]>> | null;
type Books = Awaited<ReturnType<TeammatesApi["playbook"]>> | null;
const keyOf = ({ teammateId, generation }: Profile) => ({
  teammateId,
  generation,
});
const Assignment = ({ profile }: { profile: Profile }) => {
  const { t } = useLingui();
  const { busy, run, failure } = useCoreAction();
  const refresh = useRefreshDesk();
  const [suggest, setSuggest] = useState(profile.starter === "demos");
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [status, setStatus] = useState("");
  return (
    <details {...stylex.props(s.panel)}>
      <summary>
        <Trans>Assign work</Trans>
      </summary>
      <form
        onChange={() => {
          setKey(crypto.randomUUID());
          setStatus("");
        }}
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          const field = (name: string) => {
            const entry = data.get(name);
            return typeof entry === "string" ? entry : "";
          };
          const selected = data
            .getAll("files")
            .filter(
              (file): file is File => file instanceof File && file.name !== ""
            );
          if (
            selected.length > chatFilesPerQuestionMax ||
            selected.reduce((sum, file) => sum + file.size, 0) > referenceBytes
          ) {
            setStatus(t`Choose up to five files totaling 10 MiB or less.`);
            return;
          }
          void run(async (session) => {
            const files: Input<"assign">["files"] = [];
            let remaining = referenceBytes;
            for (const file of selected) {
              // oxlint-disable-next-line no-await-in-loop -- count each stream before opening another
              const bytes = await readAtMost(file.stream(), remaining);
              if (!bytes) {
                setStatus(t`Choose up to five files totaling 10 MiB or less.`);
                return;
              }
              remaining -= bytes.byteLength;
              files.push({ name: file.name, bytes });
            }
            await session.teammates.assign({
              ...keyOf(profile),
              key,
              files,
              to: field("to"),
              subject: field("subject"),
              task: field("task"),
              suggestTimes: suggest,
            });
            form.reset();
            setStatus(t`Work assigned`);
            setKey(crypto.randomUUID());
            await refresh(profile.teammateId);
          });
        }}
      >
        <fieldset disabled={busy} {...stylex.props(s.stack)}>
          <Label style={s.field}>
            <Trans>To</Trans>
            <TextInput name="to" required type="email" />
          </Label>
          <Label style={s.field}>
            <Trans>Subject</Trans>
            <TextInput name="subject" required />
          </Label>
          <Label style={s.field}>
            <Trans>What do you need?</Trans>
            <Textarea name="task" required rows={5} />
          </Label>
          <Label style={s.field}>
            <Trans>Reference documents</Trans>
            <input
              accept=".pdf,.docx,.txt,.md,.csv"
              multiple
              name="files"
              type="file"
            />
          </Label>
          {profile.starter === "demos" ? (
            <Label style={s.field}>
              <Switch checked={suggest} onCheckedChange={setSuggest} />
              <Trans>Suggest times</Trans>
            </Label>
          ) : null}
          <p {...stylex.props(s.hint)}>
            <Trans>
              The owner and backup can read this request and its files.
            </Trans>
          </p>
          <Button disabled={busy} type="submit">
            <Trans>Assign work</Trans>
          </Button>
        </fieldset>
        <output>{failure ?? status}</output>
      </form>
    </details>
  );
};
interface Props {
  profile: Profile;
  people: Person[];
  viewer: Identity;
  books: Books;
  threads: Threads;
}
const EraseContact = ({ profile }: { profile: Profile }) => {
  const { t } = useLingui();
  const refresh = useRefreshDesk();
  const { busy, run, failure } = useCoreAction();
  const key = keyOf(profile);
  const [address, setAddress] = useState("");
  const [confirm, setConfirm] = useState<"contact">();
  return (
    <>
      <Label style={s.field}>
        <Trans>Outside contact</Trans>
        <TextInput
          onChange={(event) => {
            setAddress(event.target.value);
            setConfirm(undefined);
          }}
          type="email"
          value={address}
        />
      </Label>
      {confirm === "contact" ? (
        <p>
          <Trans>
            Delete all work for {address} at this Desk? You can’t undo this.
          </Trans>
        </p>
      ) : null}
      <Button
        disabled={busy || !address}
        onClick={() => {
          if (confirm === "contact") {
            void run(async (session) => {
              await session.teammates.eraseContact({ ...key, address });
              setAddress("");
              setConfirm(undefined);
              await refresh(profile.teammateId);
            });
          } else {
            setConfirm("contact");
          }
        }}
        variant="outline"
      >
        {confirm === "contact" ? t`Confirm deletion` : t`Erase contact`}
      </Button>
      <p role="alert">{failure}</p>
    </>
  );
};
const Backup = ({
  profile,
  people,
  update,
  busy,
}: Pick<Props, "profile" | "people"> & {
  update: (input: Input<"update">) => void;
  busy: boolean;
}) => {
  const { t } = useLingui();
  const key = keyOf(profile);
  const [backup, setBackup] = useState(profile.management?.backupId ?? "");
  return (
    <>
      {" "}
      <PersonPicker
        label={t`Backup approver`}
        onChange={setBackup}
        optional
        people={people.filter((person) => person.userId !== profile.ownerId)}
        value={backup}
      />
      <BackupNote />
      <Button
        disabled={busy || backup === (profile.management?.backupId ?? "")}
        onClick={() => {
          update({ ...key, backupId: backup || null });
        }}
        variant="outline"
      >
        <Trans>Save backup</Trans>
      </Button>
    </>
  );
};
const Calendars = ({ profile, viewer }: Pick<Props, "profile" | "viewer">) => {
  const owner = profile.ownerId === viewer.userId;
  const { run, busy, failure } = useCoreAction();
  const refresh = useRefreshDesk();
  const [options, setOptions] =
    useState<Awaited<ReturnType<TeammatesApi["calendarOptions"]>>["items"]>();
  const [copied, setCopied] = useState(false);
  const key = keyOf(profile);
  const change = (input: Input<"calendar">) => {
    void run(async (session) => {
      await session.teammates.calendar(input);
      await refresh(profile.teammateId);
    });
  };
  return (
    <section {...stylex.props(s.stack)}>
      <strong>
        <Trans>Calendars</Trans>
      </strong>
      <p {...stylex.props(s.hint)}>
        <Trans>
          Your available times may be suggested to customers after review.
        </Trans>
      </p>
      <Button
        disabled={busy}
        variant="outline"
        onClick={() => {
          void run(async (session) => {
            const result = await session.teammates.calendarOptions({
              ...key,
              limit: 100,
            });
            setOptions(result.items);
          });
        }}
      >
        <Trans>Choose calendar</Trans>
      </Button>
      {options?.length === 0 ? (
        <p>
          <Trans>Connect your work calendar first.</Trans>
        </p>
      ) : null}
      {options?.map((option) => {
        const id = connectionIdSchema.parse(option.connectionId);
        return (
          <div key={id} {...stylex.props(s.row)}>
            <strong>{option.label}</strong>
            {option.status === "available" ? (
              <Button
                disabled={busy}
                onClick={() => {
                  change({ ...key, share: id });
                }}
              >
                <Trans>Share availability</Trans>
              </Button>
            ) : (
              <>
                {option.status === "requested" && owner ? (
                  <Button
                    disabled={busy}
                    onClick={() => {
                      change({ ...key, include: id });
                    }}
                  >
                    <Trans>Include</Trans>
                  </Button>
                ) : null}
                {option.status === "active" ? (
                  <Trans>Included</Trans>
                ) : (
                  <Trans>Requested</Trans>
                )}
                <Button
                  disabled={busy}
                  variant="ghost"
                  onClick={() => {
                    change(
                      owner ? { ...key, remove: id } : { ...key, revoke: id }
                    );
                  }}
                >
                  <Trans>Remove</Trans>
                </Button>
              </>
            )}
          </div>
        );
      })}
      {owner ? (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => {
            void run(async () => {
              const link = new URL("/teammates", window.location.origin);
              link.searchParams.set("item", key.teammateId);
              await navigator.clipboard.writeText(link.href);
              setCopied(true);
            });
          }}
        >
          <Trans>Copy Desk link</Trans>
        </Button>
      ) : null}
      <output>
        {failure ?? (copied ? <Trans>Copied to clipboard</Trans> : null)}
      </output>
    </section>
  );
};
const ProfileFields = ({
  profile,
  update,
  busy,
}: {
  profile: Profile;
  update: (input: Input<"update">) => void;
  busy: boolean;
}) => {
  const [value, setValue] = useState({
    name: profile.name,
    hue: profile.hue,
    shape: profile.shape,
    role: profile.role,
  });
  return (
    <details>
      <summary>
        <Trans>Profile</Trans>
      </summary>
      <Appearance setup={value} setSetup={setValue} />
      <Button
        variant="outline"
        disabled={busy}
        onClick={() => {
          update({
            ...keyOf(profile),
            profile: {
              ...value,
              outsideMail: profile.management?.outsideMail ?? "off",
            },
          });
        }}
      >
        <Trans>Save profile</Trans>
      </Button>
    </details>
  );
};
const Details = ({ profile, people, viewer, books }: Props) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const refresh = useRefreshDesk();
  const { busy, run, failure } = useCoreAction();
  const history = usePages(
    books,
    async (api, cursor) => await api.playbook({ ...keyOf(profile), cursor })
  );
  const [book] = history.items;
  const { name } = profile;
  const [body, setBody] = useState(book?.body ?? "");
  const [newOwner, setNewOwner] = useState("");

  const [confirm, setConfirm] = useState<"delete" | "transfer">();
  const key = keyOf(profile);
  const update = (input: Input<"update">) => {
    void run(async (session) => {
      await session.teammates.update(input);
      await refresh(profile.teammateId);
    });
  };
  return (
    <section {...stylex.props(s.panel, s.stack)}>
      <strong>
        <Trans>Details</Trans>
      </strong>
      <p>
        <Trans>Owner</Trans>{" "}
        {people.find((person) => person.userId === profile.ownerId)?.name ??
          t`Needs a new owner`}
      </p>
      {book ? (
        <>
          <Backup
            profile={profile}
            people={people}
            update={update}
            busy={busy}
          />
          <Label style={s.field}>
            <Trans>Playbook</Trans>
            <Textarea
              onChange={(event) => {
                setBody(event.target.value);
              }}
              rows={5}
              value={body}
            />
          </Label>
          <Button
            disabled={busy || body === book.body}
            onClick={() => {
              void run(async (session) => {
                await session.teammates.savePlaybook({
                  ...key,
                  version: book.version,
                  body,
                });
                await refresh(profile.teammateId);
              });
            }}
            variant="outline"
          >
            <Trans>Save playbook</Trans>
          </Button>
          <details>
            <summary>
              <Trans>Version history</Trans>
            </summary>
            {history.items.map((entry) => (
              <p key={entry.version} {...stylex.props(s.body)}>
                {entry.version} · {entry.body}
              </p>
            ))}
            {history.button}
          </details>
        </>
      ) : null}
      {profile.rights.includes("calendar") && profile.ownerId !== null ? (
        <Calendars profile={profile} viewer={viewer} />
      ) : null}
      {profile.management ? (
        <>
          <ProfileFields busy={busy} update={update} profile={profile} />
          <Label style={s.field}>
            <Switch
              checked={profile.management.outsideMail === "review"}
              disabled={busy}
              onCheckedChange={(on) => {
                update({
                  ...key,
                  profile: {
                    name: profile.name,
                    role: profile.role,
                    hue: profile.hue,
                    shape: profile.shape,
                    outsideMail: on ? "review" : "off",
                  },
                });
              }}
            />
            <Trans>Allow outside email</Trans>
          </Label>
          <Button
            disabled={busy || profile.ownerId === null}
            onClick={() => {
              update({
                ...key,
                state: profile.state === "active" ? "paused" : "active",
              });
            }}
            variant="outline"
          >
            {profile.state === "active" ? t`Pause` : t`Resume`}
          </Button>
          {viewer.role === "admin" ? (
            <>
              <PersonPicker
                label={t`Change owner`}
                onChange={(value) => {
                  setNewOwner(value);
                  setConfirm(undefined);
                }}
                optional
                people={people.filter(
                  (person) => person.userId !== profile.ownerId
                )}
                value={newOwner}
              />
              {newOwner ? (
                <p>
                  <Trans>
                    The new owner will see all business history. This pauses the
                    teammate and removes the backup.
                  </Trans>
                </p>
              ) : null}
              <Button
                disabled={!newOwner || busy}
                onClick={() => {
                  if (confirm === "transfer") {
                    update({ ...key, ownerId: newOwner });
                  } else {
                    setConfirm("transfer");
                  }
                }}
                variant="outline"
              >
                {confirm === "transfer" ? t`Confirm transfer` : t`Change owner`}
              </Button>
            </>
          ) : null}
          {book ? <EraseContact profile={profile} /> : null}
          {confirm === "delete" ? (
            <p>
              <Trans>
                Delete {name} and all their work? You can’t undo this.
              </Trans>
            </p>
          ) : null}
          <Button
            disabled={busy}
            onClick={() => {
              if (confirm === "delete") {
                void run(async (session) => {
                  await session.teammates.erase(key);
                  await navigate({
                    to: "/teammates",
                    search: { view: "directory" },
                  });
                });
              } else {
                setConfirm("delete");
              }
            }}
            variant="outline"
          >
            {confirm === "delete" ? t`Confirm deletion` : t`Delete teammate`}
          </Button>
          {confirm ? (
            <Button
              onClick={() => {
                setConfirm(undefined);
              }}
              variant="ghost"
            >
              <Trans>Cancel</Trans>
            </Button>
          ) : null}
        </>
      ) : null}
      <p role="alert">{failure}</p>
    </section>
  );
};
export const Desk = (props: Props) => {
  const { profile } = props;
  const { items: threads, button } = usePages(
    props.threads,
    async (api, cursor) => await api.threads({ ...keyOf(profile), cursor })
  );
  const { t } = useLingui();
  const [picked, setPicked] = useState<string>();
  const [details, setDetails] = useState(false);
  const chosen = threads.find((item) => item.draftId === picked) ?? threads[0];
  const narrow = useNarrow();
  const conversation =
    narrow && picked !== undefined && chosen?.draftId === picked;
  if (narrow && details) {
    return (
      <>
        <Button
          variant="ghost"
          onClick={() => {
            setDetails(false);
          }}
        >
          <Trans>Back</Trans>
        </Button>
        <Details {...props} key={profile.generation} />
      </>
    );
  }

  return (
    <>
      <div {...stylex.props(s.row)}>
        {conversation ? (
          <Button
            variant="ghost"
            onClick={() => {
              setPicked(undefined);
            }}
          >
            <Trans>Back</Trans>
          </Button>
        ) : null}
        <Face {...profile} />
        <strong>{profile.role}</strong>
        {profile.state === "paused" ? t`Paused` : null}
        <Button
          onClick={() => {
            setDetails(!details);
          }}
          variant="outline"
        >
          {details ? t`Back` : t`Details`}
        </Button>
      </div>
      {details ? <Details {...props} key={profile.generation} /> : null}
      {profile.rights.includes("assign") && !conversation ? (
        <Assignment profile={profile} />
      ) : null}
      {profile.rights.includes("threads") ? (
        <div {...stylex.props(s.grid)}>
          {conversation ? null : (
            <section {...stylex.props(s.stack)}>
              <strong>
                <Trans>Needs approval</Trans>
              </strong>
              {threads.map((item) => (
                <Button
                  key={item.draftId}
                  onClick={() => {
                    setPicked(item.draftId);
                  }}
                  variant={
                    chosen?.draftId === item.draftId ? "secondary" : "ghost"
                  }
                >
                  {item.subject || t`Former member`}
                </Button>
              ))}
              {button}
              {chosen ? null : (
                <p>
                  <Trans>No drafts to review</Trans>
                </p>
              )}
            </section>
          )}
          {chosen && (!narrow || conversation) ? (
            <section {...stylex.props(s.panel)}>
              <DraftReview
                item={{ ...keyOf(profile), draftId: chosen.draftId }}
                key={chosen.draftId}
              />
            </section>
          ) : null}
        </div>
      ) : null}
    </>
  );
};
