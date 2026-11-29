import { execSync } from "node:child_process";
import solid from "@solidjs/vite-plugin";
import { defineConfig } from "vite";

// CI passes BUILD_COMMIT because the image build has no git checkout.
function buildCommit(): string {
  if (process.env.BUILD_COMMIT) return process.env.BUILD_COMMIT.slice(0, 7);
  try {
    return execSync("git rev-parse --short HEAD").toString().trim();
  } catch {
    return "unknown";
  }
}

const server = "http://localhost:8080";

export default defineConfig({
  root: "src/web",
  plugins: [solid()],
  define: { __BUILD_COMMIT__: JSON.stringify(buildCommit()) },
  build: { outDir: "../../dist/web", emptyOutDir: true },
  // Regular expressions, so that the module `/api.ts` is not proxied.
  server: { proxy: { "^/api/": server, "^/mcp$": server, "^/oauth/": server, "^/\\.well-known/": server } },
});
