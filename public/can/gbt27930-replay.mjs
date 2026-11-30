import {analyze27930} from './gbt27930-2015.mjs';
import {parseJ1939Id} from './j1939.mjs';

// Precomputed timeline for the offline player. analyze27930 still owns the
// full-log result. This module only places those results on the frame that
// actually finished them, then lets the page move a cursor. It never sends a
// frame and never treats the CTS calendar as a clock.

const CHARGER = 0x56;
const BMS = 0xf4;
const MAIN = new Set([CHARGER, BMS]);
const STOP = new Set(['BST', 'CST', 'BEM', 'CEM']);
const END = new Set(['BSD', 'CSD']);
export const STAGE_ORDER = ['握手', '辨识', '参数配置', '充电', '结束'];
const TP_CM = 0xec00;
const TP_DT = 0xeb00;
const SESSION_GAP = 5;
export const GAP_THRESHOLD_SECONDS = 1;
export const SPEED_PRESETS = [0.1, 0.25, 0.5, 1, 2, 5, 10];
const FRAME_STEP_HZ = 8;

const METRIC_KEYS = ['demandVoltage', 'demandCurrent', 'bcsVoltage', 'bcsCurrent', 'ccsVoltage', 'ccsCurrent', 'soc', 'maxCellVoltage', 'maxTemperature', 'bro', 'cro', 'stage'];

export function isMainSource(sa) {
  return MAIN.has(sa);
}

export function directionText(frame) {
  if (!frame) return '—';
  if (frame.direction === '接收' || frame.direction === '发送') return frame.direction;
  if (frame.direction === 'Rx' || frame.direction === 'Tx') return frame.direction;
  if (frame.rx === true) return 'Rx';
  if (frame.rx === false) return 'Tx';
  return '—';
}

export function clampRate(rate) {
  const value = Number(rate);
  if (!Number.isFinite(value) || value <= 0) return 1;
  return Math.min(1000, Math.max(0.01, value));
}

export function formatRelative(seconds) {
  const negative = seconds < -0.0005;
  const total = Math.round(Math.abs(Number(seconds) || 0) * 1000);
  const minutes = Math.floor(total / 60000);
  const secs = Math.floor((total % 60000) / 1000);
  const millis = total % 1000;
  return `${negative ? '-' : ''}${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(millis).padStart(3, '0')}`;
}

export function formatLogTime(seconds) {
  if (seconds == null || !Number.isFinite(Number(seconds))) return '—';
  return `${Number(seconds).toFixed(6)} s`;
}

export function formatPlayhead(time, origin, mode) {
  if (mode === 'log') return formatLogTime(time);
  return formatRelative((Number(time) || 0) - (Number(origin) || 0));
}

function bytesOf(frame) {
  return [...(frame.data || frame.raw || [])];
}

function copyFields(fields) {
  return (fields || []).map(field => ({...field}));
}

function fieldNamed(entry, name) {
  return entry.fields?.find(field => field.name === name) || null;
}

function metricOf(field) {
  if (!field || field.value == null) return null;
  const unit = field.unit ? ` ${field.unit}` : '';
  return {value: field.value, unit: field.unit || '', text: `${field.value}${unit}`};
}

export function stopReason(entry) {
  const summary = fieldNamed(entry, '停止说明');
  if (summary) return String(summary.value);
  const active = (entry.fields || []).filter(field => field.raw === 1);
  if (active.length) return active.map(field => `${field.name} ${field.value}`).join('、');
  return '停止，未给原因';
}

export function transportText(entry) {
  const transport = entry?.transport;
  if (!transport) return '';
  const total = transport.total || 0;
  const received = transport.received || 0;
  if (transport.phase === 'complete' || (transport.closed && total > 0 && received >= total)) {
    return total ? `多包已收齐（${received}/${total} 包）` : '多包已收齐';
  }
  if (transport.phase === 'failed') return total ? `多包未完成（已收 ${received}/${total} 包）` : '多包未完成';
  if (!total) return '';
  return `多包传输中（已收 ${received}/${total} 包）`;
}

function blankSnapshot(sessionCount = 0) {
  return {
    demandVoltage: null,
    demandCurrent: null,
    bcsVoltage: null,
    bcsCurrent: null,
    ccsVoltage: null,
    ccsCurrent: null,
    soc: null,
    maxCellVoltage: null,
    maxTemperature: null,
    bsmAlarms: [],
    bro: null,
    cro: null,
    stops: [],
    rank: -1,
    current: null,
    done: [],
    stage: '未开始',
    residue: false,
    sessionIndex: null,
    sessionCount,
  };
}

function cloneSnapshot(snap) {
  return {
    ...snap,
    done: [...snap.done],
    stops: snap.stops.map(stop => ({...stop})),
    bsmAlarms: [...snap.bsmAlarms],
  };
}

export function foldSnapshot(snap, entry) {
  if (!entry || entry.foreign || entry.sessionIndex == null) return snap;
  if (snap.sessionIndex == null) snap.sessionIndex = entry.sessionIndex;
  if (entry.sessionIndex !== snap.sessionIndex) return snap;
  if (entry.residue) {
    if (snap.rank < 0) {
      snap.residue = true;
      snap.stage = '未开始 / 前一会话残留';
      snap.current = null;
    }
    return snap;
  }
  const established = entry.status === 'decoded' || entry.status === 'identified';
  if (established && entry.stage && !STOP.has(entry.code)) {
    const rank = STAGE_ORDER.indexOf(entry.stage);
    if (rank > snap.rank) {
      if (snap.current) snap.done.push(snap.current);
      snap.rank = rank;
      snap.current = entry.stage;
      snap.stage = entry.stage;
      snap.residue = false;
    }
  }
  if (entry.status !== 'decoded') return snap;
  if (STOP.has(entry.code)) {
    const row = {code: entry.code, kind: entry.code === 'BEM' || entry.code === 'CEM' ? '错误' : '中止', reason: stopReason(entry), time: entry.time};
    const existing = snap.stops.findIndex(stop => stop.code === entry.code);
    if (existing >= 0) snap.stops[existing] = row;
    else snap.stops.push(row);
  }
  const take = (name) => metricOf(fieldNamed(entry, name));
  if (entry.code === 'BCL') {
    const voltage = take('电压需求');
    const current = take('电流需求');
    if (voltage) snap.demandVoltage = voltage;
    if (current) snap.demandCurrent = current;
  } else if (entry.code === 'BCS') {
    const voltage = take('充电电压测量值');
    const current = take('充电电流测量值');
    const soc = take('荷电状态');
    const cell = take('最高单体电压');
    if (voltage) snap.bcsVoltage = voltage;
    if (current) snap.bcsCurrent = current;
    if (soc) snap.soc = soc;
    if (cell) snap.maxCellVoltage = cell;
  } else if (entry.code === 'CCS') {
    const voltage = take('电压输出值');
    const current = take('电流输出值');
    if (voltage) snap.ccsVoltage = voltage;
    if (current) snap.ccsCurrent = current;
  } else if (entry.code === 'BSM') {
    const temperature = take('最高温度');
    if (temperature) snap.maxTemperature = temperature;
    snap.bsmAlarms = entry.fields.filter(field => field.abnormal).map(field => `${field.name} ${field.value}`);
  } else if (entry.code === 'BRO') {
    snap.bro = fieldNamed(entry, '准备状态')?.value ?? null;
  } else if (entry.code === 'CRO') {
    snap.cro = fieldNamed(entry, '准备状态')?.value ?? null;
  }
  return snap;
}

export function sessionCountOf(entries) {
  return new Set(entries.map(entry => entry.sessionIndex).filter(Boolean)).size;
}

export function anchorIndex(entries, index) {
  if (!entries.length || index == null || index < 0) return -1;
  const clamped = Math.min(index, entries.length - 1);
  if (entries[clamped].sessionIndex != null) return clamped;
  for (let cursor = clamped - 1; cursor >= 0; cursor -= 1) {
    if (entries[cursor].sessionIndex != null) return cursor;
  }
  return -1;
}

export function snapshotAt(entries, index) {
  const snap = blankSnapshot(sessionCountOf(entries));
  const anchor = anchorIndex(entries, index);
  if (anchor < 0) return snap;
  const session = entries[anchor].sessionIndex;
  snap.sessionIndex = session;
  for (let cursor = 0; cursor <= anchor; cursor += 1) {
    if (entries[cursor].sessionIndex === session) foldSnapshot(snap, entries[cursor]);
  }
  return cloneSnapshot(snap);
}

export function stageView(entries, index) {
  const snap = snapshotAt(entries, index);
  return {
    label: snap.stage,
    current: snap.current,
    done: snap.done,
    residue: snap.residue,
    sessionIndex: snap.sessionIndex,
    sessionCount: snap.sessionCount,
  };
}

export function createSnapshotFollower(entries) {
  let snap = null;
  let session = null;
  let through = -1;
  return (index) => {
    const anchor = anchorIndex(entries, index);
    if (anchor < 0) return blankSnapshot(sessionCountOf(entries));
    const nextSession = entries[anchor].sessionIndex;
    if (!snap || nextSession !== session || anchor < through) {
      snap = snapshotAt(entries, anchor);
      session = nextSession;
      through = anchor;
      return snap;
    }
    if (anchor > through) {
      for (let cursor = through + 1; cursor <= anchor; cursor += 1) foldSnapshot(snap, entries[cursor]);
      through = anchor;
    }
    return snap;
  };
}

function showMetric(value) {
  if (value == null) return '';
  if (typeof value === 'object') return value.text ?? '';
  return String(value);
}

export function changedMetrics(previous, next) {
  const changed = [];
  for (const key of METRIC_KEYS) {
    if (showMetric(previous?.[key]) !== showMetric(next?.[key])) changed.push(key);
  }
  if ((previous?.bsmAlarms || []).join('\n') !== (next?.bsmAlarms || []).join('\n')) changed.push('bsmAlarms');
  const stops = (snap) => (snap?.stops || []).map(stop => `${stop.code}:${stop.reason}`).join('|');
  if (stops(previous) !== stops(next)) changed.push('stops');
  return changed;
}

function applySingle(entry, event) {
  entry.code = event.code;
  entry.name = event.name;
  entry.stage = event.stage;
  entry.status = event.status;
  entry.foreign = Boolean(event.foreign);
  entry.sa = event.sa ?? entry.sa;
  entry.fields = event.status === 'decoded' ? copyFields(event.fields) : [];
  entry.lengthNote = event.lengthNote || null;
}

function applyTransport(entryBySource, event) {
  const trace = event.trace || [];
  const total = Number(trace[0]?.raw?.[3]) || 0;
  const seen = new Set();
  let completed = false;
  trace.forEach((frame, index) => {
    const entry = entryBySource.get(frame.sourceIndex);
    if (!entry) return;
    if (index > 0) {
      const sequence = frame.raw?.[0];
      if (sequence >= 1 && sequence <= total) seen.add(sequence);
    }
    const received = seen.size;
    const justDone = !completed && event.status === 'decoded' && total > 0 && received >= total;
    entry.code = event.code;
    entry.name = event.name;
    entry.stage = event.stage;
    entry.foreign = Boolean(event.foreign);
    entry.sa = event.sa ?? entry.sa;
    entry.fields = [];
    if (justDone) {
      completed = true;
      entry.status = 'decoded';
      entry.fields = copyFields(event.fields);
      entry.transport = {phase: 'complete', received, total, code: event.code, closed: true};
      return;
    }
    if (completed) {
      entry.status = 'noted';
      entry.transport = {phase: 'control', received, total, code: event.code, closed: true};
      return;
    }
    const failed = event.status !== 'decoded';
    const last = index === trace.length - 1;
    entry.status = failed && last ? 'incomplete' : 'transferring';
    entry.transport = {
      phase: failed && last ? 'failed' : (index === 0 ? 'start' : 'open'),
      received,
      total,
      code: event.code,
      closed: false,
    };
  });
}

function peerSession(open, entry) {
  const own = open.get(`${entry.sa}:${entry.da ?? ''}`);
  if (own) return [`${entry.sa}:${entry.da ?? ''}`, own];
  for (const [key, session] of open) {
    if (session.sa === entry.da && session.da === entry.sa) return [key, session];
  }
  return null;
}

function rememberSession(open, entry) {
  open.set(`${entry.sa}:${entry.da ?? ''}`, {
    sa: entry.sa,
    da: entry.da,
    code: entry.code,
    name: entry.name,
    stage: entry.stage,
    received: entry.transport?.received || 0,
    total: entry.transport?.total || 0,
    closed: Boolean(entry.transport?.closed || entry.transport?.phase === 'complete'),
  });
}

function markControl(entry, session, phase, control) {
  entry.code = entry.code || session.code;
  entry.name = entry.name || session.name;
  entry.stage = entry.stage || session.stage;
  entry.fields = [];
  entry.status = phase === 'failed' ? 'incomplete' : (session.closed ? 'noted' : 'transferring');
  entry.transport = {
    phase,
    received: session.received,
    total: session.total,
    code: session.code,
    control,
    closed: Boolean(session.closed),
  };
}

function markTransportNeighbors(entries) {
  const open = new Map();
  for (const entry of entries) {
    const phase = entry.transport?.phase;
    if (phase === 'start' || phase === 'open' || phase === 'complete' || phase === 'failed') {
      rememberSession(open, entry);
      const kept = open.get(`${entry.sa}:${entry.da ?? ''}`);
      if (kept) kept.closed = phase === 'complete';
      continue;
    }
    if (entry.pgn !== TP_CM && entry.pgn !== TP_DT) continue;
    const matched = peerSession(open, entry);
    const control = entry.raw[0];
    if (!matched) {
      if (entry.status === 'raw') {
        entry.name = entry.pgn === TP_CM ? '传输控制' : '传输数据';
        entry.status = 'incomplete';
        entry.transport = {phase: 'failed', received: 0, total: 0, code: null, closed: false};
      }
      continue;
    }
    const [key, session] = matched;
    if (entry.pgn === TP_CM && control === 0xff) {
      if (session.closed) markControl(entry, session, 'control', 'Abort');
      else {
        markControl(entry, session, 'failed', 'Abort');
        open.delete(key);
      }
      continue;
    }
    if (entry.pgn === TP_CM && control === 0x11) {
      markControl(entry, session, 'control', 'CTS');
      continue;
    }
    if (entry.pgn === TP_CM && control === 0x13) {
      markControl(entry, session, 'control', 'EOM');
      continue;
    }
    if (entry.pgn === TP_DT && entry.status === 'raw') {
      markControl(entry, session, session.closed ? 'control' : 'open', null);
    }
  }
}

function assignSessions(entries) {
  let current = 0;
  let previousTime = null;
  let seenNonHandshake = false;
  let established = false;
  for (const entry of entries) {
    if (!entry.code || entry.foreign || !isMainSource(entry.sa)) continue;
    const gap = previousTime != null && entry.time - previousTime > SESSION_GAP;
    const restart = entry.code === 'CHM' && current > 0 && seenNonHandshake;
    if (!current || gap || restart) {
      current += 1;
      seenNonHandshake = false;
      established = false;
    }
    entry.sessionIndex = current;
    const decoded = entry.status === 'decoded' || entry.status === 'identified';
    if (!established && decoded && END.has(entry.code)) {
      entry.residue = true;
      previousTime = entry.time;
      continue;
    }
    if (decoded && entry.stage && !STOP.has(entry.code)) {
      established = true;
      if (entry.stage !== '握手') seenNonHandshake = true;
    }
    previousTime = entry.time;
  }
}

function attachSeeks(entries, analysis) {
  const bySource = new Map(entries.map(entry => [entry.sourceIndex, entry]));
  const completes = entries.filter(entry => entry.transport?.phase === 'complete');
  return analysis.anomalies.map((item) => {
    if (item.sourceIndex == null) return null;
    const entry = bySource.get(item.sourceIndex);
    if (!entry) return null;
    const failure = /^(TP|ETP)/.test(item.code || '');
    if (!failure && entry.transport && entry.transport.phase !== 'complete') {
      const done = completes.find(candidate => candidate.index > entry.index && candidate.code === entry.code && candidate.sessionIndex === entry.sessionIndex && candidate.sa === entry.sa);
      if (done) return done.index;
    }
    return entry.index;
  });
}

function bsmSignature(entry) {
  return entry.fields.filter(field => field.abnormal).map(field => `${field.name}:${field.value}`).join('|');
}

function markKeys(entries) {
  let lastSession = null;
  const rankOf = new Map();
  const bsmOf = new Map();
  for (const entry of entries) {
    const reasons = [];
    if (entry.sessionIndex != null) {
      if (lastSession != null && entry.sessionIndex !== lastSession) reasons.push('会话切换');
      lastSession = entry.sessionIndex;
    }
    if (!entry.foreign && isMainSource(entry.sa) && entry.sessionIndex != null && !entry.residue && !STOP.has(entry.code) && (entry.status === 'decoded' || entry.status === 'identified') && entry.stage) {
      const rank = STAGE_ORDER.indexOf(entry.stage);
      const previous = rankOf.get(entry.sessionIndex) ?? -1;
      if (rank > previous) {
        rankOf.set(entry.sessionIndex, rank);
        reasons.push('阶段切换');
      }
    }
    if (entry.transport?.phase === 'complete') reasons.push('多帧重组完成');
    if (STOP.has(entry.code) && entry.status === 'decoded' && !entry.foreign) reasons.push(entry.code);
    if (entry.code === 'BSM' && entry.status === 'decoded' && entry.sessionIndex != null) {
      const signature = bsmSignature(entry);
      const previous = bsmOf.has(entry.sessionIndex) ? bsmOf.get(entry.sessionIndex) : null;
      if (signature && signature !== previous) reasons.push('BSM异常');
      bsmOf.set(entry.sessionIndex, signature);
    }
    if (entry.anomalyIndexes.length) reasons.push('观察项');
    entry.keyReasons = reasons;
    entry.key = reasons.length > 0;
  }
}

export function buildReplay(frames) {
  const analysis = analyze27930(frames);
  const indexed = frames.map((frame, sourceIndex) => ({...frame, sourceIndex, data: bytesOf(frame)}));
  const sorted = [...indexed].sort((left, right) => left.time - right.time || left.sourceIndex - right.sourceIndex);
  const entries = sorted.map((frame, index) => {
    const header = frame.extended === false ? null : parseJ1939Id(frame.id);
    return {
      index,
      time: frame.time,
      sourceIndex: frame.sourceIndex,
      sourceLine: frame.sourceLine ?? null,
      direction: directionText(frame),
      id: frame.id >>> 0,
      sa: header?.sa ?? null,
      da: header?.destination ?? null,
      pgn: header?.pgn ?? null,
      extended: frame.extended !== false,
      code: null,
      name: frame.extended === false ? '非扩展帧' : null,
      stage: null,
      status: frame.extended === false ? 'ignored' : 'raw',
      foreign: false,
      fields: [],
      raw: frame.data,
      transport: null,
      key: false,
      keyReasons: [],
      sessionIndex: null,
      residue: false,
      anomalyIndexes: [],
      lengthNote: null,
    };
  });
  const bySource = new Map(entries.map(entry => [entry.sourceIndex, entry]));
  for (const event of analysis.events) {
    if (event.transport && event.trace?.length) applyTransport(bySource, event);
    else if (event.sourceIndex != null) {
      const entry = bySource.get(event.sourceIndex);
      if (entry) applySingle(entry, event);
    }
  }
  markTransportNeighbors(entries);
  assignSessions(entries);
  const seeks = attachSeeks(entries, analysis);
  seeks.forEach((seek, anomalyIndex) => {
    if (seek == null) return;
    entries[seek].anomalyIndexes.push(anomalyIndex);
  });
  markKeys(entries);
  return {analysis, entries, origin: entries[0]?.time ?? 0, seeks, gapThreshold: GAP_THRESHOLD_SECONDS};
}

export function playIndexes(entries, sessionLock) {
  if (sessionLock == null || sessionLock === 'all') return entries.map((_, index) => index);
  const lock = Number(sessionLock);
  return entries.flatMap((entry, index) => (entry.sessionIndex === lock ? [index] : []));
}

export function filterEntries(entries, mode) {
  if (mode === 'key') return entries.filter(entry => entry.key);
  if (mode === 'all') return entries;
  return entries.filter(entry => isMainSource(entry.sa));
}

export function advanceCursor(state) {
  const entries = state.entries || [];
  const play = state.play || [];
  const rate = clampRate(state.rate);
  const gapThreshold = state.gapThreshold ?? GAP_THRESHOLD_SECONDS;
  if (!play.length) return {position: 0, time: 0, skipped: false, hint: null, done: true};
  let position = Math.max(0, Math.min(state.position || 0, play.length - 1));
  const current = entries[play[position]];
  let time = Number.isFinite(state.time) ? state.time : current.time;
  const wall = Number(state.wallSeconds);
  if (!Number.isFinite(wall) || wall <= 0) return {position, time, skipped: false, hint: null, done: position >= play.length - 1};
  if (position >= play.length - 1) return {position, time: current.time, skipped: false, hint: null, done: true};
  if (state.frameStep) {
    const steps = Math.max(1, Math.round(wall * FRAME_STEP_HZ * rate));
    const next = Math.min(play.length - 1, position + steps);
    return {position: next, time: entries[play[next]].time, skipped: false, hint: null, done: next >= play.length - 1};
  }
  if (state.skipGaps) {
    const upcoming = entries[play[position + 1]];
    const gap = upcoming.time - entries[play[position]].time;
    const target = time + wall * rate;
    if (gap > gapThreshold && target < upcoming.time - 1e-9) {
      return {position: position + 1, time: upcoming.time, skipped: true, hint: `已跳过 ${gap.toFixed(3)} s 空白`, done: position + 1 >= play.length - 1};
    }
  }
  const target = time + wall * rate;
  while (position + 1 < play.length && entries[play[position + 1]].time <= target + 1e-9) position += 1;
  const landed = entries[play[position]];
  const nextTime = position + 1 < play.length ? entries[play[position + 1]].time : landed.time;
  const playhead = position >= play.length - 1 ? landed.time : Math.min(Math.max(target, landed.time), nextTime);
  return {position, time: playhead, skipped: false, hint: null, done: position >= play.length - 1};
}

export function stepFrame(play, position, direction) {
  if (!play?.length) return 0;
  return Math.max(0, Math.min(play.length - 1, position + direction));
}

export function stepKey(entries, play, position, direction) {
  if (!play?.length) return 0;
  let cursor = position + direction;
  while (cursor >= 0 && cursor < play.length) {
    if (entries[play[cursor]]?.key) return cursor;
    cursor += direction;
  }
  return position;
}
