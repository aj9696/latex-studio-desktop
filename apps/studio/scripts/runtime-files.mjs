import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { gunzipSync } from 'node:zlib'

export const slash = value => value.replaceAll('\\', '/')

// Use only the verified Windows native packages needed by the embedded server.
// Studio explicitly disables local microphone capture in both UI and server.
export function nativeFile(relative) {
  return !/^node_modules\/(?:@transcribe-cpp|transcribe-cpp|onnxruntime-common|onnxruntime-node)(?:\/|$)|\.(?:pdb|map)$/i.test(slash(relative))
}

export function texFile(relative) {
  const name = slash(relative)
  if (/^(?:temp|tl-tray-menu\.exe)(?:\/|$)|\.(?:log|bak|tmp)$/i.test(name)) return false
  if (/^tlpkg\/(?:backups|tlgs|tlpostcode|gpg|tlperl\/lib\/CORE)(?:\/|$)/i.test(name)) return false
  if (/^tlpkg\/installer\/(?!xz(?:\/|$))/.test(name)) return false
  if (/^tlpkg\/texlive-catalogue-only\.tlpdb$|^texmf-var\/fonts\/(?:cache|conf)(?:\/|$)/.test(name)) return false
  if (/^texmf-var\/web2c\/(?:luahbtex|luatex|xetex)(?:\/|$)/.test(name)) return false
  if (/^bin\/windows\/(?:xe(?:la)?tex(?:-unsafe)?|icudt\d+|fc-[a-z]+|teckit_compile|luahbtex|dvilua(?:la)?tex|lualatex|tlmgr|rungs|pdf2(?:dsc|ps)|pdfopt|ps2(?:ascii|pdf\d*|ps)|epstopdf|repstopdf|eps2eps|e2pall)\.(exe|dll|bat)$/i.test(name)) return false
  return true
}

// Some generated font and language maps contain comments naming the build
// user's home. Keep directives byte-for-byte and omit only those comment lines.
export function copyTex(source, target) {
  fs.cpSync(source, target, { recursive: true, filter: file => texFile(path.relative(source, file)) })
  for (const file of fs.readdirSync(target, {recursive:true, withFileTypes:true})) {
    if (!file.isFile()) continue
    const name = path.join(file.parentPath, file.name)
    const rel = slash(path.relative(target, name))
    if (!texFile(rel)) throw Error('Obsolete TeX asset in output. Choose a fresh STUDIO_OUTPUT.')
    if (!/^texmf-var\/fonts\/map\/.+\.map$|^texmf-var\/tex\/generic\/config\/language\.|^texmf-dist\/web2c\/(?:fmtutil\.cnf|updmap\.cfg)$/.test(rel)) continue
    const text = fs.readFileSync(name,'latin1')
    const clean = text.replace(/^(?:[%#]|--)[^\r\n]*[a-z]:[\\/][^\r\n]*(?:\r?\n|$)/gim, '')
    if (clean !== text) fs.writeFileSync(name,clean,'latin1')
  }
  regenerateFormats(target)
}

// Format dumps include the source paths used by initex, even when gzip hides
// them from a plain text scan. Build them in a closed tree using relative roots.
export function regenerateFormats(target) {
  const bin = path.join(target,'bin/windows')
  const env = {
    SystemRoot: process.env.SystemRoot, PATH: bin + ';' + path.join(process.env.SystemRoot,'System32'),
    TEXMFCNF:'./texmf-dist/web2c', TEXMFDIST:'./texmf-dist', TEXMFROOT:'.',
    TEXMFSYSVAR:'./texmf-var', TEXMFSYSCONFIG:'./texmf-config', TEXMFLOCAL:'./texmf-local',
    TEXMF:'{./texmf-var,./texmf-dist}', TEXMFDBS:'{./texmf-var,./texmf-dist}',
    TEXMFVAR:'./texmf-var', TEXMFCONFIG:'./texmf-config', TEXMFHOME:'./texmf-local',
    NoDefaultCurrentDirectoryInExePath:'1',
  }
  for (const name of ['pdflatex','latex','etex','pdfetex','pdftex','tex','mf']) {
    const mf = name === 'mf'
    const engine = mf ? 'mf-nowin' : name === 'tex' ? name : 'pdftex'
    const dir = 'texmf-var/web2c/' + (mf ? 'metafont' : engine)
    const base = path.join(target,dir,name)
    const dest = base + (mf ? '.base' : '.fmt')
    if (name !== 'pdflatex' && !fs.existsSync(dest)) continue
    fs.mkdirSync(path.dirname(dest),{recursive:true})
    const input = name === 'pdftex' ? 'pdfetex' : name
    const args = ['-ini','-jobname='+name,'-progname='+name,'-interaction=nonstopmode',
      '-halt-on-error','-output-directory='+dir]
    if (!mf) args.push('-no-shell-escape')
    if (name !== 'tex') args.push('-translate-file=cp227.tcx')
    args.push((engine === 'pdftex' ? '*' : '') + input + '.ini')
    try {
      execFileSync(path.join(bin,engine+'.exe'),args,{env,cwd:target,windowsHide:true,timeout:120000})
    } catch (e) {
      throw Error('Cannot build '+name+' format. '+(e.stdout?.toString().slice(-450) || e.message))
    }
    fs.rmSync(base+'.log',{force:true})
    fs.rmSync(path.join(target,dir,'texsys.aux'),{force:true})
    const bytes = fs.readFileSync(dest)
    const dump = bytes.readUInt16LE() === 0x8b1f ? gunzipSync(bytes) : bytes
    if (/[a-z]:[\\/]users[\\/]/i.test(dump.toString('latin1')))
      throw Error('User profile path in '+name+' format.')
  }
}
