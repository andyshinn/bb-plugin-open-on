// Open On — backend entry. Resolves a project's or thread's checkout, asks the
// host entry for its git state, and turns that into a web URL.
import { defineCli, cliCommand, PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import {
  hostContract,
  rpcContract,
  SITES_CHANGED,
  type InspectResult,
  type RemoteInfo,
  type Target,
} from "./src/contract.js";
import {
  fileUrl,
  newChangeRequestUrl,
  parseHostMappings,
  parseLineRange,
  resolveRepo,
  siteById,
  SITES,
  treeUrl,
  type HostMapping,
  type LineRange,
  type Ref,
  type Repo,
} from "./src/remote.js";

const SITE_CACHE_MS = 5 * 60_000;
const DETECT_TIMEOUT_MS = 5_000;

/** A user-facing failure: the app shows `message` as an error toast. */
class OpenOnError extends Error {}

interface Checkout {
  hostId: string;
  cwd: string;
  environmentId: string | null;
  defaultBranch: string | null;
}

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    hosts: {
      type: "string",
      label: "Self-hosted hosts",
      description:
        "One per line: `host = provider [https://web-url]`. Providers: " +
        SITES.map((site) => site.id).join(", ") +
        ". Example: `git.example.com = gitlab`. Add a web URL when the git host differs from the web host.",
      experimental_multiline: true,
      experimental_schema: z.string().superRefine((value, ctx) => {
        for (const message of parseHostMappings(value).errors) ctx.addIssue({ code: "custom", message });
      }),
      default: "",
    },
  });

  async function mappings(): Promise<HostMapping[]> {
    return parseHostMappings((await settings.get()).hosts).mappings;
  }

  const host = bb.hosts.experimental_client({ contract: hostContract });

  async function inspect(
    checkout: Pick<Checkout, "hostId" | "cwd">,
    options: { filePath?: string; remotesOnly?: boolean; signal?: AbortSignal } = {},
  ): Promise<InspectResult> {
    return host.call(
      "inspect",
      {
        cwd: checkout.cwd,
        ...(options.filePath === undefined ? {} : { filePath: options.filePath }),
        ...(options.remotesOnly ? { remotesOnly: true } : {}),
      },
      { hostId: checkout.hostId, ...(options.signal ? { signal: options.signal } : {}) },
    );
  }

  // ---- Which sites each project has (for the palette's isAvailable) ----

  const siteCache = new Map<string, { sites: string[]; at: number }>();
  settings.onChange(() => {
    siteCache.clear();
    bb.realtime.publish(SITES_CHANGED, {});
  });

  async function projectSites(projectIds?: string[]): Promise<Record<string, string[]>> {
    const all = await bb.sdk.projects.list();
    const wanted = projectIds === undefined ? null : new Set(projectIds);
    const map = await mappings();
    const result: Record<string, string[]> = {};
    await Promise.all(
      all
        .filter((project) => wanted === null || wanted.has(project.id))
        .map(async (project) => {
          const cached = siteCache.get(project.id);
          if (cached !== undefined && Date.now() - cached.at < SITE_CACHE_MS) {
            result[project.id] = cached.sites;
            return;
          }
          const urls = new Set<string>();
          if (project.gitRemoteUrl) urls.add(project.gitRemoteUrl);
          const source = project.sources.find((s) => s.isDefault) ?? project.sources[0];
          if (source !== undefined && source.type === "local_path") {
            try {
              const info = await inspect(
                { hostId: source.hostId, cwd: source.path },
                { remotesOnly: true, signal: AbortSignal.timeout(DETECT_TIMEOUT_MS) },
              );
              for (const remote of info.remotes) urls.add(remote.url);
            } catch (error) {
              bb.log.debug(`remote detection failed for ${project.id}: ${String(error)}`);
            }
          }
          const sites = [
            ...new Set(
              [...urls].map((url) => resolveRepo(url, map)?.site.id).filter((id) => id !== undefined),
            ),
          ];
          siteCache.set(project.id, { sites, at: Date.now() });
          result[project.id] = sites;
        }),
    );
    return result;
  }

  // ---- Resolving a URL ----

  async function findCheckout(threadId: string | null, projectId: string | null): Promise<Checkout> {
    if (threadId !== null) {
      const thread = await bb.sdk.threads.get({ threadId });
      if (thread.environmentId) {
        const env = await bb.sdk.environments.get({ environmentId: thread.environmentId });
        if (env.path && env.hostId) {
          return {
            hostId: env.hostId,
            cwd: env.path,
            environmentId: env.id,
            defaultBranch: env.defaultBranch ?? null,
          };
        }
      }
      projectId ??= thread.projectId;
    }
    if (projectId === null) throw new OpenOnError("Open a project or thread first.");
    const project = await bb.sdk.projects.get({ projectId });
    const source = project.sources.find((s) => s.isDefault) ?? project.sources[0];
    if (source === undefined || source.type !== "local_path") {
      throw new OpenOnError(`Project "${project.name}" has no local checkout.`);
    }
    return { hostId: source.hostId, cwd: source.path, environmentId: null, defaultBranch: null };
  }

  /** Upstream remote first, then origin, then the rest in git's order. */
  function orderRemotes(info: InspectResult): RemoteInfo[] {
    const rank = (remote: RemoteInfo) =>
      remote.name === info.upstream?.remote ? 0 : remote.name === "origin" ? 1 : 2;
    return [...info.remotes].sort((a, b) => rank(a) - rank(b));
  }

  async function resolveUrl(args: {
    siteId: string;
    target: Target;
    threadId: string | null;
    projectId: string | null;
    filePath: string | null;
    lines?: LineRange;
  }): Promise<{ url: string; notice: string | null }> {
    const site = siteById(args.siteId);
    if (site === undefined) throw new OpenOnError(`Unknown provider "${args.siteId}".`);
    const checkout = await findCheckout(args.threadId, args.projectId);
    const info = await inspect(checkout, args.filePath === null ? {} : { filePath: args.filePath });
    const map = await mappings();

    let picked: { remote: RemoteInfo; repo: Repo } | null = null;
    for (const remote of orderRemotes(info)) {
      const repo = resolveRepo(remote.url, map);
      if (repo?.site.id === site.id) {
        picked = { remote, repo };
        break;
      }
    }
    if (picked === null) throw new OpenOnError(`This repository has no ${site.label} remote.`);
    const { remote, repo } = picked;

    const defaultBranch = remote.headBranch ?? checkout.defaultBranch;
    const remoteBranch =
      info.branch === null
        ? null
        : info.upstream?.remote === remote.name
          ? info.upstream.branch
          : info.branch;
    const pushed = remoteBranch !== null && remote.hasBranch;

    /** The checkout's branch on the remote, else the default branch with a notice. */
    const browseRef = (): { ref: Ref; notice: string | null } => {
      if (pushed) return { ref: { type: "branch", name: remoteBranch! }, notice: null };
      if (info.branch === null && info.headSha !== null) {
        return { ref: { type: "commit", sha: info.headSha }, notice: null };
      }
      if (defaultBranch === null) {
        throw new OpenOnError(`Branch "${info.branch}" isn't on ${remote.name} yet. Push it first.`);
      }
      return {
        ref: { type: "branch", name: defaultBranch },
        notice: `Branch "${info.branch}" isn't on ${remote.name} yet; opened ${defaultBranch} instead.`,
      };
    };

    switch (args.target) {
      case "repo":
        return { url: repo.webUrl, notice: null };
      case "branch": {
        const { ref, notice } = browseRef();
        return { url: treeUrl(repo, ref), notice };
      }
      case "file": {
        if (args.filePath === null) throw new OpenOnError("Open a file in the side panel first.");
        if (info.relativePath === null) {
          throw new OpenOnError(`${args.filePath} is not inside this repository.`);
        }
        const { ref, notice } = browseRef();
        return { url: fileUrl(repo, ref, info.relativePath, args.lines), notice };
      }
      case "pr": {
        const noun = site.changeRequest;
        if (noun === null) throw new OpenOnError(`${site.label} has no pull requests.`);
        if (site.kind === "github" && checkout.environmentId !== null) {
          const existing = await existingGitHubPr(checkout.environmentId);
          if (existing !== null) return { url: existing, notice: null };
        }
        if (remoteBranch === null) throw new OpenOnError(`HEAD is detached; check out a branch to open a ${noun}.`);
        if (remoteBranch === defaultBranch) {
          throw new OpenOnError(`"${remoteBranch}" is the default branch; there is no ${noun} to open.`);
        }
        if (!pushed) throw new OpenOnError(`Branch "${remoteBranch}" isn't on ${remote.name} yet. Push it first.`);
        const url = newChangeRequestUrl(repo, remoteBranch, defaultBranch);
        if (url === null) throw new OpenOnError(`${site.label} has no ${noun} page.`);
        return { url, notice: null };
      }
    }
  }

  const prSchema = z.record(
    z.string(),
    z.object({ outcome: z.string(), pullRequest: z.object({ url: z.string() }).optional() }).passthrough(),
  );

  /** The open PR bb's GitHub PR plugin already tracks for this environment. */
  async function existingGitHubPr(environmentId: string): Promise<string | null> {
    try {
      const result = await bb.sdk.plugins.callRpc({
        pluginId: "bb--github-pr-status",
        method: "pullRequests",
        input: { keys: [environmentId] },
        outputSchema: prSchema,
        signal: AbortSignal.timeout(DETECT_TIMEOUT_MS),
      });
      const row = result[environmentId];
      return row?.outcome === "available" ? (row.pullRequest?.url ?? null) : null;
    } catch {
      return null;
    }
  }

  async function userFacing<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof OpenOnError) throw error;
      bb.log.warn(`resolve failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      throw new OpenOnError(error instanceof Error ? error.message : String(error));
    }
  }

  bb.rpc.register(rpcContract, {
    project_sites: async ({ projectIds }) => ({ sites: await projectSites(projectIds) }),
    resolve_url: (input) => userFacing(() => resolveUrl(input)),
  });

  // ---- CLI: `bb open-on url ...` for agents and terminals ----

  bb.cli.register(
    defineCli({
      name: "open-on",
      summary: "Print git hosting URLs (GitHub, GitLab, ...) for the current project",
      commands: {
        url: cliCommand({
          summary: "Print the web URL for the repository, branch, a file, or the pull request",
          positionals: [
            { name: "target", description: "repo (default), branch, file, or pr" },
            { name: "path", description: "File path for `file`, relative to the current directory" },
          ],
          options: {
            provider: {
              type: "string",
              description: `Provider id when the repo has several: ${SITES.map((s) => s.id).join(", ")}`,
            },
            line: { type: "string", description: "Line or range for `file`, e.g. 12 or 12-20" },
            json: { type: "boolean", description: "Emit {url, notice, provider} as JSON" },
          },
          async run(input, ctx) {
            const target = (input.positionals.target ?? "repo") as string;
            if (!["repo", "branch", "file", "pr"].includes(target)) {
              throw new PluginCliError(`unknown target "${target}"`, {
                code: "invalid_target",
                hint: "Use repo, branch, file, or pr.",
              });
            }
            const rawPath = input.positionals.path ?? null;
            if (target === "file" && rawPath === null) {
              throw new PluginCliError("file needs a path", { code: "missing_path" });
            }
            let lines: LineRange | undefined;
            if (input.options.line !== undefined) {
              lines = parseLineRange(input.options.line) ?? undefined;
              if (lines === undefined) {
                throw new PluginCliError(`invalid --line "${input.options.line}"`, {
                  code: "invalid_line",
                  hint: "Use a line number or range such as 12 or 12-20.",
                });
              }
            }
            const filePath =
              rawPath === null ? null : rawPath.startsWith("/") || ctx.cwd === undefined ? rawPath : `${ctx.cwd}/${rawPath}`;
            const threadId = ctx.threadId ?? null;
            const projectId = ctx.projectId ?? null;
            let siteId = input.options.provider;
            if (siteId === undefined) {
              const checkout = await findCheckout(threadId, projectId).catch((error: unknown) => {
                throw new PluginCliError(error instanceof Error ? error.message : String(error), {
                  code: "no_checkout",
                  hint: "Run this from a bb thread or project.",
                });
              });
              const info = await inspect(checkout, { remotesOnly: true });
              const map = await mappings();
              const found = orderRemotes(info)
                .map((remote) => resolveRepo(remote.url, map))
                .find((repo) => repo !== null);
              if (found === undefined) {
                throw new PluginCliError("no recognized git host among this repository's remotes", {
                  code: "no_provider",
                  hint: "Map self-hosted hosts with `bb plugin config open-on set hosts \"git.example.com = gitlab\"`.",
                });
              }
              siteId = found.site.id;
            }
            try {
              const result = await resolveUrl({
                siteId,
                target: target as Target,
                threadId,
                projectId,
                filePath,
                ...(lines === undefined ? {} : { lines }),
              });
              if (input.options.json) {
                return { exitCode: 0, stdout: JSON.stringify({ ...result, provider: siteId }) };
              }
              return {
                exitCode: 0,
                stdout: result.url,
                ...(result.notice === null ? {} : { stderr: result.notice }),
              };
            } catch (error) {
              if (error instanceof OpenOnError) {
                throw new PluginCliError(error.message, { code: "unresolvable" });
              }
              throw error;
            }
          },
        }),
      },
    }),
  );
}
