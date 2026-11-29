export const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** A small self-contained page for the browser-facing OAuth steps. `body` is trusted markup. */
export function htmlPage(title: string, body: string, status = 200): Response {
  return new Response(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 20px;
  font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  background: light-dark(#f6f8fa, #0f1115); color: light-dark(#1f2328, #e6e8eb); }
main { width: min(22rem, 100%); padding: 28px; border-radius: 14px;
  background: light-dark(#fff, #181b21); border: 1px solid light-dark(#d1d9e0, #262a31); }
h1 { font-size: 18px; margin: 0 0 4px; }
p { margin: 0 0 16px; font-size: 13px; color: light-dark(#59636e, #9aa3ad); }
a { color: light-dark(#0969da, #4f9dff); }
input, button { width: 100%; padding: 10px 12px; border-radius: 8px; font: inherit; color: inherit; }
input { border: 1px solid light-dark(#b7c0ca, #2d323b); background: light-dark(#f6f8fa, #0f1115); }
button { margin-top: 14px; border: 0; background: light-dark(#0969da, #4f9dff); color: #fff; font-weight: 600; cursor: pointer; }
.error { margin: 12px 0 0; color: light-dark(#cf222e, #ff6b6b); }
code { overflow-wrap: anywhere; }
</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );
}
