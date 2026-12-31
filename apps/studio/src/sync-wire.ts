import type { SyncPoint } from './compiler'
export type Packed = { names: string[]; coords: Float64Array }
export function pack(points: SyncPoint[], normalize = (file: string) => file): Packed {
  const ids = new Map<string, number>()
  const names: string[] = [],
    coords = new Float64Array(points.length * 5)
  let i = 0
  for (const p of points) {
    let id = ids.get(p.file)
    if (id === undefined) {
      id = names.length
      names.push(normalize(p.file))
      ids.set(p.file, id)
    }
    coords[i++] = id
    coords[i++] = p.page
    coords[i++] = p.line
    coords[i++] = p.x
    coords[i++] = p.y
  }
  return { names, coords }
}
export function unpack({ names, coords }: Packed): SyncPoint[] {
  const result: SyncPoint[] = []
  for (let i = 0; i < coords.length; i += 5)
    result.push({
      file: names[coords[i]],
      page: coords[i + 1],
      line: coords[i + 2],
      x: coords[i + 3],
      y: coords[i + 4],
    })
  return result
}
