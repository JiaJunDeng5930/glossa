import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const dist = resolve(root, "dist");
const preview = resolve(root, "ui-preview");
await esbuild.build({
  entryPoints: ["chrome-mock.ts", "translation.ts"].map(file => resolve(preview, file)),
  bundle: true, format: "esm", platform: "browser", target: "chrome120",
  outdir: resolve(preview, ".generated")
});

const extensionPages = new Map(["options", "onboarding", "popup"].map(name => [`/${name}/${name}.html`, name]));

export function createPreviewServer(pageName = "translation") {
  return createServer((request, response) => {
    void route(pageName, request.url ?? "/", response).catch((error) => {
      response.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      response.end(error instanceof Error ? error.message : String(error));
    });
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = new Map();
  for (let index = 2; index < process.argv.length; index += 1) {
    const arg = process.argv[index];
    if (arg.startsWith("--")) {
      args.set(arg.slice(2), process.argv[index + 1]);
      index += 1;
    }
  }

  const host = args.get("host") ?? "127.0.0.1";
  const preferredPort = Number(args.get("port") ?? 4173);
  const pages = [
    { name: "translation", label: "翻译显示效果", port: preferredPort },
    { name: "options", label: "设置页", port: preferredPort + 1 },
    { name: "popup", label: "插件弹窗", port: preferredPort + 2 },
    { name: "onboarding", label: "使用指南", port: preferredPort + 3 }
  ];

  for (const page of pages) {
    const server = createPreviewServer(page.name);
    server.listen(page.port, host, () => {
      console.log(`${page.label}: http://${host}:${page.port}/`);
    });
  }
}

async function route(pageName, rawUrl, response) {
  const url = new URL(rawUrl, "http://localhost");
  const pathname = normalizePath(url.pathname);

  response.setHeader("Content-Security-Policy", "connect-src 'self'; object-src 'none'");
  const entry = pathname === "/" ? pageName : pathname === "/reading" ? "translation" : extensionPages.get(pathname);
  if (entry) {
    await sendPage(entry, response);
    return;
  }

  if (pathname.startsWith("/ui-preview/")) {
    await sendStatic(response, preview, pathname.replace("/ui-preview/", ""));
    return;
  }
  if (pathname.startsWith("/assets/")) {
    await sendStatic(response, resolve(dist, "assets"), pathname.replace("/assets/", ""));
    return;
  }
  if (/^\/(options|popup|onboarding|background|content)\.js(?:\.map)?$/.test(pathname)) {
    await sendFile(response, resolve(dist, pathname.slice(1)));
    return;
  }

  response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
  response.end("Not found");
}

async function sendPage(pageName, response) {
  if (pageName === "translation") {
    await sendFile(response, resolve(preview, "translation.html"));
    return;
  }
  const html = await readFile(resolve(dist, `${pageName}/${pageName}.html`), "utf8");
  sendHtml(response, html.replace(
    `src="../${pageName}.js"`,
    `data-preview-entry="${pageName}" src="/ui-preview/.generated/chrome-mock.js"`
  ));
}

async function sendStatic(response, base, relativePath) {
  const target = resolve(base, relativePath);
  const safeBase = `${resolve(base)}${sep}`;
  if (!target.startsWith(safeBase)) {
    response.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
    response.end("Forbidden");
    return;
  }
  await sendFile(response, target);
}

async function sendFile(response, path) {
  try {
    const info = await stat(path);
    if (!info.isFile()) {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }
    response.writeHead(200, { "content-type": contentType(path) });
    response.end(await readFile(path));
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("Not found");
      return;
    }
    throw error;
  }
}

function sendHtml(response, html) {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(html);
}

function normalizePath(pathname) {
  const normalized = normalize(decodeURIComponent(pathname)).replaceAll("\\", "/");
  return normalized.startsWith("/") ? normalized : `/${normalized}`;
}

function contentType(path) {
  switch (extname(path)) {
    case ".png":
      return "image/png";
    case ".webp":
      return "image/webp";
    case ".txt":
      return "text/plain; charset=utf-8";
    case ".json":
    case ".map":
      return "application/json; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".html":
      return "text/html; charset=utf-8";
    case ".js":
      return "text/javascript; charset=utf-8";
    default:
      return "application/octet-stream";
  }
}
