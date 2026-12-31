/** The side of VS Code: answers the commands of `pair`, and keeps the events until a `pair wait` has printed them. */
import * as fs from "node:fs";
import * as net from "node:net";
import type { Raw } from "./json";
import { asText } from "./json";
import { readLines, sendLine } from "./lines";

export const EVENT_TYPES = ["started", "message", "suggest", "next", "finished"] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** Something that the student did. The numbers go up for the whole session. */
export type PairEvent = { number: number; time: string; type: EventType } & Record<string, unknown>;

/**
 * "listening": a `pair wait` runs. "working": the agent did something in the last minutes.
 * "quiet": it did not, but nothing says that it is gone. "away": its `pair wait` stopped, or it never came.
 */
export type LinkStatus = "listening" | "working" | "quiet" | "away";

/** Events that come this close together arrive together. A message does not wait. */
const TOGETHER_MS = 300;
/** A `pair wait` that got events must print them in this time. After that, another one gets them. */
const PRINT_MS = 10_000;
export const QUIET_MS = 180_000;

export class Events {
  private last: number;

  constructor(
    private waiting: PairEvent[],
    last: number,
    private readonly save: (waiting: PairEvent[], last: number) => void,
  ) {
    this.last = Math.max(last, ...waiting.map((e) => e.number));
  }

  add(type: EventType, data: Record<string, unknown>): void {
    this.waiting.push({ number: ++this.last, time: new Date().toISOString(), type, ...data });
    this.save(this.waiting, this.last);
  }

  /** The events up to this number are printed. */
  printed(upTo: number): void {
    this.waiting = this.waiting.filter((e) => e.number > upTo);
    this.save(this.waiting, this.last);
  }

  get all(): readonly PairEvent[] {
    return this.waiting;
  }
}

export interface LinkOptions {
  socket: string;
  events: Events;
  /** True when these events end a `pair wait`. If not, they come together with the next ones. */
  wakes(events: readonly PairEvent[]): boolean;
  /** Answers each command except `wait`. An error goes to the agent as text. */
  run(command: string, input: Raw): Promise<object> | object;
  onStatus(status: LinkStatus): void;
}

export class Link {
  private readonly server = net.createServer((socket) => this.accept(socket));
  private readonly sockets = new Set<net.Socket>();
  private waiter: net.Socket | undefined;
  /** Events that went to a `pair wait` that did not confirm them yet. */
  private sent: { to: net.Socket; upTo: number; timer: NodeJS.Timeout } | undefined;
  private together: NodeJS.Timeout | undefined;
  private quiet: NodeJS.Timeout | undefined;
  private isEnded = false;
  status: LinkStatus = "away";

  constructor(private readonly options: LinkOptions) {}

  /** Fails when another window already has this session. */
  async listen(): Promise<void> {
    const { socket } = this.options;
    if (await isAlive(socket)) throw new Error("Another window has this session open.");
    fs.rmSync(socket, { force: true });
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(socket, resolve);
    });
    fs.chmodSync(socket, 0o600);
  }

  emit(type: EventType, data: Record<string, unknown> = {}): void {
    this.options.events.add(type, data);
    if (type === "message") return this.deliver();
    clearTimeout(this.together);
    this.together = setTimeout(() => this.deliver(), TOGETHER_MS);
  }

  /** The agent ended the session. A `pair wait` ends too. */
  end(): void {
    this.isEnded = true;
    if (this.waiter && this.waiter !== this.sent?.to) this.dismiss(this.waiter, { ended: true });
  }

  /** The agent opened the session again. */
  resume(): void {
    this.isEnded = false;
  }

  close(): void {
    clearTimeout(this.together);
    clearTimeout(this.quiet);
    clearTimeout(this.sent?.timer);
    // Without a word, so that a `pair wait` tries to connect again after a reload.
    for (const socket of this.sockets) socket.destroy();
    this.server.close();
  }

  private accept(socket: net.Socket): void {
    this.sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => {
      this.sockets.delete(socket);
      this.gone(socket);
    });
    readLines(socket, (message) => {
      if (typeof message.printed === "number") return this.confirmed(socket, message.printed);
      if (message.bye === true) return this.over(socket);
      const command = asText(message.command);
      if (command === "wait") return this.wait(socket);
      void this.answer(socket, command, message);
    });
  }

  private async answer(socket: net.Socket, command: string, message: Raw): Promise<void> {
    this.sign();
    try {
      sendLine(socket, { ok: true, ...(await this.options.run(command, message)) });
    } catch (error) {
      sendLine(socket, { ok: false, problem: (error as Error).message });
    }
    socket.end();
  }

  // ---- pair wait ----

  private wait(socket: net.Socket): void {
    if (this.isEnded) return this.dismiss(socket, { ended: true });
    const old = this.waiter;
    this.waiter = socket;
    if (old && old !== this.sent?.to) this.dismiss(old, { replaced: true });
    this.setStatus("listening");
    this.deliver();
  }

  private dismiss(socket: net.Socket, reason: { ended: true } | { replaced: true }): void {
    if (this.waiter === socket) this.waiter = undefined;
    sendLine(socket, reason);
    socket.end();
  }

  /** Ends the `pair wait` when there are events that wake the agent. */
  deliver(): void {
    if (this.options.wakes(this.options.events.all)) this.send();
  }

  private send(): void {
    const events = this.options.events.all;
    // While another `pair wait` prints, nobody knows yet which events are left.
    if (!this.waiter || this.sent || events.length === 0) return;
    clearTimeout(this.together);
    const to = this.waiter;
    this.sent = { to, upTo: events[events.length - 1]!.number, timer: setTimeout(() => to.destroy(), PRINT_MS) };
    sendLine(to, { events });
  }

  private confirmed(socket: net.Socket, upTo: number): void {
    if (this.sent?.to !== socket) return;
    this.options.events.printed(Math.min(upTo, this.sent.upTo));
    this.left(socket);
  }

  /** The time of a `pair wait` is over. It gets the events that wait, also when they do not wake the agent. */
  private over(socket: net.Socket): void {
    if (this.waiter === socket) this.send();
    if (this.sent?.to !== socket) this.left(socket);
  }

  /** A `pair wait` ended as it should: it printed events, or its time was over. */
  private left(socket: net.Socket): void {
    if (this.waiter === socket) this.waiter = undefined;
    this.release(socket);
    if (!this.waiter) this.sign();
    socket.end();
  }

  /** A connection closed. For a `pair wait`, that means that somebody stopped it. */
  private gone(socket: net.Socket): void {
    if (this.waiter === socket) {
      this.waiter = undefined;
      this.setStatus("away");
    }
    this.release(socket);
  }

  private release(socket: net.Socket): void {
    if (this.sent?.to !== socket) return;
    clearTimeout(this.sent.timer);
    this.sent = undefined;
    this.deliver();
  }

  // ---- What the student sees about the agent ----

  private sign(): void {
    if (this.waiter) return;
    this.setStatus("working");
    this.quiet = setTimeout(() => this.setStatus("quiet"), QUIET_MS);
  }

  private setStatus(status: LinkStatus): void {
    clearTimeout(this.quiet);
    if (this.status === status) return;
    this.status = status;
    this.options.onStatus(status);
  }
}

/** True when a window answers on this socket. */
export function isAlive(socket: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.connect(socket, () => {
      probe.destroy();
      resolve(true);
    });
    probe.on("error", () => resolve(false));
  });
}
