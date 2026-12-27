import { config } from "./config.js";
import { createApp } from "./app.js";
const app = await createApp();
app.server.listen(config.port, () => console.log(`Krikbuzz Live on http://localhost:${config.port} (${app.db.kind})`));
let closing = false;
for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => {
  if (closing) return; closing = true;
  setTimeout(() => process.exit(1), 8000).unref();
  void app.close().then(() => process.exit(0));
});
process.on("unhandledRejection", (e) => console.error("[unhandled]", e));
