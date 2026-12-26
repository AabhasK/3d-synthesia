import { findAbc } from '../score/abc'
import { promptFor } from './guide'
import page from './yours.html?raw'

/** Music in the answer of an assistant: ABC notation, or a whole MusicXML score. */
export function findMusic(
  answer: string,
): { title: string; composer: string; text: string } | undefined {
  const xml =
    /(?:<\?xml[^>]*>\s*)?(?:<!DOCTYPE[^>]*>\s*)?<score-(partwise|timewise)[\s\S]*<\/score-\1>/.exec(
      answer,
    )?.[0]
  const text = xml ?? findAbc(answer)
  if (text === undefined) return
  const read = (field: RegExp) => {
    // The parser of the browser turns `&amp;` into a character. Nothing here reaches the page as HTML.
    const found = field.exec(text)?.[1].trim() ?? ''
    return xml
      ? (new DOMParser().parseFromString(found, 'text/html').body.textContent ?? '')
      : found
  }
  const title = xml
    ? read(/<work-title>([^<]*)</) || read(/<movement-title>([^<]*)</)
    : read(/^\s*T:(.*)$/m)
  const composer = xml ? read(/<creator type="composer">([^<]*)</) : read(/^\s*C:(.*)$/m)
  return { title: title.slice(0, 120) || 'Untitled', composer: composer.slice(0, 60), text }
}

/** The window where a visitor's own assistant composes. */
export function composeWindow(play: (music: NonNullable<ReturnType<typeof findMusic>>) => void) {
  const box = document.createElement('div')
  box.className = 'yours'
  box.innerHTML = page
  const get = <T extends HTMLElement>(selector: string) => box.querySelector<T>(selector)!
  const wish = get<HTMLInputElement>('#wish')
  const answer = get<HTMLTextAreaElement>('#answer')
  const status = get('[role=status]')
  const alert = get('[role=alert]')
  const address = location.origin + '/mcp'

  const copy = async (text: string, done: string) => {
    try {
      await navigator.clipboard.writeText(text)
      status.textContent = done
      return true
    } catch {
      status.textContent = 'This browser blocks copying. Allow the clipboard for this page.'
      return false
    }
  }
  const copies = (button: HTMLElement, text: () => string, done: string) => {
    const label = button.textContent
    button.onclick = async () => {
      if (!(await copy(text(), done))) return
      button.textContent = 'Copied'
      setTimeout(() => (button.textContent = label), 2000)
    }
  }
  copies(get('#copy-prompt'), () => promptFor(wish.value), 'Now give it to your assistant.')
  copies(get('#copy-address'), () => address, '')

  // The prompt goes along in the link. It is copied too, in case the chat opens empty.
  const chats = [
    [get<HTMLAnchorElement>('#ask-claude'), 'https://claude.ai/new?q='],
    [get<HTMLAnchorElement>('#ask-chatgpt'), 'https://chatgpt.com/?q='],
  ] as const
  const aim = () => {
    for (const [link, start] of chats) link.href = start + encodeURIComponent(promptFor(wish.value))
  }
  aim()
  wish.oninput = aim
  for (const [link] of chats)
    link.onclick = () =>
      void copy(
        promptFor(wish.value),
        'The prompt is copied too. Paste it if the chat opens empty.',
      )
  // The Claude directory lists the public site. A copy elsewhere is added as a custom connector.
  const connect = new URL('https://claude.ai/directory/connectors/aabhask-3d-synthesia')
  if (location.hostname !== '3d-synthesia.vercel.app') {
    connect.pathname = '/customize/connectors'
    connect.searchParams.set('modal', 'add-custom-connector')
    connect.searchParams.set('connectorName', '3d-synthesia by AabhasK')
    connect.searchParams.set('connectorUrl', address)
  }
  get<HTMLAnchorElement>('#connect').href = connect.href

  answer.oninput = () => (alert.textContent = '')
  get('#play-answer').onclick = () => {
    const music = findMusic(answer.value)
    if (music) play(music)
    else
      alert.textContent = answer.value.trim()
        ? 'I find no music in this text. Copy the whole answer, from X:1 to the last bar.'
        : 'Paste the answer of your assistant first.'
  }
  return box
}
