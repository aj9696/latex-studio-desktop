import type { Project } from './bridge'
// Layout preferences contain only booleans and dimensions. Keep manuscript paths
// out of preference keys. The bundled example gets a stable identity across runs.
export function paneKey(p: Project, pane: string) {
  const label = p.sample ? 'demo' : p.root.toLowerCase()
  let h = 2166136261
  for (let i = 0; i < label.length; i++) h = Math.imul(h ^ label.charCodeAt(i), 16777619)
  return 'pane.' + (h >>> 0) + '.' + pane
}
