import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const sharedServerConfig = {
  host: true,
  allowedHosts: [".ts.net", "localhost", "127.0.0.1"],
  proxy: {
    "/api": {
      target: "http://localhost:3000",
      changeOrigin: true,
      ws: true,
    },
  },
};

export default defineConfig({
  plugins: [react(), tailwindcss()],
  optimizeDeps: {
    esbuildOptions: {
      target: "esnext",
    },
  },
  build: {
    target: "esnext",
  },
  server: sharedServerConfig,
  preview: sharedServerConfig,
});
