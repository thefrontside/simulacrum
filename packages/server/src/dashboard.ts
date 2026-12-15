import express, { type RequestHandler } from "express";
import { stat } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export async function createDashboard(
  directory: string | URL,
  reservedRouteSegments: ReadonlySet<string>,
): Promise<RequestHandler> {
  const root = resolve(directory instanceof URL ? fileURLToPath(directory) : directory);
  if (!(await stat(join(root, "index.html"))).isFile()) {
    throw new Error(`dashboard must point to a directory containing index.html: ${root}`);
  }

  const dashboard = express.Router();
  dashboard.use(express.static(root, { redirect: false }));
  dashboard.get<{ path?: string[] }>("/{*path}", (req, res, next) => {
    const path = req.params.path ?? [];
    if (reservedRouteSegments.has(path[0]) || extname(path.join("/"))) return next();
    res.vary("Accept");
    if (req.accepts(["json", "html"]) !== "html") return next();
    res.sendFile("index.html", { root });
  });
  return dashboard;
}
