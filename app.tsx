// Open On — frontend entry. Registers "Open on <Host>" palette commands and an
// invisible overlay that keeps a cache of which hosts each project uses, so
// each command's synchronous isAvailable can hide hosts the project lacks.
import { useCallback, useEffect } from "react";
import {
  definePluginApp,
  experimental_copyToClipboard,
  useRealtime,
  useRpc,
  type PluginCommandContext,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { z } from "zod";
import { SITES_CHANGED, type rpcContract, type Target } from "./src/contract";
import { SITES, type Site } from "./src/remote";

const PLUGIN_ID = "open-on";

/** projectId → site ids found among its remotes. */
const sitesByProject = new Map<string, readonly string[]>();
let pendingLookup: Promise<void> | null = null;

const sitesOutput = z.object({ sites: z.record(z.string(), z.array(z.string())) });
const resolveOutput = z.object({ url: z.string(), notice: z.string().nullable() });

function storeSites(sites: Record<string, string[]>) {
  for (const [projectId, ids] of Object.entries(sites)) sitesByProject.set(projectId, ids);
}

/** A project the overlay has not seen yet (created since load): look it up for next time. */
function lookUpLater(ctx: PluginCommandContext, projectId: string) {
  if (pendingLookup !== null) return;
  pendingLookup = ctx.sdk.plugins
    .callRpc({
      pluginId: PLUGIN_ID,
      method: "project_sites",
      input: { projectIds: [projectId] },
      outputSchema: sitesOutput,
    })
    .then(({ sites }) => storeSites(sites))
    .catch(() => {
      sitesByProject.set(projectId, []);
    })
    .finally(() => {
      pendingLookup = null;
    });
}

function SiteCache() {
  const rpc = useRpc<typeof rpcContract>();
  const refresh = useCallback(() => {
    rpc.call("project_sites", {}).then(
      ({ sites }) => storeSites(sites),
      () => {},
    );
  }, [rpc]);
  useEffect(() => {
    refresh();
    // Remotes can change outside bb; re-check when the window regains focus.
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  useRealtime(SITES_CHANGED, () => {
    sitesByProject.clear();
    refresh();
  });
  return null;
}

/** The file in the focused surface's selected side-panel tab, if any. */
function selectedFilePath(ctx: PluginCommandContext): string | null {
  const { tabs, selectedKey } = ctx.panel.getTabs();
  const selected = tabs.find((tab) => tab.key === selectedKey);
  if (selected?.detail.kind === "file") return selected.detail.path;
  // Fall back to the only open file tab, so a terminal in focus doesn't hide it.
  const files = tabs.filter((tab) => tab.detail.kind === "file");
  const only = files.length === 1 ? files[0]!.detail : null;
  return only?.kind === "file" ? only.path : null;
}

const TARGETS: { target: Target; suffix: (site: Site) => string | null }[] = [
  { target: "repo", suffix: () => "" },
  { target: "branch", suffix: () => ": Current Branch" },
  { target: "file", suffix: () => ": Current File" },
  { target: "pr", suffix: (site) => (site.changeRequest === null ? null : `: ${site.changeRequest}`) },
];

async function resolve(ctx: PluginCommandContext, site: Site, target: Target) {
  return ctx.sdk.plugins.callRpc({
    pluginId: PLUGIN_ID,
    method: "resolve_url",
    input: {
      siteId: site.id,
      target,
      threadId: ctx.threadId,
      projectId: ctx.projectId,
      filePath: target === "file" ? selectedFilePath(ctx) : null,
    },
    outputSchema: resolveOutput,
  });
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^.*?OpenOnError:\s*/, "");
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({ id: "site-cache", component: SiteCache });

  for (const site of SITES) {
    for (const { target, suffix } of TARGETS) {
      const label = suffix(site);
      if (label === null) continue;
      const isAvailable = (ctx: PluginCommandContext) => {
        if (ctx.projectId === null) return false;
        const sites = sitesByProject.get(ctx.projectId);
        if (sites === undefined) {
          lookUpLater(ctx, ctx.projectId);
          return false;
        }
        if (!sites.includes(site.id)) return false;
        return target !== "file" || selectedFilePath(ctx) !== null;
      };

      app.commands.register({
        id: `open-${site.id}-${target}`,
        title: `Open on ${site.label}${label}`,
        isAvailable,
        async run(ctx) {
          try {
            const { url, notice } = await resolve(ctx, site, target);
            if (notice !== null) toast(notice);
            if (!ctx.navigate.openUrl(url)) toast.error(`Couldn't open ${url}`);
          } catch (error) {
            toast.error(errorMessage(error));
          }
        },
      });

      app.commands.register({
        id: `copy-${site.id}-${target}`,
        title: `Copy ${site.label} URL${label}`,
        isAvailable,
        async run(ctx) {
          try {
            const { url, notice } = await resolve(ctx, site, target);
            if (await experimental_copyToClipboard({ text: url })) {
              toast.success(notice ?? "Copied URL", { description: url });
            } else {
              toast.error("Couldn't copy to the clipboard");
            }
          } catch (error) {
            toast.error(errorMessage(error));
          }
        },
      });
    }
  }
});
