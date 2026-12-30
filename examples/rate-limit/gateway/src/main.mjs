import { createServer } from "node:http";
import { loadConfig } from "./config.mjs";
import { createGateway } from "./gateway.mjs";

const config = loadConfig();
const gateway = createGateway({
  maxBytes: config.maxBytes,
  deliver: (message) => console.log(`${message.client}: ${message.body}`),
});

const server = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const answer = gateway.receive({ client: request.headers["x-client"], body: Buffer.concat(chunks).toString("utf8") });
  response.writeHead(answer.status, answer.headers).end(answer.text);
});

server.listen(config.port, "127.0.0.1", () => console.log(`The gateway listens on port ${server.address().port}.`));
