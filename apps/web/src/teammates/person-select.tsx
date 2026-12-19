import type { List } from "@grasp-os/shared/teammates";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";

import type { Person } from "./company.tsx";
import { usePages } from "./pages.tsx";

/** Everyone who can be chosen, read a page at a time. */
export const usePeople = (people: List<Person>) =>
  usePages(
    people,
    ({ userId }) => userId,
    async (api, cursor) => await api.people({ cursor, limit: 100 })
  );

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
  chosen: { userId: string; name: string } | null;
  /** What choosing nobody is called; left out, somebody is always chosen. */
  none?: string;
  /** Those who can't be chosen. */
  without?: readonly (string | null)[];
  disabled?: boolean;
  onChoose: (person: { userId: string; name: string } | null) => void;
}) => {
  const { items, button } = usePeople(people);
  const listed = items.filter(
    ({ userId }) => without?.includes(userId) !== true
  );
  const all =
    chosen === null || listed.some(({ userId }) => userId === chosen.userId)
      ? listed
      : [chosen, ...listed];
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
        {all.map(({ userId, name }) => (
          <NativeSelectOption key={userId} value={userId}>
            {name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {button}
    </>
  );
};
