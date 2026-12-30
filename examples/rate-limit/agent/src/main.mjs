import { Outbox } from "./outbox.mjs";
import { send } from "./send.mjs";

const url = process.env.GATEWAY_URL ?? "http://127.0.0.1:8080/";
const count = Number(process.argv[2] ?? 5);

async function post(body) {
  const response = await fetch(url, { method: "POST", headers: { "x-client": "demo" }, body });
  return { status: response.status, headers: Object.fromEntries(response.headers), text: await response.text() };
}

const outbox = new Outbox((body) => send(body, { post }));
for (let i = 1; i <= count; i++) outbox.add(`message ${i}`);
await outbox.flush();
console.log(`The gateway accepted ${count} messages.`);
