/** The gateway did not accept a message. */
export class SendError extends Error {
  constructor(message, status) {
    super(message);
    this.name = "SendError";
    this.status = status;
  }
}

const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Sends one message to the gateway.
 *
 * @param {string} body
 * @param {{
 *   post: (body: string) => Promise<{ status: number, headers: Record<string, string>, text: string }>,
 *   sleep?: (ms: number) => Promise<void>,
 *   maxTries?: number,
 * }} options `maxTries` is the largest number of calls to `post` for one message.
 */
export async function send(body, { post, sleep = sleepMs, maxTries = 5 }) {
  const answer = await post(body);
  if (answer.status !== 202) throw new SendError(answer.text, answer.status);
}
