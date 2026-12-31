<p align="center"><img src="apps/studio/src/studio-book.svg" width="64" alt=""></p>

# LaTeX Studio

**Write LaTeX and see your paper update as you type.** A Windows desktop editor with a live PDF, local Git history and optional AI assistance. Free forever. Third-party providers may charge for their services.

This is an independent, unofficial project based on [T3 Code](https://github.com/pingdotgg/t3code) source. It is unaffiliated with T3 Tools, Inc. T3 Tools, Inc. does not endorse or maintain LaTeX Studio.

## Download the Windows beta

[Get LaTeX Studio 0.6.0 for Windows x64](https://github.com/aj9696/latex-studio-desktop/releases/tag/v0.6.0). Download **LaTeX-Studio-Setup.exe** from the release assets. This beta is **unsigned**. Windows may show an unknown publisher warning and managed devices may block installation. Check the SHA-256 on the release page before running the installer.

## What you can do

- Edit the [sample article](apps/studio/sample/main.tex) or open a folder. Watch the PDF update from unsaved source. A failed build leaves the last good page visible.
- Click a passage in the PDF to find its source. Check the final page numbers once Studio shows **Live**.
- Review local changes with **Ctrl+Shift+G**. Select files to commit with Git for Windows. Ask a connected agent which edits are unsaved.
- Use a supported agent to work on your draft. Review the result on the page and undo a change before saving.

The packaged app includes TeX. [Supported missing packages](apps/studio/docs/PACKAGES-0514.md) can download automatically. Agent requests can share paper context with your chosen provider. [Diagnostics](apps/studio/docs/DIAGNOSTICS-060.md) are local by default.

## Build from source

This repository contains the Studio application and complete replacement files for its changes to the upstream server, web client and provider contracts. The [manifest](source-manifest.json) pins the original [upstream commit](https://github.com/pingdotgg/t3code/tree/7d83e0cad934e53da313b1e4e410695d9706669d) and the SHA-256 of each replacement.

From a fresh checkout on Windows x64 with Git, Node.js 22.13 or later and npm, run in PowerShell.

```powershell
node scripts/prepare-workspace.mjs --verify-only
node scripts/prepare-workspace.mjs ../studio-build
Set-Location ../studio-build
```

The second command downloads public upstream sources, verifies the pinned revision and creates a **new sibling folder**. It requires no GitHub sign-in. To use an existing local upstream Git repository containing the pinned commit, replace that second command with `node scripts/prepare-workspace.mjs ../studio-build --upstream ../t3code`. Local mode reads committed objects and ignores worktree changes.

Continue from the new folder with the [Windows build and test instructions](apps/studio/docs/BUILD-PUBLIC.md). The workspace preparation step runs no package installers. Subsequent builds download dependencies. Make experiments in the prepared folder. The manifest represents the pristine release, so prepare a fresh workspace before editing.

## Source and license

- [Desktop shell and editor](apps/studio/src) · [Compiler](apps/studio/src/compiler.ts) · [Paper context and tools](apps/studio/paper)
- [Agent service changes](apps/server/src) · [Chat client changes](apps/web/src) · [Provider adapter](packages/provider-core/src/server/ProviderAdapter.ts)
- [MIT license](LICENSE) · [Third-party notices](THIRD-PARTY.md) · [Upstream trademark policy](TRADEMARK.md)
