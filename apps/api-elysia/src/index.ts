import { createApp } from "./app";
import { ConfigValidationError, loadConfig } from "./config/env";

let config: ReturnType<typeof loadConfig>;
try {
  config = loadConfig();
} catch (error) {
  if (error instanceof ConfigValidationError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}

const app = createApp().listen(config.port);

console.log(
  `API (${config.nodeEnv}) listening on http://localhost:${app.server?.port ?? config.port}`,
);
