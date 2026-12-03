import type {
	Api,
	AssistantMessage,
	AssistantMessageEvent,
	AssistantMessageEventStream,
	ImageContent,
	JsonValue,
	Message,
	Model,
	SimpleStreamOptions,
	TextContent,
	Tool,
	ToolResultMessage,
	TranscriptContext,
	Usage,
} from "@earendil-works/pi-ai";
import type { Static } from "@earendil-works/pi-schema";

/**
 * agent loop 使用的流式函数；`Models.streamSimple` 满足此形状。
 *
 * 该循环传入的是规范化后的 transcript：系统提示与工具声明由 transcript 的
 * system 消息承载，而不是通过 `context.systemPrompt` 或 `context.tools`。
 *
 * 契约：
 * - 请求、模型或运行时失败时不得抛出异常，也不得返回 rejected promise。
 * - 必须返回 AssistantMessageEventStream。
 * - 失败必须通过协议事件以及一条最终的 AssistantMessage 表达；该消息的
 *   stopReason 为 "error" 或 "aborted"，并带有 errorMessage。
 *
 * Stream function used by the agent loop. `Models.streamSimple` satisfies
 * this shape.
 *
 * The loop passes a normalized transcript: the system prompt and tool
 * declarations are carried by the transcript's system messages, never by
 * `context.systemPrompt` or `context.tools`.
 *
 * Contract:
 * - Must not throw or return a rejected promise for request/model/runtime failures.
 * - Must return an AssistantMessageEventStream.
 * - Failures must be encoded in the returned stream via protocol events and a
 *   final AssistantMessage with stopReason "error" or "aborted" and errorMessage.
 */
export type StreamFn = (
	model: Model<Api>,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
) => AssistantMessageEventStream | Promise<AssistantMessageEventStream>;

/**
 * 单条 assistant 消息中的工具调用如何执行。
 *
 * - "sequential"：每个工具调用依次完成准备、执行和收尾后，才开始下一个。
 * - "parallel"：工具调用依次准备，然后允许执行的工具并发运行。
 *   `tool_execution_end` 在每个工具收尾后按完成顺序发出，而工具结果消息产物
 *   稍后按 assistant 源顺序发出。
 *
 * Configuration for how tool calls from a single assistant message are executed.
 *
 * - "sequential": each tool call is prepared, executed, and finalized before the next one starts.
 * - "parallel": tool calls are prepared sequentially, then allowed tools execute concurrently.
 *   `tool_execution_end` is emitted in tool completion order after each tool is finalized,
 *   while tool-result message artifacts are emitted later in assistant source order.
 */
export type ToolExecutionMode = "sequential" | "parallel";

/**
 * agent loop 到达队列 drain 点时，注入多少条排队的用户消息。
 *
 * - "all"：在该点排空并注入所有排队消息。
 * - "one-at-a-time"：只排空并注入最早的一条，其余继续排队等待后续 drain 点。
 *
 * Controls how many queued user messages are injected when the agent loop reaches a queue drain point.
 *
 * - "all": drain and inject every queued message at that point.
 * - "one-at-a-time": drain and inject only the oldest queued message, leaving the rest queued for later drain points.
 */
export type QueueMode = "all" | "one-at-a-time";

/** assistant 消息发出的单个工具调用内容块。A single tool call content block emitted by an assistant message. */
export type AgentToolCall = Extract<AssistantMessage["content"][number], { type: "toolCall" }>;

/**
 * `beforeToolCall` 的返回值。
 *
 * 返回 `{ block: true }` 会阻止工具执行；循环改为发出一个错误工具结果，
 * `reason` 就是该结果中显示的文本，省略时使用默认的阻止消息。
 *
 * Result returned from `beforeToolCall`.
 *
 * Returning `{ block: true }` prevents the tool from executing. The loop emits an error tool result instead.
 * `reason` becomes the text shown in that error result. If omitted, a default blocked message is used.
 */
export interface BeforeToolCallResult {
	block?: boolean;
	reason?: string;
	/**
	 * 提示 agent 在当前工具批次结束后停止。
	 * 只有当该批次中所有已收尾的工具结果都将此项设为 true 时，才会提前终止。
	 *
	 * Hint that the agent should stop after the current tool batch when this call is blocked.
	 * Early termination only happens when every finalized tool result in the batch sets this to true.
	 */
	terminate?: boolean;
}

/**
 * `afterToolCall` 返回的部分覆盖值。
 *
 * 合并语义按字段逐个进行：
 * - `content`：提供时完整替换工具结果的内容数组
 * - `details`：提供时完整替换工具结果的 details 值
 * - `isError`：提供时替换工具结果的错误标志
 * - `usage`：提供时替换工具结果的 usage
 * - `terminate`：提供时替换提前终止提示
 * - `structuredContent`：提供时替换结构化内容。若提供了 `content` 却没有同时提供它，
 *   结构化内容会被丢弃，因为它可能不再与内容匹配；若要保留，请与 `content` 一起返回。
 *
 * 其余未提供的字段保留工具执行后的原值。`content`、`details` 和 `usage`
 * 不做深度合并。
 *
 * Partial override returned from `afterToolCall`.
 *
 * Merge semantics are field-by-field:
 * - `content`: if provided, replaces the tool result content array in full
 * - `details`: if provided, replaces the tool result details value in full
 * - `isError`: if provided, replaces the tool result error flag
 * - `usage`: if provided, replaces the tool result usage
 * - `terminate`: if provided, replaces the early-termination hint
 * - `structuredContent`: if provided, replaces the structured content. If `content` is provided
 *   without it, the structured content is dropped, because it may no longer match the content.
 *   Return it along with `content` to keep it.
 *
 * Other omitted fields keep the original executed tool result values.
 * There is no deep merge for `content`, `details`, or `usage`.
 */
export interface AfterToolCallResult {
	/** 返回给模型的内容（文本或图片）；提供时完整替换原内容数组。Content: if provided, replaces the tool result content array in full. */
	content?: (TextContent | ImageContent)[];
	/** 供日志或 UI 使用的结构化详情；提供时完整替换原值。Details: if provided, replaces the tool result details value in full. */
	details?: unknown;
	/** 与工具 `outputSchema` 匹配的机器可读结构化内容；提供时完整替换原值。 */
	structuredContent?: JsonValue;
	/** 错误标志；提供时替换原值。IsError: if provided, replaces the tool result error flag. */
	isError?: boolean;
	/** 工具执行本身的 usage（如可用），不用于主 LLM 上下文计费。Usage from the final tool execution itself, if available. Not used for main LLM context accounting. */
	usage?: Usage;
	/**
	 * 提示 agent 在当前工具批次结束后停止。
	 * 只有该批次中所有已收尾的工具结果都将此项设为 true 时，才会提前终止。
	 *
	 * Hint that the agent should stop after the current tool batch.
	 * Early termination only happens when every finalized tool result in the batch sets this to true.
	 */
	terminate?: boolean;
}

/** 传给 `beforeToolCall` 的上下文。Context passed to `beforeToolCall`. */
export interface BeforeToolCallContext {
	/** 请求该工具调用的 assistant 消息。The assistant message that requested the tool call. */
	assistantMessage: AssistantMessage;
	/** `assistantMessage.content` 中的原始工具调用块。The raw tool call block from `assistantMessage.content`. */
	toolCall: AgentToolCall;
	/** 已按目标工具 schema 校验的参数。Validated tool arguments for the target tool schema. */
	args: unknown;
	/** 准备该工具调用时的当前 agent 上下文。Current agent context at the time the tool call is prepared. */
	context: AgentContext;
}

/** 传给 `afterToolCall` 的上下文。Context passed to `afterToolCall`. */
export interface AfterToolCallContext {
	/** 请求该工具调用的 assistant 消息。The assistant message that requested the tool call. */
	assistantMessage: AssistantMessage;
	/** `assistantMessage.content` 中的原始工具调用块。The raw tool call block from `assistantMessage.content`. */
	toolCall: AgentToolCall;
	/** 已按目标工具 schema 校验的参数。Validated tool arguments for the target tool schema. */
	args: unknown;
	/** 应用任何 `afterToolCall` 覆盖之前的已执行工具结果。The executed tool result before any `afterToolCall` overrides are applied. */
	result: AgentToolResult<any>;
	/** 该工具结果当前是否被视为错误。Whether the executed tool result is currently treated as an error. */
	isError: boolean;
	/** 收尾该工具调用时的当前 agent 上下文。Current agent context at the time the tool call is finalized. */
	context: AgentContext;
}

/** 传给已完成轮次回调的上下文。Context passed to completed-turn callbacks. */
export interface AgentTurnContext {
	/** 完成本轮的 assistant 消息。The assistant message that completed the turn. */
	message: AssistantMessage;
	/** 本轮发出的工具结果消息。Tool result messages emitted for the completed turn. */
	toolResults: ToolResultMessage[];
	/** 追加本轮 assistant 消息和工具结果后的当前 agent 上下文。Current agent context after the turn's assistant message and tool results have been appended. */
	context: AgentContext;
	/** 本次 loop 调用若在此处退出将返回的消息。prompt 运行包含初始 prompt 消息；continuation 运行不包含已有的上下文消息。Messages that this loop invocation will return if it exits at this point. Prompt runs include the initial prompt messages; continuation runs do not include pre-existing context messages. */
	newMessages: AgentMessage[];
}

/** `FinishTurn` 返回的决策；返回 undefined 保持正常调度。Decision returned by {@link FinishTurn}. Returning undefined preserves normal scheduling. */
export type AgentTurnDecision = { action: "continue" } | { action: "end" };

/**
 * 在完整 assistant 轮次及其所有工具结果消息之后、`turn_end` 之前调用。
 * 正常轮次下，`{ action: "continue" }` 确保再进行一次 provider 请求；
 * 工具结果、steering 或 follow-up 的调度可以满足该请求，不会额外增加请求，
 * 否则循环会用当前上下文再继续一次。返回 undefined 保持正常调度。
 * 错误和中止响应仍是硬退出。
 *
 * Called after a completed assistant turn and all of its tool-result messages, but before `turn_end`.
 * On a normal turn, `{ action: "continue" }` ensures one next provider request. Tool-result, steering, or
 * follow-up scheduling can satisfy that request and adds no extra request; otherwise the loop continues once
 * with the current context. Error and aborted responses remain hard exits.
 */
export type FinishTurn = (
	turn: AgentTurnContext,
	signal?: AbortSignal,
) => AgentTurnDecision | void | Promise<AgentTurnDecision | undefined> | Promise<void>;

/** agent loop 在开始下一次 provider 请求前使用的替换运行时状态。Replacement runtime state used by the agent loop before starting another provider request. */
export interface AgentLoopTurnUpdate {
	/** 下一次 provider 请求使用的上下文。Context for the next provider request. */
	context?: AgentContext;
	/** 在下一次 provider 请求前追加的消息，走正常生命周期事件。Messages to append before the next provider request, with normal lifecycle events. */
	messages?: AgentMessage[];
	/** 下一次 provider 请求使用的模型。Model for the next provider request. */
	model?: Model<any>;
	/** 下一次 provider 请求使用的思考级别。Thinking level for the next provider request. */
	thinkingLevel?: ThinkingLevel;
}

/** 对话式 provider 请求发出前一刻可用的运行时状态。Runtime state available immediately before a conversational provider request. */
export interface PrepareRequestContext {
	context: AgentContext;
	model: Model<any>;
	thinkingLevel: ThinkingLevel;
}

/** 正在准备的这次 provider 请求所使用的替换运行时状态。Replacement runtime state for the provider request being prepared. */
export type AgentRequestUpdate = Omit<AgentLoopTurnUpdate, "messages">;

/**
 * 在每次对话式 provider 请求之前调用，包括第一次请求。
 * 回调运行时，待处理消息已经追加并发出。
 *
 * Called immediately before every conversational provider request, including the first.
 * Pending messages have already been appended and emitted when this callback runs.
 */
export type PrepareRequest = (
	request: PrepareRequestContext,
	signal?: AbortSignal,
) => AgentRequestUpdate | void | Promise<AgentRequestUpdate | undefined> | Promise<void>;

/** 下一轮开始前传给 `prepareNextTurn` 的上下文。 */
export interface PrepareNextTurnContext extends AgentTurnContext {}

/** agent loop 的完整配置；继承 `SimpleStreamOptions`。 */
export interface AgentLoopConfig extends SimpleStreamOptions {
	/** 使用的模型。 */
	model: Model<any>;

	/**
	 * 在每次 LLM 调用前，把 AgentMessage[] 转换成 LLM 可理解的 Message[]。
	 *
	 * 每个 AgentMessage 必须转换成 SystemMessage、UserMessage、AssistantMessage 或
	 * ToolResultMessage。无法转换的 AgentMessage（如仅 UI 的通知、状态消息）应被过滤掉。
	 *
	 * 契约：不得抛出或 reject。应返回安全的兜底值。抛出异常会中断底层 agent loop，
	 * 无法产生正常的事件序列。
	 *
	 * Converts AgentMessage[] to LLM-compatible Message[] before each LLM call.
	 *
	 * Each AgentMessage must be converted to a SystemMessage, UserMessage, AssistantMessage, or ToolResultMessage
	 * that the LLM can understand. AgentMessages that cannot be converted (e.g., UI-only notifications,
	 * status messages) should be filtered out.
	 *
	 * Contract: must not throw or reject. Return a safe fallback value instead.
	 * Throwing interrupts the low-level agent loop without producing a normal event sequence.
	 *
	 * @example
	 * ```typescript
	 * convertToLlm: (messages) => messages.flatMap(m => {
	 *   if (m.role === "custom") {
	 *     // Convert custom message to user message
	 *     return [{ role: "user", content: m.content, timestamp: m.timestamp }];
	 *   }
	 *   if (m.role === "notification") {
	 *     // Filter out UI-only messages
	 *     return [];
	 *   }
	 *   // Pass through standard LLM messages
	 *   return [m];
	 * })
	 * ```
	 */
	convertToLlm: (messages: AgentMessage[]) => Message[] | Promise<Message[]>;

	/**
	 * 在 `convertToLlm` 之前对上下文应用的可选变换。
	 *
	 * 用于在 AgentMessage 层级执行操作：
	 * - 上下文窗口管理（裁剪旧消息）
	 * - 从外部源注入上下文
	 *
	 * 契约：不得抛出或 reject。应返回原始消息或其他安全的兜底值。
	 *
	 * Optional transform applied to the context before `convertToLlm`.
	 *
	 * Use this for operations that work at the AgentMessage level:
	 * - Context window management (pruning old messages)
	 * - Injecting context from external sources
	 *
	 * Contract: must not throw or reject. Return the original messages or another
	 * safe fallback value instead.
	 *
	 * @example
	 * ```typescript
	 * transformContext: async (messages) => {
	 *   if (estimateTokens(messages) > MAX_TOKENS) {
	 *     return pruneOldMessages(messages);
	 *   }
	 *   return messages;
	 * }
	 * ```
	 */
	transformContext?: (messages: AgentMessage[], signal?: AbortSignal) => Promise<AgentMessage[]>;

	/**
	 * 每次 LLM 调用时动态解析 API key。
	 *
	 * 适用于长工具执行阶段可能过期的短时 OAuth token（例如 GitHub Copilot）。
	 *
	 * 契约：不得抛出或 reject。没有可用 key 时返回 undefined。
	 *
	 * Resolves an API key dynamically for each LLM call.
	 *
	 * Useful for short-lived OAuth tokens (e.g., GitHub Copilot) that may expire
	 * during long-running tool execution phases.
	 *
	 * Contract: must not throw or reject. Return undefined when no key is available.
	 */
	getApiKey?: (provider: string) => Promise<string | undefined> | string | undefined;

	/**
	 * 在 assistant 消息和所有工具结果消息发出后、`turn_end` 之前调用。
	 * `{ action: "end" }` 直接结束运行，不轮询队列，也不准备下一次请求。
	 * 正常轮次下，`{ action: "continue" }` 确保进行下一次 provider 请求；
	 * 工具结果、steering 或 follow-up 的调度可以满足该请求，不会额外增加请求，
	 * 否则循环会用当前上下文再继续一次。返回 undefined 保持正常调度。
	 * 错误和中止响应仍是硬退出。
	 *
	 * Called after the assistant message and all tool-result messages have been emitted, immediately before `turn_end`.
	 * `{ action: "end" }` ends the run without polling queues or preparing another request.
	 * On a normal turn, `{ action: "continue" }` ensures one next provider request. Tool-result, steering, or
	 * follow-up scheduling can satisfy that request and adds no extra request; otherwise the loop continues once
	 * with the current context. Returning undefined preserves normal scheduling. Error and aborted responses remain
	 * hard exits.
	 */
	finishTurn?: FinishTurn;

	/**
	 * 在每次对话式 provider 请求之前调用，包括第一次请求。
	 * 待处理消息已经追加。返回的 context、model 和 thinking level 会替换本次运行中
	 * 当前及后续请求的运行时值。该钩子不轮询队列。
	 *
	 * Called immediately before every conversational provider request, including the first.
	 * Pending messages have already been appended. The returned context, model, and thinking level
	 * replace the runtime values for this and later requests in the run. This hook does not poll queues.
	 */
	prepareRequest?: PrepareRequest;

	/**
	 * 在 `turn_end` 之后、循环将继续时、下一轮开始前调用。
	 * 返回替换的 context/model/thinking 状态，或要追加的消息，以影响下一轮。
	 * 返回 undefined 继续使用当前 context/config。
	 *
	 * Called after `turn_end` when the loop will continue, immediately before the next turn starts.
	 * Return replacement context/model/thinking state or messages to append to affect that turn.
	 * Return undefined to keep using the current context/config.
	 */
	prepareNextTurn?: (
		context: PrepareNextTurnContext,
	) => AgentLoopTurnUpdate | undefined | Promise<AgentLoopTurnUpdate | undefined>;

	/**
	 * 返回要在运行途中注入对话的 steering 消息。
	 *
	 * 在当前 assistant 轮次执行完工具调用后调用，除非 `finishTurn` 结束了运行。
	 * 若返回消息，它们会在下一次 LLM 调用前加入上下文。
	 * 当前 assistant 消息中的工具调用不会被跳过。
	 *
	 * 用途：在 agent 工作时“引导”它。
	 *
	 * 契约：不得抛出或 reject。没有消息时返回 []。
	 *
	 * Returns steering messages to inject into the conversation mid-run.
	 *
	 * Called after the current assistant turn finishes executing its tool calls, unless `finishTurn` ends the run.
	 * If messages are returned, they are added to the context before the next LLM call.
	 * Tool calls from the current assistant message are not skipped.
	 *
	 * Use this for "steering" the agent while it's working.
	 *
	 * Contract: must not throw or reject. Return [] when no steering messages are available.
	 */
	getSteeringMessages?: () => Promise<AgentMessage[]>;

	/**
	 * 返回 agent 本应停止后要处理的 follow-up 消息。
	 *
	 * 当 agent 没有更多工具调用、也没有 steering 消息时调用。
	 * 若返回消息，它们会加入上下文，agent 继续下一轮。
	 *
	 * 用途：等待 agent 完成后再处理的后续消息。
	 *
	 * 契约：不得抛出或 reject。没有消息时返回 []。
	 *
	 * Returns follow-up messages to process after the agent would otherwise stop.
	 *
	 * Called when the agent has no more tool calls and no steering messages.
	 * If messages are returned, they're added to the context and the agent
	 * continues with another turn.
	 *
	 * Use this for follow-up messages that should wait until the agent finishes.
	 *
	 * Contract: must not throw or reject. Return [] when no follow-up messages are available.
	 */
	getFollowUpMessages?: () => Promise<AgentMessage[]>;

	/**
	 * 工具执行模式。
	 * - "sequential"：逐个执行工具调用
	 * - "parallel"：顺序预检工具调用，然后并发执行允许执行的工具；
	 *   每个工具收尾后按完成顺序发出 `tool_execution_end`，
	 *   然后按 assistant 源顺序稍后发出工具结果消息产物
	 *
	 * 默认值："parallel"
	 *
	 * Tool execution mode.
	 * - "sequential": execute tool calls one by one
	 * - "parallel": preflight tool calls sequentially, then execute allowed tools concurrently;
	 *   emit `tool_execution_end` in tool completion order after each tool is finalized,
	 *   then emit tool-result message artifacts later in assistant source order
	 *
	 * Default: "parallel"
	 */
	toolExecution?: ToolExecutionMode;

	/**
	 * 在工具执行前、参数校验后调用。
	 *
	 * 返回 `{ block: true }` 阻止执行；循环改为发出错误工具结果。
	 * 被阻止的结果也可设置 `terminate: true`，参与批次提前终止规则。
	 * 钩子接收 agent 的中止信号，并有责任响应它。
	 *
	 * Called before a tool is executed, after arguments have been validated.
	 *
	 * Return `{ block: true }` to prevent execution. The loop emits an error tool result instead.
	 * A blocked result can also set `terminate: true` to participate in the batch early-termination rule.
	 * The hook receives the agent abort signal and is responsible for honoring it.
	 */
	beforeToolCall?: (context: BeforeToolCallContext, signal?: AbortSignal) => Promise<BeforeToolCallResult | undefined>;

	/**
	 * 在工具执行完成后、`tool_execution_end` 和工具结果消息事件发出前调用。
	 *
	 * 返回 `AfterToolCallResult` 以覆盖已执行工具结果的部分内容：
	 * - `content` 替换完整内容数组
	 * - `details` 替换完整 details 载荷
	 * - `isError` 替换错误标志
	 * - `usage` 替换工具结果的 usage
	 * - `terminate` 替换提前终止提示
	 *
	 * 未提供的字段保留原值。不做深度合并。
	 * 钩子接收 agent 的中止信号，并有责任响应它。
	 *
	 * Called after a tool finishes executing, before `tool_execution_end` and tool-result message events are emitted.
	 *
	 * Return an `AfterToolCallResult` to override parts of the executed tool result:
	 * - `content` replaces the full content array
	 * - `details` replaces the full details payload
	 * - `isError` replaces the error flag
	 * - `usage` replaces the tool result usage
	 * - `terminate` replaces the early-termination hint
	 *
	 * Any omitted fields keep their original values. No deep merge is performed.
	 * The hook receives the agent abort signal and is responsible for honoring it.
	 */
	afterToolCall?: (context: AfterToolCallContext, signal?: AbortSignal) => Promise<AfterToolCallResult | undefined>;
}

/**
 * 支持思考/推理的模型所使用的思考级别。
 * 注意："xhigh" 和 "max" 仅部分模型族支持。请使用 @earendil-works/pi-ai 中的
 * 模型思考级别元数据来检测具体模型是否支持。
 *
 * Thinking/reasoning level for models that support it.
 * Note: "xhigh" and "max" are only supported by selected model families. Use model
 * thinking-level metadata from @earendil-works/pi-ai to detect support for a concrete model.
 */
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/**
 * 自定义 app 消息的可扩展接口。
 * app 可通过声明合并（declaration merging）扩展它：
 *
 * Extensible interface for custom app messages.
 * Apps can extend via declaration merging:
 *
 * @example
 * ```typescript
 * declare module "@mariozechner/agent" {
 *   interface CustomAgentMessages {
 *     artifact: ArtifactMessage;
 *     notification: NotificationMessage;
 *   }
 * }
 * ```
 */
export interface CustomAgentMessages {
	// Empty by default - apps extend via declaration merging
}

/**
 * AgentMessage：LLM 消息与自定义消息的联合类型。
 * 该抽象允许 app 添加自定义消息类型，同时保持类型安全并与基础 LLM 消息兼容。
 *
 * AgentMessage: Union of LLM messages + custom messages.
 * This abstraction allows apps to add custom message types while maintaining
 * type safety and compatibility with the base LLM messages.
 */
export type AgentMessage = Message | CustomAgentMessages[keyof CustomAgentMessages];

/**
 * 公开的 agent 状态。
 *
 * `tools` 和 `messages` 使用访问器属性，以便实现可以在存储前复制赋值的数组。
 *
 * Public agent state.
 *
 * `tools` and `messages` use accessor properties so implementations can copy
 * assigned arrays before storing them.
 */
export interface AgentState {
	/**
	 * 当前系统提示，从 transcript 的 system 消息重放而来。
	 *
	 * 只读：要更改提示，请追加一条带 `content` 或 `sections` 的 system 消息。
	 * 在 `initialState` 中，它会作为开头的 system 消息种子。
	 *
	 * Current system prompt, replayed from the transcript's system messages.
	 *
	 * Read-only: to change the prompt, append a system message with `content` or `sections`.
	 * In `initialState`, this seeds the leading system message.
	 */
	readonly systemPrompt: string;
	/** 未来轮次使用的活动模型。Active model used for future turns. */
	model: Model<any>;
	/** 未来轮次请求的推理级别。Requested reasoning level for future turns. */
	thinkingLevel: ThinkingLevel;
	/**
	 * 可执行工具。赋值新数组会复制顶层数组。
	 *
	 * 与 transcript 中声明的工具之间的差异，会在下一次请求前通过 system 消息告知模型。
	 *
	 * Executable tools. Assigning a new array copies the top-level array.
	 *
	 * Differences from the tools declared in the transcript are announced to the model
	 * with a system message before the next request.
	 */
	set tools(tools: AgentTool<any>[]);
	get tools(): AgentTool<any>[];
	/**
	 * 对话 transcript。赋值新数组会复制顶层数组。
	 *
	 * transcript 中的 system 消息承载提示与工具声明。
	 *
	 * Conversation transcript. Assigning a new array copies the top-level array.
	 *
	 * System messages in the transcript carry the prompt and tool declarations.
	 */
	set messages(messages: AgentMessage[]);
	get messages(): AgentMessage[];
	/**
	 * 当 agent 正在处理 prompt 或 continuation 时为 true。
	 *
	 * 该值会一直保持到 awaited 的 `agent_end` 监听器结算完毕。
	 *
	 * True while the agent is processing a prompt or continuation.
	 *
	 * This remains true until awaited `agent_end` listeners settle.
	 */
	readonly isStreaming: boolean;
	/** 当前流式响应中的部分 assistant 消息（如果有）。Partial assistant message for the current streamed response, if any. */
	readonly streamingMessage?: AgentMessage;
	/** 当前正在执行的工具调用 id。Tool call ids currently executing. */
	readonly pendingToolCalls: ReadonlySet<string>;
	/** 最近一次失败或中止的 assistant 轮次产生的错误消息（如果有）。Error message from the most recent failed or aborted assistant turn, if any. */
	readonly errorMessage?: string;
}

/** 工具产生的最终或部分结果。Final or partial result produced by a tool. */
export interface AgentToolResult<T = JsonValue | undefined> {
	/** 返回给模型的文本或图片内容。Text or image content returned to the model. */
	content: (TextContent | ImageContent)[];
	/** 供日志或 UI 渲染的任意结构化详情。Arbitrary structured details for logs or UI rendering. */
	details: T;
	/**
	 * 与工具 `outputSchema` 匹配的机器可读结果，供程序化调用方使用。不会发送给模型；
	 * `content` 仍是面向模型的结果。
	 *
	 * Machine-readable result matching the tool's `outputSchema`, for programmatic callers. Not sent
	 * to the model; `content` remains the model-facing result.
	 */
	structuredContent?: JsonValue;
	/** 工具执行本身的 usage（如可用），不用于主 LLM 上下文计费。Usage from the final tool execution itself, if available. Not used for main LLM context accounting. */
	usage?: Usage;
	/**
	 * 不抛出异常地报告失败。模型会把 `content` 视为错误结果（与抛出的错误相同），
	 * 但 `details` 和 `structuredContent` 会保留给 UI 和程序化调用方。
	 *
	 * Report a failure without throwing. The model sees `content` as an error result, like a thrown
	 * error, but `details` and `structuredContent` are kept for the UI and programmatic callers.
	 */
	isError?: boolean;
	/**
	 * 提示 agent 在当前工具批次结束后停止。
	 * 只有该批次中所有已收尾的工具结果都将此项设为 true 时，才会提前终止。
	 *
	 * Hint that the agent should stop after the current tool batch.
	 * Early termination only happens when every finalized tool result in the batch sets this to true.
	 */
	terminate?: boolean;
}

/** 钩子运行后工具调用的最终结果。Final outcome of a tool call after hooks ran. */
export interface AgentToolCallOutcome {
	toolCall: AgentToolCall;
	result: AgentToolResult<any>;
	isError: boolean;
	/** `execute()` 耗时（毫秒），使用单调时钟测量；工具未运行时缺省。Milliseconds `execute()` took, measured with a monotonic clock; absent when the tool did not run. */
	durationMs?: number;
}

/**
 * 工具用来流式发送部分执行更新的回调。
 *
 * 回调的作用域是当前 `execute()` 调用。工具 promise settle 之后发起的调用会被忽略。
 *
 * Callback used by tools to stream partial execution updates.
 *
 * The callback is scoped to the current `execute()` invocation. Calls made after
 * the tool promise settles are ignored.
 */
export type AgentToolUpdateCallback<T = any> = (partialResult: AgentToolResult<T>) => void;

/**
 * 参数 schema 为 `TParameters` 的工具的实参类型：pi-schema 的 `Static<TParameters>`
 * （即 builders 的类型；常见 TypeBox 类型用 TypeBox 的；否则为 `unknown`），
 * `AgentTool<any>` 则为 `any`。
 *
 * The arguments type of a tool with parameter schema `TParameters`: pi-schema's `Static<TParameters>` (the builders'
 * type, TypeBox's for the common TypeBox kinds, else `unknown`), and `any` for `AgentTool<any>`.
 */
export type AgentToolParams<TParameters> = IsAny<TParameters> extends true ? any : Static<TParameters>;

// 对约束为 object 的 T，`0 extends 1 & T` 会过早解析；这种写法会等到实参传入再判断。
// `0 extends 1 & T` is resolved too early for a `T` constrained to `object`; this form waits for the argument.
type IsAny<T> = boolean extends (T extends never ? true : false) ? true : false;

/**
 * agent 运行时使用的工具定义。`parameters` 可以是任意 JSON Schema 对象；
 * `execute` 收到的类型见 {@link AgentToolParams}。
 *
 * Tool definition used by the agent runtime. `parameters` is any JSON Schema object; see {@link AgentToolParams} for
 * the type `execute` receives.
 */
export interface AgentTool<TParameters extends object = object, TDetails = any> extends Tool<TParameters> {
	/** 供 UI 显示的人类可读标签。Human-readable label for UI display. */
	label: string;
	/**
	 * 可选的兼容 shim，在 schema 校验前处理原始工具调用参数。
	 * 必须返回匹配 `TParameters` 的对象。
	 *
	 * Optional compatibility shim for raw tool-call arguments before schema validation.
	 * Must return an object that matches `TParameters`.
	 */
	prepareArguments?: (args: unknown) => AgentToolParams<TParameters>;
	/**
	 * 成功结果中 `structuredContent` 的 JSON Schema。声明该 schema 的工具应始终设置
	 * `structuredContent`。
	 *
	 * JSON Schema of `structuredContent` in successful results. Tools that declare it should always
	 * set `structuredContent`.
	 */
	outputSchema?: object;
	/**
	 * 执行工具调用。失败时抛出异常，或返回带 `isError: true` 的结果；
	 * 不要只在 `content` 中描述失败。
	 *
	 * Execute the tool call. Throw on failure, or return a result with `isError: true`; do not only
	 * describe the failure in `content`.
	 */
	execute: (
		toolCallId: string,
		params: AgentToolParams<TParameters>,
		signal?: AbortSignal,
		onUpdate?: AgentToolUpdateCallback<TDetails>,
	) => Promise<AgentToolResult<TDetails>>;
	/** 针对“持久意图已存在但结果未知”的副作用恢复策略。Recovery policy for an effect whose durable intent exists but whose outcome is unknown. */
	replay?: "never" | "safe";
	/**
	 * 各工具的执行模式覆盖。
	 * - "sequential"：该工具必须与其他工具调用逐个执行。
	 * - "parallel"：该工具可与其他工具调用并发执行。
	 *
	 * 省略时使用默认执行模式。
	 *
	 * Per-tool execution mode override.
	 * - "sequential": this tool must execute one at a time with other tool calls.
	 * - "parallel": this tool can execute concurrently with other tool calls.
	 *
	 * If omitted, the default execution mode applies.
	 */
	executionMode?: ToolExecutionMode;
}

/** 传给底层 agent loop 的上下文快照。Context snapshot passed into the low-level agent loop. */
export interface AgentContext {
	/** 模型可见的 transcript。Transcript visible to the model. */
	messages: AgentMessage[];
	/** 本次运行中可执行的工具。Tools available for execution in this run. */
	tools?: AgentTool<any>[];
}

/**
 * Agent 为 UI 更新发出的事件。
 *
 * `agent_end` 是一次运行最后发出的事件，但该事件上 awaited 的 `Agent.subscribe()`
 * 监听器仍属于运行结算的一部分；只有这些监听器完成后，agent 才会进入空闲状态。
 *
 * Events emitted by the Agent for UI updates.
 *
 * `agent_end` is the last event emitted for a run, but awaited `Agent.subscribe()`
 * listeners for that event are still part of run settlement. The agent becomes
 * idle only after those listeners finish.
 */
export type AgentEvent =
	// Agent 生命周期 / Agent lifecycle
	| { type: "agent_start" }
	| { type: "agent_end"; messages: AgentMessage[] }
	// 轮次生命周期——一轮是一次 assistant 响应加上任意工具调用/结果
	// Turn lifecycle - a turn is one assistant response + any tool calls/results
	| { type: "turn_start" }
	| { type: "turn_end"; message: AgentMessage; toolResults: ToolResultMessage[] }
	// 消息生命周期——对 system、user、assistant 和 toolResult 消息发出
	// Message lifecycle - emitted for system, user, assistant, and toolResult messages
	| { type: "message_start"; message: AgentMessage }
	// 仅在 assistant 消息流式输出期间发出 / Only emitted for assistant messages during streaming
	| { type: "message_update"; message: AgentMessage; assistantMessageEvent: AssistantMessageEvent }
	| { type: "message_end"; message: AgentMessage }
	// 工具执行生命周期 / Tool execution lifecycle
	| { type: "tool_execution_start"; toolCallId: string; toolName: string; args: any }
	| { type: "tool_execution_update"; toolCallId: string; toolName: string; args: any; partialResult: any }
	| {
			type: "tool_execution_end";
			toolCallId: string;
			toolName: string;
			result: any;
			isError: boolean;
			/** `execute()` 耗时（毫秒），使用单调时钟测量；工具未运行时缺省。Milliseconds `execute()` took, measured with a monotonic clock; absent when the tool did not run. */
			durationMs?: number;
	  };
