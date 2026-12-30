/** Holds messages until the gateway accepts them. */
export class Outbox {
  #waiting = [];
  #send;

  /** @param {(body: string) => Promise<void>} send It rejects when the message cannot be sent. */
  constructor(send) {
    this.#send = send;
  }

  add(body) {
    this.#waiting.push(body);
  }

  get size() {
    return this.#waiting.length;
  }

  /** Sends everything that waits. */
  async flush() {
    const bodies = this.#waiting;
    this.#waiting = [];
    await Promise.all(bodies.map((body) => this.#send(body)));
  }
}
