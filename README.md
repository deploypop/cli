# DeployPop CLI

Deploy an existing project to a private environment or the invite-only HTTPS pilot. Follow the build, verify the release at the same address and roll back to a previous image.

## 一条命令部署

准备 Node.js 20 或更高版本、npm 和可用的系统凭据库。进入要发布的项目目录，在交互式终端运行

```sh
npx deploypop deploy
```

1. 首次使用时，npx 可能提示下载 `deploypop`。核对包名和版本后确认，无需全局安装或克隆仓库。
2. 托管服务仅限获邀邮箱。首次输入邮箱和邮件中的 8 位验证码。同一条命令会继续部署。验证码 5 分钟有效，60 秒后可输入 r 重发。只在发起登录的终端输入。
3. 核对服务地址、上传清单和数据计划。确认后才会上传。应用可被公开访问，域名会进入公开证书日志。请勿发布敏感内容。
4. 等到终端显示“可分享”，复制 HTTPS 链接给访客。CLI 会核对响应中的版本和镜像摘要。访客无需登录 DeployPop。

更新时在原目录再运行同一条命令。有效会话会复用，应用地址保持不变。已有会话沿用原服务，换服务前先退出。没收到邮件时检查垃圾邮件、邮箱拼写与邀请资格。

| 操作 | 命令 |
| --- | --- |
| 只在本机预览文件 | `npx deploypop preview` |
| 查询状态、复查分享地址 | `npx deploypop status` |
| 查看 CLI 版本 | `npx deploypop --version` |
| 退出本机登录 | `npx deploypop logout` |

也可以用 `npm install -g deploypop` 安装。下文和终端提示中的 `deploypop` 命令，未全局安装时在前面加 `npx` 即可。macOS 使用钥匙串，Windows 使用系统凭据管理器，Linux 需要可用的 Secret Service。请保留 npm 的平台可选依赖。

[Architecture decision · 资源模型](https://github.com/deploypop/cli/blob/main/docs/architecture/002-service-bindings.md) · [Diagram · 架构图](https://github.com/deploypop/cli/blob/main/docs/architecture/resource-model.svg) · [Go server](https://github.com/deploypop/server)

如需在同一台电脑使用多个账号，可选设 `DEPLOYPOP_PROFILE`，例如 `DEPLOYPOP_PROFILE=demo deploypop deploy`。该名称只选择本机系统凭据库条目。不同账号仍需分别使用自己的项目目录，不会接管另一账号的目录绑定。默认用法无需设置。

## 邀请内测额度

配套服务端按个人工作区限制应用数量。静态目录和 Vite 合计 10 个，所有 Node.js 应用共用 1 个名额，包含无数据库、SQLite、MySQL 和 PostgreSQL。原目录更新不重复占用同类名额。公开访问方式不变。

从 0.1.1 起，运行 `npx deploypop list`、`npx deploypop status` 或确认发布前都能看到已用名额。应用 ID 总数上限为 11，已创建但未上传成功的应用也占用 ID。可以在原目录重试，或先用 `deploypop list` 核对空应用，再在新目录执行 `deploypop link --app APP_ID`。解除本机绑定不会删除服务端应用。0.1.0 可能将超额显示为队列繁忙。遇到这种提示，可用 `npx deploypop@latest list` 核对名额。

## 连接本地开发服务

在 [server](https://github.com/deploypop/server) 目录用 `make dev` 启动临时服务。在本仓库用 Node.js 20 或更高版本执行一次 `npm ci --ignore-scripts`，然后运行下方命令，把路径换成你的项目目录。

```sh
node bin/deploypop.js deploy /path/to/app --local
```

第一次按提示完成邮箱验证，检查上传清单和目标，输入 y 确认。以后在同一目录重复这条命令即可更新。已有可用会话时可以省略 `--local`。不需要 Git 远端、配置文件或预先创建应用。CLI 不在本地执行项目脚本。默认开发模式到源码排队为止。接入 [Build Agent](https://github.com/deploypop/server/blob/main/docs/build.md) 后，同一条命令会继续等待镜像交付，显示镜像摘要、耗时和依赖包缓存统计。同时启用 [Publisher 和 Gateway](https://github.com/deploypop/server/blob/main/docs/publisher.md) 后，同一条命令会等待验收并显示访问地址。

| 需要做什么 | 在本仓库执行 |
| --- | --- |
| 仅本机预览 | `node bin/deploypop.js preview /path/to/app` |
| 查当前运行状态和最近异常 | `node bin/deploypop.js status /path/to/app` |
| 看当前版本的运行日志 | `node bin/deploypop.js logs /path/to/app` |
| 看最近 100 次发布 | `node bin/deploypop.js history /path/to/app` |
| 确认恢复到 v1 | `node bin/deploypop.js rollback 1 /path/to/app` |
| 找到自己的应用 ID | `node bin/deploypop.js list` |
| 换目录或换电脑后绑定原应用 | `node bin/deploypop.js link /path/to/app --app APP_ID` |
| 解除本机绑定，保留服务端应用 | `node bin/deploypop.js unlink /path/to/app` |

目录绑定和待重试请求号保存在用户主目录下的 `.deploypop/projects`，不写入项目，Token 只进系统凭据库。账号、服务或工作区改变时会停止上传。临时服务重建会清空服务端数据，重新使用旧项目时先解除本机绑定。网络中断后重跑原命令，未变的内容可以复用待确认请求。确认替换会在登记新版时取消尚未领取的构建或部署任务，之后即使新版上传失败，也不会自动恢复该任务。

## 部署前核对数据库和附件

在已有目录执行 `deploypop deploy`，数据检查和文件清单一起显示，无迁移时沿用一次上传确认。只看结果用 `deploypop preview`，加 `--json` 可查看 `data` 中的依据。遇到入口不支持或凭据风险时，CLI 仍会尽量在标准错误中给出识别线索，退出码仍为非零。

- **明确**（`explicit`）表示在源码中找到具体引擎配置或调用。例如 Prisma 指定 PostgreSQL，连接变量叫 `DATABASE_URL`。这不能证明变量已设置或连接可用。
- **候选**（`candidate`）涵盖驱动依赖、示例、环境变量和迁移线索。**多种可能**（`ambiguous`）时请核对实际启用的配置。CLI 不替你选库，也不要求填写额外的部署文件。**未发现**（`none`）只表示静态检查没有找到数据库依据，仍可能需要保存附件。
- 本地检查区分代码引用、环境文件和示例。CLI 仅读取不超过 64 KiB 的普通 `.env` 和 `.env.*` 文件进行判断，包括被 Git 忽略的文件，可用 `.deploypopignore` 阻止读取。环境文件、识别报告和本地数据库不会作为额外配置发送。连接变量只显示名称和来源。项目清单仍包含本机路径和文件名，分享前请检查。
- CLI 排除常见本地库、SQL 文件、上传和附件目录，以及部分配置指向的项目内路径。请核对自定义目录和启动时需要的 SQL 文件。检查按常见语法匹配，单文件 1 MiB、合计 12 MiB、单行 8192 字符，动态路径、长行和其他写法可能漏判。源码中的连接信息或疑似口令可能阻止上传，包括示例。
- 在已配置[持久化发布](https://github.com/deploypop/server/blob/main/docs/publisher.md)的私有环境，Node 项目若明确使用单个 SQLite 文件，例如 `data/notes.db`，预览会显示自动建库计划。确认后额外发送文件名 `sqlite_file`，无需手建卷、设置变量或另写配置。独立测试包（根目录下自带 package.json 的 test、tests、spec 或 __tests__，且 start 未直接引用）会列为省略项，请检查启动和构建所需文件。
- 未迁移时首次从空库启动，表结构由应用初始化。更新仍运行 `deploypop deploy`。同一服务在固定节点复用 `/app/data`，设置 `DATA_DIR=/app/data`，保留该目录内的数据库和附件。CLI 从源码包排除本机 data/。文件名以字母或数字开头，主名最多 63 个英文字母、数字、下划线或连字符，扩展名为 .db、.sqlite 或 .sqlite3。已有绑定缺失或改名会暂停更新。
- 在启用[私有数据库发布](https://github.com/deploypop/server/blob/main/docs/publisher.md)的环境中，Node 项目明确使用 MySQL 或 PostgreSQL，并在要上传的代码里引用受支持的连接变量时，原命令也能创建独立业务库。预览中的 `database_engine` 为 `mysql` 或 `postgresql`。未迁移时首次从空库启动，更新、重建及代码回滚复用当前库。平台不单独运行项目的建表或迁移脚本。
- 支持 `DATABASE_URL`、`DB_URL`、`DB_CONNECTION_STRING` 和对应库的 URL 变量，或成组的主机、用户、密码、库名，例如 `DB_HOST`、`DB_USER`、`DB_PASSWORD`、`DB_NAME`。还支持常见 MYSQL_*、POSTGRES_* 和 PGHOST 等变量。源码登记只需引擎名，应用启动时获得该实例的连接变量。不会传递本机环境文件里的连接地址和凭据。
- 预览是静态推断，请检查建库计划。示例、仅驱动依赖及多种可能均不触发自动建库。确认使用独立业务库前，请检查程序是否会清表或依赖外部库、特定 TLS 配置和其他业务参数。未迁移时不挂载额外附件目录。首页验收通过后仍应核对业务读写。单机卷没有自动备份。
- 根目录 README.md 含疑似敏感信息且 Node 脚本未直接引用时，CLI 会排除并列出警告。运行确实依赖它时请先清理内容。其他源码的凭据检查仍会阻止上传。

## 首次带上已有数据

在可信的私有环境里暂停源端写入，先留备份，再运行 `deploypop deploy`。确认本机来源后 CLI 生成快照，列出附件、大小和平台目标。再次确认才会分别上传迁移包和源码。拒绝会取消发布。只想建空库可在首次发布时用 `deploypop deploy --empty`，已有数据绑定不接受此选项。

- 适用于上面能自动建库的 Node 项目。SQLite 从本机 `data/` 内匹配的文件和 WAL 副本制作备份，使用 PATH 中的 sqlite3。MySQL 需要 Oracle mysqldump，PostgreSQL 需要 pg_dump 和 pg_restore，请使用与平台兼容的版本。工具需在项目目录之外。
- 网络数据库仅从根目录 .env 读取单一、直接的连接配置，只连接 localhost 或 127.0.0.1，不展开变量，不接受 URL 查询参数。示例文件、远程地址不触发迁移。未发现可迁移连接时会提示空库计划，请核对后再继续。
- SQLite 同时检查 data/files、data/uploads、data/attachments。三种库均支持项目根目录下的 uploads、attachments、media 之一。数据常被 Git 忽略，单独确认的迁移仍会包含这些文件。`.deploypopignore` 可阻止读取源配置或阻止迁移。发现链接、疑似凭据、隐藏数据或被排除的附件会停止，检查后重试。单次最多 5000 个文件，原始数据共 47 MiB，编码后最多 64 MiB。
- 仅信任自己核对过的数据库、代码和目标。数据库中的业务字段、函数和附件也可能包含敏感信息。放行前检查范围、删表逻辑和路径。导入后应用可能继续改写数据，确认业务记录、附件下载和新增记录都正常后再切换。首次迁移通过后更新和回滚沿用当前数据，不重放迁移包。
- 当前不合并已有目标、不跨引擎转换、不复制实例账号或权限。导入中断的目标会被隔离，请核对状态，必要时解除本机绑定并使用全新应用重试，旧目标保留。见[服务端校验与限制](https://github.com/deploypop/server/blob/main/docs/publisher.md)。

## 应用出问题时

启用[运行观测](https://github.com/deploypop/server/blob/main/docs/runtime.md)后，在应用目录执行 `deploypop status`。例如 v2 构建失败时，仍可以看到 v1 的运行状态。观测超过 30 秒会显示未知。最近异常和恢复时间单独列出，运行实例重启不会改变版本号。

用 `deploypop logs` 查看当前已验收版本最近采集的标准输出和标准错误，最多 50 行。CLI 显示采集时间，行内时间戳使用 UTC。采集有延迟，常见凭据会被遮盖，请避免打印或分享敏感信息。先前禁用运行日志的旧版需要重新部署才能开始采集。

程序异常退出、运行机恢复和网关重启时，平台会尝试恢复原地址。恢复期间请求可能失败。若程序反复退出，请核对退出码和运行日志，再决定修复或回滚。

## 查看发布结果和恢复版本

启用构建后，CLI 每隔约两秒查询一次已提交的版本，等待上限约 14 分钟。网络暂时中断时自动重查。等待结束或终端关闭后，使用 `node bin/deploypop.js status /path/to/app` 查询原版本即可。状态 `built` 表示平台已核对镜像摘要并排队等待部署。只有 `verified` 表示通过本次验收。

更新失败时，查看最近验收通过的版本和原地址。试切换期间可能出现短暂错误。要恢复历史代码，用 `history` 找到已通过验收的版本，执行 `rollback 版本号` 并确认。平台用该版本的镜像创建一次新发布，原址重新验收。无需更改本地文件或重新构建，平台复用当前数据卷。应用的启动或迁移逻辑仍可能改动数据，回滚代码不会撤销这些写入。

当前支持静态目录、常规 npm Vite 项目和带 start 的 Node.js 服务。缺少 package-lock.json 时会尝试在独立沙箱临时解析公开 npm 依赖，保留锁文件更利于复现。安装钩子和构建命令需要能离线运行。Vite 默认读取 dist，Node.js 服务应监听环境变量 PORT。私有依赖、复杂工作区和包含符号链接的构建产物仍需适配。

## 本地开发服务的邮箱登录

使用 Node.js 20 或更高版本。在本仓库执行 `npm ci --ignore-scripts` 安装系统凭据库绑定。

在 [server](https://github.com/deploypop/server) 目录运行 `make dev`，保持终端打开。另开终端，在本仓库运行以下命令。

```sh
node bin/deploypop.js login --local
node bin/deploypop.js whoami
node bin/deploypop.js sessions
node bin/deploypop.js logout
```

输入邮箱，再从服务端提示的临时收件目录打开最新 .eml，输入隐藏的 8 位验证码。开发模式只连接本机，不会给外部邮箱发信。首次登录自动建立个人工作区。验证码 5 分钟内有效，60 秒后可以输入 r 重发。

连接自己的 HTTPS 服务时通过 `login --api https://HOST` 显式选择。服务端需要[配置邮件投递](https://github.com/deploypop/server/blob/main/docs/login.md)。请勿使用陌生人提供的服务或转发验证码。

- 服务地址和 Token 一起保存在系统凭据库。项目文件不能覆盖登录地址，登录请求不跟随重定向。有效会话会自动复用，切换账号或服务前先退出。
- macOS 使用钥匙串，Windows 使用系统凭据管理器，Linux 需要可用的 Secret Service。凭据库不可用时不会降级到明文文件。登录成功却无法存储时会尝试撤销新会话。
- 每次登录生成平台名和随机后缀作为设备标签，不上传系统主机名。`sessions` 显示当前设备及本人其他活跃设备的会话 ID，均不包含令牌秘密。
- `logout` 只退出本机，断网时可重试。用 `logout --device SESSION_ID` 撤销本人其他设备，需要当前设备在最近 5 分钟内登录。超过时限请先退出再重新登录。

## Try the local preview

Use Node.js 20 or newer from this checkout. The preview itself does not load the credential store.

```sh
node --test
node bin/deploypop.js preview /path/to/my-web-app
node bin/deploypop.js preview /path/to/my-web-app --json
```

The preview lists candidate files and their total size. It recognizes plain HTML sites, conventional Vite projects and Node.js projects with a start script. It reads package metadata without running scripts, building, archiving or uploading anything.

预览和上传共用同一套规则。静态站需要根目录 index.html，Vite 项目还需要 vite 依赖和 build 脚本，Node 项目需要 start 脚本。多项目仓库可直接传应用子目录，入口有歧义时给 preview 或 deploy 加 `--runtime static`、`--runtime vite` 或 `--runtime node`。已有静态产物可直接选择 dist 为根目录。

- 读取各层 .gitignore 和 .deploypopignore。任一规则集排除的文件均不进入源码包。忽略规则不能把强制排除的文件加回来。
- 排除依赖目录、生成目录、大多数隐藏文件、链接、常见密钥、数据库、日志和本地上传目录。检查常见凭据格式，命中会阻止上传，只报告位置和类别。仍需自行检查清单和代码内容。
- 确认后重新核对快照。项目在确认期间变化时停止。默认限制为 ZIP 25 MiB、展开 150 MiB、10,000 个文件、32 层目录。ZIP 只在内存生成，重试时从头传送。

## First milestone

- [x] Preview the upload locally. Exclude secrets, local databases, dependencies, and build caches. Cancel without uploading.
- [x] Bind an app and submit a checked ZIP to the build queue.
- [x] Follow an isolated build and display its registry digest and archive cache counts.
- [ ] Deploy a static site, a Vite app, and a Node.js HTTP service from separate folders without requiring a Git remote.
- [ ] Check the new revision on a second device. A successful response from the previous revision must never count as success.
- [ ] Update the Node.js app and verify that an existing test record in PostgreSQL survives.
- [ ] Break a build on purpose. Report the failure and verify the previous working version is still reachable.

## Reporting a problem

Include the framework, runtime version, expected result, and a short redacted error. Leave out credentials, customer data, and private source code.
