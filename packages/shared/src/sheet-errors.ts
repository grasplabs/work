/** What a formula comes to where it has no value, as Excel writes it. */
export type SheetErrorCode =
  | "#CIRCULAR!"
  | "#DIV/0!"
  | "#N/A"
  | "#NAME?"
  | "#NUM!"
  | "#REF!"
  | "#VALUE!";

/** Why a formula can't be read, in words for the agent that wrote it. */
export class FormulaError extends Error {
  readonly code: SheetErrorCode;

  constructor(code: SheetErrorCode, message: string) {
    super(message);
    this.name = "FormulaError";
    this.code = code;
  }
}
