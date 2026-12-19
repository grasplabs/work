import type { Person } from "./company.tsx";

/** Someone to choose: with what tells them apart, as far as it was read. */
export type Whom = Pick<Person, "name" | "userId"> &
  Partial<Pick<Person, "email" | "teamNames">>;
