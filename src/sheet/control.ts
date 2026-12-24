import { createSheet } from './index'
import { locate, type Bar } from './layout'

export function sheetControl(host: HTMLElement, button: HTMLButtonElement) {
  let bars: readonly Bar[] = []
  let view: ReturnType<typeof createSheet> | undefined
  button.onclick = () => {
    if (!view) return
    const on = button.getAttribute('aria-pressed') !== 'true'
    button.setAttribute('aria-pressed', String(on))
    view.show(on)
  }
  return {
    set(data?: { xml: string; measures: readonly Bar[] }) {
      view?.dispose()
      view = undefined
      bars = data?.measures ?? []
      button.hidden = !data?.xml || !bars.length
      button.setAttribute('aria-pressed', 'false')
      if (data && !button.hidden) {
        view = createSheet(host)
        void view.load(data.xml)
      }
    },
    key(event: KeyboardEvent) {
      if (button.hidden || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return
      if (event.key.toLowerCase() === 's') button.click()
    },
    frame(time: number) {
      if (!view || host.hidden) return
      const point = locate(bars, time)
      if (point) view.at(point.measure, point.part)
    },
    size() { view?.size() },
  }
}
