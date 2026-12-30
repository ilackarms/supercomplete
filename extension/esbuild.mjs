import { build } from "esbuild";
import { readdirSync } from "node:fs";
import { copyFile, rm } from "node:fs/promises";

const production = process.argv.includes("--production");
const common = {
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node18",
  external: ["vscode"],
  logLevel: "warning",
};

if (process.argv.includes("--tests")) {
  await rm("out-test", { recursive: true, force: true });
  const unit = readdirSync("test/unit").filter((name) => name.endsWith(".test.ts")).map((name) => `test/unit/${name}`);
  await build({ ...common, entryPoints: unit, outdir: "out-test/unit", sourcemap: "inline" });
  await build({ ...common, entryPoints: ["src/cli/pair.ts"], outfile: "out-test/pair.js" });
  await build({ ...common, entryPoints: ["test/vscode/suite.ts", "test/vscode/whole.ts", "test/vscode/example.ts"], outdir: "out-test/vscode", sourcemap: "inline" });
} else {
  await rm("out", { recursive: true, force: true });
  await build({ ...common, entryPoints: ["src/extension.ts"], outfile: "out/extension.js", minify: production, sourcemap: !production });
  // The extension copies this file, so it must be complete in itself.
  await build({ ...common, entryPoints: ["src/cli/pair.ts"], outfile: "out/pair.js", minify: production });
  await copyFile("../skills/pair/SKILL.md", "out/SKILL.md");
}
