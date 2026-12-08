# 依赖注入：TS / JS / Java / Python 的实现差异

> 一句话：依赖注入（Dependency Injection，DI）就是**不在内部 new，改由外部传进来**。
> 它不是框架，是一种把「谁用什么」从代码里挪到装配点的写法。框架只是帮你自动做这件事。

---

## 0. 先看痛点

```ts
// 反例：依赖写死在内部
class OrderService {
  private repo = new PostgresRepo("postgres://prod...");  // 换实现要改这里
  private mailer = new SmtpMailer();                      // 测试要真发邮件
}
```

这段代码有三个问题：

1. 换数据库要改业务类；
2. 测试跑不起来（真连库、真发信）；
3. 依赖关系藏在实现里，看类签名看不出来。

DI 的解法是把依赖变成「参数」：

```ts
class OrderService {
  constructor(private repo: Repo, private mailer: Mailer) {}
}
// 装配点统一决定用哪个实现
const svc = new OrderService(new PostgresRepo(url), new FakeMailer());
```

---

## 1. 三种粒度（跨语言通用）

| 粒度 | 形式 | 适用 | 例子 |
|---|---|---|---|
| 构造器注入 | `new Service(dep)` | 对象级依赖，生命周期跟对象一致 | Spring 的构造器注入 |
| 参数注入 | `fn(dep)` | 单次调用用的东西 | pi 的 `runAgentLoop(..., streamFn)` |
| 策略/回调注入 | 传一个函数或配置对象 | 行为可替换 | `config.prepareNextTurn?.()` |
| 默认值 + 覆盖 | `fn(dep = defaultDep)` | 可选依赖 | Python 的 `repo=None`、JS 的 `setDefaultStreamFn` |

前三种是「必须传」，第四种是「不传就用默认」。第四种最省事，也最容易在排查时找不到真正的实现。

---

## 2. Java：容器是语言级能力

Java 能做「只写注解就自动接线」，靠三样东西：**注解、反射、类加载器**。缺一个，Spring 就不成立。

### 2.1 三种注入形态

```java
@Service
public class OrderService {

    private final Repo repo;

    // ① 构造器注入（推荐）
    @Autowired
    public OrderService(Repo repo) { this.repo = repo; }
}
```

```java
@Service
public class OrderService {
    @Autowired private Repo repo;          // ② 字段注入：反射写私有字段
}
```

```java
@Service
public class OrderService {
    private Repo repo;
    @Autowired public void setRepo(Repo r) { this.repo = r; }  // ③ setter 注入
}
```

选择建议：

- **构造器注入**：依赖不可变（`final`）、对象不能半成品、单测直接 new。Spring 4.3 起，只有一个构造器时 `@Autowired` 可以省略。
- **字段注入**：写起来最短，但对象脱离容器就跑不起来，测试只能靠反射或 Spring 上下文。
- **setter 注入**：只适合可选依赖或需要重新配置的场景。

### 2.2 容器内部到底做了什么

Spring 启动时大致是这条流水线：

```
扫描 classpath
  → 读注解，生成 BeanDefinition（类、作用域、依赖）
  → 按依赖顺序反射 new 实例
  → 按类型/名字找到依赖，反射塞进去（或调构造器）
  → BeanPostProcessor 介入，需要时生成 AOP 代理
  → 调 @PostConstruct / InitializingBean
```

理解这条链，面试问「循环依赖怎么解决」「@Autowired 按类型还是按名字」就不会卡住：

- 按类型找，找到多个再按字段名/`@Qualifier` 兜底；
- 单例的循环依赖靠三级缓存提前暴露引用；构造器注入的循环依赖直接报错（这是它更安全的原因之一）。

### 2.3 生态里的几条路线

| 框架 | 工作机制 | 特点 |
|---|---|---|
| Spring | 运行时反射 + 注解扫描 | 事实标准，功能全，启动慢 |
| Guice | `@Inject` + `Module` 显式绑定 | 不扫描，绑定写在代码里，错误更早暴露 |
| Dagger | **编译期生成代码** | 零反射，Android 首选；改依赖要重编译 |
| CDI | `@Inject` / `@Produces` | Jakarta EE 标准，依赖容器实现 |
| Micronaut | 编译期注解处理（APT） | 启动快，云原生场景 |
| Quarkus | 构建期处理 | 同上，配合 GraalVM 原生镜像 |

Guice 的写法，可以对照感受「显式绑定」和「自动扫描」的区别：

```java
public class AppModule extends AbstractModule {
    @Override protected void configure() {
        bind(Repo.class).to(PostgresRepo.class).in(Singleton.class);
    }
}

Injector injector = Guice.createInjector(new AppModule());
OrderService svc = injector.getInstance(OrderService.class);
```

---

## 3. TypeScript / JavaScript：没有反射，只能显式传

JS 没有运行时类型信息。装饰器本身也拿不到参数类型，要拿必须同时满足：

- `tsconfig` 开 `experimentalDecorators`
- 开 `emitDecoratorMetadata`
- 运行时 `import "reflect-metadata"`

这套组合是很多容器能工作的前提，也是很多团队干脆不用容器的原因。

### 3.1 主流做法：手写组合根

```ts
// composition root：所有依赖在这里一次性接好
const tools = createCodingTools(cwd);
const streamFn = streamSimple;
const agent = new Agent({ tools, streamFunction: streamFn });
```

好处是依赖关系一眼看全，坏处是装配代码会随着项目长大。

### 3.2 参数注入

```ts
runAgentLoop(messages, context, config, emit, signal, streamFn);
```

函数只认「有个函数能给我流式回复」，不关心是 OpenAI 还是假的。

### 3.3 默认值 + 覆盖

```ts
setDefaultStreamFn(streamSimple);   // 先给个默认
// 调用时还能覆盖
runAgentLoop(..., myCustomStreamFn);
```

pi 两者都用了。方便，但读代码时「跳转到定义」会跳到接口而不是实现。

### 3.4 容器类库

| 方案 | 依赖装饰器元数据 | 说明 |
|---|---|---|
| NestJS | 是 | `@Injectable()` + 模块 `providers`，按构造器类型解析 |
| Angular | 是 | 分层 injector，`providedIn: 'root'` 或组件级 provider |
| tsyringe | 是 | 微软出品，轻量，`container.register()` + `@inject()` |
| InversifyJS | 是 | 功能全，`Container.bind().to()` |
| TypeDI | 是 | 装饰器风格，`@Service()` |
| awilix | **否** | `createContainer().register({...})`，支持 proxy/classic/function 三种注入模式 |
| Effect | 否 | 函数式：`Context.Tag` 声明能力，`Layer` 组合实现，边缘一次性 provide |

不用装饰器的 awilix 示例：

```ts
const container = createContainer()
  .register({
    repo: asClass(PostgresRepo).singleton(),
    mailer: asClass(SmtpMailer).scoped(),
  });

const svc = container.resolve<OrderService>("orderService");
```

### 3.5 这套方案的坑

- 装饰器元数据要求编译配置一致，`ts-node`、`esbuild`、`swc` 各有各的开关；
- 新的 TC39 decorators 标准与 `emitDecoratorMetadata` 不完全兼容，升级时要小心；
- 循环依赖在 NestJS 里要 `forwardRef`，很容易写出难查的运行时错误。

---

## 4. Python：默认参数就是 DI

Python 有鸭子类型和默认参数，最朴素的写法已经够用：

```python
class OrderService:
    def __init__(self, repo: Repo | None = None):
        self.repo = repo or PostgresRepo()
```

接口靠 `Protocol` 表达，不需要显式 implements：

```python
from typing import Protocol

class Repo(Protocol):
    def save(self, order: dict) -> None: ...
```

### 4.1 FastAPI 的 `Depends`

这是 Python Web 里最实用的 DI：

```python
def get_db():
    db = Session()
    try:
        yield db          # yield 之前是 setup
    finally:
        db.close()        # yield 之后是 teardown

@app.get("/orders")
def list_orders(db = Depends(get_db)):
    ...
```

要点：

- `yield` 依赖自带清理逻辑，等价于「请求结束时 teardown」；
- 同一次请求内默认复用（`use_cache=False` 可关）；
- 子依赖会递归解析，天然支持分层。

### 4.2 真正的容器

| 库 | 风格 | 说明 |
|---|---|---|
| `dependency-injector` | 容器 + Provider | `providers.Factory / Singleton / Configuration`，支持 wiring 自动注入 |
| `injector` | Guice 复刻 | `@inject` + `Module.configure(binder.bind(...))` |
| `punq` / `lagom` | 轻量容器 | 小项目够用 |

### 4.3 隐性的 DI：pytest fixture

```python
def test_order(db_session):     # 框架按参数名注入
    ...
```

测试函数声明参数名，pytest 负责创建、注入、清理。这就是 DI，只是没叫这个名字。

---

## 5. 横向对照

| | 靠什么工作 | 典型实现 | 常被吐槽 |
|---|---|---|---|
| Java | 注解 + 反射 + 类加载 | Spring、Guice、Dagger | 启动慢、报错晚、隐式依赖难追 |
| TS/JS | 装饰器元数据，或纯手写 | NestJS、awilix、手写组合根 | 元数据要额外配置，容易踩编译选项 |
| Python | 默认参数 + 注解 | FastAPI Depends、dependency-injector | 容器生态弱，大家更爱 monkeypatch |

一个共同点：**三种语言里最可靠的 DI 都是「显式传参」**，框架只是省掉样板代码。

---

## 6. 什么时候真的需要容器

判断标准不是项目大小，而是这三条中了几条：

1. 需要**请求级作用域**（每请求一个数据库会话，用完销毁）
2. 需要**整套按环境替换**（测试、预发、生产接不同实现）
3. 需要**横切能力自动织入**（事务、日志、权限）

一条都不中，就写组合根。`new` 十次比配一个容器清楚得多，出错时堆栈也好看。

### 反模式：Service Locator

```ts
// 别这样
class OrderService {
  private repo = container.get("repo");   // 依赖变成隐式
}
```

表面解耦，实际依赖藏起来了：看签名不知道要什么，测试得先把全局容器搭好。这和 DI 的初衷正好相反。

---

## 7. 在 pi 里的真实例子

`E:\Projects\learn_projects\learn-pi` 里一处容器都没有，但依赖全是注入的：

| 注入点 | 位置 | 注入的是什么 |
|---|---|---|
| 流函数 | `packages/coding-agent/src/core/sdk.ts:47` | `setDefaultStreamFn(streamSimple)`，也可直接传 |
| 工具表 | `packages/coding-agent/src/core/tools/index.ts` | `createCodingTools(cwd)` 造好传给 `Agent` |
| 事件回调 | `packages/agent/src/agent.ts` | `(event) => this.processEvents(event)` |
| 循环策略 | `AgentLoopConfig` | `convertToLlm`、`transformContext`、`prepareNextTurn`、`finishTurn`、`getSteeringMessages`、`getApiKey` |
| 工具执行 | `AgentTool.execute()` | 内核只调接口，实现全在 `core/tools/` |

因此 `packages/agent/src/agent-loop.ts` 只有 900 来行：压缩、插话、上下文改写、凭据刷新，它一个都没实现，只在正确时机调 `config.xxx?.()`。

代价也要认：读代码时「跳转到定义」经常跳到接口，必须顺着调用点往上找谁传进来的。

---

## 8. 面试速答

**Q：DI 和 IoC 什么关系？**
IoC 是「控制权反转」这个大原则，DI 是它最常见的一种实现方式。DI 里对象不再自己创建依赖，创建权交给了外部。模板方法、事件回调也算 IoC，但不是 DI。

**Q：构造器注入为什么比字段注入好？**
依赖可以 `final`、对象不会半初始化、单测直接 new、循环依赖会早失败而不是靠三级缓存兜住。

**Q：Spring 怎么解决循环依赖？**
单例 + setter/字段注入靠三级缓存提前暴露引用；构造器注入的循环依赖无法解决，启动直接报错。

**Q：@Autowired 按类型还是按名字？**
先按类型。找到多个时用字段名或 `@Qualifier` 决定，找不到就报 `NoSuchBeanDefinitionException`。

**Q：TS 里为什么很少用 DI 容器？**
没有运行时类型信息，容器要靠装饰器元数据，需要额外编译配置且与新的 decorators 标准存在兼容问题。手写组合根更简单可控。

**Q：什么时候不该上容器？**
没有请求级作用域、不需要按环境整套替换、不需要 AOP 的时候。为了「看起来架构好」上容器，通常只会让启动和排错变难。

---

## 9. 练习（建议动手）

1. 用纯 TS 写一个 30 行的迷你容器：`register(token, factory)`、`resolve(token)`，支持单例和瞬态两种作用域。
2. 把 pi 的 `runAgentLoop` 喂一个假的 `streamFn`（固定返回一条带 `toolCall` 的消息），跑通「模型要工具 → 工具执行 → 再问 → 结束」的完整循环，全程不联网。
3. 用 FastAPI 写两个接口，一个用 `Depends` 注入数据库会话，一个手动 `Session()`，对比测试时谁更容易替换。
4. 在 Spring 里故意造一个构造器循环依赖，看报错信息；再改成字段注入，看它怎么被三级缓存兜住。

---

## 附：术语对照

| 中文 | 英文 | 说明 |
|---|---|---|
| 组合根 | composition root | 应用启动时统一装配依赖的那一处 |
| 服务定位器 | service locator | 到处 `container.get()`，反模式 |
| 作用域 | scope | singleton / request / transient |
| 绑定 | binding | 接口到实现的映射 |
| 提供者 | provider | 容器里可被解析的一项 |
