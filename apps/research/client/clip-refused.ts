// Apart from the recorder, so the research site's transport (tested in Node) can throw it.

/** The server refused a clip for good. Older Workers report full recordings with 429. */
export class ClipRefusedError extends Error {
  readonly status: number;
  static isFull(status: number) {
    return status === 422 || status === 429;
  }
  constructor(status: number) {
    super(
      ClipRefusedError.isFull(status)
        ? "Recording limit reached"
        : "Recording not saved"
    );
    this.name = "ClipRefusedError";
    this.status = status;
  }
}
