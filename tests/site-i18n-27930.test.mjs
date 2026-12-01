import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source = readFileSync('public/site-i18n.js', 'utf8');
const html = readFileSync('public/gbt27930.html', 'utf8');
assert.doesNotMatch(source, /只读取本地经典 ASC 里的扩展帧/);
assert.doesNotMatch(source, /RTS\/CTS 不作为解码成功/);
assert.doesNotMatch(source, /未纳入字段解码/);
assert.doesNotMatch(source, /PGN、SPN/);
assert.match(source, /没有 J1939DA/);

const sandbox = {
  document: {readyState: 'loading', addEventListener() {}},
  localStorage: {getItem: () => 'en', setItem() {}},
  MutationObserver: class { observe() {} disconnect() {} },
  WeakMap,
  Map,
};
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(source, sandbox);
const translate = sandbox.window.__siteI18n.t;

function chinesePieces(markup) {
  const plain = markup.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '');
  const found = new Set();
  for (const match of plain.matchAll(/>([^<]*[\u3400-\u9fff][^<]*)</g)) found.add(match[1].trim());
  for (const match of plain.matchAll(/\b(?:aria-label|title|placeholder|content)="([^"]*[\u3400-\u9fff][^"]*)"/g)) found.add(match[1].trim());
  return [...found];
}

const leftovers = [];
for (const piece of chinesePieces(html)) {
  const english = translate(piece);
  if (/[\u3400-\u9fff]/.test(english)) leftovers.push({piece, english});
}
assert.deepEqual(leftovers, [], '27930 page copy must translate without splicing leftover Chinese');

for (const piece of [
  '这一页只读取 ASC 和 BLF，不读取 ZLG 文本。',
  '未读出数据帧。这份文件不是可解析的经典 ASC 或 BLF。',
  '播放时钟用日志时间，不用 CTS 下发的日历时间。',
  '位域按 GB/T 27930—2015 报文格式解码。RTS/CTS 只重组日志中的数据帧。BMV、BMT、BSP 不作为解码成功。超出规定长度且用 FF 补齐时标明不符合长度要求。电流、超时和 BSM 异常只作提示，不是故障结论。GB/T 27930-2011 和 GB/T 27930-2023 不在本次范围。未知报文不会被当成故障。',
]) {
  const english = translate(piece);
  assert.doesNotMatch(english, /[\u3400-\u9fff]/, english);
  assert.doesNotMatch(english, /Data frame/, '数据帧 must not be spliced into a longer sentence');
}

assert.equal(translate('开始'), 'Start');
assert.equal(translate('暂停'), 'Pause');
assert.equal(translate('复位到第一帧'), 'Reset to the first frame');
assert.equal(translate('跳过长空白'), 'Skip long gaps');
assert.equal(translate('截至当前时刻'), 'Snapshot through the current time');
assert.equal(translate('仅 27930 主节点'), '27930 main nodes only');
assert.equal(translate('相对第一帧'), 'Relative to the first frame');
assert.equal(translate('原始日志时间'), 'Original log time');
assert.equal(translate('会话 2/3'), 'Session 2/3');
assert.equal(translate('已跳过 1.500 s 空白'), 'Skipped 1.500 s of idle time');
assert.match(translate('面向 SAE J1939-21 网络的 PGN 与 TP 多包观察。没有 J1939DA，未知 PGN 只保留编号。'), /no J1939DA/i);

console.log('PASS: 27930 page copy translates from the current replay UI');
