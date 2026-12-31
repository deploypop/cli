<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/cli-dark.png">
  <img alt="DeployPop CLI — publish a page from your computer so others can open it on their phones" src="./docs/assets/cli-light.png" width="100%">
</picture>

**English** · [简体中文](https://github.com/deploypop/cli/blob/main/docs/README.zh-CN.md)　 [Issues](https://github.com/deploypop/cli/issues) · [What’s new](#whats-new)

**DeployPop** publishes a page from your computer so anyone can open it in a browser. You don’t need to set up a server or a domain.

## Publish with Codex or Claude Code

Install the [DeployPop skill](https://github.com/deploypop/skills) with Node.js 20+ and npm.

```sh
npx -y skills add deploypop/skills -g -a codex claude-code -y
```

Open your page in a new session and ask “Use DeployPop to check my files, then let me approve public access in my browser.” The first run downloads the matching CLI from npm. No sign-in is needed to check files. Publishing requires an email address, a desktop browser and the system credential store. Only enter your email code in the local approval page.

## Quickstart

Open a terminal in the folder containing your page. You’ll need Node.js 20 or later and npm.

<details>
<summary>Built your page with AI? New to the terminal?</summary>

Ask the tool you used to build the page.

```text
Help me find the folder for this page
or show me how to export it.
Help me open a terminal there and
check for Node.js 20 or later and npm.
Walk me through npx deploypop preview.
Which files would be public?
Don’t upload or publish anything yet.
```

</details>

### 1. Check your files

```sh
npx deploypop preview
```

This lists files locally. Nothing is uploaded, and you don’t need to sign in. Check the files for passwords, private photos and anything else you don’t want to share.

### 2. Publish your page

> Verify your email to create a **free account**. Each account includes 10 static sites (including static Vite builds) and one backend app (Node.js or Go). Only Node.js supports managed SQLite, MySQL or PostgreSQL. Published pages are **public**. Visitors don’t need to sign in.

```sh
npx deploypop deploy
```

On your first run, enter your email and the code from your inbox in the terminal. Check the destination and files before confirming the upload.

When you see **可分享** (ready to share), copy the link next to it and open it on your phone to check the page.

## What's new

### Keep sign-in and API access · [v0.6.0](https://github.com/deploypop/cli/releases/tag/v0.6.0)

Run `npx deploypop@0.6.0 preview` to check which settings your Node.js or Go server uses. When you publish, select the values to import. The environment file stays on your computer. Compatible HTTP clients can reach public HTTPS services on port 443. Your app must enforce sign-in on protected routes. After publishing, test both sign-in and a live data request.

### Diagnose Go build failures · [v0.5.1](https://github.com/deploypop/cli/releases/tag/v0.5.1)

Run `npx deploypop@0.5.1 status` in the original folder. For a failed Go build, check the compiler and entry point. If downloads and cache hits are both zero and the project imports external modules, check the module source too. A failed update can leave the previous version online.

### Check a Go project locally · [v0.5.0](https://github.com/deploypop/cli/releases/tag/v0.5.0)

Run `npx deploypop@0.5.1 preview ./service --runtime go` to check a single Go module without uploading. Go apps must listen on the assigned `PORT`. For Gin and other public dependencies, include `go.mod` and `go.sum` and confirm the builder has a [module proxy or preloaded modules](https://github.com/deploypop/server/blob/main/docs/build.md#go-modules). A successful standard library build does not verify downloads. The hosted build profile uses the public Go module proxy for application builds. Self-hosted installations default to preloaded dependencies. Module names and versions are visible to the proxy.

To update in place, run `npx deploypop deploy --runtime go` in the original module folder. Confirm the existing app. Use `npx deploypop status` and `npx deploypop history` to distinguish a failed attempt from the live version.

Operators can use [signed platform releases](https://github.com/deploypop/server/blob/main/deploy/platform/managed.md) with separate administrator access. Regular app permissions stay the same.

### Check your page before sharing · [v0.4.0](https://github.com/deploypop/cli/releases/tag/v0.4.0)

Preview flags missing assets, capitalization mismatches and local addresses. After a hosted deployment, the CLI opens the public homepage in a fresh local Chrome session at desktop and mobile widths. It checks the release, rendering, loading errors and overflow. Install Google Chrome separately for these checks.

Run `npx deploypop status` in the same directory to check again without uploading. If a check is incomplete, review the page before sharing. Check external integrations and interactive tasks yourself.

### Browser approval for AI publishing · [v0.2.0](https://github.com/deploypop/cli/releases/tag/v0.2.0)

Review the files and target before uploading. The assistant gets the share link after the CLI verifies the public release. The terminal workflow remains available.

### Check how many more sites you can publish · [v0.1.1](https://github.com/deploypop/cli/releases/tag/v0.1.1)

- **How many sites can I add?** If you’ve used 3 of 10 slots, you can publish 7 more sites of that kind. Editing text or replacing a photo on an existing site doesn’t use another slot.
- **Should I try again?** If too many people are publishing at once, try again later. If you’re out of slots, the message tells you which type of site has reached its limit.

### Publish a page from your computer · v0.1.0

- **Check files before uploading.** Review the list and move any private photos out of the folder. No sign-in is needed to check.
- **Check the result after closing the window.** Once the upload finishes, you can return to the original folder later to see whether your page went live.

## Common tasks

| Task | Run in the original folder |
| --- | --- |
| Check the result or find the link | `npx deploypop status` |
| Publish your changes | `npx deploypop deploy` |
| List your apps | `npx deploypop list` |

Supports static sites, Vite, Node.js and single-module Go apps. [CLI reference in Chinese](https://github.com/deploypop/cli/blob/main/docs/guide.zh-CN.md) · [Build log](https://github.com/deploypop/.github/tree/main/build-log)
