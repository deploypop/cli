# ADR 001 · DeployPop 资源归属与 Dokploy 映射

**历史决策 · 2026 年 12 月 22 日**　2026 年 12 月 23 日起，绑定和发布路径由 [ADR 002](002-service-bindings.md) 取代。以下保留原设计。

原适用于 CLI、服务端、平台数据库和 Dokploy 集成。本文记录设计约束，功能实现进度见 [README](../../README.md)。

**工作区拥有业务应用。每个已配置的独立业务应用独占一个 Dokploy Project。每个可独立部署的服务对应一个 Dokploy Application。** 发布新版本时复用原服务。

![个人工作区中的工时工具和询价工具各有一个 Project。询价工具的 Web 服务绑定 Application，数据库与服务同属生产环境。](001-dokploy.svg)

[打开矢量原图](001-dokploy.svg) · 左侧沿实线看资源归属，沿虚线向右看对应的 Dokploy 资源。图中只展开询价工具。下方以已确认执行的第二次发布为例，首版每条 Release 最多关联一条 Deployment，尚未确认时留空。

## 为什么按业务应用划分

一位员工在个人工作区创建了询价工具和工时工具。公司只接手询价工具。以应用为单位建 Project，可以把询价工具的前端、后端、域名、环境和专用数据库作为一组核对，工时工具的资源保持不变。代价是 Project 数量随独立应用数增长，面板容量与多实例调度仍需测试。

假设询价工具以后从一个 Web 服务拆成前端和 API，用户仍看到一个 App。两个服务在同一个 Project 的同一环境下各自拥有一个 Application。新增测试环境时，再为测试服务分配独立的 Application 和测试数据。

## 资源归属

| 对象 | 约束 |
| --- | --- |
| User、Workspace、WorkspaceMember | 每位用户默认拥有一个个人工作区。用户和工作区通过成员关系多对多关联。服务端按当前成员角色授权。创建人、当前所属工作区、发布操作者分别记录。应用内用户的业务权限由应用处理。 |
| App、Project | 每个 App 同时只属于一个工作区。允许未配置的 App 暂无绑定。配置完成后，实例与 projectId 的组合只能绑定一个 App。使用稳定 ID 查询，重命名不重建项目。 |
| App Environment、Environment | 每套环境独立绑定。创建 Project 时复用随项目返回的 production 环境。环境组织配置与服务，部署服务器单独选择。 |
| Service、Application | 每个环境内的独立部署单元各自绑定 Application。普通发布复用 applicationId，服务更新不改变 App 的业务 ID。 |
| Domain、Database | 域名与路径指向具体服务。PostgreSQL 与 Application 同属环境，显式登记依赖。业务数据、连接权限和持久卷独立于发布记录。平台自身的元数据库另行管理。 |
| Release、Deployment | 一次用户发布请求产生一条 Release。提交前或归属未明时可没有 Deployment。首版只关联一个已确认的执行。多服务或多次执行时增加明细，每条指向实际服务与部署记录。 |

## 首版如何落地

首版只开放个人工作区、默认生产环境、一个主 Web 服务和可选数据库。用户通过 DeployPop 操作，普通用户无需 Dokploy 账号。团队协作、多环境、多服务和跨实例迁移属于后续扩展。

首版用五张逻辑表承载这些关系，字段名用于说明职责，具体数据库类型和迁移脚本另行设计。

| 表 | 关键数据与一致性要求 |
| --- | --- |
| `users` | 稳定用户 ID 和登录身份。不能用易变化的邮箱当作底层资源标识。 |
| `workspaces` | 稳定工作区 ID、名称和类型。个人工作区默认创建，团队工作区沿用同一归属模型。 |
| `workspace_members` | 工作区 ID、用户 ID、角色。每对工作区与用户只有一条有效成员关系。 |
| `apps` | 业务 ID、工作区、创建人、Dokploy 实例及 Project、默认 Environment、主 Application 的 ID，域名、可选数据库绑定和最后已验证发布号。 |
| `releases` | 发布号、应用、操作者、请求号、包摘要、版本、目标实例与服务快照、可空的 deploymentId、状态、验证证据和脱敏错误。保留历史目标，避免换实例后查错记录。 |

每个底层 ID 都在对应 Dokploy 实例范围内解析。接入多环境或多服务时，将环境和服务映射从 apps 拆出。需要多次执行时，为 Release 增加执行明细。扩展后保持用户看到的 app_id 与 release_id 稳定。

## 一次发布怎样经过系统

1. **接收。** CLI 用 DeployPop 身份提交已确认的项目包和请求号。服务端验证成员权限，从受控映射解析目标。首次发布可以分配预建资源，或先创建专属 Project，再配置服务与域名。创建结果不明时先核对已有资源。
2. **登记。** 按应用串行处理。相同应用、操作者、请求号与相同内容返回同一条 Release。相同请求号对应不同内容时拒绝。持久化目标及上传前的任务基线，向 CLI 返回发布号。
3. **执行。** 服务端调用 `application.dropDeployment` 提交 ZIP。返回 true 表示已经受理。通过 `deployment.all` 和上传前快照关联新任务。无新增时限时等待，多条候选或提交结果不明时先核对，禁止盲目重传。单写入方和唯一新增记录是首版关联的前提。
4. **交付。** 本次任务完成后访问受控 HTTPS 入口并核对本次版本。仅旧版返回 200、无版本证据或新任务失败时，保留上次已验证的发布号。向用户分开报告本次发布结果和当前链接可用性。

管理凭据只留在受控服务端。CLI 不能直接指定面板、其他用户的资源或任意探测地址。Project 提供逻辑分组。对外接收未经审核的源码前，另行验证构建、运行、网络、数据和资源隔离。

## 验收与演进

| 场景 | 预期结果 |
| --- | --- |
| 同一用户首次发布两个工具 | 一个个人工作区、两个 App、两个独立 Project。单服务时每个项目各一个默认环境和一个 Application。 |
| 再发询价工具并重试同一请求 | 新版本只增加一条 Release，重试拿到同一发布号。工时工具、原域名和数据库绑定均不变。 |
| 另一个工作区的用户拿到应用 ID | 未授权的发布、状态查询和日志读取均被拒绝。 |
| 新版构建失败或入口仍返回旧版 | 不把新版标为已验证，不把旧记录当成本次执行。 |
| 将询价工具转交团队（后续） | 同实例、同组织且依赖独立时可保留底层绑定。暂停发布，核对授权、凭据、配额、数据和备份，记录交接并撤销旧权限。跨实例交接单独迁移验收。 |
| 删除成员或注销用户 | 不隐式删除 Project、其他成员的应用或数据。资源回收另行检查依赖、保留期限和备份。 |

涉及上述关系的变更应同步修改图、决策记录和相关测试。改变已采纳的归属或映射原则时，记录取舍、既有数据的迁移办法及替代决策，保留历史依据。

## Dokploy 实现依据

按自托管 v0.31.13 核对。升级时复核目标实例接口。

- [项目与默认环境](https://github.com/Dokploy/dokploy/blob/v0.31.13/packages/server/src/services/project.ts#L20-L51) · [环境与服务](https://github.com/Dokploy/dokploy/blob/v0.31.13/packages/server/src/db/schema/environment.ts#L16-L52) · [域名归属](https://github.com/Dokploy/dokploy/blob/v0.31.13/packages/server/src/db/schema/domain.ts#L26-L55)
- [部署记录](https://github.com/Dokploy/dokploy/blob/v0.31.13/packages/server/src/db/schema/deployment.ts#L20-L52) · [ZIP 上传](https://github.com/Dokploy/dokploy/blob/v0.31.13/apps/dokploy/server/api/routers/application.ts#L1114-L1175) · [应用移动只更新环境关联](https://github.com/Dokploy/dokploy/blob/v0.31.13/apps/dokploy/server/api/routers/application.ts#L1197-L1233)
