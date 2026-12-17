// Locates the npm CLI for scripts started with plain `node` (no npm_execpath)
// and for hosted runners where npm lives outside dirname(process.execPath).
const { spawnSync } = require("node:child_process");
const { existsSync } = require("node:fs");
const { dirname, join } = require("node:path");

function npmInvocation(args) {
  if (process.env.npm_execpath)
    return {
      command: process.execPath,
      argv: [process.env.npm_execpath, ...args],
      shell: false,
    };
  const cli = [
    join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"),
    join(
      dirname(process.execPath),
      "..",
      "lib",
      "node_modules",
      "npm",
      "bin",
      "npm-cli.js",
    ),
  ].find((candidate) => existsSync(candidate));
  if (cli)
    return { command: process.execPath, argv: [cli, ...args], shell: false };
  // Last resort: the npm shim on PATH (resolved by the shell on Windows).
  return { command: "npm", argv: args, shell: true };
}

function runNpm(args, options = {}) {
  const invocation = npmInvocation(args);
  return spawnSync(invocation.command, invocation.argv, {
    encoding: "utf8",
    ...options,
    shell: options.shell ?? invocation.shell,
  });
}

module.exports = { npmInvocation, runNpm };
