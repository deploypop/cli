# DeployPop CLI

Publish an existing web app from its project folder.

[Architecture decision · 资源模型](docs/architecture/002-service-bindings.md) · [Diagram · 架构图](docs/architecture/resource-model.svg)

[Go server](https://github.com/deploypop/server) · The CLI stays in this repository. The server owns resource bindings and release verification.

**Status** · In development. No package is available to install yet.

## Proposed first run

```sh
cd my-web-app
deploypop
```

Review the project root, upload list, build settings, required environment variable names, and destination. Confirm to upload. A successful run should print a verified HTTPS URL.

Run the same command from that folder to update the app at its existing URL. Use `deploypop status` to check the latest deployment.

## First milestone

- [ ] Preview the upload locally. Exclude secrets, local databases, dependencies, and build caches. Cancel without uploading.
- [ ] Deploy a static site, a Vite app, and a Node.js HTTP service from separate folders without requiring a Git remote.
- [ ] Check the new revision on a second device. A successful response from the previous revision must never count as success.
- [ ] Update the Node.js app and verify that an existing test record in PostgreSQL survives.
- [ ] Break a build on purpose. Report the failure and verify the previous working version is still reachable.

## Reporting a problem

Include the framework, runtime version, expected result, and a short redacted error. Leave out credentials, customer data, and private source code.
