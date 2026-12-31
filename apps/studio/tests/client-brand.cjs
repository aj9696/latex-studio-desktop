// The shipped renderer must identify Studio before any user opens a chat.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const folder = path.resolve(process.argv[2])
const read = name => fs.readFileSync(path.join(folder, name), 'utf8')
const title = 'LaTeX Studio'
assert(read('index.html').includes('<html data-studio'), 'Missing Studio theme scope')
assert(read('index.html').includes('<title>' + title + '</title>'))
assert(read('index.html').includes('alt="' + title + '"'))
assert.match(read('index.html'), /id="boot-shell-logo"[^>]*src="\/studio-book\.svg"/)
assert(read('index.html').includes('/studio-plex.woff2'))
assert(fs.readFileSync(path.join(folder, 'studio-plex.woff2')).equals(
  fs.readFileSync(require.resolve('@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-600-normal.woff2'))
))
assert.equal(JSON.parse(read('manifest.webmanifest')).name, title)
for (const [dest,src] of [['studio-book.svg','studio-book.svg'],['apple-touch-icon.png','studio.png'],['favicon.ico','studio.ico']]) {
  assert(fs.readFileSync(path.join(folder, dest)).equals(fs.readFileSync(path.join(__dirname, '../src', src))))
}
const locales = new Set(fs.readdirSync(path.join(__dirname,'../../web/src/i18n/translations'))
  .filter(f=>f.endsWith('.json')).map(f=>path.basename(f,'.json')))
let sidebar=false, welcome=false, writing=false, composer=false
const names = fs.readdirSync(path.join(folder, 'assets'))
assert(!names.some(name=>name.startsWith('t3-black-web-')))
for (const file of names.filter(name=>name.endsWith('.js'))) {
  const code=read('assets/'+file)
  assert(!/T3 Code|T3 Connect|T3 Tools|T3 Chat|M33\.4509 93V47|t3-black-web-|t3\.codes\/install\./.test(code),
    'Unexpected product copy or brand asset in '+file)
  const locale=/^([a-z]{2}(?:-[A-Z]{2})?)-/.exec(file)?.[1]
  if (locale && code.includes(title)) locales.delete(locale)
  if (/^main-/.test(file) && code.includes('studio-wordmark') && code.includes(title)) sidebar=true
  if (/^welcome-/.test(file) && code.includes('studio-wordmark') && code.includes(title)) welcome=true
  if (code.includes('What would you like to write?')) writing=true
  if (code.includes('Ask about your paper or describe an edit')) composer=true
}
assert.deepEqual([...locales],[])
assert(sidebar && welcome && writing && composer, 'Studio agent surfaces are missing from this build.')
console.log('PASS Studio splash, wordmark, icons, writing prompt and all embedded chat locales.')
