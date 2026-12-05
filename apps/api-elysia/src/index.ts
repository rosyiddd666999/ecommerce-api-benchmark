import { createApp } from "./app";

const port = Number(process.env.PORT ?? 3000);

const app = createApp().listen(port);

console.log(`API listening on http://localhost:${app.server?.port ?? port}`);
