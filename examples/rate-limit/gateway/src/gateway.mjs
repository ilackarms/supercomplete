/**
 * Decides what happens to one message.
 *
 * @typedef {{ client?: string, body?: string }} Message
 * @typedef {{ status: number, headers?: Record<string, string>, text: string }} Answer
 *
 * A limiter gets the client of each message.
 * `waitMs` is the time until a message of this client can pass. It is 0 when `allowed` is true.
 * @typedef {{ check(client: string): { allowed: boolean, waitMs: number } }} Limiter
 */

/** Lets every message pass. */
export const noLimit = { check: () => ({ allowed: true, waitMs: 0 }) };

/**
 * @param {{ deliver: (message: Message) => void, maxBytes?: number, limiter?: Limiter }} options
 */
export function createGateway({ deliver, maxBytes = 65536, limiter = noLimit }) {
  return {
    /** @param {Message} message @returns {Answer} */
    receive(message) {
      if (!message.client) return { status: 400, text: "The client name is missing." };
      if (Buffer.byteLength(message.body ?? "") > maxBytes) return { status: 413, text: "The message is too large." };

      deliver(message);
      return { status: 202, text: "Accepted." };
    },
  };
}
