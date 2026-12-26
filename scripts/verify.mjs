import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
const dir = mkdtempSync(join(tmpdir(), "hedge-verify-"));
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
function run(cmd, args, cwd = dir) {
  return execFileSync(cmd, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
}
try {
  const [{ filename }] = JSON.parse(
    run(
      "npm",
      ["pack", "--ignore-scripts", "--json", "--pack-destination", dir],
      process.cwd(),
    ),
  );
  const files = run("tar", ["-tzf", filename]).trim().split("\n");
  const unexpected =
    /\/workspace|\/home\/box|-----BEGIN [\w ]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|npm_|sk-)[\w-]{20,}|AKIA[A-Z\d]{16}|(?:api[_-]?(?:secret|key)|password|passphrase|token|private[_-]?key)["']?\s*[:=]\s*["'][^"'<>\s]{6,}["']|\b[\da-f]{64}\b/i;
  for (const file of files) {
    assert.match(
      file,
      /^package\/(?:LICENSE|README\.md|package\.json|server\.json|dist\/[\w-]+\.(?:js|d\.ts))$/,
    );
    assert.doesNotMatch(file, /test|fixture[s]|spec|mock/i);
    const content = run("tar", ["-xOzf", filename, file]);
    assert.ok(
      !unexpected.test(content),
      "Sensitive value or local path in " + file,
    );
  }
  const manifest = JSON.parse(
    run("tar", ["-xOzf", filename, "package/server.json"]),
  );
  assert.equal(manifest.name, pkg.mcpName);
  assert.equal(manifest.version, pkg.version);
  writeFileSync(join(dir, "package.json"), '{"private":true,"type":"module"}');
  run("npm", [
    "install",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "./" + filename,
  ]);
  assert.match(
    run(join(dir, "node_modules", ".bin", pkg.name), ["--help"]),
    /--transport/,
  );
  const source = `import {createService,exchanges} from '${pkg.name}'
 const service=createService({fixture:true})
 const r=await service.compute_hedge_ratio({targetExchange:'binance',hedgeExchange:'okx',targetSymbol:'ETH/USDT',hedgeSymbol:'BTC/USDT'})
 if(exchanges.length!==10||!(r.beta>0))throw Error()
 service.close()`;
  run(process.execPath, ["--input-type=module", "-e", source]);
  writeFileSync(
    join(dir, "check.mts"),
    source +
      '\nconst beta:number=r.beta;\n// @ts-expect-error unknown venue\nconst bad:typeof exchanges[number]="invalid"\n',
  );
  run(resolve("node_modules/.bin/tsc"), [
    "--strict",
    "--noEmit",
    "--target",
    "ES2023",
    "--module",
    "NodeNext",
    "check.mts",
  ]);
  console.log(
    filename,
    files.length,
    "files checked. Clean install, CLI, ESM and declarations passed.",
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
