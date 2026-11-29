import { join, normalize, sep } from "node:path";

const RESERVED = ["api", "mcp", "oauth", "q", ".well-known"];

/** Serves the built web client, falling back to `index.html` for client-side routes. */
export async function serveStatic(webDir: string, pathname: string): Promise<Response> {
  const path = pathname.slice(1);
  if (RESERVED.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) {
    return new Response("Not found", { status: 404 });
  }
  const root = normalize(webDir);
  let requested: string;
  try {
    requested = join(root, decodeURIComponent(path));
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  const inside = requested.startsWith(root + sep);
  if (inside && (await Bun.file(requested).stat().then((stat) => stat.isFile(), () => false))) {
    // Vite fingerprints everything under assets/.
    const cache = path.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache";
    return file(requested, cache);
  }
  if (path.startsWith("assets/")) return new Response("Not found", { status: 404 });
  const index = join(root, "index.html");
  if (await Bun.file(index).exists()) return file(index, "no-cache");
  return new Response("Hue Manager Server - Web UI not available");
}

async function file(path: string, cache: string): Promise<Response> {
  const content = Bun.file(path);
  return new Response(await content.arrayBuffer(), {
    headers: { "content-type": content.type, "cache-control": cache },
  });
}
