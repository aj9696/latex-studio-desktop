const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')

// The desktop intentionally transmits just the tail of the compiler log.
// Check the actual result even when the BibTeX style line has scrolled out.
async function checkReferences(folder) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const main = fs.readFileSync(path.join(folder, 'main.tex'), 'utf8')
  const task = getDocument({
    data: new Uint8Array(fs.readFileSync(path.join(folder, 'paper.pdf'))),
    isEvalSupported: false,
  })
  try {
    const pdf = await task.promise
    const pages = []
    for (let i = 1; i <= pdf.numPages; i++) {
      const text = await (await pdf.getPage(i)).getTextContent()
      pages.push(text.items.map(t => t.str).join(' '))
    }
    const result = {
      pages: pdf.numPages,
      styleDeclared: /\\bibliographystyle\s*\{IEEEtran\}/.test(main),
      referenceRendered: /references\s*\[\s*1\s*\]\s*\S/i.test(pages.join(' ')),
      citationResolved: /\[1\]/.test(pages.join(' ').split(/references/i)[0]) &&
        !/\[\?+]/.test(pages.join(' ')),
    }
    assert(result.styleDeclared && result.referenceRendered && result.citationResolved,
      'Check the bibliography in the generated paper.')
    return result
  } finally {
    await task.destroy()
  }
}
module.exports = { checkReferences }
if (require.main === module) checkReferences(process.argv[2]).then(r => console.log(JSON.stringify(r)))
