import assert from 'node:assert/strict'
import { chromium, devices } from 'playwright'
import { preview } from 'vite'

/** Checks the "Play yourself" page and the scrolling of the library on a phone. */
const server = await preview({ preview: { host: '127.0.0.1', port: 0 } })
const origin = 'http://127.0.0.1:' + server.httpServer.address().port
const browser = await chromium.launch({
  channel: process.env.PLAYWRIGHT_CHANNEL,
  args: ['--mute-audio'],
})

async function open(options) {
  const context = await browser.newContext(options)
  // Measure what reaches the speakers.
  await context.addInitScript(() => {
    const connect = AudioNode.prototype.connect
    const meters = []
    window.loudness = () => Math.max(0, ...meters.map((level) => level()))
    AudioNode.prototype.connect = function (to, ...rest) {
      if (to instanceof AudioDestinationNode && this.context instanceof AudioContext) {
        const meter = this.context.createAnalyser()
        connect.call(this, meter)
        const data = new Float32Array(meter.fftSize)
        meters.push(() => {
          meter.getFloatTimeDomainData(data)
          return Math.hypot(...data) / Math.sqrt(data.length)
        })
      }
      return connect.call(this, to, ...rest)
    }
  })
  const page = await context.newPage()
  page.setDefaultTimeout(12000)
  page.errors = []
  page.on('pageerror', (error) => page.errors.push(error.message))
  page.on('console', (m) => m.type() === 'error' && page.errors.push(m.text()))
  await page.goto(origin)
  return page
}
const loud = (page, level = 0.002) => page.waitForFunction((v) => window.loudness?.() > v, level)
const quiet = (page) => page.waitForFunction(() => window.loudness() < 0.001)
const down = (page) =>
  page.locator('.pad.down').evaluateAll((pads) => pads.map((pad) => pad.dataset.pad))

async function laptop() {
  const page = await open({ viewport: { width: 1280, height: 720 } })
  await page.getByRole('button', { name: /Play yourself/ }).click()
  await page.locator('#desk').waitFor()
  await page.waitForTimeout(1500)
  await page.keyboard.down('d')
  await loud(page)
  assert.deepEqual(await down(page), ['KeyD'])
  await page.keyboard.up('d')
  assert.deepEqual(await down(page), [])
  await quiet(page)
  // A chord goes on without a key. Its button stops lighting up when the chord ends.
  await page.keyboard.press('z')
  await loud(page)
  await page.waitForTimeout(1500)
  await loud(page)
  // Record two chords, and hear the loop come back to the first one.
  await page.keyboard.press('Enter')
  await page.keyboard.press('Digit1')
  await page.keyboard.press('x')
  await page.waitForTimeout(500)
  await page.keyboard.press('v')
  await page.waitForTimeout(300)
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('.sounding')?.dataset.pad === 'KeyX')
  await page.keyboard.press('Enter')
  assert.equal(await page.locator('.sounding').count(), 0)
  await quiet(page)
  // Click the piano itself.
  await page.getByRole('button', { name: 'Like a piano' }).click()
  await page.waitForTimeout(1000)
  await page.mouse.move(700, 250)
  await page.mouse.down()
  await loud(page)
  await page.mouse.up()
  await quiet(page)
  await page.keyboard.down('Digit5')
  await loud(page)
  await page.keyboard.up('Digit5')
  const slow = await page.evaluate(async () => {
    const times = []
    let last = performance.now()
    const press = (type, code) => window.dispatchEvent(new KeyboardEvent(type, { code, key: code }))
    for (let i = 0; i < 120; i++) {
      const code = 'Key' + 'ZXCVBNM'[Math.floor(i / 8) % 7]
      if (i % 8 === 0) press('keydown', code)
      if (i % 8 === 6) press('keyup', code)
      await new Promise(requestAnimationFrame)
      times.push(performance.now() - last)
      last = performance.now()
    }
    times.sort((a, b) => a - b)
    return { median: times[60], late: times[114], worst: times[119] }
  })
  console.log('Frame times while playing, in ms:', JSON.stringify(slow))
  // The way back, and a piece still plays.
  await page.keyboard.press('Escape')
  await page.getByRole('searchbox').waitFor()
  assert.equal(await page.locator('#desk').isVisible(), false)
  await page.getByRole('button', { name: /Clair de lune/ }).first().click()
  await page.waitForFunction(() => document.querySelector('#position').valueAsNumber > 0.5)
  assert.deepEqual(page.errors, [])
}

async function phone(name) {
  const { defaultBrowserType: _, ...device } = devices[name]
  const page = await open(device)
  const touch = await page.context().newCDPSession(page)
  const send = (type, touchPoints) => touch.send('Input.dispatchTouchEvent', { type, touchPoints })
  const middle = async (selector, id) => {
    const box = await page.locator(selector).boundingBox()
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, id }
  }
  // The list moves wherever the finger starts: on the title, the search, a piece and the button.
  const height = page.viewportSize().height
  for (const selector of ['h1', 'input[type=search]', 'section button >> nth=0', '#compose']) {
    await page.evaluate(() => (document.querySelector('main').scrollTop = 0))
    let from = await middle(selector, 1)
    if (from.y > height - 20) {
      await page.locator(selector).scrollIntoViewIfNeeded()
      from = await middle(selector, 1)
    }
    const before = await page.evaluate(() => document.querySelector('main').scrollTop)
    await send('touchStart', [from])
    for (let i = 1; i <= 10; i++) {
      await send('touchMove', [{ ...from, y: from.y - i * 8 }])
      await page.waitForTimeout(16)
    }
    await send('touchEnd', [])
    await page.waitForFunction((y) => document.querySelector('main').scrollTop > y + 15, before)
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await page.evaluate(() => (document.querySelector('main').scrollTop = 0))
  await page.getByRole('button', { name: /Play yourself/ }).tap()
  await page.locator('#desk').waitFor()
  await page.waitForTimeout(1500)
  // Two fingers at once, and one of them slides to the next pad.
  const [a, b, c] = [await middle('[data-pad=KeyA]', 1), await middle('[data-pad=KeyF]', 2),
    await middle('[data-pad=KeyG]', 2)]
  await send('touchStart', [a])
  await send('touchStart', [a, b])
  await loud(page)
  assert.deepEqual(await down(page), ['KeyA', 'KeyF'])
  await send('touchMove', [a, c])
  await page.waitForFunction(() => document.querySelector('[data-pad=KeyG].down'))
  assert.deepEqual(await down(page), ['KeyA', 'KeyG'])
  await send('touchEnd', [])
  await quiet(page)
  const outside = await page.locator('#desk button, footer button').evaluateAll((nodes) =>
    nodes
      .filter((node) => !node.closest('.patterns') && node.checkVisibility())
      .filter((node) => {
        const r = node.getBoundingClientRect()
        return r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight
      })
      .map((node) => node.outerHTML),
  )
  assert.deepEqual(outside, [])
  await page.getByRole('button', { name: 'Like a piano' }).tap()
  await page.waitForTimeout(1000)
  await send('touchStart', [{ x: 200, y: height * 0.45, id: 1 }])
  await loud(page)
  await send('touchEnd', [])
  await quiet(page)
  await page.getByRole('button', { name: 'Back to song selection' }).tap()
  await page.getByRole('searchbox').waitFor()
  assert.deepEqual(page.errors, [])
}

let failed = false
const checks = { laptop, phone: () => phone('iPhone 13'), sideways: () => phone('iPhone 13 landscape') }
await Promise.all(
  Object.entries(checks).map(([name, check]) =>
    check().then(
      () => console.log(name + ' passed.'),
      (error) => {
        failed = true
        console.error(name + ' failed.', error)
      },
    ),
  ),
)
await browser.close()
server.httpServer.close()
process.exit(failed ? 1 : 0)
