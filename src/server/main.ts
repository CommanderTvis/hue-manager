import { startApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { log } from "./log.ts";

const app = await startApp(loadConfig());

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    log.info(`Received ${signal}, shutting down`);
    app.stop().finally(() => process.exit(0));
  });
}
