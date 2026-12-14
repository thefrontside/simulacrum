import { main, type Operation, until } from "effection";
import fs from "fs/promises";
import path from "path";

main(function* sync() {
  // Sync the REST API schema
  yield* syncSchemaRest();
});

function* syncSchemaRest(): Operation<void> {
  const url =
    "https://raw.githubusercontent.com/github/rest-api-description/main/descriptions/api.github.com/api.github.com.json";
  console.log("[syncSchemaRest] fetching schema from", url);

  const res = yield* until(fetch(url));
  if (!res.ok) {
    throw new Error(`[syncSchemaRest] failed to fetch schema: ${res.status} ${res.statusText}`);
  }

  const schema = yield* until(res.json());

  // The built-in installation handlers also return an HTML 404.
  for (const route of ["/orgs/{org}/installation", "/repos/{owner}/{repo}/installation"]) {
    const responses = schema.paths?.[route]?.get?.responses;
    if (!responses) continue;
    const current = responses["404"];
    const response =
      current?.$ref === "#/components/responses/not_found"
        ? schema.components?.responses?.not_found
        : current;
    if (response?.$ref) continue;
    responses["404"] = {
      description: "Installation not found",
      ...response,
      content: { ...response?.content, "text/html": { schema: { type: "string" } } },
    };
  }

  const schemaDir = path.join(import.meta.dirname, "schema");
  yield* until(fs.mkdir(schemaDir, { recursive: true }));

  const outPath = path.join(schemaDir, "api.github.com.json");
  yield* until(fs.writeFile(outPath, JSON.stringify(schema, null, 2), "utf8"));

  console.log("[syncSchemaRest] wrote schema to", outPath);
}
