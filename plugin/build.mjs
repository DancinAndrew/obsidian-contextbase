// Bundles the plugin into one main.js, as Obsidian requires. The result is a folder that can be
// copied to <vault>/.obsidian/plugins/contextbase. Usage: node plugin/build.mjs [output folder]
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = fileURLToPath(new URL(".", import.meta.url));
const out = resolve(process.argv[2] ?? join(here, "dist"));

// Loading a built-in module does nothing by itself, so one that only the command line uses can be
// left out: older installations of Obsidian don't have node:readline/promises.
const unusedBuiltins = {
  name: "unused-builtins",
  setup: ({ onResolve }) => onResolve({ filter: /^node:/ }, ({ path }) => ({ path, external: true, sideEffects: false })),
};

const { outputFiles: [bundle] } = await build({
  entryPoints: [join(here, "main.ts")],
  bundle: true, write: false, format: "cjs", platform: "node", target: "es2022",
  external: ["obsidian", "electron", ...builtinModules], plugins: [unusedBuiltins],
  legalComments: "inline", logLevel: "warning",
});
// Current Obsidian installers have node:sqlite, older ones may not, and the plugin would not even load.
if (bundle.text.includes("node:sqlite")) {
  console.error("The bundle needs node:sqlite. Something in plugin/ imports src/store.ts or src/reader.ts.");
  process.exit(1);
}
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "main.js"), bundle.contents);
for (const name of ["manifest.json", "styles.css"]) copyFileSync(join(here, name), join(out, name));
console.log(`${out}: main.js ${Math.round(bundle.contents.length / 1024)} KB`);
