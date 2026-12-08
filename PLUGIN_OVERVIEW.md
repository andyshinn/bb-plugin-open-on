## What you get

Commands in the command palette (Mod+Shift+P) for each git host your project's remotes point at:

- **Open on GitHub**: the repository home page
- **Open on GitHub: Current Branch**: the thread's branch
- **Open on GitHub: Current File**: the file in the selected side-panel tab, on the current branch
- **Open on GitHub: Pull Request**: the branch's open pull request, or the "new pull request" page
- **Copy GitHub URL**: the same URLs, copied to the clipboard

GitLab commands say "Merge Request". Commands appear only for hosts the project uses, and you can bind any of them to a shortcut in Settings → Keyboard.

## Supported hosts

GitHub, GitLab, Bitbucket, Bitbucket Server/Data Center, Codeberg, Gitea, Forgejo, Azure DevOps and SourceHut. SSH remotes are converted to HTTPS, and `url.*.insteadOf` rewrites are honored.

Self-hosted instances are mapped in the plugin settings, one per line, for example `git.example.com = gitlab`.

## How it works

The branch's upstream remote is used first, then `origin`, then any other remote on that host. If the branch isn't pushed yet, branch and file links fall back to the default branch, and pull request links ask you to push first. On GitHub, an existing pull request is found through bb's built-in GitHub PR status plugin.

## For agents and the CLI

`bb open-on url [repo|branch|file|pr] [path] [--line 12-20]` prints the same URLs, including line ranges. A bundled skill lets agents share links to the code they are discussing.

## Requirements

No accounts or external services. The plugin reads your local git remotes and opens URLs in your browser.
