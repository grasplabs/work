import { csvRows, StaffListError, staffListOf } from "./staff-list.ts";
import type { StaffList } from "./staff-list.ts";
import { XlsxError, xlsxMost, xlsxRows } from "./xlsx.ts";

// A staff list file as the setup takes one, on the company step and beside
// the leads: an Excel workbook, or a CSV file.

/** Why a staff list file can't be read. */
type StaffListProblem = StaffListError["reason"] | XlsxError["reason"];

const xlsxName = /\.xlsx$/iu;

/**
 * The text of a CSV file. Excel on Windows saves its plain "CSV" in
 * Windows-1252, not UTF-8: letters such as "é" are then no valid UTF-8.
 */
const textOf = (bytes: ArrayBuffer): string => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
};

/**
 * Who works where, from a staff list `file`, joined to what there is by
 * `join`; or why it could not be read. A file larger than a workbook may
 * be is refused before it is read, a CSV file too.
 */
export const readStaffList = async <T>(
  file: File,
  noTeam: string,
  join: (read: StaffList["roster"]) => T
): Promise<T | StaffListProblem> => {
  if (file.size > xlsxMost.bytes) {
    return "large";
  }
  try {
    const bytes = await file.arrayBuffer();
    const rows = xlsxName.test(file.name)
      ? await xlsxRows(bytes)
      : csvRows(textOf(bytes));
    return join(staffListOf(rows, noTeam).roster);
  } catch (error) {
    if (error instanceof StaffListError || error instanceof XlsxError) {
      return error.reason;
    }
    return "unreadable";
  }
};
