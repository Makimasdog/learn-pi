import { spawn } from "node:child_process";
import { type Static, Type } from "typebox";
import type { ExtensionContext, ToolDefinition } from "../extensions/types.ts";
import { gitRenderers } from "./renderers/git.ts";
import { type TypeBoxAgentTool, wrapToolDefinition } from "./tool-definition-wrapper.ts";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, formatSize, type TruncationResult, truncateHead } from "./truncate.ts";

const gitSchema = Type.Object({
	action: Type.Union([Type.Literal("status"), Type.Literal("diff"), Type.Literal("log"), Type.Literal("show")], {
		description:
			"Read-only git command to run. status: working tree state, diff: pending changes, log: recent commits, show: one commit or object",
	}),
	path: Type.Optional(
		Type.String({
			description: "Limit the output to a file or directory, relative to the working directory",
		}),
	),
	ref: Type.Optional(
		Type.String({
			description:
				"Commit, branch, tag, or range, e.g. 'HEAD~3', 'v1.2.0', 'main...HEAD'. Defaults: diff compares against HEAD, show displays HEAD",
		}),
	),
	limit: Type.Optional(Type.Number({ description: "Maximum number of commits to return for log (default: 20)" })),
	stat: Type.Optional(Type.Boolean({ description: "Return a diffstat instead of the full patch (diff and show)" })),
});

export const gitToolSystemPromptContribution = {
	snippet: "Inspect git state: status, diff, log, show",
	guidelines: [
		"Use the git tool for repository state instead of piping git through bash; its output is structured and truncated.",
		"Ask for stat=true first when a diff might be large, then read the patch only for the files that matter.",
	],
} as const;

export type GitToolInput = Static<typeof gitSchema>;
export type GitAction = Static<typeof gitSchema>["action"];

const DEFAULT_LOG_LIMIT = 20;
/** Safety cap on raw git output, applied before formatting so a huge diff cannot exhaust memory. */
const MAX_RAW_BYTES = 4 * 1024 * 1024;

export interface GitToolDetails {
	action: GitAction;
	/** status: branch name, when the repository has one checked out */
	branch?: string;
	ahead?: number;
	behind?: number;
	/** status: number of changed entries */
	changedFiles?: number;
	/** log: number of commits returned */
	commits?: number;
	/** Set when raw git output hit the safety cap before formatting */
	rawOutputTruncated?: boolean;
	truncation?: TruncationResult;
}

export interface GitRunResult {
	stdout: string;
	stderr: string;
	exitCode: number;
	/** The raw stdout hit MAX_RAW_BYTES and the process was killed */
	rawOutputTruncated?: boolean;
}

/**
 * Pluggable operations for the git tool.
 * Override these to run git somewhere else, for example over SSH.
 */
export interface GitOperations {
	/** Run git with these arguments. Resolves for a non-zero exit code; rejects only when git cannot be started. */
	run: (args: string[], cwd: string, signal?: AbortSignal) => Promise<GitRunResult>;
}

const defaultGitOperations: GitOperations = {
	run(args, cwd, signal) {
		return new Promise((resolve, reject) => {
			const child = spawn("git", args, {
				cwd,
				windowsHide: true,
				env: {
					...process.env,
					// Never page, never prompt for credentials, never write optional locks.
					GIT_PAGER: "cat",
					GIT_TERMINAL_PROMPT: "0",
				},
			});

			let stdout = "";
			let stderr = "";
			let rawOutputTruncated = false;
			let aborted = false;
			let settled = false;

			const onAbort = () => {
				aborted = true;
				child.kill();
			};
			signal?.addEventListener("abort", onAbort, { once: true });

			child.stdout?.setEncoding("utf8");
			child.stderr?.setEncoding("utf8");
			child.stdout?.on("data", (chunk: string) => {
				if (rawOutputTruncated) return;
				stdout += chunk;
				if (stdout.length > MAX_RAW_BYTES) {
					rawOutputTruncated = true;
					stdout = stdout.slice(0, MAX_RAW_BYTES);
					child.kill();
				}
			});
			child.stderr?.on("data", (chunk: string) => {
				if (stderr.length < 8192) stderr += chunk;
			});

			child.on("error", (error: NodeJS.ErrnoException) => {
				if (settled) return;
				settled = true;
				signal?.removeEventListener("abort", onAbort);
				reject(error.code === "ENOENT" ? new Error("git executable not found on PATH") : error);
			});
			child.on("close", (code) => {
				if (settled) return;
				settled = true;
				signal?.removeEventListener("abort", onAbort);
				if (aborted) {
					reject(new Error("Operation aborted"));
					return;
				}
				resolve({ stdout, stderr, exitCode: code ?? 0, rawOutputTruncated });
			});
		});
	},
};

export interface GitStatusEntry {
	/** Two-letter porcelain status code, e.g. "M ", "??", "A " */
	code: string;
	/** Path as porcelain reports it; renames keep the "old -> new" form */
	path: string;
}

export interface ParsedGitStatus {
	branch?: string;
	ahead: number;
	behind: number;
	detached: boolean;
	entries: GitStatusEntry[];
}

/** Parse `git status --porcelain=v1 --branch` output. */
export function parseGitStatus(stdout: string): ParsedGitStatus {
	const status: ParsedGitStatus = { ahead: 0, behind: 0, detached: false, entries: [] };
	for (const line of stdout.split("\n")) {
		if (line.startsWith("## ")) {
			const header = line.slice(3).trim();
			if (header === "HEAD (no branch)") {
				status.detached = true;
				continue;
			}
			if (header.startsWith("No commits yet on ")) {
				status.branch = header.slice("No commits yet on ".length).trim();
				continue;
			}
			const tracking = header.match(/^(.*?)\.\.\.(\S+?)(?:\s+\[(.*)\])?$/);
			status.branch = tracking ? tracking[1] : header.split(" ")[0];
			if (tracking?.[3]) {
				const ahead = tracking[3].match(/ahead (\d+)/);
				const behind = tracking[3].match(/behind (\d+)/);
				status.ahead = ahead ? Number(ahead[1]) : 0;
				status.behind = behind ? Number(behind[1]) : 0;
			}
			continue;
		}
		if (line.length < 4) continue;
		status.entries.push({ code: line.slice(0, 2), path: line.slice(3) });
	}
	return status;
}

function describeBranch(status: ParsedGitStatus): string {
	if (status.detached) return "HEAD detached";
	if (!status.branch) return "";
	const tracking: string[] = [];
	if (status.ahead > 0) tracking.push(`ahead ${status.ahead}`);
	if (status.behind > 0) tracking.push(`behind ${status.behind}`);
	return tracking.length > 0 ? `on ${status.branch} (${tracking.join(", ")})` : `on ${status.branch}`;
}

function formatGitStatus(status: ParsedGitStatus, path?: string): string {
	const lines: string[] = [];
	const branch = describeBranch(status);
	if (branch) lines.push(branch);
	const scope = path ? ` in ${path}` : "";
	if (status.entries.length === 0) {
		lines.push(`no changes${scope}`);
	} else {
		lines.push(`${status.entries.length} changed${scope}`);
		for (const entry of status.entries) lines.push(`${entry.code} ${entry.path}`);
	}
	return lines.join("\n");
}

function buildGitArgs(input: {
	action: GitAction;
	path?: string;
	ref?: string;
	limit?: number;
	stat?: boolean;
}): string[] {
	const { action, path, ref, limit, stat } = input;
	const pathspec = path ? ["--", path] : [];
	switch (action) {
		case "status":
			return ["status", "--porcelain=v1", "--branch", "--untracked-files=normal", ...pathspec];
		case "diff":
			return ["diff", "--no-color", ...(stat ? ["--stat"] : []), ...(ref ? [ref] : []), ...pathspec];
		case "log": {
			const count = Math.max(1, Math.floor(limit ?? DEFAULT_LOG_LIMIT));
			return [
				"log",
				"--no-color",
				"--date=short",
				"--pretty=format:%h%x09%ad%x09%s",
				"-n",
				String(count),
				...(ref ? [ref] : []),
				...pathspec,
			];
		}
		case "show":
			return ["show", "--no-color", ...(stat ? ["--stat"] : []), ref ?? "HEAD", ...pathspec];
		default:
			throw new Error(`Unknown git action: ${action}`);
	}
}

function emptyMessage(action: GitAction, path?: string): string {
	const scope = path ? ` in ${path}` : "";
	switch (action) {
		case "status":
			return `no changes${scope}`;
		case "diff":
			return `(no changes${scope})`;
		case "log":
			return `(no commits${scope})`;
		case "show":
			return `(no output${scope})`;
		default:
			return "(no output)";
	}
}

export interface GitToolOptions {
	/** Custom operations for git. Default: the local git executable */
	operations?: GitOperations;
}

export function createGitToolDefinition(
	cwd: string,
	options?: GitToolOptions,
): ToolDefinition<typeof gitSchema, GitToolDetails | undefined> {
	const ops = options?.operations ?? defaultGitOperations;
	return {
		name: "git",
		label: "git",
		description: `Inspect the git repository at the working directory. Read-only: never stages, commits, pushes, or rewrites history. status reports branch, ahead/behind counts and changed entries; diff shows pending changes against HEAD; log lists recent commits; show prints one commit or object. Output is truncated to ${DEFAULT_MAX_LINES} lines or ${formatSize(DEFAULT_MAX_BYTES)} (whichever is hit first).`,
		promptSnippet: gitToolSystemPromptContribution.snippet,
		promptGuidelines: [...gitToolSystemPromptContribution.guidelines],
		parameters: gitSchema,
		async execute(
			_toolCallId,
			{ action, path, ref, limit, stat }: GitToolInput,
			signal?: AbortSignal,
			_onUpdate?,
			ctx?: ExtensionContext,
		) {
			const workdir = ctx?.cwd || cwd;

			// `git diff` alone shows unstaged changes only; comparing against HEAD is what "what did I change" means.
			// A repository without commits has no HEAD, so fall back to the index-less diff.
			const comparesHead = action === "diff" && !ref;
			let result = await ops.run(
				buildGitArgs({ action, path, ref: comparesHead ? "HEAD" : ref, limit, stat }),
				workdir,
				signal,
			);
			if (result.exitCode !== 0 && comparesHead) {
				result = await ops.run(buildGitArgs({ action, path, limit, stat }), workdir, signal);
			}
			if (result.exitCode !== 0) {
				const detail = (result.stderr || result.stdout).trim();
				throw new Error(`git ${action} failed${detail ? `: ${detail}` : ""}`);
			}

			const details: GitToolDetails = { action };
			if (result.rawOutputTruncated) details.rawOutputTruncated = true;

			let text: string;
			if (action === "status") {
				const parsed = parseGitStatus(result.stdout);
				details.branch = parsed.branch;
				if (parsed.detached) details.branch = undefined;
				details.ahead = parsed.ahead;
				details.behind = parsed.behind;
				details.changedFiles = parsed.entries.length;
				text = formatGitStatus(parsed, path);
			} else {
				const output = result.stdout.trimEnd();
				if (action === "log") {
					details.commits = output ? output.split("\n").length : 0;
				}
				text = output || emptyMessage(action, path);
			}

			const truncation = truncateHead(text);
			if (truncation.truncated) details.truncation = truncation;

			return {
				content: [{ type: "text" as const, text: truncation.content }],
				details: Object.keys(details).length > 1 ? details : undefined,
			};
		},
		...gitRenderers,
	};
}

export function createGitTool(cwd: string, options?: GitToolOptions): TypeBoxAgentTool<typeof gitSchema> {
	return wrapToolDefinition(createGitToolDefinition(cwd, options));
}
