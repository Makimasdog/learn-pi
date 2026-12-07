import { type Static, Type } from "typebox";
import type { ExtensionContext, ToolDefinition } from "../extensions/types.ts";
import { type TypeBoxAgentTool, wrapToolDefinition } from "./tool-definition-wrapper.ts";
import { DEFAULT_MAX_BYTES, formatSize, type TruncationResult, truncateHead } from "./truncate.ts";

/**
 * 阶段 1：只有 url，只有 GET。
 * 故意不写 method / headers / body —— 一次只加一个变量，出错时才好定位。
 */
const httpSchema = Type.Object({
	url: Type.String({ description: "Absolute http(s) URL to fetch" }),
});

export type HttpToolInput = Static<typeof httpSchema>;

export const httpToolSystemPromptContribution = {
	// 这一行会出现在系统提示的 Available tools 段，决定模型知不知道这个工具存在
	snippet: "Fetch a URL over http(s) and return the page text",
	// 先留空。等真跑几次、看到模型怎么用错，再往这里加一条，那时才知道该写什么
	guidelines: [],
} as const;

const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * 一次请求的解码结果。
 *
 * 接口刻意停在「HTTP 语义」上，而不是 `(url, init) => Response`：
 * 工具本体只需要这些字段，不需要知道底下是 fetch 还是别的 client。
 * 这样单测注入一个普通对象就够了，也不必把 fetch 的类型漏进工具层。
 */
export interface HttpResponse {
	status: number;
	statusText: string;
	contentType: string;
	/** 跟随重定向后的最终地址，可能和请求的 url 不同 */
	finalUrl: string;
	body: string;
}

/**
 * 可注入的操作集合。以后要让请求走代理、走远端，只换这一层。
 */
export interface HttpOperations {
	get: (url: string, signal?: AbortSignal) => Promise<HttpResponse>;
}

const defaultHttpOperations: HttpOperations = {
	async get(url, outerSignal) {
		// signal 必须是「一次请求一个」。放到模块顶层的话，import 那刻就开始计时，
		// 15 秒后这个 signal 永久 aborted，之后所有请求一进来就被取消。
		const timeout = AbortSignal.timeout(DEFAULT_TIMEOUT_MS);
		const signal = outerSignal ? AbortSignal.any([outerSignal, timeout]) : timeout;

		const response = await fetch(url, {
			signal,
			// 不带 cookie / 登录态：给模型用的工具不该继承用户的会话
			credentials: "omit",
		});

		return {
			status: response.status,
			statusText: response.statusText,
			contentType: response.headers.get("content-type") ?? "",
			finalUrl: response.url,
			// 阶段 1 偷懒点：整坨读完再截断。大文件会先占满内存，
			// 阶段 2 改成先看 content-length、超限就 abort。
			body: await response.text(),
		};
	},
};

export interface HttpToolDetails {
	status: number;
	contentType: string;
	finalUrl: string;
	truncation?: TruncationResult;
}

export interface HttpToolOptions {
	operations?: HttpOperations;
}

/**
 * 只放行 http / https。
 * 少了这一步，`file:///C:/Users/...` 就能让模型直接读本地文件，
 * 等于绕开了 read 工具那边的路径处理。
 */
function parseHttpUrl(input: string): URL {
	let url: URL;
	try {
		url = new URL(input);
	} catch {
		throw new Error(`Invalid URL: ${input}`);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error(`Unsupported protocol "${url.protocol}" — only http: and https: are allowed`);
	}
	return url;
}

export function createHttpToolDefinition(
	// 签名跟其它工具保持一致（注册表按 (cwd, options) 调用），http 本身不需要 cwd
	_cwd: string,
	options?: HttpToolOptions,
): ToolDefinition<typeof httpSchema, HttpToolDetails | undefined> {
	const ops = options?.operations ?? defaultHttpOperations;
	return {
		name: "http",
		label: "http",
		// description 是模型真正读的那段话，promptSnippet 只是 Available tools 里的一行摘要
		description: `Fetch a URL over http(s) with GET and return the body as text. Output is truncated to ${formatSize(DEFAULT_MAX_BYTES)}. Non-2xx responses are returned as text rather than thrown, because error bodies usually explain what went wrong.`,
		promptSnippet: httpToolSystemPromptContribution.snippet,
		promptGuidelines: [...httpToolSystemPromptContribution.guidelines],
		parameters: httpSchema,
		async execute(_toolCallId, { url }: HttpToolInput, signal?: AbortSignal, _onUpdate?, _ctx?: ExtensionContext) {
			const target = parseHttpUrl(url);

			let response: HttpResponse;
			try {
				response = await ops.get(target.toString(), signal);
			} catch (error) {
				// abort 之后 fetch 抛的是 DOMException，message 是 "The operation was aborted"，
				// 所以判断要读 signal.aborted，别去匹配 message
				if (signal?.aborted) throw new Error("Request aborted");
				if (error instanceof Error && error.name === "TimeoutError") {
					throw new Error(`Request timed out after ${DEFAULT_TIMEOUT_MS} ms`);
				}
				// 网络层失败（DNS / TLS / 连接被拒）原样抛出，message 对模型有意义
				throw error;
			}

			// 4xx / 5xx 不 throw：错误响应体经常正是模型要的信息
			const statusLine = `HTTP ${response.status} ${response.statusText}`.trimEnd();
			const text = `${statusLine}\n\n${response.body}`;

			const truncation = truncateHead(text);
			const details: HttpToolDetails = {
				status: response.status,
				contentType: response.contentType,
				finalUrl: response.finalUrl,
			};
			// 只在真截断时才挂这个字段，别往会话 JSONL 里塞无用键
			if (truncation.truncated) details.truncation = truncation;

			return {
				content: [{ type: "text" as const, text: truncation.content }],
				details,
			};
		},
	};
}

export function createHttpTool(cwd: string, options?: HttpToolOptions): TypeBoxAgentTool<typeof httpSchema> {
	return wrapToolDefinition(createHttpToolDefinition(cwd, options));
}
