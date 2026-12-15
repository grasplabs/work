// Both inputs run on the same render clock. Leave the output silent.
declare const AudioWorkletProcessor: new () => { readonly port: MessagePort };
declare const sampleRate: number;
declare const registerProcessor: (
  name: string,
  processor: typeof ResearchAudio
) => void;

class ResearchAudio extends AudioWorkletProcessor {
  #person = new Float32Array(Math.round(sampleRate / 50));
  #agent = new Float32Array(this.#person.length);
  #filled = 0;
  #pending = 0;

  constructor() {
    super();
    this.port.addEventListener("message", () => {
      this.#pending -= 1;
    });
    this.port.start();
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const person = inputs[0]?.[0];
    const agent = inputs[1]?.[0];
    const frames = outputs[0]?.[0]?.length ?? 0;
    for (let frame = 0; frame < frames; frame += 1) {
      this.#person[this.#filled] = person?.[frame] ?? 0;
      this.#agent[this.#filled] = agent?.[frame] ?? 0;
      this.#filled += 1;
      if (this.#filled === this.#person.length) {
        // Never queue more than five seconds behind a stalled page.
        if (this.#pending >= 250) {
          throw new Error("Recording stalled");
        }
        // Handed over, not copied: each batch fills buffers of its own.
        const theirs = this.#person;
        const his = this.#agent;
        const size = theirs.length;
        this.port.postMessage([theirs, his], [theirs.buffer, his.buffer]);
        this.#person = new Float32Array(size);
        this.#agent = new Float32Array(size);
        this.#pending += 1;
        this.#filled = 0;
      }
    }
    return true;
  }
}

registerProcessor("research-audio", ResearchAudio);
