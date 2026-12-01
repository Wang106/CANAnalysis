import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {blfWriter} from '../public/converters/blf.mjs';
import {classifyText, readAnalysisLog, readTextLog, sniffLog} from '../public/can/log-frames.mjs';
import {parseAscCanFdLine} from '../public/can/asc-text.mjs';

const asc = `date synthetic
base hex timestamps absolute
// synthetic classic ASC; not a recording from equipment
0.000000 1 100x Rx d 2 11 22
0.010000 CANFD 1 Rx 100x 0 0 8 2 33 44 0 0 0 0 0 0 0 0
`;
const zlg = `序号 传输方向 时间标识 帧ID 帧类型 帧格式 数据长度 数据
1 接收 0 0x100 数据帧 扩展帧 2 11 22
`;

assert.equal(classifyText(asc), 'asc');
assert.equal(classifyText(zlg), 'zlg');
assert.equal(parseAscCanFdLine(asc.split('\n').find(line => line.includes('CANFD'))).kind, 'fd');
assert.equal(parseAscCanFdLine('0.1 CANFD').kind, 'fd-invalid');
assert.equal(parseAscCanFdLine('0.000 1 100 Rx d 2 11 22'), null);

const ascLog = await readTextLog(asc);
assert.equal(ascLog.format, 'asc');
assert.equal(ascLog.frames.length, 1);
assert.deepEqual(ascLog.fdLines, [5]);
assert.deepEqual(ascLog.frames[0].data, [0x11, 0x22]);

await assert.rejects(() => readTextLog(zlg), (error) => {
  assert.equal(error.code, 'zlg-unsupported');
  assert.match(error.message, /不读取 ZLG/);
  return true;
});
await assert.rejects(() => readTextLog(zlg, {zlg: true}), /不读取 ZLG/);
const zlgFile = new File([zlg], 'synthetic.txt');
await assert.rejects(() => readAnalysisLog(zlgFile), /不读取 ZLG/);
await assert.rejects(() => readAnalysisLog(zlgFile, {zlg: true}), /不读取 ZLG/);
const utf16 = Buffer.from(`\uFEFF${zlg}`, 'utf16le');
await assert.rejects(() => readAnalysisLog(new File([utf16], 'synthetic-utf16.txt')), /不读取 ZLG/);
// The same synthetic header and one data row, encoded as GB18030. Not an equipment export.
const gb18030 = Buffer.from('d0f2bac520b4abcae4b7bdcff220cab1bce4b1eacab620d6a1494420d6a1c0e0d0cd20d6a1b8f1cabd20cafdbeddb3a4b6c820cafdbedd0a3120bdd3cad5203020307831303020cafdbeddd6a120c0a9d5b9d6a120322031312032320a', 'hex');
assert.match(new TextDecoder('gb18030').decode(gb18030), /序号/);
await assert.rejects(() => readAnalysisLog(new File([gb18030], 'synthetic-gb18030.txt')), /不读取 ZLG/);
const ascFile = await readAnalysisLog(new File([asc], 'synthetic.asc'));
assert.equal(ascFile.format, 'asc');
assert.equal(ascFile.frames.length, 1);

const writer = blfWriter();
writer.add({time: 0.2, channel: 1, rx: false, id: 0x181056f4, extended: true, dlc: 2, data: Uint8Array.of(0x11, 0x22)});
writer.add({time: 0.3, channel: 1, rx: true, id: 0x100, extended: true, fd: true, brs: false, esi: false, dlc: 8, data: Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8)});
const blf = new File([await writer.finish().arrayBuffer()], 'synthetic.blf');
assert.equal(await sniffLog(blf), 'blf');
assert.equal(await sniffLog(new File([asc], 'synthetic.asc')), 'text');
const blfLog = await readAnalysisLog(blf);
assert.equal(blfLog.format, 'blf');
assert.equal(blfLog.frames.length, 1);
assert.equal(blfLog.frames[0].direction, 'Tx');
assert.equal(blfLog.frames[0].id, 0x181056f4);
assert.deepEqual(blfLog.fdLines, [2]);

const page = readFileSync('public/gbt27930.js', 'utf8');
const html = readFileSync('public/gbt27930.html', 'utf8');
const worker = readFileSync('public/gbt27930-worker.mjs', 'utf8');
const reader = readFileSync('public/can/log-frames.mjs', 'utf8');
const j1939 = readFileSync('public/j1939.js', 'utf8');
assert.match(page, /gbt27930-worker\.mjs/);
assert.doesNotMatch(page, /file\.text\(/);
assert.doesNotMatch(page, /parseZlgCanTest|framesFromClassicAsc|zlg-text|ZLG|CANTest/);
assert.doesNotMatch(html, /ZLG|CANTest/);
assert.match(html, /accept="\.asc,\.blf"/);
assert.doesNotMatch(worker, /zlg:\s*true|parseZlgCanTest|zlg-text|file\.text\(/);
assert.match(worker, /readAnalysisLog/);
assert.doesNotMatch(reader, /parseZlgCanTest|zlg-text/);
assert.match(reader, /readBLF/);
assert.match(reader, /arrayBuffer/);
assert.match(j1939, /j1939-worker\.mjs/);
assert.doesNotMatch(j1939, /file\.text\(/);
assert.match(j1939, /eventScroll/);
assert.doesNotMatch(readFileSync('public/j1939.html', 'utf8'), /ZLG/);
assert.doesNotMatch(readFileSync('public/j1939-worker.mjs', 'utf8'), /zlg:\s*true|parseZlgCanTest/);
assert.match(readFileSync('public/converters/text.mjs', 'utf8'), /parseZlgCanTestRow/);

console.log('PASS: analysis logs read ASC and BLF, reject ZLG, and record CAN FD');
