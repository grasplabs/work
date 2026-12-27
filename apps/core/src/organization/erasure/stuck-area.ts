/**
 * An area of an erasure that waits on something that normally finishes by
 * itself, for longer than it may take
 * (src/organization/erasure/person-erasure.ts). `known` once a failure of the
 * area was counted and logged since it grew stuck.
 */
export class StuckAreaError extends Error {
  readonly known: boolean;

  constructor(message: string, known: boolean) {
    super(message);
    this.name = "StuckAreaError";
    this.known = known;
  }
}
