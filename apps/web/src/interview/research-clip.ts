// Apart from the recorder, so the research site's transport (tested in Node) can throw it.

/** The server refused a clip for good: `status` 429 says the interview's audio is full. */
export class ClipRefusedError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(status === 429 ? "Recording limit reached" : "Recording not saved");
    this.name = "ClipRefusedError";
    this.status = status;
  }
}
