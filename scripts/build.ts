import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const DIST_DIR = join(process.cwd(), "dist");
const PUBLIC_DIR = join(process.cwd(), "public");

async function build(): Promise<void> {
  await rm(DIST_DIR, { recursive: true, force: true });
  await mkdir(DIST_DIR, { recursive: true });

  const result = await Bun.build({
    entrypoints: ["src/main.ts"],
    outdir: DIST_DIR,
    target: "browser",
    minify: true,
    sourcemap: "external",
  });

  if (!result.success) {
    console.error("Build failed:");
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }

  await cp(PUBLIC_DIR, DIST_DIR, { recursive: true });
  await writeFile(join(DIST_DIR, ".nojekyll"), "");
  console.log("Built static bundle into ./dist");
}

await build();
