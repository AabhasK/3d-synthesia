import createVerovioModule from 'verovio/wasm'
import { VerovioToolkit } from 'verovio/esm'
import { readXml, type Element } from '../score/xml'
import type { Span } from './layout'

export interface Row {
  image: Blob
  ratio: number
  bars: Span[]
}

function groups(root: Element, name: string): Element[] {
  const found: Element[] = []
  function visit(node: Element) {
    if (node.attributes.class?.split(/\s+/).includes(name)) found.push(node)
    else for (const child of node.children) visit(child)
  }
  visit(root)
  return found
}

// Verovio's staff lines are in the nested definition-scale SVG's coordinates.
// Read the ink in the worker. Never inject a file's markup into the document.
function system(svg: string): Row {
  const root = readXml(svg)
  const scale = groups(root, 'definition-scale')[0] ?? root
  const [, , width, height] = scale.attributes.viewBox.split(/[ ,]+/).map(Number)
  const margin = groups(scale, 'page-margin')[0]?.attributes.transform ?? ''
  const dx = Number(/translate\(\s*([-\.\d]+)/.exec(margin)?.[1] ?? 0)
  const measures = groups(scale, 'measure')
  if (!measures.length || !(width > 0 && height > 0)) throw Error('Empty system')
  const bars = measures.map((measure, i) => {
    const staff = groups(measure, 'staff')[0]
    const path = staff?.children.find(c => c.name === 'path')?.attributes.d ?? ''
    const coords = path.match(/-?\d+(?:\.\d+)?/g)?.map(Number)
    if (!coords || coords.length < 4)
      return { left: i / measures.length, right: (i + 1) / measures.length }
    const [start, , end] = coords
    // In particular, a new system starts with clefs and a key signature.
    let first = end
    for (const head of groups(measure, 'notehead')) {
      const transform = head.children.find(c => c.name === 'use')?.attributes.transform ?? ''
      const x = Number(/translate\(\s*([-\.\d]+)/.exec(transform)?.[1])
      if (x >= start && x < first) first = x
    }
    return { left: (dx + (first < end ? first : start)) / width, right: (dx + end) / width }
  })
  return { image: new Blob([svg], { type: 'image/svg+xml' }), ratio: width / height, bars }
}

self.onmessage = async ({ data }: MessageEvent<{ xml: string; narrow: boolean }>) => {
  try {
    const toolkit = new VerovioToolkit(await createVerovioModule())
    try {
      toolkit.setOptions({
        inputFrom: 'xml', breaks: 'auto', header: 'none', footer: 'none',
        pageWidth: data.narrow ? 1250 : 3200, pageHeight: 3200,
        pageMarginLeft: 28, pageMarginRight: 28, pageMarginTop: 25, pageMarginBottom: 25,
        systemMaxPerPage: 1, adjustPageHeight: true, svgViewBox: true,
      })
      if (!toolkit.loadData(data.xml)) throw Error('Invalid MusicXML')
      const count = toolkit.getPageCount()
      if (!count) throw Error('No pages')
      for (let page = 1; page <= count; page++)
        self.postMessage({ row: system(toolkit.renderToSVG(page)) })
    } finally {
      toolkit.destroy()
    }
    self.postMessage({ done: true })
  } catch {
    self.postMessage({ error: true })
  }
}
