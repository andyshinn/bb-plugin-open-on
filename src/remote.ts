// Pure git-remote parsing and web URL building. No bb or Node imports, so the
// server, the app bundle and the tests can all share it.

/** URL layout families. Several sites share one layout (Codeberg is Forgejo). */
export type HostKind =
  | "github"
  | "gitlab"
  | "bitbucket"
  | "bitbucket-server"
  | "gitea"
  | "azure-devops"
  | "sourcehut";

export interface Site {
  id: string;
  /** Shown in command titles: "Open on <label>". */
  label: string;
  kind: HostKind;
  /** What the host calls a pull request, or null when it has none. */
  changeRequest: "Pull Request" | "Merge Request" | null;
}

export const SITES = [
  { id: "github", label: "GitHub", kind: "github", changeRequest: "Pull Request" },
  { id: "gitlab", label: "GitLab", kind: "gitlab", changeRequest: "Merge Request" },
  { id: "bitbucket", label: "Bitbucket", kind: "bitbucket", changeRequest: "Pull Request" },
  {
    id: "bitbucket-server",
    label: "Bitbucket Server",
    kind: "bitbucket-server",
    changeRequest: "Pull Request",
  },
  { id: "codeberg", label: "Codeberg", kind: "gitea", changeRequest: "Pull Request" },
  { id: "gitea", label: "Gitea", kind: "gitea", changeRequest: "Pull Request" },
  { id: "forgejo", label: "Forgejo", kind: "gitea", changeRequest: "Pull Request" },
  {
    id: "azure-devops",
    label: "Azure DevOps",
    kind: "azure-devops",
    changeRequest: "Pull Request",
  },
  { id: "sourcehut", label: "SourceHut", kind: "sourcehut", changeRequest: null },
] as const satisfies readonly Site[];

export type SiteId = (typeof SITES)[number]["id"];

export function siteById(id: string): Site | undefined {
  return SITES.find((site) => site.id === id);
}

/** A user-configured host: `git.example.com = gitlab [https://web.example.com]`. */
export interface HostMapping {
  host: string;
  siteId: SiteId;
  /** Web origin (and optional path prefix) when it differs from the git host. */
  webBase: string | null;
}

/**
 * Parse the "Self-hosted hosts" setting. One mapping per line; blank lines and
 * `#` comments are ignored. Returns the mappings and one message per bad line.
 */
export function parseHostMappings(text: string): {
  mappings: HostMapping[];
  errors: string[];
} {
  const mappings: HostMapping[] = [];
  const errors: string[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.replace(/#.*$/, "").trim();
    if (line === "") return;
    const match = /^([^\s=]+)\s*=\s*([a-z-]+)(?:\s+(\S+))?$/i.exec(line);
    if (match === null) {
      errors.push(`Line ${index + 1}: expected "host = provider [https://web-url]"`);
      return;
    }
    const [, host, siteIdRaw, webBaseRaw] = match;
    const site = siteById(siteIdRaw!.toLowerCase());
    if (site === undefined) {
      errors.push(
        `Line ${index + 1}: unknown provider "${siteIdRaw}" (use one of ${SITES.map((s) => s.id).join(", ")})`,
      );
      return;
    }
    let webBase: string | null = null;
    if (webBaseRaw !== undefined) {
      try {
        const url = new URL(webBaseRaw);
        if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error();
        webBase = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
      } catch {
        errors.push(`Line ${index + 1}: "${webBaseRaw}" is not an http(s) URL`);
        return;
      }
    }
    mappings.push({
      host: host!.toLowerCase(),
      siteId: site.id as SiteId,
      webBase,
    });
  });
  return { mappings, errors };
}

export interface ParsedRemote {
  /** Lowercased hostname, without port or user. */
  host: string;
  /** Port from an http(s) remote; SSH ports never carry over to the web URL. */
  httpPort: string | null;
  /** "https" unless the remote itself is plain http. */
  scheme: "https" | "http";
  /** Repository path with no leading/trailing slashes and no `.git` suffix. */
  path: string;
}

/**
 * Parse `git@host:owner/repo.git`, `ssh://git@host:22/owner/repo.git`,
 * `https://user@host/owner/repo.git`, `git://host/owner/repo` and the like.
 * Returns null for local paths and anything without a host.
 */
export function parseRemoteUrl(remote: string): ParsedRemote | null {
  const value = remote.trim();
  if (value === "") return null;
  if (!value.includes("://")) {
    // scp-like syntax: [user@]host:path. A colon after a slash means a local
    // path, and a lone drive letter (C:\repo) is a Windows path.
    const scp = /^(?:[^@/]+@)?([^:/]+):(.+)$/.exec(value);
    if (scp === null || /^[a-z]$/i.test(scp[1]!)) return null;
    return {
      host: scp[1]!.toLowerCase(),
      httpPort: null,
      scheme: "https",
      path: cleanPath(scp[2]!),
    };
  }
  let url: URL;
  try {
    url = new URL(value.replace(/^git\+ssh:/, "ssh:").replace(/^ssh\+git:/, "ssh:"));
  } catch {
    return null;
  }
  const protocol = url.protocol.replace(/:$/, "");
  if (!["ssh", "git", "http", "https"].includes(protocol)) return null;
  if (url.hostname === "") return null;
  const isHttp = protocol === "http" || protocol === "https";
  return {
    host: url.hostname.toLowerCase().replace(/^\[|\]$/g, ""),
    httpPort: isHttp && url.port !== "" ? url.port : null,
    scheme: protocol === "http" ? "http" : "https",
    path: cleanPath(decodeURIComponent(url.pathname)),
  };
}

function cleanPath(path: string): string {
  return path
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .replace(/\/+$/, "");
}

const KNOWN_HOSTS: Record<string, SiteId> = {
  "github.com": "github",
  "ssh.github.com": "github",
  "gitlab.com": "gitlab",
  "altssh.gitlab.com": "gitlab",
  "bitbucket.org": "bitbucket",
  "altssh.bitbucket.org": "bitbucket",
  "codeberg.org": "codeberg",
  "dev.azure.com": "azure-devops",
  "ssh.dev.azure.com": "azure-devops",
  "vs-ssh.visualstudio.com": "azure-devops",
  "git.sr.ht": "sourcehut",
};

const CANONICAL_WEB_HOST: Record<string, string> = {
  "ssh.github.com": "github.com",
  "altssh.gitlab.com": "gitlab.com",
  "altssh.bitbucket.org": "bitbucket.org",
};

/** A remote resolved to a site and its repository home page. */
export interface Repo {
  site: Site;
  /** Repository home page, e.g. https://github.com/owner/repo. */
  webUrl: string;
}

/**
 * Detect the site for a remote URL and build its web home. User mappings win
 * over the built-in public hosts, so a mapping can also re-label a host.
 */
export function resolveRepo(remoteUrl: string, mappings: readonly HostMapping[]): Repo | null {
  const parsed = parseRemoteUrl(remoteUrl);
  if (parsed === null || parsed.path === "") return null;
  const mapping = mappings.find((entry) => entry.host === parsed.host);
  let siteId: SiteId | undefined = mapping?.siteId ?? KNOWN_HOSTS[parsed.host];
  if (siteId === undefined && parsed.host.endsWith(".visualstudio.com")) {
    siteId = "azure-devops";
  }
  if (siteId === undefined) return null;
  const site = siteById(siteId)!;
  const host = CANONICAL_WEB_HOST[parsed.host] ?? parsed.host;
  const port = parsed.httpPort === null ? "" : `:${parsed.httpPort}`;
  const base = mapping?.webBase ?? `${parsed.scheme}://${host}${port}`;
  const webUrl = repoHome(site.kind, base, parsed);
  return webUrl === null ? null : { site, webUrl };
}

function repoHome(kind: HostKind, base: string, remote: ParsedRemote): string | null {
  const segments = remote.path.split("/").filter((s) => s !== "");
  switch (kind) {
    case "azure-devops":
      return azureHome(base, remote, segments);
    case "bitbucket-server":
      return bitbucketServerHome(base, segments);
    default:
      if (segments.length < 2) return null;
      return `${base}/${segments.map(encodeSegment).join("/")}`;
  }
}

function azureHome(base: string, remote: ParsedRemote, segments: string[]): string | null {
  // SSH: [ssh.]dev.azure.com:v3/org/project/repo or
  //      vs-ssh.visualstudio.com:v3/org/project/repo
  if (segments[0] === "v3" && segments.length === 4) {
    const [, org, project, repo] = segments as [string, string, string, string];
    const tail = `${encodeSegment(project)}/_git/${encodeSegment(repo)}`;
    return remote.host.endsWith("visualstudio.com")
      ? `https://${org}.visualstudio.com/${tail}`
      : `https://dev.azure.com/${encodeSegment(org)}/${tail}`;
  }
  // HTTPS: dev.azure.com/org/project/_git/repo, org.visualstudio.com/[collection/]project/_git/repo
  const gitIndex = segments.indexOf("_git");
  if (gitIndex < 1 || gitIndex !== segments.length - 2) return null;
  return `${base}/${segments.map(encodeSegment).join("/")}`;
}

function bitbucketServerHome(base: string, segments: string[]): string | null {
  // HTTP clone URLs have /scm/ (maybe after a context path); SSH ones do not.
  const scmIndex = segments.indexOf("scm");
  let prefix = "";
  let rest = segments;
  if (scmIndex >= 0) {
    prefix = segments
      .slice(0, scmIndex)
      .map((s) => `/${encodeSegment(s)}`)
      .join("");
    rest = segments.slice(scmIndex + 1);
  }
  if (rest.length !== 2) return null;
  const [owner, repo] = rest as [string, string];
  const area = owner.startsWith("~")
    ? `users/${encodeSegment(owner.slice(1))}`
    : `projects/${encodeSegment(owner.toUpperCase())}`;
  return `${base}${prefix}/${area}/repos/${encodeSegment(repo)}`;
}

function encodeSegment(segment: string): string {
  // Keep `~` (SourceHut owners) and `@` readable; encode everything unsafe.
  return encodeURIComponent(segment).replace(/%7E/gi, "~").replace(/%40/g, "@");
}

/** Encode a ref or file path for a URL path, keeping its slashes. */
function encodePath(path: string): string {
  return path.split("/").map(encodeSegment).join("/");
}

export type Ref = { type: "branch"; name: string } | { type: "commit"; sha: string };

function refName(ref: Ref): string {
  return ref.type === "branch" ? ref.name : ref.sha;
}

export function treeUrl(repo: Repo, ref: Ref): string {
  const w = repo.webUrl;
  const r = encodePath(refName(ref));
  switch (repo.site.kind) {
    case "github":
    case "sourcehut":
      return `${w}/tree/${r}`;
    case "gitlab":
      return `${w}/-/tree/${r}`;
    case "bitbucket":
      return `${w}/src/${r}`;
    case "bitbucket-server":
      return `${w}/browse?at=${encodeURIComponent(bbsRef(ref))}`;
    case "gitea":
      return `${w}/src/${ref.type}/${r}`;
    case "azure-devops":
      return `${w}?version=${azureVersion(ref)}`;
  }
}

export interface LineRange {
  start: number;
  end?: number;
}

export function fileUrl(repo: Repo, ref: Ref, filePath: string, lines?: LineRange): string {
  const w = repo.webUrl;
  const r = encodePath(refName(ref));
  const p = encodePath(filePath);
  const start = lines?.start;
  const end = lines?.end !== undefined && lines.end > lines.start ? lines.end : undefined;
  switch (repo.site.kind) {
    case "github":
      return `${w}/blob/${r}/${p}${anchor(start, end, (a, b) => `#L${a}${b ? `-L${b}` : ""}`)}`;
    case "gitlab":
      return `${w}/-/blob/${r}/${p}${anchor(start, end, (a, b) => `#L${a}${b ? `-${b}` : ""}`)}`;
    case "bitbucket":
      return `${w}/src/${r}/${p}${anchor(start, end, (a, b) => `#lines-${a}${b ? `:${b}` : ""}`)}`;
    case "bitbucket-server":
      return `${w}/browse/${p}?at=${encodeURIComponent(bbsRef(ref))}${anchor(start, end, (a, b) => `#${a}${b ? `-${b}` : ""}`)}`;
    case "gitea":
      return `${w}/src/${ref.type}/${r}/${p}${anchor(start, end, (a, b) => `#L${a}${b ? `-L${b}` : ""}`)}`;
    case "sourcehut":
      return `${w}/tree/${r}/item/${p}${anchor(start, end, (a, b) => `#L${a}${b ? `-${b}` : ""}`)}`;
    case "azure-devops": {
      const params = new URLSearchParams({
        path: `/${filePath}`,
        version: azureVersion(ref),
      });
      if (start !== undefined) {
        params.set("line", String(start));
        params.set("lineEnd", String((end ?? start) + 1));
        params.set("lineStartColumn", "1");
        params.set("lineEndColumn", "1");
        params.set("lineStyle", "plain");
        params.set("_a", "contents");
      }
      return `${w}?${params.toString()}`;
    }
  }
}

function anchor(
  start: number | undefined,
  end: number | undefined,
  format: (start: number, end: number | undefined) => string,
): string {
  return start === undefined ? "" : format(start, end);
}

function bbsRef(ref: Ref): string {
  return ref.type === "branch" ? `refs/heads/${ref.name}` : ref.sha;
}

function azureVersion(ref: Ref): string {
  return ref.type === "branch" ? `GB${ref.name}` : `GC${ref.sha}`;
}

/** The host's "new pull/merge request" page, or null when it has none. */
export function newChangeRequestUrl(repo: Repo, branch: string, base: string | null): string | null {
  const w = repo.webUrl;
  const b = encodePath(branch);
  switch (repo.site.kind) {
    case "github":
      return base === null
        ? `${w}/compare/${b}?expand=1`
        : `${w}/compare/${encodePath(base)}...${b}?expand=1`;
    case "gitea":
      return base === null ? `${w}/compare/${b}` : `${w}/compare/${encodePath(base)}...${b}`;
    case "gitlab": {
      const params = new URLSearchParams({ "merge_request[source_branch]": branch });
      if (base !== null) params.set("merge_request[target_branch]", base);
      return `${w}/-/merge_requests/new?${params.toString()}`;
    }
    case "bitbucket": {
      const params = new URLSearchParams({ source: branch });
      if (base !== null) params.set("dest", base);
      return `${w}/pull-requests/new?${params.toString()}`;
    }
    case "bitbucket-server": {
      const params = new URLSearchParams({ sourceBranch: `refs/heads/${branch}` });
      if (base !== null) params.set("targetBranch", `refs/heads/${base}`);
      return `${w}/pull-requests?create&${params.toString()}`;
    }
    case "azure-devops": {
      const params = new URLSearchParams({ sourceRef: branch });
      if (base !== null) params.set("targetRef", base);
      return `${w}/pullrequestcreate?${params.toString()}`;
    }
    case "sourcehut":
      return null;
  }
}

/** Parse a CLI line spec: "12" or "12-20". */
export function parseLineRange(spec: string): LineRange | null {
  const match = /^(\d+)(?:-(\d+))?$/.exec(spec.trim());
  if (match === null) return null;
  const start = Number(match[1]);
  const end = match[2] === undefined ? undefined : Number(match[2]);
  if (start < 1 || (end !== undefined && end < start)) return null;
  return end === undefined ? { start } : { start, end };
}
