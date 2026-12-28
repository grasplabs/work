import { roleSchema } from "@grasp-os/shared/roles";
import { Button } from "@grasp-os/ui/components/button";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandList,
} from "@grasp-os/ui/components/command";
import type { CommandItemData } from "@grasp-os/ui/components/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import { CircleUserIcon, Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import type { ReactElement } from "react";

import type { Session } from "../core/core.ts";
import { choiceFace } from "../drafts/share-access.tsx";
import { formatNumber } from "../format.ts";
import { roleLabel } from "../labels.ts";
import { usePeopleApart } from "./people-apart.ts";

// The organization's people, teams and roles, to name who answers a
// workflow's decision: roles too, as a decision sent to a role
// (`role:admin`) is answered only by a binding that names that role. One
// button opens a list to search, people, teams and roles apart, leaving
// out those picked already. Who may be picked is core's to decide; the
// list is whoever the page offers. A workflow's start names the same
// subjects (`subjectKey`) through its own Combobox (start-run.tsx). Drawn
// as an App's "Add a connector" (apps/app-integrations.tsx), its faces as
// Share access's (drafts/share-access.tsx).

/** Who can be added: the organization's people and teams. */
export interface PeopleAndTeams {
  people: { id: string; name: string; email?: string }[];
  teams: { id: string; name: string }[];
}

/** One person, team or role picked, by the key a list holds it under. */
export interface PickedSubject {
  type: "person" | "team" | "role";
  id: string;
  /** As the list named them: a person told apart from a namesake. */
  name: string;
}

/**
 * The key a person, team or role is held under: `person:<id>`,
 * `team:<id>` or `role:<role>`, as a decision names its deciders.
 */
export const subjectKey = ({ type, id }: Pick<PickedSubject, "type" | "id">) =>
  `${type}:${id}`;

/** The organization's members and teams, each by name. */
export const readPeopleAndTeams = async (
  session: Session
): Promise<PeopleAndTeams> => {
  const [members, teams] = await Promise.all([
    session.members.list(),
    session.organization.teams(),
  ]);
  return {
    people: members
      .map(({ userId, name, email }) => ({ id: userId, name, email }))
      .toSorted((a, b) => a.name.localeCompare(b.name)),
    teams: teams.toSorted((a, b) => a.name.localeCompare(b.name)),
  };
};

/**
 * Whether `words` hold what was typed, as typed, never letter by letter:
 * "Eva" never finds "Wouter van den Berg". Damsko's Command filters
 * letter by letter only, so the list is filtered here.
 */
const holdsTyped = (words: readonly string[], typed: string): boolean =>
  words.join(" ").toLowerCase().includes(typed.trim().toLowerCase());

/** Whether what was typed is the whole of `name`. */
const isWhole = (name: string, typed: string): boolean =>
  name.trim().toLowerCase() === typed.trim().toLowerCase();

/**
 * The most people the list draws: a large organization's thousands would
 * take the page a moment, and be too many to look through. Its heading
 * says there are more, and typing finds them: whoever's whole name is typed
 * comes first, and all of them beside these, as a name inside many others
 * ("Li") leaves nothing more to type.
 */
const drawnAtOnce = 50;

/** One subject the list offers: what it picks, and the words it is found by. */
interface Offer {
  subject: PickedSubject;
  words: string[];
  item: CommandItemData;
}

const offer = (
  subject: PickedSubject,
  words: string[],
  item: Omit<CommandItemData, "value">
): Offer => ({
  subject,
  words,
  item: { ...item, value: subjectKey(subject) },
});

/**
 * The button that picks someone, and its list of the people, teams and
 * roles not held yet. `candidates` is null while they're read.
 */
export const PeopleTeamsPicker = ({
  label,
  candidates,
  holding,
  disabled,
  trigger,
  onOpen,
  onPick,
}: {
  label: string;
  candidates: PeopleAndTeams | null;
  /** The keys of everyone held now (`subjectKey`), left out of the list. */
  holding: ReadonlySet<string>;
  disabled: boolean;
  /** The button that opens it, where the page has one of its own: whoever is picked, to pick another. */
  trigger?: ReactElement;
  /** When the list opens: the moment to read the candidates, if the page reads them then. */
  onOpen?: () => void;
  onPick: (subject: PickedSubject) => void;
}) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  // Told apart from a namesake already held too.
  const apart = usePeopleApart(candidates?.people ?? []);
  const people = (candidates?.people ?? []).map((person) => {
    const hint = apart.hint(person);
    return offer(
      { type: "person", id: person.id, name: apart.named(person) },
      [person.name, person.email ?? "", hint ?? ""],
      {
        label: person.name,
        media: choiceFace({ name: person.name, kind: "person" }),
        ...(hint === undefined ? {} : { description: hint }),
      }
    );
  });
  const teams = (candidates?.teams ?? []).map((team) =>
    offer({ type: "team", id: team.id, name: team.name }, [team.name], {
      label: team.name,
      media: choiceFace({ name: team.name, kind: "team" }),
    })
  );
  const roles =
    candidates === null
      ? []
      : roleSchema.options.map((role) => {
          const name = roleLabel(role);
          return offer({ type: "role", id: role, name }, [name], {
            label: t`Everyone with the ${name} role`,
            icon: CircleUserIcon,
          });
        });
  const shown = (offers: Offer[]): Offer[] =>
    offers.filter(
      ({ subject, words }) =>
        !holding.has(subjectKey(subject)) && holdsTyped(words, typed)
    );
  const found = shown(people);
  const isNamed = ({ item }: Offer) => isWhole(item.label, typed);
  const drawn = [
    ...found.filter((each) => isNamed(each)),
    ...found.filter((each) => !isNamed(each)).slice(0, drawnAtOnce),
  ];
  const first = formatNumber(drawn.length);
  const total = formatNumber(found.length);
  const groups = [
    {
      label:
        found.length > drawn.length
          ? t`People, first ${first} of ${total}`
          : t`People`,
      offers: drawn,
    },
    { label: t`Teams`, offers: shown(teams) },
    { label: t`Roles`, offers: shown(roles) },
  ].filter(({ offers }) => offers.length > 0);
  const byKey = new Map(
    groups.flatMap(({ offers }) =>
      offers.map(({ subject }) => [subjectKey(subject), subject] as const)
    )
  );
  const search = t`Search people, teams and roles`;
  return (
    <Popover
      onOpenChange={(next: boolean) => {
        setOpen(next);
        setTyped("");
        if (next) {
          onOpen?.();
        }
      }}
      open={open}
    >
      <PopoverTrigger asChild>
        {trigger ?? (
          <Button disabled={disabled} size="sm" variant="outline">
            <Icon icon={PlusIcon} />
            {label}
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent align={trigger === undefined ? "end" : "start"}>
        <Command
          filter={false}
          inputValue={typed}
          items={groups.map(({ label: heading, offers }) => ({
            type: "group" as const,
            label: heading,
            items: offers.map(({ item }) => item),
          }))}
          loading={candidates === null}
          onAction={(value) => {
            const subject = byKey.get(value);
            setOpen(false);
            if (subject !== undefined) {
              onPick(subject);
            }
          }}
          onInputValueChange={setTyped}
        >
          <CommandInput aria-label={search} placeholder={search} />
          <CommandEmpty>{t`Nobody else to add.`}</CommandEmpty>
          <CommandList />
        </Command>
      </PopoverContent>
    </Popover>
  );
};
