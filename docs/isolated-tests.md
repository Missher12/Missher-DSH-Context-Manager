# 上下文管理隔离验收

项目统一用 `npm run isolated --` 检查、构建和验收安装包。命令在仓库根目录运行。首次使用需要按锁文件准备好依赖，以及 Node 24、npm、Python 3、Rust、wasm32-unknown-unknown 目标、rustfmt 和 Clippy。验收时 Cargo 离线运行。

```sh
# 预检。只显示构建指纹、已有产物、计划用例和预计占用
npm run isolated -- self native types smoke

# 仅构建并核验安装包
npm run isolated -- --run

# 快速回归，覆盖费用、搜索、工作集和隔离机制
npm run isolated -- --run self native types smoke

# 指定单个官方 SDK，复核准入、停止通知、用量、界面和队列
npm run isolated -- --run sdk web

# 完整验收。环境变量见下表
npm run isolated -- all
npm run isolated -- --run all

# 需要重新取得同一输入的实测证据时才用 --retest
npm run isolated -- --run --retest web
```

## 完整验收需要的本地资源

给要跑的项目提供绝对路径。使用现有的只读开发依赖和 SDK。无需复制应用、提供 API Key 或指定日用会话目录。

| 项目 | 变量 | 内容 |
| --- | --- | --- |
| host、sdk、unit、clock、web | CM_SDK | 官方 0.3.0-rc.4、0.4.0-rc.1、0.4.0-rc.2 或 0.4.1-alpha.1 的安装目录，含 node_modules 和锁文件。完整旧版迁移套件用 0.3.0-rc.4 |
| unit | DSH_CONTEXT_PREVIOUS_SOURCE | 用于升级回归的旧版 src/summary-operations.ts，保留同目录源码 |
| enhanced | DSH_ENHANCED_SDK | 已编译、具备压缩扩展接口的 DSH 源码检出目录，含 apps/cli、pnpm-lock.yaml 和工作区依赖 |
| asar | CM_ELECTRON、CM_ELECTRON_ASAR | Electron 可执行文件和对应的 app.asar，测试以 Node 模式启动 |
| clock、web | CM_CHROME、CM_PLAYWRIGHT | 本机 Chrome 可执行文件及 playwright-core 的 index.mjs |

`all` 运行隔离机制自测、Rust 格式与静态检查、Rust 测试、前后端类型检查、官方宿主加载、Electron、完整插件测试、扩展 SDK、时段和浏览器交互。完整插件测试已包含快速回归。单选 `enhanced` 时也会运行主套件，从此次日志提取需要扩展环境的用例。

浏览器只连接本机隔离的 DSH，模型由本地服务模拟。实测覆盖插件加载、切换面板、压缩中排队与撤回、同文消息、刷新、记忆回看、图表、设置和时段边界。队列持久化和进程重启恢复属于宿主。插件包不修改 DSH 本体。此入口不验证线上扣款，也不替代宿主进程崩溃恢复测试。

## 如何核对与复用

- 默认根目录为 `.context-isolated`。多个工作树可以通过 `CM_TEST_CACHE` 指向同一个专用本地目录。一次只允许一个任务执行。锁由操作系统在进程退出时释放。
- 构建会核对源码、锁文件、包清单、直接依赖、工具链和系统架构。安装包、文件列表、逐文件 SHA-256 与打包前的独立目录必须一致。缺失或异常的校验记录需要检查，不能按文件名认定可用。
- 编译使用同一工具链的增量目录，宿主共享经过校验的只读 zod。测试有独立 HOME、DSH_HOME、临时目录和配置。macOS 优先使用写时复制。工作区和已安装的 SDK 应保持只读，测试工具不会自动安装依赖。
- 用例顺序和重复名称会被归一化。测试输入还包括所选环境、测试文件、执行脚本和参数。同一组输入已有成功记录且日志仍匹配时，输出 `No new tests executed`。这表示本次没有复测。显式重测使用新目录。
- `runs` 下的 `intent.json` 记录本次输入，`passed.json` 记录成功批次。单跑主套件仍可能有跳过项，详见 `coverage.remaining`。完整验收会逐个匹配扩展 SDK 与 Electron 的通过项，任何未覆盖的名称都会中止验收。
- 默认预计容量上限为 1024 MiB，可以用 `--budget-mib` 指定。预计大小包含已有文件和本次增量，按逻辑字节估算。超限时停止。已有构建、失败现场和旧测试目录均保留，入口没有清理命令。
