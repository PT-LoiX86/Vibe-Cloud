import http from "node:http";
import { createApp } from "./app.js";
import { env } from "./config/env.js";
import { startProvisioningWorker } from "./workers/provisioning.worker.js";
import { attachConsoleGateway } from "./config/console-gateway.js";

const server = http.createServer(createApp());

attachConsoleGateway(server);

server.listen(env.port, () => {
  console.log(`Vibe-Cloud API is listening on port ${env.port}`);
  startProvisioningWorker(3000);
});
