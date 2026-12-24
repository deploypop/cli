# ADR 002 · CLI 通过 DeployPop 服务端发布

2026 年 12 月 23 日 · 替代 [ADR 001](001-resource-model.md) 中每个 App 必须创建 Dokploy Project、每个 Service 绑定 Application 和直接通过面板提交 ZIP 的约定。保留工作区归属、应用 ID、原址更新、可选数据库以及 Release 和 Deployment 的区别。

![资源归属与两次发布](resource-model.svg)

## 客户端边界

CLI 继续用 JavaScript 编写，负责本地预览、用户确认、上传和展示结果。Go 服务端独立维护[数据模型与架构](https://github.com/deploypop/server/blob/main/docs/architecture.md)。客户端只保存非敏感应用绑定，登录凭据单独保管。每次操作由服务端从身份和有效成员关系解析 App。客户端不能指定节点、镜像路径、探测地址或底层管理 ID。

一个工作区可以拥有工时和询价两个应用。首版每个应用一个 production Web 服务，服务端按集群与 Swarm 服务 ID 绑定目标。复用服务和域名，发布不替换业务库。省去双写面板资源的同时，平台承担调度、观测、故障恢复和权限检查。

更新询价工具时，登记 Release 后才上传源码。相同请求重试应返回原发布号，内容变化应报冲突。构建失败可以没有 Deployment，确认执行后才关联实际部署。访问入口需要核对本次版本。最近尝试、已验证发布和实际运行状态分别呈现。

## 兼容与验收

历史面板绑定先保留。切换前暂停双写，逐项核对既有 ID、归属、域名、环境、数据和备份。不得按名称猜测映射或自动删除旧资源。确认新目标版本与业务数据后再切流。此变更只修订设计，未迁移任何应用。

Go 后端的[数据库集成测试](https://github.com/deploypop/server/blob/main/internal/postgres/integration_test.go)覆盖跨工作区访问、重复发布、版本指针及失败保留旧版。邮箱登录、个人工作区和设备会话已接入，见[登录流程](https://github.com/deploypop/server/blob/main/docs/login.md)。上传已接入。目录绑定与待重试请求保存在项目之外，切换账号或服务时需要再次确认绑定。重复登记、丢失回执、换目录绑定和更新已经本地验证。启用 [Build Agent](https://github.com/deploypop/server/blob/main/docs/build.md) 后，CLI 继续按发布 ID 查询，直到镜像交付或构建失败。管理端核对镜像摘要并登记部署任务后返回 built，已验证指针保持不变。在已配置 [Publisher 和 Gateway](https://github.com/deploypop/server/blob/main/docs/publisher.md) 的私有环境，CLI 随后等待版本验收。逻辑服务和地址保留，候选使用独立 Swarm 服务。原地址核对通过后更新实际绑定。失败保留旧版，试切换期间可能短暂报错。指定历史版本回滚会新建发布，复用原镜像并重新验收。跨设备连续使用仍待验证。

## 运行状态与日志

2026-12-24 在私有环境接入[持续观测与自动恢复](https://github.com/deploypop/server/blob/main/docs/runtime.md)。status 保留最近尝试及验收记录，另查当前版本的状态、观测时间、最近异常和恢复时间。logs 仅使用目录绑定，读取同一工作区当前版本的有界日志。两者都不启动构建。运行故障由平台处理，CLI 无需常驻。观测过期显示未知，单副本恢复期间可能短暂中断。

## 2026-12-24 · 固定服务的数据卷

已在单机私有环境验证 Node + SQLite。CLI 从代码推断唯一的 data/ 库文件，沿用一次确认，仅在登记时附逻辑文件名。重试核对相同内容、运行时和文件名。服务端未确认计划时停止上传。已预留卷的应用缺失或改变文件名时停止更新。部署端验证归属后把卷挂在固定节点的 /app/data，应用自行建表。容器重建和原址更新复用同一卷，短暂停机以避免两个写入者。回滚要求数据计划兼容，保留当前卷，无法撤销应用对数据的更改。单机卷没有自动备份或跨机恢复。见[管理端配置](https://github.com/deploypop/server/blob/main/docs/publisher.md)。

## 2026-12-24 · MySQL 和 PostgreSQL

单机私有环境已验证两个引擎。CLI 只在明确识别到 Node 应用的引擎和受支持的源码连接变量时，随原有确认申报 `database_engine`，与 `sqlite_file` 互斥。相同引擎才可复用请求，缺少回执停止上传。保留原服务、实例、账号和卷，切换引擎或取消绑定时停止。数据面由发布器创建，每个逻辑服务独享实例和内部网络，业务口令由运行时秘密文件提供，CLI 不接触口令。未包含应用附件持久化和迁移调度。

## 2026-12-24 · 首次导入

仅在新服务首次发布时，CLI 单独确认本机快照和附件范围，登记迁移摘要，先核对独立上传回执，再发送源码。首次发布的请求键同时绑定源码和迁移摘要。应用的业务凭据不写入目录绑定。服务级导入记录与版本发布分开，附件卷归属同一服务。导入完成后才启动候选。原址更新、代码回滚和重建延续当前库与卷，不能覆盖已有数据或自动重放失败的导入。见[服务端说明](https://github.com/deploypop/server/blob/main/docs/publisher.md)。
