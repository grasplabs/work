/** A person as they are known in Souls. */
export interface Person {
  userId: string;
  name: string;
  /** What tells two of one name apart; none where this reader may not see it. */
  email: string | null;
  teamNames: string[];
}

/** Someone to choose: with what tells them apart, as far as it was read. */
export type Whom = Pick<Person, "name" | "userId"> &
  Partial<Pick<Person, "email" | "teamNames">>;
