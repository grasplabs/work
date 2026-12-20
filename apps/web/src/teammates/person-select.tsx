import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";

import { usePeopleApart } from "../people/people-apart.ts";
import type { Person } from "./company.tsx";
import { usePages } from "./pages.tsx";
import type { Listed } from "./pages.tsx";
import type { Whom } from "./whom.ts";

/** Everyone who can be chosen, read a page at a time. */
export const usePeople = (people: Listed<Person>) =>
  usePages(
    people,
    ({ userId }) => userId,
    async (api, cursor) => await api.people({ cursor, limit: 100 })
  );

/**
 * A person in a list to choose from, told apart from a namesake before they
 * are given anything: by their address for who may read it, else by their
 * team, and as in every list of people by the end of their ID, which is
 * what someone who may not read addresses asks an admin about.
 */
const inList = (
  { name, email, teamNames }: Whom,
  apart: string | undefined
): string =>
  [name, typeof email === "string" ? email : teamNames?.[0], apart]
    .filter((each) => each !== undefined)
    .join(" · ");

/** One person, chosen from everyone; who is chosen already is always among them. */
export const PersonSelect = ({
  id,
  label,
  people,
  chosen,
  none,
  without,
  disabled = false,
  onChoose,
}: {
  id?: string;
  /** Its name, where no label stands beside it. */
  label?: string;
  people: Listed<Person>;
  chosen: Whom | null;
  /** What choosing nobody is called; left out, somebody is always chosen. */
  none?: string;
  /** Those who can't be chosen. */
  without?: readonly (string | null)[];
  disabled?: boolean;
  /** `told`: the person's name, with what tells them from a namesake where there is one; `byId`: nothing but their ID does. */
  onChoose: (person: Whom | null, told: string, byId: boolean) => void;
}) => {
  const { items, button } = usePeople(people);
  const listed = items.filter(
    ({ userId }) => without?.includes(userId) !== true
  );
  const all =
    chosen === null || listed.some(({ userId }) => userId === chosen.userId)
      ? listed
      : [chosen, ...listed];
  const apart = usePeopleApart(
    all.map(({ userId, name }) => ({ id: userId, name }))
  );
  const hintOf = ({ userId, name }: Whom) => apart.hint({ id: userId, name });
  return (
    <>
      <NativeSelect
        aria-label={label}
        disabled={disabled}
        id={id}
        onChange={({ target }) => {
          const person =
            all.find(({ userId }) => userId === target.value) ?? null;
          const hint = person === null ? undefined : hintOf(person);
          onChoose(
            person,
            person === null || hint === undefined
              ? (person?.name ?? "")
              : inList(person, hint),
            hint !== undefined &&
              typeof person?.email !== "string" &&
              all.some(
                (other) =>
                  other.userId !== person?.userId &&
                  hintOf(other) !== undefined &&
                  other.name === person?.name &&
                  other.teamNames?.[0] === person.teamNames?.[0]
              )
          );
        }}
        value={chosen?.userId ?? ""}
      >
        {none === undefined ? null : (
          <NativeSelectOption value="">{none}</NativeSelectOption>
        )}
        {all.map((person) => (
          <NativeSelectOption key={person.userId} value={person.userId}>
            {inList(person, hintOf(person))}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {button}
    </>
  );
};
