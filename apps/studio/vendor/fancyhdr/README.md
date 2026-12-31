# fancyhdr 5.2

Copyright © 1994–2025 Pieter van Oostrum. Distributed under the [LaTeX Project Public License](https://www.latex-project.org/lppl/), version 1.3 or later. The original notices are in the source and generated files. TinyTeX includes the license at `texmf-dist/tex/latex/base/lppl.tex`.

The two unmodified TeX Live archives match revision 78348 in the portable runtime’s package catalogue. The [runtime](https://tlnet.yihui.org/archive/fancyhdr.tar.xz) and [corresponding source](https://ctan.math.illinois.edu/systems/texlive/tlnet/archive/fancyhdr.source.tar.xz) are kept together for offline installation. [Upstream project](https://github.com/pietvo/fancyhdr)

[`scripts/install-tex.ps1`](../../scripts/install-tex.ps1) verifies both SHA-512 checksums, extracts the package into the portable `texmf-local` tree and indexes that tree. The app needs no separate package download. To refresh an existing package directory use `node scripts/package.mjs --tools`.

Run `node --experimental-strip-types --test tests/footer.test.mjs` to check the sample PDF. Set `LATEX_STUDIO_TOOLS` to the packaged `resources/tools` folder to test a release copy.
