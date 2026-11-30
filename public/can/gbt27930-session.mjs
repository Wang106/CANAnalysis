import {reassembleTransport} from './j1939.mjs';

function acceptedLengths(message) {
  if (message.lengths) return [...message.lengths].sort((left, right) => left - right);
  if (message.length == null) return null;
  return [message.length];
}

function usablePayload(message, data) {
  const lengths = acceptedLengths(message);
  if (lengths == null) return {bytes: data, padding: 0, lengthNote: null};
  if (lengths.includes(data.length)) return {bytes: data, padding: 0, lengthNote: null};
  const chosen = lengths.filter(length => length < data.length).at(-1);
  if (chosen != null && data.slice(chosen).every(byte => byte === 0xff)) {
    return {bytes: data.slice(0, chosen), padding: data.length - chosen, lengthNote: '不符合长度要求'};
  }
  return null;
}


function traceOf(frame) {
  return {
    time: frame.time,
    sourceIndex: frame.sourceIndex,
    sourceLine: frame.sourceLine ?? null,
    id: frame.id,
    raw: [...frame.data],
  };
}

function isMainSa(sa, edition) {
  return edition.mainAddresses.includes(sa);
}

function eventFrom(message, frame, data, transport, memory, edition) {
  const sa = frame.header?.sa ?? null;
  const foreign = sa != null && !isMainSa(sa, edition);
  const usable = foreign ? null : usablePayload(message, data);
  const status = foreign
    ? 'noted'
    : message.unsupported
      ? (usable ? 'identified' : 'incomplete')
      : (usable ? 'decoded' : 'incomplete');
  const bytes = usable ? usable.bytes : data;
  const fields = status === 'decoded' ? edition.decode(message, bytes, memory) : [];
  for (const field of fields) {
    if (field.unit === 'A' && typeof field.value === 'number' && field.value < 0) field.note = '负值表示充电方向';
  }
  return {
    time: frame.time,
    sourceIndex: frame.sourceIndex,
    sourceLine: frame.sourceLine ?? null,
    id: frame.id,
    sa,
    code: message.code,
    name: message.name,
    stage: message.stage,
    pgn: message.pgn,
    status,
    foreign,
    transport: transport || null,
    fields,
    padding: usable?.padding || 0,
    lengthNote: usable?.lengthNote || null,
    raw: [...bytes],
    trace: frame.trace || [traceOf(frame)],
  };
}

function annotate(anomalies, event, frame, message) {
  if (event.foreign) {
    anomalies.push({time: event.time, sourceIndex: event.sourceIndex, code: event.code, message: `${event.code} 源地址 ${event.sa.toString(16)} 不是 56 或 f4，单独列出，不按 2015 字段布局下结论，不参与主会话`});
    return;
  }
  if (event.sa != null && message && event.sa !== message.source) {
    anomalies.push({time: event.time, sourceIndex: event.sourceIndex, code: event.code, message: `${event.code} 源地址 ${event.sa.toString(16)} 与资料所述 ${message.source.toString(16)} 不一致`});
  }
  const priority = frame.header?.priority;
  if (!event.transport && priority != null && message?.priority != null && priority !== message.priority) {
    const follow = event.status === 'decoded' ? '仍按字段解码' : '不作为解码成功';
    anomalies.push({time: event.time, sourceIndex: event.sourceIndex, code: event.code, message: `${event.code} 优先级 ${priority} 与报文格式所述 ${message.priority} 不一致，${follow}`});
  }
  if (event.lengthNote) {
    anomalies.push({time: event.time, sourceIndex: event.sourceIndex, code: event.code, message: `${event.code} 多出 ${event.padding} 字节且均为 FF，已按 ${event.raw.length} 字节解，不符合长度要求`});
  }
}

function reassembleBam(sorted, byPgn) {
  return reassembleTransport(sorted, {
    acceptRts: true,
    observeControl: false,
    sessionKey: (header) => `${header.sa}:${header.destination ?? ''}`,
    resolveMessage: (pgn) => byPgn.get(pgn & 0xffff00) || null,
  });
}

function gapAnomalies(events, code, limitMs) {
  const found = events.filter(event => event.code === code && event.status === 'decoded');
  const anomalies = [];
  for (let index = 1; index < found.length; index++) {
    const gap = (found[index].time - found[index - 1].time) * 1000;
    if (gap > limitMs) anomalies.push({time: found[index].time, sourceIndex: found[index].sourceIndex, code, message: `${code} 相邻间隔 ${gap.toFixed(0)} ms，超过公开资料所述 ${limitMs} ms`});
  }
  return anomalies;
}

export function analyzeWithEdition(frames, edition) {
  const byPgn = new Map(edition.messages.map(message => [message.pgn, message]));
  const indexed = frames.map((frame, sourceIndex) => ({...frame, sourceIndex, data: [...frame.data]}));
  const disordered = indexed.some((frame, index) => index > 0 && frame.time < indexed[index - 1].time);
  const sorted = [...indexed].sort((left, right) => left.time - right.time || left.sourceIndex - right.sourceIndex);
  const {produced, anomalies} = reassembleBam(sorted, byPgn);
  const events = [];
  const memory = new Map();
  let unknown = 0;
  let ignored = 0;
  const remember = (message, frame) => {
    const sa = frame.header?.sa ?? frame.sa ?? null;
    if (message?.code === 'CHM' && isMainSa(sa, edition)) memory.clear();
  };
  for (const frame of produced) {
    if (frame.kind === 'control') continue;
    if (frame.extended === false) {
      ignored++;
      events.push({time: frame.time, sourceIndex: frame.sourceIndex, sourceLine: frame.sourceLine ?? null, id: frame.id, code: null, name: '非扩展帧', stage: null, pgn: null, status: 'ignored', fields: [], raw: [...frame.data], trace: [traceOf(frame)]});
      continue;
    }
    if (frame.kind === 'incomplete-tp') {
      const message = byPgn.get(frame.pgn & 0xffff00);
      events.push({time: frame.time, sourceIndex: frame.sourceIndex, sourceLine: frame.sourceLine ?? null, id: frame.id, sa: frame.sa, code: message?.code || 'TP', name: message?.name || '多包传输', stage: message?.stage || null, pgn: message?.pgn ?? frame.pgn, status: 'incomplete', transport: frame.transport || null, fields: [], raw: [], trace: frame.trace || []});
      continue;
    }
    if (frame.kind === 'reassembled') {
      remember(frame.message, frame);
      const event = eventFrom(frame.message, frame, frame.data, frame.transport || null, memory, edition);
      events.push(event);
      annotate(anomalies, event, frame, frame.message);
      continue;
    }
    const message = byPgn.get(frame.header.pgn);
    if (!message) {
      unknown++;
      events.push({time: frame.time, sourceIndex: frame.sourceIndex, sourceLine: frame.sourceLine ?? null, id: frame.id, code: null, name: '未知报文', stage: null, pgn: frame.header.pgn, status: 'unknown', fields: [], raw: [...frame.data], trace: [traceOf(frame)]});
      continue;
    }
    remember(message, frame);
    const event = eventFrom(message, frame, frame.data, null, memory, edition);
    events.push(event);
    annotate(anomalies, event, frame, message);
  }
  if (disordered) anomalies.unshift({time: indexed[0]?.time ?? 0, sourceIndex: 0, code: 'TIME', message: '输入时间戳存在回退；结果按时间排序，并保留原始序号'});
  if (unknown) anomalies.push({time: null, sourceIndex: null, code: 'UNKNOWN', message: `${unknown} 条扩展帧不在本次 2015 报文表内，未按故障判断`});
  if (ignored) anomalies.push({time: null, sourceIndex: null, code: 'STANDARD', message: `${ignored} 条非扩展帧不在本次 2015 范围内，未按故障判断`});
  for (const event of events) {
    if (event.status !== 'incomplete' || event.transport || event.foreign) continue;
    const message = byPgn.get(event.pgn);
    const lengths = message ? acceptedLengths(message) : null;
    const expected = lengths ? lengths.join(' 或 ') : '不定';
    anomalies.push({time: event.time, sourceIndex: event.sourceIndex, code: event.code, message: `${event.code} 数据长度 ${event.raw.length}，与资料所述 ${expected} 字节不一致，未按解码成功处理`});
  }
  const identified = new Map();
  for (const event of events) {
    if (event.status === 'identified') identified.set(event.code, (identified.get(event.code) || 0) + 1);
  }
  for (const [code, count] of identified) {
    anomalies.push({time: null, sourceIndex: null, code, message: `${code} 已识别 ${count} 帧，字段解码未纳入本次范围`});
  }
  for (const gap of edition.gaps) anomalies.push(...gapAnomalies(events, gap.code, gap.limitMs));
  edition.hints(events, anomalies);
  const {sessions, foreign} = buildSessions(events, edition);
  const stages = sessions.flatMap(session => session.stages.map(stage => stage.stage));
  const known = events.filter(event => !event.foreign && (event.status === 'decoded' || event.status === 'identified'));
  if (known.length && !known.some(event => event.stage === '握手' || event.stage === '辨识')) {
    anomalies.push({time: known[0].time, sourceIndex: known[0].sourceIndex, code: 'SESSION', message: '会话中未见握手或辨识报文，记录为不完整会话'});
  }
  return {edition: edition.coverage.edition, events, stages, sessions, foreign, anomalies, coverage: edition.coverage, unknown};
}

function sessionSets(edition) {
  return {main: new Set(edition.mainAddresses), stopCodes: new Set(edition.stopCodes), endCodes: new Set(edition.endCodes)};
}

function buildSessions(events, edition, gapSeconds = 5) {
  const {main: MAIN_ADDRESS, stopCodes: STOP_CODES, endCodes: END_CODES} = sessionSets(edition);
  const sessions = [];
  const foreign = [];
  let current = null;
  let previousTime = null;
  for (const event of events) {
    if (!event.code || event.foreign || (event.sa != null && !MAIN_ADDRESS.has(event.sa))) {
      if (event.code && event.sa != null && !MAIN_ADDRESS.has(event.sa)) foreign.push(event);
      continue;
    }
    const restart = event.code === 'CHM' && current && current.stages.some(stage => stage.stage !== '握手');
    const gap = previousTime != null && event.time - previousTime > gapSeconds;
    if (!current || restart || gap) {
      current = {index: sessions.length + 1, start: event.time, end: event.time, stages: [], stops: [], residue: []};
      sessions.push(current);
    }
    current.end = event.time;
    if (!current.stages.length && END_CODES.has(event.code)) {
      current.residue.push({code: event.code, time: event.time, note: '前一会话残留'});
      previousTime = event.time;
      continue;
    }
    if (STOP_CODES.has(event.code)) {
      current.stops.push({code: event.code, name: event.name, time: event.time});
      previousTime = event.time;
      continue;
    }
    if (event.stage && (event.status === 'decoded' || event.status === 'identified')) {
      const last = current.stages.at(-1);
      if (!last || last.stage !== event.stage) current.stages.push({stage: event.stage, first: event.time, last: event.time});
      else last.last = event.time;
    }
    previousTime = event.time;
  }
  return {sessions, foreign};
}
