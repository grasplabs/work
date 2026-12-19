import type { List } from "@grasp-os/shared/teammates";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";

import { usePeopleApart } from "../people/people-apart.ts";
import type { Person } from "./company.tsx";
import { usePages } from "./pages.tsx";
import type { Whom } from "./whom.ts";

/** Everyone who can be chosen, read a page at a time. */
export const usePeople = (people: List<Person>) =>
  usePages(
    people,
    ({ userId }) => userId,
    async (api, cursor) => await api.people({ cursor, limit: 100 })
  );

/**
 * A person in a list to choose from, told apart from a namesake before they
 * are given anything: by their address for who may read it, else by their
 * team and, as in every list of people, the end of their ID.
 */
const inList = (
  { name, email, teamNames }: Whom,
  apart: string | undefined
): string =>
  [name, ...(typeof email === "string" ? [email] : [teamNames?.[0], apart])]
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
  people: List<Person>;
  chosen: Whom | null;
  /** What choosing nobody is called; left out, somebody is always chosen. */
  none?: string;
  /** Those who can't be chosen. */
  without?: readonly (string | null)[];
  disabled?: boolean;
  onChoose: (person: Whom | null) => void;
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
  return (
    <>
      <NativeSelect
        aria-label={label}
        disabled={disabled}
        id={id}
        onChange={({ target }) => {
          onChoose(all.find(({ userId }) => userId === target.value) ?? null);
        }}
        value={chosen?.userId ?? ""}
      >
        {none === undefined ? null : (
          <NativeSelectOption value="">{none}</NativeSelectOption>
        )}
        {all.map((person) => (
          <NativeSelectOption key={person.userId} value={person.userId}>
            {inList(
              person,
              apart.hint({ id: person.userId, name: person.name })
            )}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {button}
    </>
  );
};
