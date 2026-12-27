import * as webpush from "web-push";
import type { Db } from "./db.js";
import { putSetting, setting } from "./store.js";
import { config } from "./config.js";
import type { Ball } from "./types.js";

/** Wicket alerts through the Web Push standard. Keys come from env, or are made once and kept in the database. */
export class Push {
  publicKey = "";
  constructor(private db: Db) {}
  async init() {
    let keys = config.vapid.publicKey && config.vapid.privateKey ? config.vapid : (await setting(this.db, "vapid"))?.value;
    if (!keys) { keys = webpush.generateVAPIDKeys(); await putSetting(this.db, "vapid", keys); }
    webpush.setVapidDetails("mailto:admin@example.com", keys.publicKey, keys.privateKey);
    this.publicKey = keys.publicKey;
  }
  async wicket(b: Ball) {
    const rows = await this.db.query("SELECT endpoint, sub FROM push_subs WHERE match_id = $1 AND created_at > now() - interval '2 hours'", [b.matchId]);
    const payload = JSON.stringify({ title: `Wicket! ${b.battingTeam} ${b.score.runs}/${b.score.wickets}`, body: b.commentary, tag: `wicket-${b.matchId}` });
    await Promise.all(rows.map((r) => webpush.sendNotification(r.sub, payload, { TTL: 60, urgency: "high" }).catch((e: any) => {
      if (e.statusCode === 404 || e.statusCode === 410) return this.db.query("DELETE FROM push_subs WHERE endpoint = $1", [r.endpoint]);
      return undefined;
    })));
  }
}
