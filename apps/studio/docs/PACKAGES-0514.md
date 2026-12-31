# Automatic packages in Studio 0.5.14

## What the writer sees

Write a normal LaTeX declaration. The paper's own inputs and installed TeX files get the first chance to compile. If a missing file has a supported catalog entry, the PDF pane shows **Preparing** and the package name. Studio retries the draft, keeps your last successful PDF visible and never saves a source change to work around a missing package. If you type during a download, only the current revision can replace the preview.

Click the project name and turn **Automatic packages** off to stop new downloads across the local profile. Installed files and verified cached archives still work. **Enable downloads** or **Retry** in the error strip recompiles the same draft. A missing chapter, data file or image needs a local correction.

## What gets installed

- The [catalog](../src/tex-catalog.ts) reads the TeX Live snapshot in the bundled TinyTeX distribution. It indexes unambiguous runtime filenames, including document classes, styles, BibTeX styles and font metrics. Archive ownership can differ from the filename. For example, `nicefrac.sty` comes from `units`.
- The [compiler](../src/compiler.ts) waits for an actual missing-resource diagnostic. The [coordinator](../src/tex-packages.ts) batches up to eight direct declarations and follows further compiler errors in bounded retries. A standard paper that already compiles needs no download. Historical views can use installed packages without requesting downloads.
- The [store](../src/tex-store.ts) resolves declared dependencies. The [archive reader](../src/tex-store-archive.ts) checks package size and SHA-512 against the bundled metadata, restricts HTTPS origins, rejects links and extracts only allowed runtime members. It uses the bundled decompressor. It does not run package setup scripts. Font map additions are merged privately. An incomplete generation is never selected.
- The current user profile holds the installed tree and versioned archives under `tex-packages/<TeX Live year>`. Studio shares them across papers, without modifying the application or the machine's TeX installation. Studio retires superseded trees at startup. The cache is separate from papers and stays on disk when you turn downloads off.
- Agent package queries are read-only. The response distinguishes files already installed from files the catalog can resolve. Network availability and actual compilation still determine success. The native edit validator and preview both use the same store. A preexisting third-party shell may retain the TeX environment from when it launched.

### Boundaries

An enabled profile can download a catalog package while opening or editing a document. A mirror receives a request for the archive, including its name and potentially its revision. Studio sends no paper content to a mirror. The bundled catalog is the trust anchor. Upgrading the catalog requires a compatible app distribution. Network failure, a changed archive, an ambiguous filename or an unavailable pinned revision can prevent installation.

The runtime targets pdfLaTeX. It cannot automatically add engines, operating-system fonts, external executables or packages that require unsupported configuration hooks. The compressed archive limit is 32 MiB per package and 64 MiB per batch, with at most 32 packages including dependencies. Private packages still belong in the project. Optional `\IfFileExists` branches that fall back successfully are left alone.

## Evidence

One Codex run used the original IEEE request, GPT-6.3 Astra at Medium and a clean copy of the built-in multi-file report. The disposable fixture used its own project folder, empty package cache and agent history. The model requested its first edit at about 45.5 s. The source changed at 51.4 s and the turn finished at 60.4 s. It used one native edit, one approval and one command execution. The two-page PDF used the actual IEEEtran conference class with New TX fonts. PDF.js confirmed a resolved citation and numbered bibliography. This checks package recovery and rendering. It does not certify venue compliance. The prior 107 s turn was a different generation, so the difference cannot be attributed solely to package management.

Replaying the earlier failing edit separately reproduced the missing `rsfs10` metric. Verified offline archives repaired that exact source and the full build succeeded. Unrelated tests cover an exam, an article, a Beamer presentation, chemistry, physics, circuit diagrams and standalone graphics. An independent packaged desktop run checked seven exports, disabled downloads, restart, class changes, retry, typo handling and a local style override.

## Repeat on Windows

From `apps/studio`, set `STUDIO_TEST_EXE` to the packaged executable. To populate the isolated test archives from public mirrors and run all network and desktop probes, use the following commands. None of them sends a model request.

```powershell
node --experimental-transform-types tests/prepare-package-fixtures.mjs
$env:STUDIO_T3_TEX_PROBE = '1'
$env:STUDIO_TEX_STORE_NETWORK = '1'
npm.cmd run check
npm.cmd test
node tests/auto-packages.cjs
```

For the separate model replay, set `STUDIO_TEST_SHOTS` to an empty evidence folder and `STUDIO_LIVE_CODEX` to `check`. Run `node --experimental-transform-types tests/packages-live.cjs` to verify setup. Setting the mode to `send` permits one real request using the existing Codex sign-in and may consume account usage.
