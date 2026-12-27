import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";

export type BusHandler = (msg: any) => void;
/** Carries events between server instances. With no REDIS_URL it is a plain in-process call. */
export class Bus {
  readonly id = randomUUID();
  private pub?: Redis;
  private sub?: Redis;
  private handler: BusHandler = () => {};
  constructor(url: string, private channel = "krikbuzz:events") {
    if (!url) return;
    this.pub = new Redis(url, { maxRetriesPerRequest: 1 });
    this.sub = new Redis(url, { maxRetriesPerRequest: null });
    for (const c of [this.pub, this.sub]) c.on("error", (e: Error) => console.error("[redis]", e.message));
    this.sub.subscribe(this.channel).catch(() => {});
    this.sub.on("message", (_c: string, raw: string) => {
      const { from, msg } = JSON.parse(raw);
      if (from !== this.id) this.handler(msg); // we already delivered our own copy
    });
  }
  get redis() { return this.pub; }
  onMessage(h: BusHandler) { this.handler = h; }
  publish(msg: object) {
    this.handler(msg);
    this.pub?.publish(this.channel, JSON.stringify({ from: this.id, msg })).catch(() => {});
  }
  async close() { this.pub?.disconnect(); this.sub?.disconnect(); }
}
