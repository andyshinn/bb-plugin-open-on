import assert from "node:assert/strict";
import { test } from "node:test";
import {
  fileUrl,
  newChangeRequestUrl,
  parseHostMappings,
  parseLineRange,
  parseRemoteUrl,
  resolveRepo,
  treeUrl,
  type HostMapping,
} from "../src/remote.ts";

const home = (url: string, mappings: HostMapping[] = []) => {
  const repo = resolveRepo(url, mappings);
  return repo === null ? null : `${repo.site.id} ${repo.webUrl}`;
};

test("parses remote URL syntaxes", () => {
  assert.deepEqual(parseRemoteUrl("git@github.com:owner/repo.git"), {
    host: "github.com",
    httpPort: null,
    scheme: "https",
    path: "owner/repo",
  });
  assert.equal(parseRemoteUrl("ssh://git@example.com:2222/a/b.git")?.httpPort, null);
  assert.equal(parseRemoteUrl("http://example.com:8080/a/b")?.httpPort, "8080");
  assert.equal(parseRemoteUrl("http://example.com/a/b")?.scheme, "http");
  assert.equal(parseRemoteUrl("/srv/git/repo.git"), null);
  assert.equal(parseRemoteUrl("../repo"), null);
  assert.equal(parseRemoteUrl("C:\\repos\\x"), null);
  assert.equal(parseRemoteUrl("file:///srv/git/repo.git"), null);
});

test("detects public hosts and converts SSH to HTTPS", () => {
  assert.equal(home("git@github.com:owner/repo.git"), "github https://github.com/owner/repo");
  assert.equal(home("https://user:tok@github.com/owner/repo"), "github https://github.com/owner/repo");
  assert.equal(home("ssh://git@ssh.github.com:443/owner/repo.git"), "github https://github.com/owner/repo");
  assert.equal(home("git@gitlab.com:group/sub/repo.git"), "gitlab https://gitlab.com/group/sub/repo");
  assert.equal(home("https://andy@bitbucket.org/team/repo.git"), "bitbucket https://bitbucket.org/team/repo");
  assert.equal(home("git@codeberg.org:owner/repo.git"), "codeberg https://codeberg.org/owner/repo");
  assert.equal(home("git@git.sr.ht:~owner/repo"), "sourcehut https://git.sr.ht/~owner/repo");
  assert.equal(home("git@example.com:owner/repo.git"), null);
  assert.equal(home("git@github.com:owner"), null);
});

test("Azure DevOps remotes", () => {
  const want = "azure-devops https://dev.azure.com/org/proj/_git/repo";
  assert.equal(home("https://org@dev.azure.com/org/proj/_git/repo"), want);
  assert.equal(home("git@ssh.dev.azure.com:v3/org/proj/repo"), want);
  assert.equal(
    home("org@vs-ssh.visualstudio.com:v3/org/proj/repo"),
    "azure-devops https://org.visualstudio.com/proj/_git/repo",
  );
  assert.equal(
    home("https://org.visualstudio.com/DefaultCollection/proj/_git/repo"),
    "azure-devops https://org.visualstudio.com/DefaultCollection/proj/_git/repo",
  );
  assert.equal(
    home("https://dev.azure.com/org/My%20Project/_git/My%20Repo"),
    "azure-devops https://dev.azure.com/org/My%20Project/_git/My%20Repo",
  );
});

test("self-hosted mappings", () => {
  const { mappings, errors } = parseHostMappings(`
    # company hosts
    git.example.com = gitlab
    ssh.gh.example.com = github https://gh.example.com/
    code.example.com = forgejo
    bb.example.com = bitbucket-server
  `);
  assert.deepEqual(errors, []);
  assert.equal(home("git@git.example.com:team/repo.git", mappings), "gitlab https://git.example.com/team/repo");
  assert.equal(home("http://git.example.com:8929/team/repo.git", mappings), "gitlab http://git.example.com:8929/team/repo");
  assert.equal(home("git@ssh.gh.example.com:o/r.git", mappings), "github https://gh.example.com/o/r");
  assert.equal(home("git@code.example.com:o/r.git", mappings), "forgejo https://code.example.com/o/r");
  assert.equal(
    home("ssh://git@bb.example.com:7999/proj/repo.git", mappings),
    "bitbucket-server https://bb.example.com/projects/PROJ/repos/repo",
  );
  assert.equal(
    home("https://bb.example.com/bitbucket/scm/proj/repo.git", mappings),
    "bitbucket-server https://bb.example.com/bitbucket/projects/PROJ/repos/repo",
  );
  assert.equal(
    home("ssh://git@bb.example.com:7999/~andy/repo.git", mappings),
    "bitbucket-server https://bb.example.com/users/andy/repos/repo",
  );
});

test("mapping parse errors", () => {
  const { errors } = parseHostMappings("x.com = nope\nbad line here\ny.com = gitlab ftp://y");
  assert.equal(errors.length, 3);
  assert.match(errors[0]!, /Line 1: unknown provider/);
  assert.match(errors[1]!, /Line 2/);
  assert.match(errors[2]!, /Line 3/);
});

test("branch, file and change request URLs", () => {
  const branch = { type: "branch", name: "feat/x" } as const;
  const commit = { type: "commit", sha: "abc123" } as const;
  const repo = (url: string, m: HostMapping[] = []) => resolveRepo(url, m)!;
  const gh = repo("git@github.com:o/r.git");
  assert.equal(treeUrl(gh, branch), "https://github.com/o/r/tree/feat/x");
  assert.equal(fileUrl(gh, branch, "src/a b.ts", { start: 3, end: 7 }), "https://github.com/o/r/blob/feat/x/src/a%20b.ts#L3-L7");
  assert.equal(newChangeRequestUrl(gh, "feat/x", "main"), "https://github.com/o/r/compare/main...feat/x?expand=1");

  const gl = repo("git@gitlab.com:g/r.git");
  assert.equal(treeUrl(gl, branch), "https://gitlab.com/g/r/-/tree/feat/x");
  assert.equal(fileUrl(gl, branch, "a.ts", { start: 3, end: 7 }), "https://gitlab.com/g/r/-/blob/feat/x/a.ts#L3-7");
  assert.equal(
    newChangeRequestUrl(gl, "feat/x", "main"),
    "https://gitlab.com/g/r/-/merge_requests/new?merge_request%5Bsource_branch%5D=feat%2Fx&merge_request%5Btarget_branch%5D=main",
  );

  const bb = repo("git@bitbucket.org:t/r.git");
  assert.equal(fileUrl(bb, branch, "a.ts", { start: 3 }), "https://bitbucket.org/t/r/src/feat/x/a.ts#lines-3");
  assert.equal(newChangeRequestUrl(bb, "feat/x", "main"), "https://bitbucket.org/t/r/pull-requests/new?source=feat%2Fx&dest=main");

  const cb = repo("git@codeberg.org:o/r.git");
  assert.equal(treeUrl(cb, branch), "https://codeberg.org/o/r/src/branch/feat/x");
  assert.equal(fileUrl(cb, commit, "a.ts"), "https://codeberg.org/o/r/src/commit/abc123/a.ts");

  const az = repo("git@ssh.dev.azure.com:v3/org/p/r");
  assert.equal(treeUrl(az, branch), "https://dev.azure.com/org/p/_git/r?version=GBfeat/x");
  assert.equal(
    fileUrl(az, branch, "src/a.ts", { start: 3 }),
    "https://dev.azure.com/org/p/_git/r?path=%2Fsrc%2Fa.ts&version=GBfeat%2Fx&line=3&lineEnd=4&lineStartColumn=1&lineEndColumn=1&lineStyle=plain&_a=contents",
  );
  assert.equal(
    newChangeRequestUrl(az, "feat/x", "main"),
    "https://dev.azure.com/org/p/_git/r/pullrequestcreate?sourceRef=feat%2Fx&targetRef=main",
  );

  const sh = repo("git@git.sr.ht:~o/r");
  assert.equal(fileUrl(sh, branch, "a.ts", { start: 2 }), "https://git.sr.ht/~o/r/tree/feat/x/item/a.ts#L2");
  assert.equal(newChangeRequestUrl(sh, "feat/x", "main"), null);

  const bbs = repo("ssh://git@bb.example.com:7999/proj/repo.git", parseHostMappings("bb.example.com = bitbucket-server").mappings);
  assert.equal(treeUrl(bbs, branch), "https://bb.example.com/projects/PROJ/repos/repo/browse?at=refs%2Fheads%2Ffeat%2Fx");
  assert.equal(
    fileUrl(bbs, branch, "a.ts", { start: 1, end: 2 }),
    "https://bb.example.com/projects/PROJ/repos/repo/browse/a.ts?at=refs%2Fheads%2Ffeat%2Fx#1-2",
  );
});

test("line ranges", () => {
  assert.deepEqual(parseLineRange("12"), { start: 12 });
  assert.deepEqual(parseLineRange("12-20"), { start: 12, end: 20 });
  assert.equal(parseLineRange("0"), null);
  assert.equal(parseLineRange("20-12"), null);
  assert.equal(parseLineRange("x"), null);
});
