// Copies the CesiumJS static assets (workers, assets, widgets, third-party) into
// public/cesium so Vite serves them in dev and copies them into the build output.
// public/cesium is generated and git-ignored.
import { cp, mkdir, rm, access } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const src = resolve(root, "node_modules/cesium/Build/Cesium");
const dest = resolve(root, "public/cesium");
const dirs = ["Workers", "ThirdParty", "Assets", "Widgets"];

try {
  await access(src);
} catch {
  console.error("[copy-cesium] node_modules/cesium/Build/Cesium not found. Run npm install first.");
  process.exit(1);
}

await rm(dest, { recursive: true, force: true });
await mkdir(dest, { recursive: true });
for (const dir of dirs) {
  await cp(resolve(src, dir), resolve(dest, dir), { recursive: true });
}
console.log(`[copy-cesium] copied ${dirs.join(", ")} -> public/cesium`);
