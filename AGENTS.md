# DeployPop 开发约定

修改工作区权限、应用归属、数据库模型、发布流程或 Dokploy 集成前，先阅读 [ADR 001 · 资源模型](docs/architecture/001-resource-model.md) 和[架构图](docs/architecture/resource-model.svg)。

- 工作区拥有 App。每个已配置的独立 App 绑定专属 Dokploy Project。每个独立部署的 Service 对应 Application。
- 首版只有 production、一个主 Web 服务和可选数据库。更新复用原应用及绑定。分开记录用户的 Release 和底层 Deployment。
- 服务端按工作区成员权限解析资源，Dokploy 管理凭据只留在服务端。发布成功需验证本次版本。
- 变更上述关系时，同步维护决策记录、架构图与对应测试。区分已采纳的模型和已交付的功能。
- 架构图默认使用黑白线稿。用具体例子说明资源归属和映射，把发布过程与长期保留的资源分开画。
