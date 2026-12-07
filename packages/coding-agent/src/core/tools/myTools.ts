/**
 * ============================ 工具模板 ============================
 *
 * 复制这个文件开始写新工具：
 *   1. 另存为 `<name>.ts`（跟 ls.ts / git.ts 放同一个目录）
 *   2. 全文替换三组标识符：
 *        mytoolSchema   -> <name>Schema
 *        MyTool         -> <Name>
 *        mytool         -> <name>
 *      （工具名、文件里的 name/label 字段也一起换）
 *   3. 只改三处：schema 的字段、execute 里的逻辑、description 那段话
 *   4. 按 notes/adding-a-builtin-tool.md 把 9 处注册补完，再用 --tools +<name> 验证
 *
 * 这个文件本身是能编译、能跑的（见文件末尾的验证命令），
 * 但在注册之前它不会出现在任何会话里，所以放在这里不会影响现有行为。
 *
 * ==================================================================
 */

import { type Static, Type } from "typebox";
import type { ExtensionContext, ToolDefinition } from "../extensions/types.ts";
import { type TypeBoxAgentTool, wrapToolDefinition } from "./tool-definition-wrapper.ts";
import { DEFAULT_MAX_BYTES, formatSize, type TruncationResult, truncateHead } from "./truncate.ts";

// ── 1. 参数 schema ────────────────────────────────────────────────
// 模型只能按这个结构填参数。字段少比字段多好：每多一个可选参数，
// 模型就多一种猜错的方式。
//
// 坑：TypeBox 的 Type.Refine() 不会执行（pi 走 JSON Schema 校验），
//     复杂约束放到 execute 里自己查。
const mytoolSchema = Type.Object({
	text: Type.String({ description: "Text to echo back" }),
});

export type MyToolInput = Static<typeof mytoolSchema>;

// ── 2. 系统提示贡献 ──────────────────────────────────────────────
// snippet  → 进系统提示的 Available tools 段，一行，决定模型知不知道这工具存在
// guidelines → 进 Guidelines 段，写「什么时候该用它」。先留空，
//              等真跑几次看到模型用错了，再把经验补进来，这时才知道写什么。
export const mytoolToolSystemPromptContribution = {
	snippet: "Echo text back and report its length",
	guidelines: [],
} as const;

// ── 3. Operations：把副作用抽成可注入的一层 ──────────────────────
// 工具本体只做编排，真正碰外部世界的事都放这里。
// 好处：单测注入一个假对象就行，不用 mock 全局；以后要跑在远端只换这一层。
//
// 如果你的工具没有任何副作用（纯计算），这一层可以直接删掉，
// execute 里写逻辑就行 —— 别为了对称硬造一个接口。
export interface MyToolOperations {
	echo: (text: string) => Promise<string>;
}

const defaultMyToolOperations: MyToolOperations = {
	async echo(text) {
		return text;
	},
};

// ── 4. details：给 UI 和后续逻辑用的结构化数据 ──────────────────
// content 是模型读的文本，details 是给程序看的。
// 坑：details 会进会话 JSONL，别塞大对象；没有内容就返回 undefined，别塞空对象。
export interface MyToolDetails {
	length: number;
	truncation?: TruncationResult;
}

export interface MyToolOptions {
	operations?: MyToolOperations;
}

// ── 5. 定义本体 ──────────────────────────────────────────────────
export function createMyToolToolDefinition(
	// 签名固定为 (cwd, options)，注册表按这个形状调用。
	// _cwd 带下划线是因为模板里用不到；你的工具如果需要工作目录，改成 cwd 直接用。
	_cwd: string,
	options?: MyToolOptions,
): ToolDefinition<typeof mytoolSchema, MyToolDetails | undefined> {
	const ops = options?.operations ?? defaultMyToolOperations;
	return {
		name: "mytool",
		label: "mytool",
		// description 是模型真正读的那段话，写清三件事：
		// 干什么、返回什么形状、有什么限制（截断/只读/是否受 cwd 影响）
		description: `Echo the given text and report its length. Output is truncated to ${formatSize(DEFAULT_MAX_BYTES)}.`,
		promptSnippet: mytoolToolSystemPromptContribution.snippet,
		promptGuidelines: [...mytoolToolSystemPromptContribution.guidelines],
		parameters: mytoolSchema,
		async execute(_toolCallId, { text }: MyToolInput, signal?: AbortSignal, _onUpdate?, _ctx?: ExtensionContext) {
			// 长耗时的工具：开跑前先查一次，await 之后再查一次
			if (signal?.aborted) throw new Error("Operation aborted");

			const echoed = await ops.echo(text);

			// 长输出一律截断：不截断的内容会挤爆上下文，而且模型读不完
			const truncation = truncateHead(echoed);

			const details: MyToolDetails = { length: echoed.length };
			// 只在真截断时才挂这个字段，避免无意义的键进会话文件
			if (truncation.truncated) details.truncation = truncation;

			return {
				content: [{ type: "text" as const, text: truncation.content }],
				details,
			};
		},
	};
}

// ── 6. 给 SDK 用的 AgentTool 包装 ────────────────────────────────
export function createMyToolTool(cwd: string, options?: MyToolOptions): TypeBoxAgentTool<typeof mytoolSchema> {
	return wrapToolDefinition(createMyToolToolDefinition(cwd, options));
}

/**
 * 注册之前就能单独验证本体（不接模型、不起 CLI）：
 *
 *   RESOLVER_URL=$(node -p 'require("node:url").pathToFileURL(process.argv[1]).href' \
 *     "$PWD/packages/coding-agent/src/experimental/source-resolver.ts")
 *   node --import "$RESOLVER_URL" --input-type=module -e '
 *   import { createMyToolToolDefinition } from "./packages/coding-agent/src/core/tools/myTools.ts";
 *   const def = createMyToolToolDefinition(process.cwd());
 *   const r = await def.execute("t", { text: "hello" }, undefined, undefined, { cwd: process.cwd() });
 *   console.log(r.content[0].text, r.details);
 *   '
 *
 * 注意 execute 的第五个参数是必传的 ExtensionToolContext，最小给 { cwd } 即可。
 *
 * 想自定义 TUI 外观（renderCall / renderResult）：放 renderers/<name>.ts，
 * 再按清单补 renderers/index.ts 的两处。不写就是用默认样式。
 */
