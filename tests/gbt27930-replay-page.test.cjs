const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

function bulkAsc(count) {
  const lines = ['date synthetic', 'base hex timestamps absolute', '// synthetic bulk replay; not a recording from equipment'];
  for (let index = 0; index < count; index += 1) {
    lines.push(`${(index * 0.01).toFixed(6)} 1 181056F4x Rx d 5 A0 0F 88 13 01`);
  }
  return lines.join('\n');
}

async function scrub(page, value) {
  await page.locator('#scrub').evaluate((element, next) => {
    element.value = String(next);
    element.dispatchEvent(new Event('input', {bubbles: true}));
  }, value);
}

(async () => {
  const {startPreview} = await import('../scripts/preview-static.mjs');
  const preview = await startPreview({host: '127.0.0.1', port: 0});
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
  const errors = [];
  try {
    const page = await browser.newPage({viewport: {width: 1280, height: 900}});
    page.on('pageerror', (error) => errors.push(String(error)));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    const response = await page.goto(preview.url + '/gbt27930');
    assert.equal(response.status(), 200);
    assert.doesNotMatch(await page.locator('#timeNote').innerText(), /ZLG|CANTest/);
    assert.match(await page.locator('#timeNote').innerText(), /不用 CTS/);
    assert.equal(await page.locator('#logFile').getAttribute('accept'), '.asc,.blf');
    assert.equal(await page.locator('#stageBoxes [data-stage]').count(), 5);
    assert.equal(await page.locator('#stageBoxes span.is-current').count(), 0);
    assert.equal(await page.locator('#stageState').innerText(), '未开始');

    await page.setInputFiles('#logFile', path.resolve('tests/fixtures/gbt27930-2015/replay-synthetic.asc'));
    await page.waitForFunction(() => document.getElementById('replay').dataset.ready === '1');
    await page.locator('#eventDetails summary').click();
    assert.equal(await page.locator('#replay').getAttribute('data-frames'), '30');
    assert.equal(await page.locator('#stageStrip').getAttribute('data-residue'), '1');
    assert.equal(await page.locator('#stageStrip').getAttribute('data-stage'), '');
    assert.equal(await page.locator('#stageState').innerText(), '未开始 / 前一会话残留');
    assert.match(await page.locator('#sessionLabel').innerText(), /会话 1\/2/);
    assert.equal(await page.locator('#clock').innerText(), '00:00.000');
    assert.equal(await page.locator('#frameDirection').innerText(), 'Rx');
    assert.equal(await page.locator('#stageBoxes span.is-current').count(), 0);
    const decoded = await page.locator('#events tr.decoded').first().evaluate((element) => getComputedStyle(element).color);
    const unknown = await page.locator('#events tr.unknown').evaluate((element) => getComputedStyle(element).color);
    assert.notEqual(decoded, unknown);
    assert.match(await page.locator('#events tr[data-code="BCP"]').innerText(), /200 A/);

    await page.locator('#play').click();
    await page.waitForFunction(() => document.getElementById('clock').textContent !== '00:00.000');
    await page.locator('#pause').click();
    const paused = await page.locator('#clock').innerText();
    await page.waitForTimeout(350);
    assert.equal(await page.locator('#clock').innerText(), paused);
    assert.equal(new URL(page.url()).search, '');

    await page.locator('#reset').click();
    await page.locator('#nextFrame').click();
    assert.equal(await page.locator('#frameSa').innerText(), 'E5');
    assert.equal(await page.locator('#stageStrip').getAttribute('data-residue'), '1');
    assert.equal(await page.locator('#stageBoxes [data-stage="辨识"].is-current').count(), 0);
    assert.equal(await page.locator('#stageBoxes [data-stage="结束"].is-current').count(), 0);

    await scrub(page, 8);
    assert.match(await page.locator('#frameTransport').innerText(), /多包传输中（已收 1\/2 包）/);
    assert.equal(await page.locator('#frameFields').innerText(), '—');
    await scrub(page, 9);
    assert.match(await page.locator('#frameFields').innerText(), /200 A/);
    assert.match(await page.locator('#frameTransport').innerText(), /多包已收齐（2\/2 包）/);

    await page.locator('#reset').click();
    await scrub(page, 14);
    assert.equal(await page.locator('#stageStrip').getAttribute('data-stage'), '充电');
    assert.equal(await page.locator('[data-metric="demandVoltage"]').innerText(), '400 V');
    assert.equal(await page.locator('[data-metric="demandVoltage"].flash').count(), 1);
    assert.equal(await page.locator('#stageBoxes [data-stage="充电"].is-current').count(), 1);
    await scrub(page, 15);
    assert.equal(await page.locator('#frameSa').innerText(), 'E5');
    assert.equal(await page.locator('#stageStrip').getAttribute('data-stage'), '充电');
    assert.equal(await page.locator('#stageBoxes [data-stage="辨识"].is-current').count(), 0);

    await page.locator('#anomalies tr.is-seek', {hasText: '首次异常'}).click();
    assert.match(await page.locator('#frameName').innerText(), /BSM/);
    assert.match(await page.locator('[data-metric="bsmAlarms"]').innerText(), /单体电压 过高/);
    assert.equal(await page.locator('#pause').isDisabled(), true);
    await page.waitForFunction(() => document.querySelector('#frameList .frame-row.is-current'));
    assert.equal(new URL(page.url()).search, '');

    await scrub(page, 21);
    await page.locator('#skipGaps').check();
    await page.locator('#play').click();
    await page.waitForFunction(() => !document.getElementById('gapHint').hidden);
    assert.match(await page.locator('#gapHint').innerText(), /已跳过/);
    await page.locator('#pause').click();

    await page.locator('#reset').click();
    await page.locator('#skipGaps').uncheck();
    await page.locator('#rates [data-rate="10"]').click();
    assert.equal(await page.locator('#replay').getAttribute('data-rate'), '10');
    const started = Date.now();
    await page.locator('#play').click();
    await page.waitForFunction(() => document.getElementById('stageStrip').dataset.stage === '结束', null, {timeout: 5000});
    const elapsed = Date.now() - started;
    await page.locator('#pause').click();
    assert.ok(elapsed < 2200, `10× reached 结束 in ${elapsed}ms`);

    await page.locator('#customRate').evaluate((element) => {
      element.value = '4';
      element.dispatchEvent(new Event('change', {bubbles: true}));
    });
    assert.equal(await page.locator('#replay').getAttribute('data-rate'), '4');
    await scrub(page, 5);
    assert.match(await page.locator('#frameFields').innerText(), /2026/);
    assert.doesNotMatch(await page.locator('#clock').innerText(), /2026/);
    await page.locator('#timeMode').click();
    assert.equal(await page.locator('#clock').getAttribute('data-mode'), 'log');
    assert.match(await page.locator('#clock').innerText(), /0\.450000 s/);
    assert.doesNotMatch(await page.locator('#clock').innerText(), /2026/);
    await page.locator('#timeMode').click();

    await page.locator('#sessionLock').selectOption('2');
    assert.equal(await page.locator('#stageStrip').getAttribute('data-stage'), '握手');
    assert.match(await page.locator('#sessionLabel').innerText(), /会话 2\/2/);
    assert.equal(await page.locator('#stageBoxes [data-stage="充电"].is-current').count(), 0);
    assert.equal(await page.locator('[data-metric="demandVoltage"]').innerText(), '—');
    await page.locator('#nextFrame').click();
    assert.match(await page.locator('#stopLamp').innerText(), /停止，未给原因/);
    await page.locator('#nextFrame').click();
    assert.match(await page.locator('#stopLamp').innerText(), /错误/);
    assert.match(await page.locator('#stopLamp').innerText(), /接收BRM超时/);
    assert.equal(await page.locator('#stageBoxes [data-stage]').count(), 5);

    await page.locator('#filters [data-filter="key"]').click();
    const keyCount = Number(await page.locator('#frameList').getAttribute('data-count'));
    await page.locator('#filters [data-filter="all"]').click();
    const allCount = Number(await page.locator('#frameList').getAttribute('data-count'));
    assert.ok(keyCount > 0 && keyCount < allCount, `${keyCount} < ${allCount}`);

    await page.locator('#logFile').setInputFiles({
      name: 'bulk-synthetic.asc',
      mimeType: 'text/plain',
      buffer: Buffer.from(bulkAsc(2500)),
    });
    await page.waitForFunction(() => document.getElementById('replay').dataset.frames === '2500', null, {timeout: 20000});
    const domRows = await page.locator('#frameList .frame-row').count();
    const eventRows = await page.locator('#events tbody tr').count();
    assert.ok(domRows > 5 && domRows < 80, `frame rows ${domRows}`);
    assert.ok(eventRows < 80, `event rows ${eventRows}`);
    assert.equal(await page.locator('#frameList').getAttribute('data-count'), '2500');
    await page.locator('#frameStep').check();
    await page.locator('#play').click();
    await page.waitForFunction(() => Number(document.getElementById('progressText').textContent.split('/')[0]) > 5);
    await page.locator('#pause').click();

    await page.setInputFiles('#logFile', path.resolve('tests/fixtures/gbt27930-2015/replay-zlg-synthetic.txt'));
    await page.waitForFunction(() => document.getElementById('emptyNote').textContent.includes('不读取 ZLG'));
    assert.equal(await page.locator('#replay').getAttribute('data-ready'), '0');
    assert.equal(await page.locator('#replay').getAttribute('data-frames'), '0');
    assert.equal(await page.locator('#frameDirection').innerText(), '—');
    assert.doesNotMatch(await page.locator('#timeNote').innerText(), /ZLG|CANTest/);

    await page.setViewportSize({width: 390, height: 844});
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await preview.close();
  }
  console.log('PASS: 27930 replay drives the stage strip, transport gate, snapshot and virtual list from synthetic logs');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
