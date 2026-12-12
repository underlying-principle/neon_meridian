import path from "path";
import { fileURLToPath } from "url";
import tailwindcss from "@tailwindcss/vite";
import playgamaBridge from "@playgama/bridge/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// https://vite.dev/config/
export default defineConfig({
  // Playgama: the Bridge SDK runtime must be the first script in <head> — it is what
  // defines `window.bridge`. "local" mode ships the SDK with the build instead of
  // pulling it from a CDN. Without it `window.bridge` is never created.
  plugins: [playgamaBridge({ mode: "local" }), react(), tailwindcss(), viteSingleFile()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
});
