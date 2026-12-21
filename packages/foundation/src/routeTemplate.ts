import type { SimulationLog, SimulationRoute } from "./store/schema.ts";

export const simulationPage = "/_simulation";
export const simulationInfoPage = `${simulationPage}/info`;
export const simulationStatePage = `${simulationPage}/state`;

const responseSubmit = (routeId: string, response: number) => /* HTML */ `<form
  action="${simulationPage}"
  method="post"
>
  <input type="submit" name="${routeId}" value="${response}" />
</form>`;
const routeToId = (route: SimulationRoute) => `${route.method.toLowerCase()}:${route.url}`;
export function routeDetailUrl(method: string, routePath: string): string {
  const suffix = routePath.replace(/^\//, "").split("/").map(encodeURIComponent).join("/");
  return `${simulationPage}/${method.toUpperCase()}/${suffix}`;
}

export const generateRoutesHTML = (routes: SimulationRoute[], logs: SimulationLog[]) => {
  return /* HTML */ `<!DOCTYPE html>
    <html>
      <head>
        <meta charset="UTF-8" />
        <title>Simulation Server Routes</title>
        <style>
          html {
            font-size: 16px;
            line-height: 1.5;
            background-color: #fff;
            color: #000;
          }
          body {
            margin: 0 auto;
            padding: 0 12ch;
            font-family: sans-serif;
          }

          a {
            text-decoration: none;
          }

          .routes {
            display: grid;
            grid-template-columns: 1fr 5fr 1fr 1fr 1fr 2fr;
            column-gap: 15px;
          }
          .route-actions {
            display: flex;
            gap: 5px;
          }

          li {
            margin-bottom: 8px;
          }

          /* Dark mode styles */
          @media (prefers-color-scheme: dark) {
            html {
              background-color: #1e293b;
              color: #fff;
            }

            a {
              color: aqua;
            }
          }
        </style>
      </head>
      <body>
        <main class="my-12">
          <h1>Simulation</h1>
          <nav aria-label="Simulator data">
            <a href="${simulationInfoPage}">Route inventory (JSON)</a>
            ·
            <a href="${simulationStatePage}">State snapshot (JSON)</a>
          </nav>
          <h2>Routes</h2>
          <div class="routes">
            <span>Method</span>
            <span>URL</span>
            <span>Status</span>
            <span>Metrics</span>
            <span>I/O</span>
            <span>Response Options</span>
            ${routes
              .map(
                (route) =>
                  `<span>${route.method.toUpperCase()}</span><a href=${
                    route.url
                  }>${route.url}</a><span>code ${route.defaultCode}</span><span>${
                    route.calls
                  } calls</span><a href="${routeDetailUrl(route.method, route.url)}">Inspect</a><div class="route-actions">${route.responses
                    .map((response) => responseSubmit(routeToId(route), response))
                    .join("")}</div>`,
              )
              .join("\n")}
          </div>
          <h2>Logs</h2>
          <div class="simulation-logs">
            ${logs.map((log) => `<div>${log.message}</div>`).join("")}
          </div>
        </main>
      </body>
    </html>`;
};
