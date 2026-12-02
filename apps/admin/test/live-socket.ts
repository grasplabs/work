/**
 * The socket a page opens to hear what changed (src/admin/live.tsx), as
 * the test plays the admin's end of it: it opens when the test says
 * (`open`), and tells what the test says (`tell`). Never on the network.
 */
export class FakeLiveSocket extends EventTarget {
  /** Every socket the pages opened, the newest last. */
  static opened: FakeLiveSocket[] = [];

  readonly url: string;

  constructor(url: string | URL) {
    super();
    this.url = String(url);
    FakeLiveSocket.opened.push(this);
  }

  /** The admin takes it. */
  open(): void {
    this.dispatchEvent(new Event("open"));
  }

  /** The admin tells it `topic`. */
  tell(topic: string): void {
    this.dispatchEvent(new MessageEvent("message", { data: topic }));
  }

  /** It drops, or the page closes it. */
  close(): void {
    this.dispatchEvent(new CloseEvent("close"));
  }
}
