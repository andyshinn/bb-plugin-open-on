---
name: open-on
description: Print the GitHub, GitLab, Bitbucket, Codeberg, Azure DevOps or other git host web URL for the current repository, branch, a file (with line numbers), or the branch's pull request, using `bb open-on url`.
---

# Open On

`bb open-on url` prints the web URL for the current thread's checkout (or the
project's checkout outside a thread). Use it when you need to link the user to
code on their git host instead of guessing the URL from `git remote`.

```
bb open-on url                       # repository home page
bb open-on url branch                # the current branch
bb open-on url file src/app.ts       # a file on the current branch
bb open-on url file src/app.ts --line 12-20
bb open-on url pr                    # the open PR (GitHub) or the "new PR/MR" page
bb open-on url --provider gitlab     # pick a host when the repo has several remotes
bb open-on url file a.ts --json      # {"url", "notice", "provider"}
```

- File paths are relative to the current directory or absolute, and must be
  inside the repository.
- The remote used is the branch's upstream remote, then `origin`, then the
  others in order; `--provider` picks the first remote on that host.
- When the branch isn't pushed, `branch` and `file` fall back to the remote's
  default branch and print a notice on stderr (in `notice` with `--json`).
  `pr` fails until the branch is pushed.
- Providers: github, gitlab, bitbucket, bitbucket-server, codeberg, gitea,
  forgejo, azure-devops, sourcehut. Self-hosted hosts are only recognized once
  mapped in the plugin's "Self-hosted hosts" setting, one per line, e.g.
  `bb plugin config open-on set hosts "git.example.com = gitlab"`. Add a web
  URL after the provider when the SSH host differs from the web host:
  `ssh.git.example.com = github https://git.example.com`.
