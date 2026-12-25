import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { preview } from 'vite'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'

const server = await preview({ preview: { host: '127.0.0.1', port: 0 } })
let browser
try {
  // Set PLAYWRIGHT_CHANNEL to chrome or msedge to use an installed browser.
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(45000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port
  await page.goto(origin)
  await page.locator('input[type=file]').setInputFiles({
    name: 'broken.mid',
    mimeType: 'audio/midi',
    buffer: Buffer.from('bad MIDI'),
  })
  await page.getByText(/Cannot read this file/).waitFor()
  await page.locator('input[type=file]').setInputFiles({
    name: 'scale.musicxml',
    mimeType: 'application/xml',
    buffer: Buffer.from(
      '<score-partwise><part id="P1"><measure number="1"><attributes><divisions>1</divisions></attributes>' +
        [...'CDEFGAB']
          .map((s) => `<note><pitch><step>${s}</step><octave>4</octave></pitch><duration>1</duration></note>`)
          .join('') +
        '</measure></part></score-partwise>',
    ),
  })
  await page.waitForFunction(() => document.querySelector('#position').valueAsNumber > 0.5)
  await page.getByRole('button', { name: 'Back to song selection' }).click()
  // The two pieces to begin with, and the window that keeps music by an AI apart from the list.
  assert.match(await page.locator('main section button').nth(0).innerText(), /Clair de lune/)
  assert.match(await page.locator('main section button').nth(1).innerText(), /III\. Presto agitato/)
  assert.equal(await page.locator('main section').getByText(/imagined/).count(), 0)
  await page.getByRole('button', { name: 'Composed by AI' }).click()
  await page.getByRole('button', { name: /imagined fourth movement/ }).click()
  await page.waitForFunction(() => document.querySelector('#position').valueAsNumber > 0.5)
  await page.getByRole('button', { name: 'Back to song selection' }).click()
  const search = page.getByRole('searchbox')
  await search.fill('debussy clair')
  const piece = page.getByRole('button', { name: /Clair de lune/ }).first()
  await piece.click()
  const position = page.getByRole('slider', { name: 'Position' })
  await position.waitFor({ state: 'visible' })
  await page.waitForFunction(() => document.querySelector('#position').valueAsNumber > 0.5)
  await page.getByRole('button', { name: 'Play or pause' }).click()
  const camera = page.getByRole('button', { name: 'Camera', exact: true })
  await camera.focus()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('End')
  assert.equal(await page.locator(':focus').textContent(), 'Slow cuts')
  await page.keyboard.press('Escape')
  assert.equal(await page.locator(':focus').getAttribute('aria-label'), 'Camera')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  for (const [width, height] of [
    [360, 740],
    [740, 360],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height })
    await camera.click()
    const small = await page
      .locator('footer button:visible,footer input:visible')
      .evaluateAll((nodes) =>
        nodes
          .filter((node) => {
            const r = node.getBoundingClientRect()
            return r.width < 40 || r.height < 40 || r.left < 0 || r.right > innerWidth
          })
          .map((node) => node.outerHTML),
      )
    assert.deepEqual(small, [])
    await page.keyboard.press('Escape')
  }
  for (const [name, choice] of [
    ['Camera', 'Close'],
    ['Clothes', 'Sweater'],
    ['Lighting', 'Morning'],
    ['Colour of the notes', 'Aurora'],
  ]) {
    await page.getByRole('button', { name, exact: true }).click()
    await page.getByRole('menuitemradio', { name: choice, exact: true }).click()
    assert.equal(
      await page
        .locator('[role=menuitemradio][aria-checked=true]')
        .filter({ hasText: choice })
        .count(),
      1,
    )
  }
  await page.getByRole('button', { name: 'Back to song selection' }).click()
  await page.setViewportSize({ width: 390, height: 844 })
  await page
    .locator('input[type=file]')
    .setInputFiles(
      fileURLToPath(new URL('../engine/public/music/classics/041.mid', import.meta.url)),
    )
  await position.waitFor({ state: 'visible' })
  await page.waitForFunction(() => document.querySelector('#position').valueAsNumber > 0.5)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  assert.deepEqual(errors, [])
  console.log('Built-in playback, appearance menus and local MIDI passed.')
} finally {
  await browser?.close()
  const stopped = once(server.httpServer, 'close')
  server.httpServer.close()
  await stopped
}
