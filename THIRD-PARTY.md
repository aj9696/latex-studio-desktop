# Third-party notices

## Upstream source

LaTeX Studio is an independent, unofficial project derived from [T3 Code v0.1.17](https://github.com/pingdotgg/t3code/tree/7d83e0cad934e53da313b1e4e410695d9706669d). Copyright (c) 2026 T3 Tools Inc. The [original MIT license](licenses/T3-Code-LICENSE.txt) and [trademark policy](TRADEMARK.md) are preserved. Brand assets remain subject to that policy.

## Bundled TeX archives

These upstream archives are distributed under their own licenses. The desktop installers verify the original package and source digests before extracting them.

| Package | Copyright and license | Included files |
| --- | --- | --- |
| [draftwatermark 3.3](apps/studio/vendor/draftwatermark/README.md) | Sergio Callegari, 2006, 2012, 2020 · [LPPL 1.3c](https://www.latex-project.org/lppl/lppl-1-3c/) | [Runtime, source and documentation](apps/studio/vendor/draftwatermark/) |
| [fancyhdr 5.2](apps/studio/vendor/fancyhdr/README.md) | Pieter van Oostrum, 1994–2025 · [LPPL 1.3 or later](https://www.latex-project.org/lppl/) | [Runtime and source](apps/studio/vendor/fancyhdr/) |

## Build dependencies

The source release omits installed dependencies, native runtimes and compiled executables. Electron, Node.js, PDF.js, CodeMirror, React, TinyTeX and other dependencies retain their respective licenses. Check all notices and redistribution requirements for the precise packages in any binary distribution.

## Windows installation

Open the installation folder to read the following notices.

- `LICENSE` and `LICENSES.chromium.html` cover Electron and Chromium components.
- `resources/app/licenses` contains the desktop dependencies' license texts, including indirect dependencies. [Packaging](apps/studio/scripts/runtime-licenses.mjs) checks the versions against the [lockfile](apps/studio/package-lock.json).
- `resources/tools/t3-server` includes the Node.js and T3 Code license texts.
- `resources/tools/TinyTeX` includes `LICENSE.TL`, `LICENSE.CTAN` and the installed TeX Live package records in `tlpkg/texlive.tlpdb`. See [TeX Live sources](https://tug.org/texlive/svn/) and [CTAN](https://ctan.org/) for upstream materials.
