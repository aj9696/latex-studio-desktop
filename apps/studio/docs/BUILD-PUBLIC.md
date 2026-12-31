# Build LaTeX Studio 0.6.1 on Windows x64

Use the whole checkout. The desktop shell lives in `apps/studio`. It builds the chat from `apps/web` and the agent service from `apps/server` in the same repository. Keep the workspace manifests, pnpm lock, patches, local dependency archives and root license together. The Studio shell has its own npm lock.

## Check a change without installing TeX

Use PowerShell on Windows x64, Git for Windows, Node.js 22.13 or later and npm. Run these commands from the repository root in a clean shell. Choose a short local checkout path to leave room for nested packages.

```powershell
Set-Location apps/studio
npm.cmd ci --workspaces=false --ignore-scripts --no-audit --no-fund
npm.cmd run check
npm.cmd run build
node --experimental-transform-types --test tests/diagnostics.test.mjs tests/git-workflow.test.mjs tests/benchmark/score.test.mjs
```

This builds the shell into `dist` and checks diagnostics, Git and benchmark scoring. The full desktop application also needs the compiler, native runtime, server and client below. No provider account is needed. Keep the [optional diagnostics destinations](DIAGNOSTICS-060.md) unset for a local build. Studio skips the first-launch sharing dialog when neither destination is configured.

## Package a desktop build

Continue in `apps/studio`. Stop on any failed command. Use a fresh checkout with the default `tools` and `release` folders, and no `STUDIO_TOOLS` or `STUDIO_OUTPUT` overrides. Windows `curl.exe` and `tar.exe` must be available under System32. The first build downloads several large archives and needs several gigabytes of working space.

```powershell
node node_modules/electron/install.js
npm.cmd install --prefix tools/t3-build --no-audit --no-fund --ignore-scripts --save-exact node-win-x64@26.14.0 pnpm@12.26.0
powershell.exe -NoProfile -File scripts/public-tex.ps1 -Install
npm.cmd run runtime
npm.cmd run package
```

- Electron downloads its Windows runtime. The separate Node and pnpm pair is pinned by the repository root. The packager installs the filtered workspace with the frozen lockfile, builds the modified server and client and verifies the Node runtime and license.
- [TeX preparation](../scripts/public-tex.ps1) restores the checksum-pinned TinyTeX-1 archive, verifies the vendored `fancyhdr` files and uses its own portable `tlmgr` to add Biber and the extended TeX Live 2026 package set. The additional packages come from the configured TeX Live mirror. Revisions may change over time. A compatible 2026 repository is required. This step uses the machine's network and mirror trust settings. The final package step installs the vendored `draftwatermark` files.
- [Runtime preparation](../scripts/prepare-runtime.mjs) downloads and verifies the pinned upstream Windows distribution. The installed application uses its native components alongside Studio's rebuilt service and chat.
- No global TeX installation, global pnpm, model subscription or signing certificate is required. Leave unrelated files out of the output tree. Before sharing an installer, check for generated paths in compiler logs, review third-party notices and test on a separate clean computer.

To check the local TeX prerequisites again without downloading anything, run `powershell.exe -NoProfile -File scripts/public-tex.ps1`. After a toolchain change, package into a fresh output directory. Existing build directories may reuse tools.

## Test and run

```powershell
$env:STUDIO_TEST_EXE = (Resolve-Path 'release/LaTeX Studio Workspace/LaTeX Studio.exe').Path
$env:STUDIO_TEST_SHOTS = Join-Path $PWD 'test-output/diagnostics'
npm.cmd test
node tests/diagnostics-ui.cjs
node tests/git-workflow.cjs
npm.cmd run tools:smoke
```

The desktop tests use disposable profiles. The diagnostics test deliberately crashes its test renderer. The document tool test uses a test peer. Some network and runtime tests are opt-in. The [package test guide](PACKAGES-0514.md) covers fixture preparation. Run `& $env:STUDIO_TEST_EXE` for a normal interactive session.

For a packaged build with both reporting destinations configured, also run `node tests/hosted-diagnostics-ui.cjs`. It checks the unchecked defaults, **Keep private**, return to the editor and Do Not Track using disposable profiles. The test never confirms sharing. The unit tests use a simulated transport to check that consent applies only to future reports.

## Optional unsigned installer

Extract the [NSIS 3.13 ZIP](https://downloads.sourceforge.net/project/nsis/NSIS%203/3.13/nsis-3.13.zip) into `apps/studio/tools`. The ZIP used here has SHA-256 `ba63dffc4410ee89193e1cb5a41989991bd77c61068da17e3156d136b7b0b3d8`. Keep `nsis-3.13/Bin/makensis.exe` and its sibling resources together. Continue in `apps/studio`.

```powershell
npm.cmd run installer
npm.cmd run installed
```

This produces `release/LaTeX Studio Workspace Setup.exe`. The installation check uses a temporary folder and compares the extracted files against the portable build. Keep that build unchanged during the check.

The installer uses solid LZMA by default. The optional `--fast` switch trades a larger download for quicker development builds. The English shell retains the chat translations. The Windows package targets pdfLaTeX, latexmk, BibTeX and Biber. It omits microphone dictation, the inline Office attachment viewer, alternate TeX engines, build-time tools, source maps and native debugging symbols.

## Signed distribution

Only on a dedicated release machine, set `STUDIO_SIGNTOOL` to the full path of the Windows SDK [SignTool](https://learn.microsoft.com/en-us/windows/win32/seccrypto/signtool) and `STUDIO_SIGN_CERT_SHA1` to the 40-character thumbprint of the trusted publisher certificate in the current user's personal certificate store. Keep private keys and account credentials out of the checkout. The thumbprint selects a certificate. Signatures and timestamps use SHA-256.

Run `npm.cmd run installer -- --sign` followed by `npm.cmd run installed -- --signed` on a fresh portable package. The first command signs the app after its resources are finalized, signs the uninstaller through [NSIS](https://nsis.sourceforge.io/Docs/Chapter5.html) and signs Setup last. The second verifies all three timestamps, trusted signatures and signer thumbprints. Do not distribute a build if either command fails. The default local build is unsigned.
