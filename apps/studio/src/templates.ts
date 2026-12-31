import type { Files } from './bridge'

export type Starter = 'blank' | 'report'
export const starterText = 'Write your first paragraph here.'
// A Windows folder can contain characters outside pdfLaTeX's default fonts.
export const reportTitle = (name: string) => (/^[ -~]+$/.test(name) ? name : 'Sample report')

// Project names are plain text. Never splice them into paths or interpret TeX.
function title(name: string) {
  return name
    .replace(/[#$%&_{}]/g, '\\$&')
    .replaceAll('~', '\\textasciitilde{}')
    .replaceAll('^', '\\textasciicircum{}')
}

// Shared by the picker and the creator. Only the built-in recipes can supply paths.
export function starterFiles(starter: Starter, name: string) {
  if (starter !== 'blank' && starter !== 'report') throw Error('Unknown starter.')
  const report = starter === 'report'
  const opening = report ? 'sections/introduction.tex' : 'main.tex'
  const intro = '\\section{Introduction}\n' + starterText
  const files: Files = {
    'main.tex': [
      '\\documentclass[11pt]{article}',
      '\\usepackage{amsmath}',
      ...(report ? ['\\usepackage{graphicx}'] : []),
      '\\title{' + (report ? title(reportTitle(name)) : 'Untitled paper') + '}',
      '\\author{}',
      '\\date{}',
      '',
      '\\begin{document}',
      '\\maketitle',
      '',
      ...(report
        ? [
            '\\input{sections/introduction}',
            '\\input{sections/results}',
            '',
            '\\bibliographystyle{plain}',
            '\\bibliography{references}',
          ]
        : [intro]),
      '',
      '\\end{document}',
      '',
    ].join('\n'),
  }
  if (report) {
    files[opening] = intro + '\nThese data are illustrative~\\cite{flow-demo}.\n'
    files['sections/results.tex'] = [
      '\\section{Results}',
      'Streamflow peaks in April and reaches its lowest level in August (Figure~\\ref{fig:flow}).',
      '',
      '\\begin{figure}[ht]',
      '  \\centering',
      '  \\includegraphics[width=0.9\\linewidth]{figures/flow.png}',
      '  \\caption{Monthly streamflow at the sample site.}',
      '  \\label{fig:flow}',
      '\\end{figure}',
      '',
    ].join('\n')
    files['references.bib'] = [
      '@misc{flow-demo,',
      '  author = {{Example Research Group}},',
      '  title = {Monthly streamflow readings},',
      '  year = {2025},',
      '  note = {Sample reference for illustrative data}',
      '}',
      '',
    ].join('\n')
  }
  return {
    files,
    folders: report ? ['sections', 'figures', 'tables'] : [],
    assets: report ? ['figures/flow.png'] : [],
    opening,
    start: files[opening].indexOf(starterText),
  }
}
