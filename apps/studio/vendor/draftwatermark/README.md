# draftwatermark 3.3

Sergio Callegari holds copyright for 2006, 2012 and 2020. The [upstream project](https://github.com/callegar/LaTeX-draftwatermark) distributes the package under the [LaTeX Project Public License 1.3](https://www.latex-project.org/lppl/lppl-1-3c/). [CTAN](https://ctan.org/pkg/draftwatermark) identifies the license as LPPL 1.3c. The original notices are in the package files. TinyTeX includes the license at `texmf-dist/tex/latex/base/lppl.tex`.

The [package](https://mirrors.mit.edu/CTAN/systems/texlive/tlnet/archive/draftwatermark.tar.xz), [source](https://mirrors.mit.edu/CTAN/systems/texlive/tlnet/archive/draftwatermark.source.tar.xz) and [documentation](https://mirrors.mit.edu/CTAN/systems/texlive/tlnet/archive/draftwatermark.doc.tar.xz) archives are unmodified TeX Live revision 77682. SHA-512 digests in [the offline installer](../../scripts/install-watermark.mjs) match the runtime, source and documentation checksums from the [TeX Live catalogue](https://ctan.math.illinois.edu/systems/texlive/tlnet/tlpkg/texlive.tlpdb.xz) on a second CTAN mirror.

The installer puts the original styles, source, upstream README, manual and examples in the packaged `texmf-local` tree and refreshes that tree's file index. The bundled TeX Live 2026 provides the required LaTeX hooks and the `kvoptions`, `graphicx` and `xcolor` packages. The older `draftwatermark-2x` fallback is included for completeness. Its legacy `everypage` dependency is unnecessary on this LaTeX version.

Run these commands from `apps/studio` in PowerShell with `STUDIO_TEST_EXE` set to the packaged executable.

```powershell
$base = Split-Path -Parent $env:STUDIO_TEST_EXE
node scripts/install-watermark.mjs --tex-root (Join-Path $base 'resources/tools/TinyTeX')
node --experimental-transform-types --test tests/watermark.test.mjs
```

