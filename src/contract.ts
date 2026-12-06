// RPC contracts shared by server.ts, host.ts and app.tsx.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

const remoteSchema = z.object({
  name: z.string(),
  url: z.string(),
  /** Remote's default branch from refs/remotes/<name>/HEAD, when fetched. */
  headBranch: z.string().nullable(),
  /** Whether refs/remotes/<name>/<branch> exists for the checkout's branch. */
  hasBranch: z.boolean(),
});
export type RemoteInfo = z.infer<typeof remoteSchema>;

export const inspectOutput = z.object({
  toplevel: z.string(),
  remotes: z.array(remoteSchema),
  /** Local branch, or null on a detached HEAD. */
  branch: z.string().nullable(),
  headSha: z.string().nullable(),
  /** The branch's tracking remote and its branch name there. */
  upstream: z.object({ remote: z.string(), branch: z.string() }).nullable(),
  /** `filePath` relative to the repository root, `/`-separated. */
  relativePath: z.string().nullable(),
});
export type InspectResult = z.infer<typeof inspectOutput>;

/** Runs on the machine that holds the checkout. */
export const hostContract = defineRpcContract({
  inspect: {
    input: z
      .object({
        cwd: z.string().min(1),
        filePath: z.string().min(1).optional(),
        /** Remote URLs only: skip branch and file lookups. */
        remotesOnly: z.boolean().optional(),
      })
      .strict(),
    output: inspectOutput,
    experimental_retryable: true,
  },
});

export const targetSchema = z.enum(["repo", "branch", "file", "pr"]);
export type Target = z.infer<typeof targetSchema>;

/** Called by the app's palette commands. */
export const rpcContract = defineRpcContract({
  project_sites: {
    input: z.object({ projectIds: z.array(z.string()).max(500).optional() }),
    output: z.object({ sites: z.record(z.string(), z.array(z.string())) }),
  },
  resolve_url: {
    input: z.object({
      siteId: z.string(),
      target: targetSchema,
      threadId: z.string().nullable(),
      projectId: z.string().nullable(),
      filePath: z.string().max(4096).nullable(),
    }),
    output: z.object({
      url: z.string(),
      /** Something the user should know, e.g. a fallback to the default branch. */
      notice: z.string().nullable(),
    }),
  },
});

/** Realtime channel: detected sites may have changed (settings saved). */
export const SITES_CHANGED = "sites-changed";
