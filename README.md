# DeployPop CLI

[简体中文](https://github.com/deploypop/cli/blob/main/docs/README.zh-CN.md) · [npm](https://www.npmjs.com/package/deploypop) · [Server](https://github.com/deploypop/server) · [Architecture](https://github.com/deploypop/.github/tree/main/architecture)

Publish a web app from its folder and get a verified HTTPS link. Run the same command after an edit to update the app at the same URL. You don’t need a Git remote.

**Publishing requires an invited email address. All hosted apps are public.** Visitors can open the link without signing in. Keep secrets and private data out of the app.

## Quickstart

Use Node.js 20+ and npm. Open a terminal in your project folder. You can inspect the upload list without an account.

```sh
npx deploypop preview
```

Check the detected project type, files and data plan. Preview runs locally without building or uploading your project. To publish, run this separately.

```sh
npx deploypop deploy
```

1. On your first deploy, enter your invited email and the eight-digit code in the terminal. Sign-in requires a working system credential store.
2. Review the destination, files and any database or attachment plan. Confirm only when everything listed is safe to share.
3. Wait for **可分享** (ready to share). The CLI checks the release ID and image digest over HTTPS. Copy the link and open it in a browser.

Edit a heading and run `npx deploypop deploy` again in the same folder. Refresh the original link to check the change.

## Supported projects

| Project | What to check |
| --- | --- |
| Static site | An `index.html` at the root. You can also point the CLI at a built folder such as `dist`. |
| Vite | An npm project with Vite, a `build` script and output in `dist`. |
| Node.js | A `start` script and an HTTP server listening on `process.env.PORT`. |

Keep `package-lock.json` for reproducible builds. Install hooks and builds must work offline after dependencies are fetched. Private dependencies and complex workspaces may need changes.

The hosted beta allows **10 static or Vite apps combined and 1 Node.js app** per invited personal workspace. Updates of the same type reuse the slot. The [npm package](https://www.npmjs.com/package/deploypop) shows usage from 0.1.1 onward. This checkout may differ from npm.

## After deployment

| Command | Purpose |
| --- | --- |
| `npx deploypop list` | Find app IDs and check usage on supported versions. |
| `npx deploypop status` | Check the latest attempt, verified release and live status. |
| `npx deploypop logs` | Inspect recent output from the verified version. |
| `npx deploypop history` | Find an earlier verified version. |
| `npx deploypop rollback 1` | Confirm a new release using the image from version 1. |
| `npx deploypop logout` | Sign out on this device. |

If a build fails, check `status` before retrying. A previous version can still be serving the URL. **Rolling back code does not undo database writes.**

## Development and support

Run `npm ci --ignore-scripts` and `npm test` in this checkout. For local API testing, see the [server setup](https://github.com/deploypop/server#local-development). The [CLI reference in Chinese](https://github.com/deploypop/cli/blob/main/docs/guide.zh-CN.md) covers file filters, account switching, databases and migration.

[Report an issue](https://github.com/deploypop/cli/issues) with the CLI version, framework, expected result and a short redacted error. Omit credentials, private source and customer data.
