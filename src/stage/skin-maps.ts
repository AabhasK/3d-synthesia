import { BufferAttribute, NoColorSpace, SRGBColorSpace, TextureLoader } from 'three'
import type { BufferGeometry, Texture } from 'three'
import { applySkinMaps } from './hands'

/** The texture layout of the hand mesh: a source vertex and a uv pair per vertex, and indices. */
interface Layout {
  source: Uint16Array
  uv: Float32Array
  index: Uint16Array
}

const base = import.meta.env.BASE_URL + 'hand/'

async function bytes(url: string) {
  const res = await fetch(url)
  if (!res.ok) throw Error(`Could not load ${url}.`)
  const data = await res.arrayBuffer()
  // A server may already have removed the gzip layer for us.
  const head = new Uint8Array(data, 0, Math.min(2, data.byteLength))
  if (head[0] !== 0x1f || head[1] !== 0x8b) return data
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Response(stream).arrayBuffer()
}

function parse(data: ArrayBuffer): Layout {
  if (data.byteLength < 8) throw Error('The hand layout is empty.')
  const [count, size] = new Uint32Array(data, 0, 2)
  const uvAt = 8 + 2 * count
  const indexAt = uvAt + 8 * count
  if (data.byteLength < indexAt + 2 * size || size % 3 !== 0) {
    throw Error('The hand layout is truncated.')
  }
  const source = new Uint16Array(data, 8, count)
  // With an odd count the uv block is not 4-byte aligned, so it is copied out.
  const uv = new Float32Array(data.slice(uvAt, indexAt))
  const index = new Uint16Array(data, indexAt, size)
  for (let i = 0; i < size; i++) if (index[i] >= count) throw Error('Bad hand layout index.')
  return { source, uv, index }
}

/** Rebuild a hand mesh from `stage/hand.dat` with the vertices and indices of the layout. */
function unwrapper(layout: Layout) {
  return (geometry: BufferGeometry) => {
    if (geometry.userData.skinLayout === false) return false
    const position = geometry.getAttribute('position')
    const { source, uv, index } = layout
    for (let i = 0; i < source.length; i++) {
      if (source[i] >= position.count) {
        geometry.userData.skinLayout = false
        return false
      }
    }
    const rebuilt: [string, BufferAttribute][] = []
    for (const [name, attribute] of Object.entries(geometry.attributes)) {
      if (!(attribute instanceof BufferAttribute)) {
        geometry.userData.skinLayout = false
        return false
      }
      const size = attribute.itemSize
      const from = attribute.array
      const Kind = from.constructor as new (length: number) => typeof from
      const to = new Kind(source.length * size)
      for (let v = 0; v < source.length; v++) {
        const s = source[v] * size
        for (let k = 0; k < size; k++) to[v * size + k] = from[s + k]
      }
      rebuilt.push([name, new BufferAttribute(to, size, attribute.normalized)])
    }
    // Free the old buffers. The renderer uploads the new ones on the next draw.
    geometry.dispose()
    for (const [name, attribute] of rebuilt) geometry.setAttribute(name, attribute)
    geometry.setAttribute('uv', new BufferAttribute(uv, 2))
    geometry.setIndex(new BufferAttribute(index, 1))
    geometry.userData.skinLayout = true
    return true
  }
}

async function texture(loader: TextureLoader, name: string, colour: boolean, anisotropy: number) {
  const map: Texture = await loader.loadAsync(base + name)
  map.colorSpace = colour ? SRGBColorSpace : NoColorSpace
  map.anisotropy = anisotropy
  return map
}

/**
 * Load the baked skin of the hand and give it to the hands, made now or later. On any failure the
 * hands keep their procedural skin. `anisotropy` is usually the renderer's maximum, capped.
 */
export async function loadSkinMaps(anisotropy = 4): Promise<boolean> {
  const loader = new TextureLoader()
  const loaded: Texture[] = []
  const load = async (name: string, colour: boolean) => {
    const map = await texture(loader, name, colour, anisotropy)
    loaded.push(map)
    return map
  }
  try {
    const [layout, map, normalMap, roughnessMap] = await Promise.all([
      bytes(base + 'hand-uv.bin').then(parse),
      load('skin-color.webp', true),
      load('skin-normal.webp', false),
      load('skin-roughness.webp', false),
    ])
    applySkinMaps({ unwrap: unwrapper(layout), map, normalMap, roughnessMap })
    return true
  } catch (error) {
    // Textures that did load before the failure are never used.
    for (const map of loaded) map.dispose()
    console.warn('Skin maps not loaded, keeping the procedural skin.', error)
    return false
  }
}
