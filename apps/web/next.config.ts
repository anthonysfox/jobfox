import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

// One .env for the whole repo, at the root (skip when absent, e.g. in CI).
const envPath = fileURLToPath(new URL("../../.env", import.meta.url));
if (existsSync(envPath)) process.loadEnvFile(envPath);

const config: NextConfig = {
  // The pipeline package ships TypeScript source; Next compiles it.
  transpilePackages: ["@jobfox/pipeline"],
  experimental: {
    agentUpgrade: "security",
  },
};

export default config;
