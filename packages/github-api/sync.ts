import fs from "fs/promises";
import path from "path";

const url =
  "https://raw.githubusercontent.com/github/rest-api-description/main/descriptions/api.github.com/api.github.com.json";
console.log("[syncSchemaRest] fetching schema from", url);

const res = await fetch(url);
if (!res.ok) {
  throw new Error(`[syncSchemaRest] failed to fetch schema: ${res.status} ${res.statusText}`);
}

const schema = await res.json();

const schemaDir = path.join(import.meta.dirname, "schema");
await fs.mkdir(schemaDir, { recursive: true });

const outPath = path.join(schemaDir, "api.github.com.json");
await fs.writeFile(outPath, JSON.stringify(schema, null, 2), "utf8");

console.log("[syncSchemaRest] wrote schema to", outPath);
