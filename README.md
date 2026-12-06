# Open On

A [bb](https://getbb.app) plugin that adds **Open on GitHub / GitLab / Bitbucket / …** commands to the command palette (Mod+Shift+P). They open the current project's repository in your browser, or copy the URL.

## Commands

For each host your project's remotes point at:

| Command | Opens |
| --- | --- |
| Open on GitHub | Repository home page |
| Open on GitHub: Current Branch | The thread's branch |
| Open on GitHub: Current File | The file in the selected side-panel tab, on the current branch |
| Open on GitHub: Pull Request | The branch's open PR, or the "new pull request" page |
| Copy GitHub URL (…) | Same URLs, copied to the clipboard |

GitLab says "Merge Request". Commands only appear for hosts the project actually uses, and "Current File" only while a file tab is open. Every command can be bound to a shortcut in Settings → Keyboard.

Supported hosts: GitHub, GitLab, Bitbucket, Bitbucket Server/Data Center, Codeberg, Gitea, Forgejo, Azure DevOps (including `visualstudio.com`) and SourceHut. SSH remotes (`git@host:owner/repo.git`, `ssh://…`) are converted to HTTPS, and `url.*.insteadOf` rewrites are honored.

### Which remote

The branch's upstream remote is used first, then `origin`, then any other remote on the chosen host. If the branch isn't pushed yet, branch and file links fall back to the remote's default branch, with a notice; pull request links ask you to push first. On GitHub, an existing PR is found through bb's built-in GitHub PR status plugin.

## Self-hosted instances

Self-hosted hosts aren't guessed. Map them in **Settings → Installed plugins → Open On → Self-hosted hosts**, one per line:

```
git.example.com = gitlab
code.example.com = forgejo
bitbucket.example.com = bitbucket-server
ssh.github.example.com = github https://github.example.com
```

Add a web URL when the host in the git remote differs from the web host. Providers: `github`, `gitlab`, `bitbucket`, `bitbucket-server`, `codeberg`, `gitea`, `forgejo`, `azure-devops`, `sourcehut`.

From a shell: `bb plugin config open-on set hosts "git.example.com = gitlab"`.

## CLI

Agents (and you) can print URLs, including line ranges, which the palette can't do:

```
bb open-on url [repo|branch|file|pr] [path] [--line 12-20] [--provider gitlab] [--json]
```

## Install

```
bb plugin install git:https://github.com/andyshinn/bb-plugin-open-on
```

## Develop

```
npm install
npm test          # URL parsing and building
npm run typecheck
bb plugin install .
bb plugin dev     # rebuild and reload on save
```

`src/remote.ts` holds the pure remote parsing and URL building, `host.ts` runs `git` on the checkout's machine, `server.ts` resolves the checkout and URL, and `app.tsx` registers the palette commands.
