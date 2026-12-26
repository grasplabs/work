import { describe, expect, it } from "vite-plus/test";

import { readStaffList } from "./read-staff-list.ts";

/** The names and teams read from a CSV file of `bytes`, or why it can't be. */
const read = async (bytes: Uint8Array<ArrayBuffer>) =>
  await readStaffList(new File([bytes], "staff.csv"), "Other", (list) => ({
    people: list.people.map(({ name }) => name),
    teams: list.teams.map(({ name }) => name),
  }));

/** A list with accents in its headings, a name and a team, as a French Excel saves it. */
const french = "Prénom;Nom;Équipe\r\nRenée;Lefèvre;Qualité\r\n";

/** `text` in Windows-1252, which has these letters where Unicode has them. */
const inWindows1252 = (text: string) =>
  Uint8Array.from(text, (letter) => letter.codePointAt(0) ?? 0);

describe("a staff list file", () => {
  it("reads the same from UTF-8 as from the Windows-1252 that Excel on Windows saves as plain CSV", async () => {
    const lefevre = { people: ["Renée Lefèvre"], teams: ["Qualité"] };

    expect([
      await read(new TextEncoder().encode(french)),
      await read(new TextEncoder().encode(`\u{FEFF}${french}`)),
      await read(inWindows1252(french)),
    ]).toStrictEqual([lefevre, lefevre, lefevre]);
  });

  it("says why it can't be read", async () => {
    expect([
      await read(new TextEncoder().encode("nothing here")),
      await read(new Uint8Array(10 * 1024 * 1024 + 1)),
    ]).toStrictEqual(["headings", "large"]);
  });
});
