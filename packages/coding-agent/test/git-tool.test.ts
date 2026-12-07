import { describe, expect, it } from "vitest";
import type { ExtensionToolContext } from "../src/core/extensions/types.ts";
import {
	createGitToolDefinition,
	type GitOperations,
	type GitRunResult,
	type GitToolInput,
	parseGitStatus,
} from "../src/core/tools/git.ts";

function fakeOps(results: GitRunResult[]): GitOperations & { calls: string[][] } {
	const calls: string[][] = [];
	return {
		calls,
		async run(args) {
			calls.push(args);
			const next = results.shift();
			if (!next) throw new Error(`unexpected git call: ${args.join(" ")}`);
			return next;
		},
	};
}

function ok(stdout: string): GitRunResult {
	return { stdout, stderr: "", exitCode: 0 };
}

type GitDefinition = ReturnType<typeof createGitToolDefinition>;

/** Call the tool the way the agent loop does: with a context carrying the working directory. */
function callGit(definition: GitDefinition, input: GitToolInput, cwd = "/repo") {
	const ctx = { cwd } as unknown as ExtensionToolContext;
	return definition.execute("call", input, undefined, undefined, ctx);
}

describe("git tool", () => {
	it("parses porcelain status with tracking information", () => {
		const status = parseGitStatus("## main...origin/main [ahead 2, behind 1]\n M src/a.ts\n?? b.md\n");
		expect(status.branch).toBe("main");
		expect(status.ahead).toBe(2);
		expect(status.behind).toBe(1);
		expect(status.detached).toBe(false);
		expect(status.entries).toEqual([
			{ code: " M", path: "src/a.ts" },
			{ code: "??", path: "b.md" },
		]);
	});

	it("parses a detached HEAD and an unborn branch", () => {
		expect(parseGitStatus("## HEAD (no branch)\n").detached).toBe(true);
		expect(parseGitStatus("## No commits yet on main\n").branch).toBe("main");
	});

	it("formats status through injected operations", async () => {
		const ops = fakeOps([ok("## main...origin/main [ahead 2, behind 1]\n M src/a.ts\n?? b.md\n")]);
		const definition = createGitToolDefinition("/repo", { operations: ops });

		const result = await callGit(definition, { action: "status" });

		expect(ops.calls).toEqual([["status", "--porcelain=v1", "--branch", "--untracked-files=normal"]]);
		expect(result.content[0]).toEqual({
			type: "text",
			text: "on main (ahead 2, behind 1)\n2 changed\n M src/a.ts\n?? b.md",
		});
		expect(result.details).toMatchObject({ action: "status", branch: "main", ahead: 2, behind: 1, changedFiles: 2 });
	});

	it("falls back to the index-less diff when HEAD does not exist", async () => {
		const ops = fakeOps([
			{ stdout: "", stderr: "fatal: ambiguous argument 'HEAD'", exitCode: 128 },
			ok("diff --git a/a.ts b/a.ts\n+added\n"),
		]);
		const definition = createGitToolDefinition("/repo", { operations: ops });

		const result = await callGit(definition, { action: "diff" });

		expect(ops.calls).toEqual([
			["diff", "--no-color", "HEAD"],
			["diff", "--no-color"],
		]);
		expect(result.content[0]).toMatchObject({ text: "diff --git a/a.ts b/a.ts\n+added" });
	});

	it("reports a git failure with stderr", async () => {
		const ops = fakeOps([{ stdout: "", stderr: "fatal: not a git repository\n", exitCode: 128 }]);
		const definition = createGitToolDefinition("/not-a-repo", { operations: ops });

		await expect(callGit(definition, { action: "status" }, "/not-a-repo")).rejects.toThrow(
			/git status failed: fatal: not a git repository/,
		);
	});

	it("returns a placeholder for an empty log", async () => {
		const ops = fakeOps([ok("")]);
		const definition = createGitToolDefinition("/repo", { operations: ops });

		const result = await callGit(definition, { action: "log", limit: 5 });

		expect(ops.calls[0]).toEqual(["log", "--no-color", "--date=short", "--pretty=format:%h%x09%ad%x09%s", "-n", "5"]);
		expect(result.content[0]).toMatchObject({ text: "(no commits)" });
		expect(result.details).toMatchObject({ action: "log", commits: 0 });
	});
});
