import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import { env, isAllowedOrigin } from "./config/env.js";
import { attachUser, verifyCsrf } from "./middleware/auth.middleware.js";
import authRoutes from "./routes/auth.routes.js";
import catalogRoutes from "./routes/catalog.routes.js";
import vmsRoutes from "./routes/vms.routes.js";
import adminRoutes from "./routes/admin.routes.js";
import { sessionMiddleware } from "./config/session.js";

const frontendDistDir = fileURLToPath(
  new URL("../../frontend/dist", import.meta.url),
);

export function createApp() {
  const app = express();

  app.set("trust proxy", 1);

  app.use(helmet());
  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || isAllowedOrigin(origin)) {
          return callback(null, true);
        }
        return callback(new Error("Origin not allowed by CORS"));
      },
      credentials: true,
    }),
  );
  app.use(express.json({ limit: "256kb" }));

  app.use(sessionMiddleware);

  app.use(attachUser);
  app.use("/api", verifyCsrf);

  app.get("/api/health", (req, res) => {
    res.json({ status: "ok", timestamp: new Date().toISOString() });
  });

  app.use("/api/auth", authRoutes);
  app.use("/api", catalogRoutes);
  app.use("/api", vmsRoutes);
  app.use("/api", adminRoutes);

  if (fs.existsSync(frontendDistDir)) {
    app.use(express.static(frontendDistDir));
    app.get(/^(?!\/api).*/, (req, res) => {
      res.sendFile(path.join(frontendDistDir, "index.html"));
    });
  }

  app.use((err, req, res, next) => {
    console.error("Unhandled API error:", err);
    res.status(500).json({ error: "An unexpected server error occurred." });
  });

  return app;
}
