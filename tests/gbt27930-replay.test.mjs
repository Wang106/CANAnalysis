import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {framesFromClassicAsc} from '../public/can/gbt27930-2015.mjs';
import {
  GAP_THRESHOLD_SECONDS,
  SPEED_PRESETS,
  advanceCursor,
  anchorIndex,
  buildReplay,
  changedMetrics,
  clampRate,
  createSnapshotFollower,
  filterEntries,
  formatPlayhead,
  playIndexes,
  snapshotAt,
  stageView,
  stepFrame,
  stepKey,
  transportText,
} from '../public/can/gbt27930-replay.mjs';
const asc = readFileSync('tests/fixtures/gbt27930-2015/replay-synthetic.asc', 'utf8');
const pageSource = readFileSync('public/gbt27930.js', 'utf8');
const pageHtml = readFileSync('public/gbt27930.html', 'utf8');
const workerSource = readFileSync('public/gbt27930-worker.mjs', 'utf8');

function frame(time, id, data, extra = {}) {
  return {time, id, data, extended: extra.extended !== false, direction: extra.direction, sourceLine: extra.sourceLine ?? null};
}

function canId(priority, pf, ps, sa) {
  return ((priority & 7) << 26) | (pf << 16) | (ps << 8) | sa;
}

function replayFixture() {
  assert.match(asc, /synthetic/);
  assert.match(asc, /not a recording from equipment/);
  assert.doesNotMatch(asc, /L[A-HJ-NPR-Z0-9]{16}/);
  return buildReplay(framesFromClassicAsc(asc).frames);
}

test('relative and log clocks stay on the log timeline and ignore the CTS calendar', () => {
  assert.deepEqual(SPEED_PRESETS, [0.1, 0.25, 0.5, 1, 2, 5, 10]);
  assert.equal(GAP_THRESHOLD_SECONDS, 1);
  assert.equal(clampRate(0), 1);
  assert.equal(clampRate('nope'), 1);
  assert.equal(clampRate(10), 10);
  assert.equal(clampRate(5000), 1000);
  assert.equal(formatPlayhead(0, 0, 'relative'), '00:00.000');
  assert.equal(formatPlayhead(65.5, 0, 'relative'), '01:05.500');
  assert.equal(formatPlayhead(0.45, 0, 'log'), '0.450000 s');
  const {entries} = replayFixture();
  const cts = entries.find(entry => entry.code === 'CTS' && entry.status === 'decoded');
  assert.match(cts.fields[0].value, /2026/);
  assert.equal(formatPlayhead(cts.time, entries[0].time, 'relative'), '00:00.450');
  assert.equal(formatPlayhead(cts.time, entries[0].time, 'log'), '0.450000 s');
  assert.doesNotMatch(formatPlayhead(cts.time, entries[0].time, 'relative'), /2026/);
  assert.doesNotMatch(formatPlayhead(cts.time, entries[0].time, 'log'), /2026/);
});

test('multi-frame fields appear on the finishing frame, not the first packet', () => {
  const {entries} = replayFixture();
  const packets = entries.filter(entry => entry.code === 'BCP');
  const start = packets.find(entry => entry.transport?.phase === 'start');
  const cts = packets.find(entry => entry.transport?.control === 'CTS');
  const first = packets.find(entry => entry.transport?.phase === 'open');
  const done = packets.find(entry => entry.transport?.phase === 'complete');
  const eom = packets.find(entry => entry.transport?.control === 'EOM');
  assert.equal(start.fields.length, 0);
  assert.equal(transportText(start), '多包传输中（已收 0/2 包）');
  assert.equal(cts.fields.length, 0);
  assert.equal(transportText(cts), '多包传输中（已收 0/2 包）');
  assert.equal(first.fields.length, 0);
  assert.equal(transportText(first), '多包传输中（已收 1/2 包）');
  assert.equal(done.time, 0.6);
  assert.notEqual(done.time, start.time);
  assert.equal(done.fields.find(field => field.name === '最高允许充电电流').value, 200);
  assert.equal(transportText(done), '多包已收齐（2/2 包）');
  assert.equal(eom.fields.length, 0);
  assert.match(transportText(eom), /已收齐/);
  const bcsStart = entries.find(entry => entry.code === 'BCS' && entry.transport?.phase === 'start');
  const bcsDone = entries.find(entry => entry.code === 'BCS' && entry.transport?.phase === 'complete');
  assert.equal(snapshotAt(entries, bcsStart.index).soc, null);
  assert.equal(snapshotAt(entries, bcsDone.index).soc.text, '55 %');
  assert.equal(snapshotAt(entries, bcsDone.index).maxCellVoltage.text, '4.15 V');
});

test('abort and a short transport never become a decoded success', () => {
  const bam = frame(0, canId(7, 0xec, 0x56, 0xf4), [0x20, 13, 0, 2, 0xff, 0x00, 0x06, 0]);
  const aborted = buildReplay([
    bam,
    frame(0.05, canId(7, 0xec, 0x56, 0xf4), [0xff, 0xff, 0xff, 0xff, 0xff, 0x00, 0x06, 0]),
    frame(0.1, canId(7, 0xeb, 0x56, 0xf4), [1, 0xa4, 0x01, 0x70, 0x17, 0xf4, 0x01, 0x88]),
    frame(0.2, canId(7, 0xeb, 0x56, 0xf4), [2, 0x13, 0x5f, 0x20, 0x03, 0x3c, 0x0f, 0xff]),
  ]);
  assert.equal(aborted.entries.some(entry => entry.status === 'decoded'), false);
  assert.equal(aborted.entries.find(entry => entry.raw[0] === 0xff).transport.control, 'Abort');
  assert.match(transportText(aborted.entries.find(entry => entry.raw[0] === 0xff)), /未完成/);
  const truncated = buildReplay([
    bam,
    frame(0.1, canId(7, 0xeb, 0x56, 0xf4), [1, 0xa4, 0x01]),
  ]);
  assert.equal(truncated.entries.some(entry => entry.transport?.phase === 'complete'), false);
  assert.equal(truncated.entries.some(entry => entry.status === 'decoded'), false);
});

test('stage boxes move only forward inside a session and ignore foreign nodes and residue', () => {
  const {entries} = replayFixture();
  const opening = stageView(entries, 0);
  assert.equal(opening.label, '未开始 / 前一会话残留');
  assert.equal(opening.current, null);
  assert.equal(opening.residue, true);
  assert.equal(opening.sessionIndex, 1);
  assert.equal(opening.sessionCount, 2);
  const foreignEarly = stageView(entries, 1);
  assert.equal(entries[1].sa, 0xe5);
  assert.equal(entries[1].sessionIndex, null);
  assert.equal(foreignEarly.current, null);
  assert.notEqual(foreignEarly.label, '辨识');
  assert.notEqual(foreignEarly.label, '结束');
  const duringCharge = stageView(entries, 15);
  assert.equal(entries[15].sa, 0xe5);
  assert.equal(entries[15].code, 'CRM');
  assert.equal(duringCharge.current, '充电');
  assert.equal(duringCharge.done.includes('握手'), true);
  assert.equal(duringCharge.done.includes('结束'), false);
  const stopped = snapshotAt(entries, 23);
  assert.equal(stopped.current, '充电');
  assert.equal(stopped.stops[0].code, 'BST');
  assert.match(stopped.stops[0].reason, /达到SOC目标/);
  const nextSession = snapshotAt(entries, 27);
  assert.equal(nextSession.sessionIndex, 2);
  assert.equal(nextSession.current, '握手');
  assert.equal(nextSession.demandVoltage, null);
  assert.equal(nextSession.stops.length, 0);
  const quietStop = snapshotAt(entries, 28);
  assert.equal(quietStop.stops[0].reason, '停止，未给原因');
  assert.equal(quietStop.current, '握手');
  const fault = snapshotAt(entries, 29);
  assert.equal(fault.stops.some(stop => stop.kind === '错误' && stop.reason.includes('接收BRM超时')), true);
  assert.equal(fault.current, '握手');

  const interleaved = buildReplay([
    frame(0, canId(6, 0x26, 0xf4, 0x56), [1, 1, 0]),
    frame(0.1, canId(6, 0x08, 0xf4, 0x56), [0x88, 0x13, 0xd0, 0x07, 0x64, 0x19, 0x04, 0x10]),
    frame(0.15, canId(6, 0x01, 0xf4, 0xe5), [0, 1, 0, 0, 0, 0, 0, 0]),
    frame(0.2, canId(6, 0x10, 0x56, 0xf4), [0xa0, 0x0f, 0x88, 0x13, 1]),
    frame(0.3, canId(4, 0x09, 0x56, 0xf4), [0xaa]),
  ]);
  assert.equal(stageView(interleaved.entries, 1).current, '参数配置');
  assert.equal(stageView(interleaved.entries, 2).current, '参数配置');
  assert.equal(interleaved.entries[2].sessionIndex, null);
  assert.equal(stageView(interleaved.entries, 3).current, '充电');
  assert.equal(stageView(interleaved.entries, 4).current, '充电');
});

test('snapshot accumulates inside a session, follows forward, and resets on the next session', () => {
  const {entries} = replayFixture();
  const follow = createSnapshotFollower(entries);
  const early = structuredClone(follow(14));
  assert.equal(early.demandVoltage.text, '400 V');
  assert.equal(early.demandCurrent.text, '100 A');
  assert.equal(early.bro, '完成');
  assert.equal(early.cro, '完成');
  assert.equal(early.soc, null);
  const measured = follow(19);
  assert.equal(measured.demandVoltage.text, '400 V');
  assert.equal(measured.bcsVoltage.text, '400 V');
  assert.equal(measured.ccsVoltage.text, '400 V');
  assert.equal(measured.soc.text, '55 %');
  const alarm = follow(20);
  assert.deepEqual(alarm.bsmAlarms, ['单体电压 过高']);
  assert.equal(alarm.maxTemperature.text, '20 ℃');
  assert.ok(changedMetrics(early, alarm).includes('soc'));
  assert.ok(changedMetrics(early, alarm).includes('bsmAlarms'));
  const again = follow(21);
  assert.equal(again.bsmAlarms.join(), alarm.bsmAlarms.join());
  const restarted = follow(27);
  assert.equal(restarted.demandVoltage, null);
  assert.equal(restarted.soc, null);
  assert.equal(restarted.bsmAlarms.length, 0);
  assert.equal(restarted.current, '握手');
  const back = follow(14);
  assert.equal(back.demandVoltage.text, '400 V');
  assert.equal(back.soc, null);
  assert.equal(anchorIndex(entries, 15), 14);
});

test('key events, gap skipping, frame stepping and session lock stay deterministic', () => {
  const {entries} = replayFixture();
  const play = playIndexes(entries, 'all');
  const nextKey = stepKey(entries, play, 0, 1);
  assert.equal(entries[0].key, false);
  assert.ok(nextKey > 0 && entries[nextKey].key);
  assert.equal(entries[2].keyReasons.includes('阶段切换'), true);
  const finishes = entries.filter(entry => entry.keyReasons.includes('多帧重组完成'));
  assert.equal(finishes.length, 2);
  assert.equal(finishes[0].time, 0.6);
  const bsmKeys = entries.filter(entry => entry.keyReasons.includes('BSM异常'));
  assert.equal(bsmKeys.length, 1);
  assert.equal(bsmKeys[0].time, 1.1);
  assert.equal(entries[21].keyReasons.includes('BSM异常'), false);
  assert.equal(entries.find(entry => entry.time === 9).keyReasons.includes('会话切换'), true);
  const skipped = advanceCursor({entries, play, position: 21, time: entries[21].time, wallSeconds: 0.05, rate: 1, skipGaps: true, frameStep: false});
  assert.equal(skipped.position, 22);
  assert.equal(skipped.skipped, true);
  assert.match(skipped.hint, /已跳过 1\.850 s 空白/);
  const waited = advanceCursor({entries, play, position: 21, time: entries[21].time, wallSeconds: 0.05, rate: 1, skipGaps: false, frameStep: false});
  assert.equal(waited.position, 21);
  assert.equal(waited.time, entries[21].time + 0.05);
  const stepped = advanceCursor({entries, play, position: 21, time: entries[21].time, wallSeconds: 0.2, rate: 1, skipGaps: true, frameStep: true});
  assert.equal(stepped.position, 23);
  assert.equal(stepped.skipped, false);
  const fast = advanceCursor({entries, play, position: 0, time: 0, wallSeconds: 0.05, rate: 10, skipGaps: false, frameStep: false});
  assert.equal(fast.position, 6);
  assert.equal(stepFrame(play, 4, -1), 3);
  assert.equal(stepFrame(play, 0, -1), 0);
  const locked = playIndexes(entries, 2);
  assert.deepEqual(locked, [27, 28, 29]);
  assert.equal(entries[locked[0]].code, 'CHM');
  assert.equal(filterEntries(entries, 'main').some(entry => entry.sa === 0xe5), false);
  assert.equal(filterEntries(entries, 'all').some(entry => entry.sa === 0xe5), true);
  assert.equal(filterEntries(entries, 'key').every(entry => entry.key), true);
});

test('ASC keeps Rx and Tx, and a direction string stays on the entry', () => {
  const {entries} = replayFixture();
  assert.equal(entries[0].direction, 'Rx');
  assert.equal(entries.find(entry => entry.code === 'CRO').direction, 'Tx');
  const echoed = buildReplay([
    frame(0, canId(6, 0x26, 0xf4, 0x56), [1, 1, 0], {direction: '接收'}),
    frame(0.3, canId(6, 0x10, 0x56, 0xf4), [0xa0, 0x0f, 0x88, 0x13, 1], {direction: '发送'}),
  ]);
  assert.deepEqual(echoed.entries.map(entry => entry.direction), ['接收', '发送']);
  assert.equal(echoed.entries[1].time, 0.3);
  assert.equal(echoed.entries[1].code, 'BCL');
});

test('the page does not put frame fields into the address bar or the console', () => {
  assert.doesNotMatch(pageHtml, /ZLG|CANTest/);
  assert.match(pageHtml, /accept="\.asc,\.blf"/);
  assert.match(pageHtml, /不用 CTS/);
  assert.doesNotMatch(pageSource, /ZLG|CANTest|parseZlgCanTest|zlg:\s*true|zlg-text/);
  assert.doesNotMatch(workerSource, /zlg:\s*true|parseZlgCanTest|zlg-text/);
  assert.match(pageSource, /requestAnimationFrame/);
  assert.doesNotMatch(pageSource, /console\.(log|info|debug|warn|error)/);
  assert.doesNotMatch(pageSource, /history\.|location\.(search|hash|href\s*=)|URLSearchParams/);
  assert.match(pageSource, /dataset\.status/);
  assert.match(pageSource, /className = event\.status/);
});
