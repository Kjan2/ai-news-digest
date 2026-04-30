import { serve } from "@hono/node-server";
import { createRuntime } from "./lib/runtime.js";
import { createApp } from "./routes/app.js";

const runtime = createRuntime();
const app = createApp(runtime);

serve(
  {
    fetch: app.fetch,
    port: runtime.env.port
  },
  (info) => {
    console.log(`AI News Digest listening on http://127.0.0.1:${info.port}`);
  }
);
