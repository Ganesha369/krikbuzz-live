import type { Redis } from "ioredis";
/** Sliding window. Returns 0 if allowed, otherwise milliseconds to wait. Shared across instances via Redis. */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(private name: string, private max: number, private windowMs: number, private redis?: Redis) {
    setInterval(() => { const cut = Date.now() - windowMs; for (const [k, v] of this.hits) if ((v[v.length - 1] ?? 0) < cut) this.hits.delete(k); }, 60_000).unref();
  }
  async hit(key: string, now = Date.now()): Promise<number> {
    if (this.redis) {
      try {
        return Number(await this.redis.eval(LUA, 1, `rl:${this.name}:${key}`, now, this.windowMs, this.max, `${now}:${Math.random()}`));
      } catch { /* Redis is down: fall through to the local window */ }
    }
    const recent = (this.hits.get(key) ?? []).filter((t) => t > now - this.windowMs);
    if (recent.length >= this.max) { this.hits.set(key, recent); return recent[0]! + this.windowMs - now; }
    recent.push(now);
    this.hits.set(key, recent);
    return 0;
  }
}
const LUA = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1] - ARGV[2])
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[3]) then
  local o = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  return math.ceil(o[2] + ARGV[2] - ARGV[1])
end
redis.call('ZADD', KEYS[1], ARGV[1], ARGV[4])
redis.call('PEXPIRE', KEYS[1], ARGV[2])
return 0`;
