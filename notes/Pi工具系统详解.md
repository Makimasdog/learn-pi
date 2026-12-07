# Pi 工具系统详解

> 面向：会 TypeScript、想搞懂「一个 coding agent 的工具系统到底怎么运转」的人。
> 所有结论都在本仓库源码里能查到，文末有代码地图。
> 文中例子来自两个真实实现：`git`（读仓库状态）和 `http`（抓网页）。

---

## 〇、先纠正一个前提

> **「模型是怎么生成 schema 的？」——模型不生成 schema。**

这句话很关键，搞反了后面全乱。实际流程是：

| 谁 | 做什么 | 什么时候 |
| --- | --- | --- |
| 开发者 | 用 TypeBox 写 `parameters` schema | 写代码时，编译期就定死 |
| 程序 | 把 schema 随请求发给模型服务商 | 每次请求 |
| 模型 | 读懂 schema，据此**生成参数值**（JSON） | 推理时 |
| 程序 | 拿参数值去校验、执行 | 收到回复后 |

模型产出的是「这个 JSON：

```json
{ "url": "https://example.com" }
```

」，不是 schema。schema 是那个 JSON 该长什么样的**规格说明书**，作者是你。

之所以容易搞混，是因为模型确实会读 schema 并遵守它——看起来像它在生成规格。其实它只是个很会照表格填表的人。

---

## 一、模型被告知「有哪些工具」的两条独立路径

这点很多人漏掉：工具信息走了**两条路**，而且互相不重叠。

### 路径 A：结构化声明（完整 schema）

每个工具的 `name` / `description` / `parameters` 会被转成服务商要求的格式，随请求发送。

`packages/ai/src/api/anthropic-messages.ts` 的 `convertTools()`（约 1776 行）：

```ts
return tools.map((tool, index) => {
    const parameters = getJsonSchemaToolParameters(tool, strict);
    const schema = parameters as { properties?: unknown; required?: string[]; ... };
    const legacyInputSchema = {
        type: "object",
        properties: schema.properties ?? {},
        required: schema.required ?? [],
        ...
    };
    return { name: tool.name, description: tool.description, input_schema: inputSchema };
});
```

模型收到的是一份 JSON Schema。它照这个填参数，服务商那边有些还会做 constrained sampling（把生成限制在 schema 合法范围内）。

**这里有个真实适配细节**：代码注释写着

> Anthropic rejects root anyOf/oneOf/allOf with a 400.

所以 `convertTools` 只保留 `properties` / `required` / `additionalProperties` / `$defs` 这些根级关键字，把根上的 `anyOf` 砍掉了。意思是：**你的 schema 如果整体是一个 `Type.Union(...)`，到了 Anthropic 会丢掉信息甚至报错**。把 union 放在属性上（像 `git` 工具的 `action` 字段）才安全。

这类「方言差异」是工具系统最容易被忽略的一层：schema 是标准 JSON Schema，但每个 provider 支持的子集不同，得有人在中间做裁剪。

### 路径 B：系统提示里的一行摘要

`packages/coding-agent/src/core/agent-session.ts`（约 3749 行）把每个工具的 `promptSnippet` 收集成一张表，最终渲染成系统提示里的一段：

```
- read: Read a file from the filesystem
- bash: Execute a shell command
- git: Inspect git state: status, diff, log, show
```

注意这里**只有名字和一句话**，没有参数。参数在路径 A 里。

这解释了一个高频困惑：**为什么我注册了工具，模型却像不知道它存在？**

因为 `promptSnippet` 是可选的。不写它，工具照样能通过 `--tools +name` 调用，但系统提示里那一行不会出现——模型得先从结构化声明里自己发现它。在工具很多的时候，那一行摘要就是「注意力入口」。

---

## 二、系统的分层：三层 index + 单向依赖

```
src/index.ts                  包的公共 API（对 npm 用户承诺的部分）
  ↓
src/core/index.ts             core 层的汇总
  ↓
src/core/tools/index.ts       工具注册表 + barrel（9 处注册点在这）
  ↓
src/core/tools/xxx.ts         具体实现：git.ts / http.ts / ls.ts ...
  ↓
tool-definition-wrapper.ts / truncate.ts / extensions/types.ts   共用零件
```

另有一条侧链：

```
renderers/index.ts  ← 只做渲染，不认识工具的执行逻辑
  ↓
renderers/xxx.ts
```

### 为什么 renderers 要单独拆

`renderers/index.ts` 顶部注释写得很直白：

> 导入这个而不是 `core/tools/index.ts`，可以让只做渲染的进程少加载约 17 MB 的模块图。

一个只负责「把工具调用画到终端」的进程，不需要 typebox、不需要 fs、不需要 git 子进程。拆开之后它可以只 import 渲染器。

仓库里 `scripts/check-entry-graphs.mjs` 就是给这类约束做 CI 守卫的：每个公共入口最多能摸到多少个文件，是有预算的。

### 为什么依赖只能朝下

下层如果 import 上层 barrel，就成环。绕开的办法是**类型导入**：

```ts
// renderers/index.ts
import type { ToolName } from "../index.ts";
```

`import type` 在编译后被整个擦掉，运行时不存在这条边，所以不成环。

判断标准：**值的导入会成环，类型的导入不会。**

---

## 三、schema 具体长什么样

`http.ts` 里这四行：

```ts
const httpSchema = Type.Object({
    url: Type.String({ description: "Absolute http(s) URL to fetch" }),
});
```

TypeBox 的 `Type.Object` 本身就是 JSON Schema，运行时它就是一个普通对象：

```json
{
  "type": "object",
  "properties": {
    "url": { "type": "string", "description": "Absolute http(s) URL to fetch" }
  },
  "required": ["url"]
}
```

`Type.Object` 里的字段默认都是必填，`Type.Optional(...)` 才不是。

### 为什么是 JSON Schema，不是 zod 或 TS 类型

三个现实原因：

1. **跨服务商**：Anthropic 要 `input_schema`，OpenAI 要 `parameters`，Google 又是另一套。三者共同能表达的交集就是 JSON Schema。
2. **跨语言**：MCP（Model Context Protocol）用它。有现成的 MCP 服务器，schema 就是 JSON，Pi 能直接接。
3. **可在运行时用**：TS 类型编译完就没了，JSON Schema 还在。校验、转声明、给模型看，都要运行时用同一份。

Pi 自己的校验器 `@earendil-works/pi-schema` 就是一份 JSON Schema 实现：`compile()` 把 schema 编成一组闭包（不用 `eval`），支持 draft 2020-12 和 7。

### 三个必踩的陷阱

| 陷阱 | 现象 | 为什么 |
| --- | --- | --- |
| `Type.Refine()` 不执行 | 自定义约束形同虚设 | 校验走的是 JSON Schema，refine 不是 JSON Schema 的东西；要在 `execute` 里自己查 |
| `Type.BigInt()` / `Type.Undefined()` | 任何参数都被拒 | JSON 里没有 bigint 和 undefined，这两个类型等价于「永不匹配」 |
| `Type.Object` 之外的根级 union | Anthropic 400 | 见上一节的 `convertTool` 裁剪 |

另外 `format` 只支持标准格式加 `url` / `json-pointer-uri-fragment`，自己 `Format.Set()` 注册的不生效。

---

## 四、一次工具调用的完整链路

模型回了一句带工具调用的消息之后，`packages/agent/src/agent-loop.ts` 里发生这八步。

### 第 1 步：从消息里挑出 toolCall

```ts
const toolCalls = message.content.filter((c) => c.type === "toolCall");
```

有一条特殊保护：如果响应撞到输出 token 上限，流式参数可能被截断——此时「能解析、能校验」的参数也可能是残缺的。代码里专门有 `failToolCallsFromTruncatedMessage`，宁可全部判失败，也不执行半截参数。

### 第 2 步：按名字找工具

```ts
const tool = tools.find((t) => t.name === toolCall.name);
if (!tool) return { kind: "immediate", result: createErrorToolResult(`Tool ${toolCall.name} not found`), isError: true };
```

找不到不是崩溃，是**变成一条错误结果回给模型**。

### 第 3 步：`prepareArguments` 兼容垫片（可选）

有些模型会传格式略有偏差的参数。`prepareArguments` 允许你在校验**之前**整形。绝大多数工具不需要它。

### 第 4 步：校验 + 强制转换

核心在 `packages/ai/src/utils/validation.ts`：

```ts
const validator = compile(schema, { formats, coerce: true, unresolvedRefs: "reject" });
const result = validator.parse(structuredClone(toolCall.arguments));
```

三个细节值得记：

- **`coerce: true`**：模型经常把 `"42"` 当数字、把单值当单元素数组、把省略的可选字段写成 `null`。强制转换把这些常见偏差救回来，而不是直接判错。
- **`structuredClone`**：先克隆再校验。因为有的工具会就地修改参数对象，不克隆就会污染 transcript 里那份原始记录。
- **`WeakMap` 缓存**：编好的校验器按 schema 对象缓存，schema 被回收时缓存自动消失。工具 schema 是长生命周期的，所以这个优化很实在。

校验失败时抛出的错误信息长这样：

```
Validation failed for tool "write":
  - path: missing
  - limit: expected number, got string

Received arguments:
{ ... }
```

**这是给模型读的**，不是给人读的。模型看到路径和期望类型，下一轮就能自己改。

### 第 5 步：`beforeToolCall` 拦截钩子

校验通过后、执行之前，扩展可以拦：

```ts
if (beforeResult?.block) { ... return { kind: "immediate", result: errorResult, isError: true }; }
```

这就是权限门（permission gate）、危险命令确认、"只读模式"这类机制的落点。**注意它在校验之后**：钩子拿到的是已经转换好、类型正确的参数，不用自己再处理 `"42"`。

### 第 6 步：执行

```ts
execute(toolCallId, params, signal, onUpdate, ctx)
```

- `signal`：取消信号。长耗时的工具要在开跑前、每次 `await` 之后都查一次
- `onUpdate`：流式进度，边跑边把部分结果推给 UI
- `ctx`：会话上下文，至少带 `cwd`（会话中途可能切目录，所以要读 `ctx.cwd` 而不是构造时的 `cwd`）

### 第 7 步：结果包装

成功返回 `{ content, details }`；失败返回 `isError: true` 的结果。

**关键设计：工具失败不会让循环崩溃。** 错误文本作为 toolResult 进入消息序列，模型看到「啊我参数写错了」然后重试。这是 agent 能自愈的基础。

### 第 8 步：并发控制

```ts
const hasSequentialToolCall = toolCalls.some(...)
return hasSequentialToolCall ? executeToolCallsSequential(...) : executeToolCallsParallel(...);
```

一个工具声明了 `executionMode: "sequential"`，整批调用就退化成串行。适合会互相踩的场景（比如连续编辑同一个文件）。

---

## 五、`content` 和 `details` 的分工

每个工具返回两个东西，用途完全不同：

```ts
return {
    content: [{ type: "text", text: truncation.content }],   // 给模型读的
    details: { status, contentType, finalUrl, truncation },  // 给程序看的
};
```

- `content` 会进消息序列，占模型的上下文预算
- `details` 进会话 JSONL，给 UI 渲染、给后续逻辑判断，**模型看不到**

推论：

1. 别把 UI 需要的信息塞进 `content`（浪费 token）
2. 别把大对象塞进 `details`（污染会话文件）
3. `content` 里除了 `text` 还能放 `image`（`read` 工具读图片时就是这么干的），这是多模态的入口

---

## 六、编译器帮你守的三道门

这套系统最漂亮的地方：很多错误在 `tsc` 阶段就拦截了。

### 门 1：`ToolName` 联合类型

```ts
export type ToolName = "read" | "bash" | ... | "git" | "http" | "ls";
```

一旦加进去，所有 `Record<ToolName, ...>` 立刻报「缺某项」：

- `createAllToolDefinitions`
- `createAllTools`
- `renderers/index.ts` 的 `createAllToolRenderers()`

这不是找麻烦，是**把「加了工具忘了注册」变成编译错误**。

### 门 2：`defaultActive` 与 `defaultTools`

```ts
export const DEFAULT_TOOL_NAMES = ["read", "bash", "edit", "write"];
```

工具注册了 ≠ 工具激活。要 `--tools +http` 或 settings 里 `{"defaultTools": ["+http"]}`。

**「我明明写了工具模型怎么不用」的第一嫌疑人永远是这个。**

### 门 3（有缺口）：switch 的 `default`

`createToolDefinition` / `createTool` 两个 switch 末尾都有 `default: throw new Error("Unknown tool name")`。

后果：漏写 `case "http"` **tsc 不报错**，运行到才炸。这是 `Record<ToolName>` 唯一抓不到的一类漏。

自检方法：加完工具，数一遍两个 switch 的 case 数量，应该等于 `allToolNames.size`。

---

## 七、一个好的工具是什么样子

下面十条是从 `git`、`http` 和上游的 `read`/`grep` 里反推出来的判据。

### 1. 名字短、动词化、无空格

`read`、`grep`、`git`。名字就是模型调用时写的字符串，别写 `get_file_contents_from_disk`。

### 2. `description` 写三件事

- 干什么
- 返回什么形状
- 有什么限制（截断多少、是否只读、是否受 cwd 影响）

`http` 的实际写法：

> Fetch a URL over http(s) with GET and return the body as text. Output is truncated to 50KB. Non-2xx responses are returned as text rather than thrown, because error bodies usually explain what went wrong.

最后那半句就是在教模型「404 不代表失败」——这类反直觉行为必须显式写。

### 3. 参数少，必填项更少

每多一个可选参数，模型就多一种填错的方式。能推断的（比如 `http` 的 `cwd`）不要出现在 schema 里。

### 4. 用枚举代替自由字符串

`git` 的 `action` 是 `"status" | "diff" | "log" | "show"`。换成 `action: string`，模型就会发明第五种动作。

### 5. 输出给模型看的，信息密度要高

模型上下文是稀缺资源。同样的信息，结构化比散文好：

```
on main (ahead 2, behind 1)
2 changed
 M src/a.ts
?? b.md
```

比「当前分支是 main，比远端超前 2 个提交……」更省 token，也更好扫。

### 6. 长输出必须截断，并且告诉对方截了

统一走 `truncateHead`（2000 行 / 50KB），命中就挂进 `details.truncation`。**不截断的输出会挤爆上下文，而且模型根本读不完**。

### 7. 错误信息要让模型能自我修正

```
git status failed: fatal: not a git repository
```

比 `Error: ENOENT` 有用一万倍。写错误信息时问自己：模型看到这句，知道下一步该干嘛吗？

### 8. 期望内的失败要「返回」而不是「抛出」

`http` 的 4xx/5xx 不 throw，因为错误响应体里经常正是模型要的信息。只有网络层失败（DNS/TLS/超时）才 throw。

判断标准：**这个失败是「用户想知道的答案」还是「工具自己坏了」？**

### 9. 把副作用抽成可注入的 Operations

```ts
interface GitOperations { run: (args, cwd, signal) => Promise<GitRunResult> }
interface HttpOperations { get: (url, signal) => Promise<HttpResponse> }
```

三个好处：单测注入假实现（不用 mock 全局 `fetch`）、以后换远端实现只改一层、接口形状迫使你想清楚「真正依赖的外部世界是什么」。

**接口要停在业务语义上，不要停在某个具体 client 的 API 上。** `HttpOperations.get` 而不是 `fetch(url, init) => Response`，就是这个道理。

### 10. 不重复已有工具的能力

已经有 `bash` 了，再写一个专门跑 `ls` 的工具就浪费位置。新工具应该填**真空缺**（`http` 就是：Pi 原来完全没有网络能力）或者**明显更好**（结构化输出、内建安全边界）。

---

## 八、三个反例

**「万能工具」**：一个 `exec(cmd)` 干所有事。看起来省事，实际上丢失了参数校验、权限粒度、渲染、并发控制——模型也没法从工具名判断该用它干嘛。

**「全量返回」**：把整个文件内容塞进 `content`。5000 行的文件直接吃掉大半上下文，剩下的推理全废。要先截断，让模型用 `offset`/`limit` 自己翻页。

**「出错就抛」**：工具里 `throw new Error("failed")` 一路冒到外层。校验失败会变成错误结果回给模型，但**执行期**的异常处理是工具自己的责任——写清原因，让模型能换条路。

---

## 九、从零加一个工具的完整路径

以 `http` 为例，真实走过的顺序：

```bash
# 1. 写实现（schema + contribution + Operations + definition + 包装）
#    src/core/tools/http.ts

# 2. 先不注册，直接验本体（不接模型、不起 CLI）
RESOLVER_URL=$(node -p 'require("node:url").pathToFileURL(process.argv[1]).href' \
  "$PWD/packages/coding-agent/src/experimental/source-resolver.ts")
node --import "$RESOLVER_URL" --input-type=module -e '
import { createHttpToolDefinition } from "./packages/coding-agent/src/core/tools/http.ts";
const def = createHttpToolDefinition(process.cwd());
const r = await def.execute("t", { url: "https://example.com" }, undefined, undefined, { cwd: process.cwd() });
console.log(r.content[0].text, r.details);
'

# 3. 注册（9 处），然后类型检查
npx tsc --noEmit

# 4. 格式
./node_modules/.bin/biome check --write packages/coding-agent/src/core/tools/http.ts

# 5. 接进 CLI 真跑
./pi-test.sh --tools +http
```

第 2 步是关键：**先在最小的验证面上跑通，再接注册表**。三层一起改，报错混在一起，你分不清是本体写错还是注册漏了。

### 9 处注册点

| # | 位置 | 内容 |
| --- | --- | --- |
| 1 | 顶部 export 块 | `export { ... } from "./http.ts"` |
| 2 | import 区 | **`import { ... } from "./http.ts"`（别漏！）** |
| 3 | `ToolName` 联合 | `\| "http"` |
| 4 | `allToolNames` | `"http",` |
| 5 | `ToolsOptions` | `http?: HttpToolOptions;` |
| 6 | `createToolDefinition` switch | `case "http":` |
| 7 | `createTool` switch | `case "http":` |
| 8 | `createAllToolDefinitions` | `http: createHttpToolDefinition(...)` |
| 9 | `createAllTools` | `http: createHttpTool(...)` |

外加 `renderers/index.ts` 的 `createAllToolRenderers()` 里加一项（没渲染器就 `http: {}`）。

第 1 和第 2 是两件事，这是新手最容易错的一处：

```ts
export { createHttpToolDefinition } from "./http.ts";   // 只是转发，本文件里没有这个名字
import { createHttpToolDefinition } from "./http.ts";   // 这才进作用域
```

漏了第 2 行，第 8 行就会报 `Cannot find name 'createHttpToolDefinition'`。

---

## 十、常见误解 Q&A

**Q：模型会自己写 schema 吗？**
不会。schema 是代码里的常量。模型只填参数值。

**Q：模型能看到我的 schema 全文吗？**
能，作为 `input_schema` / `parameters` 随请求发过去。所以 `description` 里写的每一句都会被读到——写废话是花钱。

**Q：参数校验失败会怎样？**
变成一条 `isError: true` 的工具结果回给模型，里面带具体路径和期望类型。模型下一轮自己改。不会抛到用户面前。

**Q：为什么工具名不能带空格？**
它是 JSON 里的一个字符串键，也是服务商 API 的字段值，各家都有自己的字符限制。约定是 `[a-z0-9_]`。

**Q：为什么我加了工具，模型不用？**
三个原因按概率排：① `defaultTools` 里没有它（没激活）② 没写 `promptSnippet`（系统提示里没有那一行，模型注意不到）③ `description` 写得太含糊（模型判断不了什么时候该用）。

**Q：工具能返回图片吗？**
能。`content` 支持 `{ type: "image", data, mimeType }`。`read` 工具就是靠这个读图片的。

**Q：要不要给每个工具写渲染器？**
不必要。不写会回落到默认样式，能用。渲染器只在「默认展示明显不够用」时才有价值（比如 diff 要上色、文件路径要可点击）。

---

## 十一、代码地图

| 想看什么 | 去哪 |
| --- | --- |
| 工具定义的类型契约 | `packages/coding-agent/src/core/extensions/types.ts` 的 `ToolDefinition`（约 605 行） |
| 工具清单 + 注册表 | `packages/coding-agent/src/core/tools/index.ts` |
| 一个完整工具 | `src/core/tools/git.ts`（有多动作 + Operations 缝）、`http.ts`（有网络 + 超时） |
| 渲染器怎么写 | `src/core/tools/renderers/ls.ts`（最短的一份） |
| 工具声明怎么发给模型 | `packages/ai/src/api/anthropic-messages.ts` 的 `convertTools()` |
| 参数怎么校验 | `packages/ai/src/utils/validation.ts` |
| 一次调用的执行链路 | `packages/agent/src/agent-loop.ts` 的 `prepareToolCall` / `executeToolCalls` |
| 系统提示里的工具摘要 | `packages/coding-agent/src/core/agent-session.ts`（约 3749 行） |
| JSON Schema 实现 | `packages/schema/src/`（`compiler.ts` 是核心） |
| 默认激活哪些工具 | `packages/coding-agent/src/core/settings-manager.ts:87` |
| 扩展机制（另一条路） | `packages/coding-agent/docs/extensions.md` |

---

## 十二、一句话总结

> 工具系统 = **一份写死的 JSON Schema** + **一条「声明给模型 → 校验返回值 → 执行」的管道** + **一套靠类型系统维持的注册纪律**。
>
> 模型不生成 schema，它只是照表填；系统不信任模型，它每次都校验；失败不崩溃，错误回给模型自己修。

理解这三句，剩下的都是细节。
