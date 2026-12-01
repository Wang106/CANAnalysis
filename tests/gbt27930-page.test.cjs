const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

(async () => {
  const {startPreview} = await import('../scripts/preview-static.mjs');
  const preview = await startPreview({host: '127.0.0.1', port: 0});
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
  try {
    const page = await browser.newPage({viewport: {width: 1280, height: 900}});
    const response = await page.goto(preview.url + '/gbt27930');
    assert.equal(response.status(), 200);
    assert.match(await page.locator('#coverage').innerText(), /GB\/T 27930—2015/);
    assert.match(await page.locator('#coverage').innerText(), /不是协议一致性认证/);
    assert.doesNotMatch(await page.locator('#coverage').innerText(), /ZLG|CANTest/);
    assert.match(await page.locator('#coverage').innerText(), /ASC/);
    assert.match(await page.locator('#coverage').innerText(), /BLF/);
    assert.equal(await page.locator('#logFile').getAttribute('accept'), '.asc,.blf');
    assert.match(await page.locator('#limits').innerText(), /RTS\/CTS/);
    assert.match(await page.locator('#limits').innerText(), /未知报文不会被当成故障/);
    async function openEvents() {
      await page.waitForFunction(() => document.getElementById('replay').dataset.ready === '1');
      if (!(await page.locator('#eventDetails').evaluate((element) => element.open))) await page.locator('#eventDetails summary').click();
    }
    await page.setInputFiles('#logFile', path.resolve('tests/fixtures/gbt27930-2015/session-synthetic.asc'));
    await openEvents();
    await page.waitForSelector('#events tr[data-code="BCP"]');
    const bcp = page.locator('#events tr[data-code="BCP"]');
    assert.match(await bcp.innerText(), /200 A/);
    assert.match(await bcp.innerText(), /1CEC56F4/);
    assert.match(await bcp.innerText(), /L7/);
    const unknown = page.locator('#events tr[data-status="unknown"]');
    assert.equal(await unknown.count(), 1);
    assert.doesNotMatch(await unknown.innerText(), /故障/);
    const truncated = page.locator('#events tr[data-code="CHM"][data-status="incomplete"]');
    assert.match(await truncated.innerText(), /L18/);
    assert.doesNotMatch(await truncated.innerText(), /协议版本/);
    await page.setInputFiles('#logFile', path.resolve('tests/fixtures/gbt27930-2015/zlg-empty-synthetic.txt'));
    await page.waitForFunction(() => document.getElementById('emptyNote').textContent.includes('不读取 ZLG'));
    assert.equal(await page.locator('#replay').getAttribute('data-ready'), '0');
    assert.match(await page.locator('#emptyNote').innerText(), /只读取 ASC 和 BLF/);
    await page.setInputFiles('#logFile', path.resolve('tests/fixtures/gbt27930-2015/zlg-synthetic.txt'));
    await page.waitForFunction(() => {
      const note = document.getElementById('emptyNote');
      const file = document.getElementById('fileNote');
      return !note.hidden && note.textContent.includes('不读取 ZLG') && file.textContent.includes('zlg-synthetic.txt');
    });
    assert.equal(await page.locator('#replay').getAttribute('data-frames'), '0');
    assert.equal(await page.locator('#events tr[data-code="CHM"]').count(), 0);
    const {blfWriter} = await import('../public/converters/blf.mjs');
    const writer = blfWriter();
    writer.add({time: 0.25, channel: 1, rx: true, id: 0x181056f4, extended: true, dlc: 5, data: Uint8Array.of(0xa0, 0x0f, 0x88, 0x13, 0x01)});
    const blf = Buffer.from(await writer.finish().arrayBuffer());
    await page.locator('#logFile').setInputFiles({name: 'synthetic.blf', mimeType: 'application/octet-stream', buffer: blf});
    await page.waitForFunction(() => document.getElementById('replay').dataset.frames === '1');
    assert.match(await page.locator('#frameId').innerText(), /181056F4/);
    const home = await page.goto(preview.url + '/');
    assert.equal(home.status(), 200);
    const card = page.locator('a.page-card[href="/gbt27930"]');
    assert.equal(await card.locator('h2').innerText(), '27930解析');
    assert.match(await card.innerText(), /2015离线/);
    const j1939 = page.locator('a.page-card[href="/j1939"]');
    assert.equal(await j1939.locator('h2').innerText(), 'J1939分析');
    assert.match(await j1939.innerText(), /基础离线/);
    assert.equal(await page.locator('article.page-card h2', {hasText: '友情链接'}).count(), 1);
    await page.setViewportSize({width: 390, height: 844});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  } finally {
    await browser.close();
    await preview.close();
  }
  console.log('PASS: 2015 offline page renders synthetic coverage without treating unknown frames as faults');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
