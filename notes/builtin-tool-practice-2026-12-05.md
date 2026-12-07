# 给 Pi 加内置工具 · 实践记录（2026-12-05）

> 配套清单：[adding-a-builtin-tool.md](./adding-a-builtin-tool.md)（步骤）＋ 本文（这次真踩到的坑和机制）。
> 参照实现：`packages/coding-agent/src/core/tools/git.ts`、`http.ts`。

---

## 一、为什么走「改内核」这条路线

给 Pi 加工具本来有三条路：

| 路线 | 做法 | 代价 |
| --- | --- | --- |
| A 扩展 | `~/.pi/agent/extensions/xxx.ts`，`pi.registerTool()` | 不用编译，同步上游零冲突 |
| B 内置工具 | 写 `src/core/tools/xxx.ts` + 9 处注册 | 进 fork 内核，每次同步上游可能要处理冲突 |
| C MCP | `pi mcp add` 或 `~/.pi/agent/mcp.json` | 零代码，但工具形状被 MCP 协议约束 |

选 B 的理由：只有内置工具能享受 `ToolDefinition` 的完整能力（promptSnippet / renderers / 默认激活 / `--tools` 按名开关 / `Record<ToolName>` 的编译期约束）。扩展做不到「改 `ToolName` 就让编译器帮你抓漏」。

---

## 二、已完成：`git` 工具

**文件**

| 文件 | 内容 |
| --- | --- |
| `src/core/tools/git.ts` | 工具实现，约 330 行 |
| `src/core/tools/renderers/git.ts` | TUI 渲染（抄 `ls` 的写法） |
| `test/git-tool.test.ts` | 6 条单测，注入假 `GitOperations`，不碰网络和磁盘 |

**四个动作**：`status` / `diff` / `log` / `show`，全部只读。

**三个设计决定**

1. **只读到底**：不 stage / commit / push，且设 `GIT_TERMINAL_PROMPT=0`、`GIT_PAGER=cat`，不会卡在凭据提示或分页器上。
2. **`GitOperations.run` 是唯一一条缝**：整条命令执行都走它。以后要让 git 跑在远端（node-04），换这一个实现，工具本体不动。
3. **`diff` 不带 ref 时比的是 HEAD**，不是 `git diff` 那个「只看未暂存」的语义。仓库还没有提交时自动退回无名 HEAD 的 `git diff`，这条有单测覆盖。

另外加了 4MB 原始输出熔断：超大 diff 先 kill 子进程再截断，避免把内存吃掉。

**验证**：`tsc --noEmit` 0 错、`biome check` 干净、定向测试 47 条全过、四个动作用真实 git 子进程跑通、会话里 `defaultTools: ["read","git"]` 后系统提示出现 `- git: ...`。

---

## 三、进行中：`http` 工具（阶段 1 完成）

**目标**：填一个真实空缺——Pi 原来没有任何网络工具，读网页只能靠 bash 拼 curl。

**阶段 1 范围**：只有 `url`、只有 GET、文本 + 截断。

**接口形状**（关键判断）

```ts
interface HttpResponse { status; statusText; contentType; finalUrl; body: string }
interface HttpOperations { get: (url, signal) => Promise<HttpResponse> }
```

刻意**不**照抄 `fetch(url, init) => Response`。接口停在「HTTP 语义」上：工具本体只要这几个字段，单测注入一个普通对象就够，也不用把 fetch 的类型漏进工具层。

**五个实现要点**

1. **signal 必须一次请求一个**。写在模块顶层的话，`import` 那刻就开始计时，15 秒后信号永久 aborted，之后所有请求一进来就被取消。
   `AbortSignal.any([outer, AbortSignal.timeout(15_000)])`，仓库里现成写法在 `extensions/llama/client.ts:198`。
2. **只放行 http / https**。少了这步，`file:///C:/...` 就能让模型直接读本地文件，绕开 `read` 的路径处理。
3. **4xx / 5xx 不 throw**，返回文本、第一行 `HTTP 404 Not Found`。错误响应体经常正是模型要的信息。
4. **网络层失败才 throw**（DNS / TLS / 超时 / 连接被拒）。abort 判断读 `signal.aborted`，别匹配 message——fetch 抛的是 `DOMException`。
5. **长输出一律 `truncateHead`**，命中才把 `truncation` 挂进 details。

**验证**：

```
HTTP 200 OK
<!doctype html>...<title>Example Domain</title>...
details: {"status":200,"contentType":"text/html; charset=utf-8","finalUrl":"https://example.com/"}
file:// 被拒: Unsupported protocol "file:" — only http: and https: are allowed
坏 URL 被拒: Invalid URL: not-a-url
```

**没做的**：POST / headers / 图片 content block / 渲染器 / 按 `content-length` 限流，以及 **9 处注册**。

---

## 四、这次真正学到的机制

### 1. `export { X } from "./m.ts"` 不是 import

```ts
export { createHttpToolDefinition } from "./http.ts";   // 只是转发，本文件里没有这个名字
import { createHttpToolDefinition } from "./http.ts";   // 这才进本文件作用域
```

两者要并存：`export` 管「给上层」，`import` 管「给自己」。漏了 import 就报 `Cannot find name`（TS2552）。这是这次唯一一个真正的报错根因。

### 2. 依赖方向单向向下，三层 index 逐级收窄

```
src/index.ts            ← 包的公共 API（对 npm 用户承诺）
  ↓
src/core/index.ts
  ↓
src/core/tools/index.ts ← 注册表 + barrel
  ↓
src/core/tools/xxx.ts   ← 具体实现
```

- 下层不能 import 上层 barrel，否则成环。
- **值的导入会成环，类型的导入不会**。所以 `renderers/index.ts` 里 `import type { ToolName } from "../index.ts"` 是安全的——编译后被整个擦掉。
- 开发顺序跟依赖方向相反：先写 `xxx.ts`，最后接 index。

### 3. `ToolName` 是编译期开关

把 `"http"` 加进 `ToolName` 联合之后，所有 `Record<ToolName, ...>` 立刻报缺项：

- `createAllToolDefinitions`
- `createAllTools`
- `renderers/index.ts` 的 `createAllToolRenderers()`

这不是麻烦，是设计：**它把「加了工具忘了注册」变成编译错误**。

### 4. 但 `switch` 的 `default` 会把穷尽性检查吃掉

`createToolDefinition` / `createTool` 两个 switch 末尾都有 `default: throw Unknown tool name`。所以漏写 `case "http"` **tsc 不报错**，运行到才炸。

这是 `Record<ToolName>` 抓不到的唯一一类漏。判断方法：加完工具后手数一遍两个 switch 的 case 数，应该等于 `allToolNames.size`。

### 5. 注册了不等于激活

`DEFAULT_TOOL_NAMES = ["read","bash","edit","write"]`（`core/settings-manager.ts:87`）。新工具必须 `--tools +<name>` 或 settings 里 `{"defaultTools": ["+<name>"]}` 才会出现在模型面前。

### 6. 语义边界比编译错更值得想

- `createCodingToolDefinitions` = read/bash/edit/write，把 `http` 加进去不报错，但等于给 SDK 用户凭空多一个网络工具。
- `createReadOnlyToolDefinitions` 里 `git` 在、`http` 我倾向不放：git 是纯本地只读，http 会发请求、能取任意地址内容。**这类判断 tsc 永远不会管。**

---

## 五、踩坑清单

1. **`myTools.ts` 被编辑器反复写回**。删掉之后又出现，md5 跟备份一致，说明有编辑器标签页挂着脏 buffer 在保存。真正覆盖磁盘的是「保存」，不是「关闭」——关标签时选 Don't Save。
2. **`execute` 必须有返回值**。写成 `async execute() { /* ... */ }` 什么都不 return，类型对不上 `Promise<AgentToolResult>`。
3. **`details` 的类型别用 `undefined`**。`ToolDefinition<typeof schema, undefined>` 意味着 details 永远是 undefined，后面想在 details 里放东西会被自己写死的类型拦住。
4. **`execute` 第 5 个参数（`ExtensionToolContext`）在接口里是必传的**，测试里最少给 `{ cwd } as unknown as ExtensionToolContext`。
5. **不要用 `npx biome`**，根目录 `npx` 解析不到可执行文件，直接 `./node_modules/.bin/biome check --write <file>`。
6. **`myTools.ts` 这种未被任何入口 import 的文件不影响 `check:entry-graphs`**（那个脚本从声明的 entry 出发走值导入图）——但仍然会被 `tsc` 扫到，必须类型干净。

---

## 六、可复用的验证套路

不接模型、不起 CLI，直接验工具本体：

```bash
RESOLVER_URL=$(node -p 'require("node:url").pathToFileURL(process.argv[1]).href' \
  "$PWD/packages/coding-agent/src/experimental/source-resolver.ts")

node --import "$RESOLVER_URL" --input-type=module -e '
import { createHttpToolDefinition } from "./packages/coding-agent/src/core/tools/http.ts";
const def = createHttpToolDefinition(process.cwd());
const r = await def.execute("t", { url: "https://example.com" }, undefined, undefined, { cwd: process.cwd() });
console.log(r.content[0].text);
console.log(r.details);
'
```

接进 CLI 之后再用：

```bash
./pi-test.sh --tools +http
```

---

## 七、当前工作区状态（2026-12-05 21:5x）

- 分支 `learn`，**未提交、未推送**。
- 未跟踪的新文件：`src/core/tools/git.ts`、`renderers/git.ts`、`http.ts`、`myTools.ts`（工具模板）、`test/git-tool.test.ts`。
- 已改：`tools/index.ts`、`tools/renderers/index.ts`、`core/sdk.ts`、`src/index.ts`、4 处测试断言、`docs/settings.md`。
- `myTools.ts` 现在是可以直接复制开工的**工具模板**（六段结构 + 每段注解），复制后替换 `mytoolSchema` / `MyTool` / `mytool` 三组标识符。

## 八、下一步

- [ ] `http` 的 9 处注册（import 一行 + 两个 Record + 两个 switch + renderers + 删掉 coding 工具集里多出的那行）
- [ ] `http` 阶段 2：POST / headers / 按 content-type 分流二进制
- [ ] `http` 阶段 3：图片走 image content block
- [ ] 给 `http` 补单测（注入假 `HttpOperations`），把 `parseHttpUrl` 导出来测
- [ ] 提交：按仓库规矩开分支，git 工具和 http 分开提交
