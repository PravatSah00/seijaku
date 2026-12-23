import { app } from "./app.js";
import { env } from "./config.js";

import { startAbandonedCartScheduler } from "./lib/scheduler/index.js";

app.listen(env.PORT, () => {
  console.log(`Seijaku backend listening on http://localhost:${env.PORT}`);
  startAbandonedCartScheduler();
});
