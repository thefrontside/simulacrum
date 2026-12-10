#!/usr/bin/env node
import { runFoundationCLI } from "@simulacrum/foundation-simulator/cli";
import { githubCLI, simulation } from "../dist/index.mjs";

await runFoundationCLI(githubCLI, async (model) => {
  const app = simulation(model);
  const { server, port: listeningPort } = await app.listen();
  const address = server.address();
  const host =
    typeof address === "object" && address?.address && !["::", "0.0.0.0"].includes(address.address)
      ? address.address
      : "localhost";
  console.log(
    `GitHub API simulation server started at ${model.protocol ?? "http"}://${host}:${listeningPort}`,
  );
});
