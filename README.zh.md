# dsh-env-context

一个 DSH 宿主插件：维护一份精简的当前设备环境事实卡，在每个任务开始时只注入与当前任务相关的那部分。插件优先支持 Linux，并采用“探测均视为可选”的设计：常见 Linux 桌面工具齐全时得到完整卡片，缺少某个工具时不会导致整体失败。

## 兼容性

**目前仅正式支持 Linux。** 插件有意容忍不同的 Linux 发行版和桌面环境，但实际覆盖范围取决于系统安装了哪些工具。

| 环境 | 可用部分 | 限制 |
| --- | --- | --- |
| 带 systemd、PipeWire/WirePlumber、NetworkManager 的 Linux | 完整系统桶：用户服务状态、失败单元、音频状态、网络状态。 | 探测结果依赖已安装工具的版本和输出格式。 |
| 其他 Linux 桌面环境 | 基础事实、包管理器、Shell、工具链和工作区识别在各发行版上通用。X11 与 Wayland 会话均可用。 | 桌面/合成器信息来自 `XDG_CURRENT_DESKTOP`、`DESKTOP_SESSION`、`XDG_SESSION_TYPE` 和 `fastfetch`，没有针对特定桌面的深度集成。目前只有 `niri` 有额外的版本探测。 |
| 没有 systemd、PipeWire 或 NetworkManager 的 Linux | 卡片仍可渲染；缺失的服务会被省略并记为探测失败。 | systemd、音频、网络分别只探测 `systemctl --user`、`wpctl`、`nmcli`。其他服务管理器、音频服务、网络管理器不会报告。 |
| `fastfetch` 缺失或 JSON 结构变化 | 回退方案读取 `/etc/os-release`、内核、登录 Shell、包管理器和工具链。 | 硬件、GPU、显示器和包数量可能缺失或不完整。 |
| WSL 或容器 | OS、Shell、工具链等基础事实仍可用。 | systemd 用户总线、音频、NetworkManager 通常不可用，系统桶是不完整的。 |
| macOS、BSD、Windows | 不做保证。 | 这些平台未测试且不受支持。扫描器假设 Linux 路径和命令；缺少 `/etc/os-release` 时 OS 名称可能回退为 `Linux`。 |

所有探测都是可选且带超时的。失败的探测会写入快照的 `failures` 列表（`partial=true`），而卡片其余部分仍可使用。插件不需要 root，也不访问网络。工具链检测覆盖 `PATH` 中实际存在的 Node.js、Python、Rust、Go、C/C++ 和 Java 工具。

## 为什么采用宿主插件

DSH 已提供所需生命周期：

- `apply(ctx)` 在 profile 启动时运行，不需要额外守护进程即可刷新快照。
- `agent/pre-step` 能拿到任务的第一条用户消息，因此可以按任务和工作区选择卡片。
- 注入消息沿用 DSH 内置上下文插件的 snapshot 来源约定；卡片末尾也能提示 agent 在任务结束时修正项目备注。

考虑过的其他方案：

| 方案 | 不采用的原因 |
| --- | --- |
| Skill | 需要 agent 主动加载并多一次工具调用，无法保证启动刷新和任务开始自动注入。 |
| 静态 `AGENTS.md` / system prompt | 每次全量注入，内容会过期，无法按任务筛选。 |
| prefix/suffix prompt 插件 | 适合固定文本，不能分类任务，也不能刷新设备事实。 |
| 外部 MCP 服务 | 多一个进程和生命周期；仍然要 agent 主动请求。 |
| Shell wrapper / 手动脚本 | 可以刷新，但没有任务级筛选和自动修正回路。 |

功能实现为纯宿主插件。系统探测优先复用 `fastfetch --json`，其余使用标准 Linux 工具（`uname`、`systemctl`、`nmcli`、`wpctl`、`git` 等）。

## 工作流程

```text
dsh 启动
  -> 插件 apply()
  -> 后台刷新（fastfetch + 系统工具）
  -> $DSH_HOME/env-context/snapshot.json（权限 0600）

新任务开始
  -> agent/pre-step（step 1）
  -> 分类任务并检查工作区标记文件
  -> 选择基础事实 + 匹配的语言/系统桶
  -> 读取全局 known-issues.md 和工作区 .dsh/env-context.md
  -> 注入一条 <system-reminder> 环境卡

任务结束
  -> 卡片提示 agent 用 write/edit 修正备注
  -> 下一个任务读取修正后的内容
```

### 启动刷新

`apply` 在后台刷新，不阻塞会话启动。默认预算 8 秒。失败时保留旧快照并标记 `stale=true`；某个可选工具失败不会丢弃其余已成功的结果。设置 `refreshOnStart: false` 可关闭启动刷新，仍可用 CLI 手动刷新。

### 任务开始时注入

卡片始终以一行基础事实开头（系统、内核、合成器、Shell、包管理器、已检测工具链），再附加匹配的桶：

- `system`：系统修复/管理（systemd、日志、包管理器、网络、音频、显示/设备）。
- `node`、`python`、`rust`、`go`、`cpp`、`java`：由工作区标记和任务关键词选择。

最多选择 `maxLanguageBuckets` 个语言桶。无标记的工作区退化为仅基础卡。注入消息的 `source.kind = "env-context"`，DSH 会把它记录为上下文快照。

同一会话中，完全相同的卡片（工作区、桶、备注指纹、快照都相同）不会重复注入。任务类型、工作区、备注文件或快照变化时会产生新卡片。

### 任务结束时的修正

卡片最后一行提示 agent 使用 `write`/`edit` 更新工作区中的 `.dsh/env-context.md`。该文件用于项目级事实或修正。`known-issues.md` 是跨项目文件，面向用户（或有工作区外写权限的 agent）。

## Token 估算

使用内置估算器（`ceil(字符数 / 4)`，不是 tokenizer）：

| 卡片示例 | 约占用 token |
| --- | ---: |
| 典型系统修复任务 | ~200 |
| 典型 Python 任务 | ~130 |
| 默认硬上限（`maxCardTokens`） | 450 |

实际数量会随已安装工具链、工作区标记和备注变化。基础行、匹配桶、备注和提示共同受预算约束；超预算时优先删除低优先级行，提示最后才删除。

## 文件

```text
package.json            本地 bundle 清单和 bin 脚本
cordis.patch.yml        bundle 条目和默认配置
lib/index.js            生命周期、启动刷新、pre-step 注入、去重
lib/scan.js             fastfetch/系统探测、快照读写
lib/classify.js         任务分类和工作区识别
lib/notes.js            安全的备注读取
lib/render.js           卡片渲染、预算裁剪、token 估算
bin/env-context.mjs     refresh/show 命令行
test/*.test.js          Node 测试套件
locale/*.json           插件元数据
icon.svg                插件图标
```

## 数据文件

- `$DSH_HOME/env-context/snapshot.json`：最近一次生成的事实、时间戳、探测错误、`stale`/`partial` 标记。
- `$DSH_HOME/env-context/known-issues.md`：全局问题，按行保存；以 `- ` 开头的行会被读取，注释忽略。
- `<工作区>/.dsh/env-context.md`：项目备注，格式相同。

快照和备注文件以 `0600` 创建。扫描器不收集文件内容、命令历史、环境变量秘密或任务提示词，只保存版本和状态字符串。任务文本只在本地用于选择桶。

## 安装与启用

请通过 DSH 插件管理界面（Plugins 页面，或 `plugin_manager` 的 install 动作）指定本仓库的检出目录作为安装目标，然后在需要时启用生成的 `env-context` 条目。开发插件时，将安装保留为本地 link 会更方便。宿主插件代码改动后需要重载插件或重启 DSH；客户端 HMR 不适用于本宿主插件。

插件需要提供其宿主 API 的 DSH 版本；具体引擎范围见 `package.json`。

## 配置

默认值在 `cordis.patch.yml` 中，也可以用同 id 的 profile patch 覆盖。字段：

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `inject` | `true` | pre-step 注入总开关。 |
| `refreshOnStart` | `true` | 插件激活时刷新快照。 |
| `refreshTimeoutMs` | `8000` | 启动扫描预算（1000–60000）。 |
| `maxCardTokens` | `450` | 卡片约计 token 预算（最低 150）。 |
| `maxLanguageBuckets` | `2` | 每个任务最多语言桶数（1–6）。 |
| `maxNotesChars` | `300` | 工作区备注字符上限。 |
| `maxNoteLines` | `4` | 备注行数上限（1–20）。 |
| `notesFile` | `.dsh/env-context.md` | 工作区相对备注路径。 |
| `showPromptHint` | `true` | 追加修正提示。 |
| `promptHint` | 内置中文提示 | 替换提示文本。 |

## 验证

```bash
cd /path/to/dsh-env-context
npm test
node bin/env-context.mjs refresh
node bin/env-context.mjs show --prompt "修复 systemd 用户服务故障"
node bin/env-context.mjs show --prompt "运行 Python 测试" --max-tokens 200
```

`show` 输出卡片，并把约计 token 数写到 stderr。新建 DSH 任务或 subagent 应能收到以 `环境卡（...）` 开头的 `<system-reminder>` 消息。

## 权限与限制

- 启动刷新以 DSH 宿主进程的用户权限运行，不需要 root。
- 快照位于 `$DSH_HOME`，在工作区外；安装插件和刷新快照需要宿主/插件 profile 的写权限。普通工作区写权限的会话可以编辑项目备注，但全局 `known-issues.md` 可能需要完整权限或由用户更新。
- 若 `fastfetch` 不存在则使用回退探测；某个探测失败仍会用成功结果渲染卡片。
- token 数字是估算值，不是 tokenizer 计数。
- 分类是启发式的；可用 CLI 的 `--bucket` 强制指定，或添加项目备注。

欢迎补充其他 Linux 桌面或发行版的兼容性报告和探测实现。
