// Host entry: runs `git` on the machine that holds the checkout.
import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { hostContract, type RemoteInfo } from "./src/contract.js";

const MAX_REMOTES = 20;

function git(cwd: string, args: string[], signal: AbortSignal): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["-C", cwd, ...args],
      { signal, timeout: 10_000, maxBuffer: 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
      (error, stdout) => resolve(error ? null : stdout.trim()),
    );
  });
}

async function toRelative(toplevel: string, cwd: string, filePath: string): Promise<string | null> {
  const absolute = path.resolve(cwd, filePath);
  const [root, file] = await Promise.all([
    realpath(toplevel).catch(() => toplevel),
    realpath(absolute).catch(() => absolute),
  ]);
  const relative = path.relative(root, file);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return relative.split(path.sep).join("/");
}

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    inspect: async ({ cwd, filePath, remotesOnly }, { signal }) => {
      const toplevel = await git(cwd, ["rev-parse", "--show-toplevel"], signal);
      if (toplevel === null) throw new Error(`${cwd} is not a git repository`);

      const names = ((await git(cwd, ["remote"], signal)) ?? "")
        .split("\n")
        .map((name) => name.trim())
        .filter((name) => name !== "")
        .slice(0, MAX_REMOTES);

      const branch = remotesOnly ? null : await git(cwd, ["symbolic-ref", "-q", "--short", "HEAD"], signal);
      const headSha = remotesOnly ? null : await git(cwd, ["rev-parse", "-q", "--verify", "HEAD"], signal);

      let upstream: { remote: string; branch: string } | null = null;
      if (branch !== null) {
        const [remote, merge] = await Promise.all([
          git(cwd, ["config", "--get", `branch.${branch}.remote`], signal),
          git(cwd, ["config", "--get", `branch.${branch}.merge`], signal),
        ]);
        if (remote && merge && names.includes(remote)) {
          upstream = { remote, branch: merge.replace(/^refs\/heads\//, "") };
        }
      }

      const remotes: RemoteInfo[] = await Promise.all(
        names.map(async (name) => {
          // get-url applies url.<base>.insteadOf rewrites.
          const url = (await git(cwd, ["remote", "get-url", name], signal)) ?? "";
          if (remotesOnly) return { name, url, headBranch: null, hasBranch: false };
          const head = await git(cwd, ["symbolic-ref", "-q", "--short", `refs/remotes/${name}/HEAD`], signal);
          const remoteBranch = upstream?.remote === name ? upstream.branch : branch;
          const hasBranch =
            remoteBranch !== null &&
            (await git(cwd, ["show-ref", "--verify", "-q", `refs/remotes/${name}/${remoteBranch}`], signal)) !== null;
          return {
            name,
            url,
            headBranch: head?.startsWith(`${name}/`) ? head.slice(name.length + 1) : null,
            hasBranch,
          };
        }),
      );

      const relativePath =
        filePath === undefined || remotesOnly ? null : await toRelative(toplevel, cwd, filePath);

      return { toplevel, remotes, branch, headSha, upstream, relativePath };
    },
  },
});
