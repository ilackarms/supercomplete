/** The two sides of the socket send one JSON object on each line. */
import type { Socket } from "node:net";
import { StringDecoder } from "node:string_decoder";
import { parseObject, type Raw } from "./json";

const MAX_LINE = 5_000_000;

export function sendLine(socket: Socket, message: object): void {
  if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`);
}

/** Calls `onMessage` for each complete line. A line that is not a JSON object closes the connection. */
export function readLines(socket: Socket, onMessage: (message: Raw) => void): void {
  const decoder = new StringDecoder("utf8");
  // A long line comes in many pieces. Joining them one time keeps that fast.
  let pieces: string[] = [];
  let size = 0;
  socket.on("data", (chunk: Buffer) => {
    const parts = decoder.write(chunk).split("\n");
    for (let i = 0; i < parts.length; i++) {
      pieces.push(parts[i]!);
      size += parts[i]!.length;
      if (size > MAX_LINE) return void socket.destroy();
      if (i === parts.length - 1) break;
      const message = parseObject(pieces.join(""));
      pieces = [];
      size = 0;
      if (!message) return void socket.destroy();
      onMessage(message);
    }
  });
}
