import { createApp } from "./app";
import { loadConfig } from "./config";
import { createDatabase } from "./db";
import { createLogger } from "./infra/logger";
import { Hono } from "hono";
import { pilotWebAssets, redirectLegacyInvitation } from "./web";

const config = loadConfig();
const logger = createLogger(config.LOG_LEVEL);
const db = createDatabase(config);
const app = createApp({ config, db, logger });
const server = new Hono();
server.get("/invitations", redirectLegacyInvitation);
server.get("/pos", pilotWebAssets);
server.get("/pos/*", pilotWebAssets);
server.route("/", app);

Bun.serve({
  hostname: config.HOST,
  port: config.PORT,
  fetch: server.fetch
});

logger.info("server_started", {
  host: config.HOST,
  port: config.PORT,
  environment: config.NODE_ENV
});
