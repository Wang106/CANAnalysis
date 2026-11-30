import {
  advanceCursor,
  clampRate,
  createSnapshotFollower,
  filterEntries,
  formatPlayhead,
  playIndexes,
  sessionCountOf,
  snapshotAt,
  stepFrame,
  stepKey,
  transportText,
} from './can/gbt27930-replay.mjs';

const $ = (id) => document.getElementById(id);

function hexBytes(bytes) {
  return (bytes || []).map(value => value.toString(16).toUpperCase().padStart(2, '0')).join(' ');
}

function hexId(id) {
  return (Number(id) >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

function hexSa(sa) {
  return sa == null ? '—' : sa.toString(16).toUpperCase().padStart(2, '0');
}

function text(value) {
  return value == null || value === '' ? '—' : String(value);
}

function fieldLine(field) {
  return `${field.name} ${field.value}${field.unit ? ' ' + field.unit : ''}${field.note ? '（' + field.note + '）' : ''}`;
}

let replay = null;
let entries = [];
let play = [];
let position = 0;
let playhead = 0;
let rate = 1;
let timeMode = 'relative';
let filterMode = 'main';
let playing = false;
let raf = 0;
let lastWall = 0;
let follow = null;
let smooth = false;
let generation = 0;
const rowHeight = 36;

function eventRow(event) {
  const row = document.createElement('tr');
  const fields = event.fields.length
    ? event.fields.map(fieldLine).join('；')
    : '—';
  const raw = (event.trace || []).map(frame => {
    const line = frame.sourceLine == null ? '' : `L${frame.sourceLine} `;
    return `${line}${frame.id.toString(16).toUpperCase()} ${hexBytes(frame.raw)}`;
  }).join(' | ');
  for (const value of [text(event.time), text(event.stage), event.code ? `${event.code} ${event.name}` : event.name, event.status, fields, raw || hexBytes(event.raw)]) {
    const cell = document.createElement('td');
    cell.textContent = value;
    row.append(cell);
  }
  row.className = event.status;
  row.dataset.status = event.status;
  if (event.code) row.dataset.code = event.code;
  return row;
}

function padRow(height) {
  const row = document.createElement('tr');
  const cell = document.createElement('td');
  cell.colSpan = 6;
  cell.style.height = `${height}px`;
  cell.style.padding = '0';
  cell.style.border = '0';
  row.append(cell);
  return row;
}

function renderEvents(events) {
  const table = $('events');
  const wrap = $('eventScroll');
  const body = table.querySelector('tbody');
  if (!$('eventDetails').open) {
    wrap.onscroll = null;
    body.replaceChildren();
    table.hidden = true;
    return;
  }
  table.hidden = events.length === 0;
  const paintAll = () => {
    body.replaceChildren();
    for (const event of events) body.append(eventRow(event));
  };
  if (events.length <= 80) {
    wrap.onscroll = null;
    paintAll();
    return;
  }
  const paint = () => {
    const height = wrap.clientHeight || 480;
    const eventHeight = 48;
    const start = Math.max(0, Math.floor(wrap.scrollTop / eventHeight) - 4);
    const end = Math.min(events.length, start + Math.ceil(height / eventHeight) + 8);
    body.replaceChildren();
    if (start) body.append(padRow(start * eventHeight));
    for (let index = start; index < end; index += 1) body.append(eventRow(events[index]));
    if (end < events.length) body.append(padRow((events.length - end) * eventHeight));
  };
  wrap.onscroll = paint;
  paint();
}

function renderAnalysis() {
  const result = replay ? replay.analysis : {edition: '', events: [], sessions: [], anomalies: []};
  const skipped = replay?.skipped || [];
  const summary = $('summary');
  summary.hidden = !result.events?.length;
  summary.replaceChildren();
  const sessionText = (result.sessions || []).map(session => {
    const stages = session.stages.map(stage => stage.stage).join('→') || '无阶段';
    return `会话${session.index} ${stages}`;
  }).join('；');
  if (result.events?.length) {
    for (const item of [result.edition, '离线', sessionText || '无已识别阶段', `未读取 ${skipped.length} 行`]) {
      const node = document.createElement('span');
      node.textContent = item;
      summary.append(node);
    }
  }
  renderEvents(result.events || []);
  const sessionBody = $('sessions').querySelector('tbody');
  sessionBody.replaceChildren();
  for (const session of result.sessions || []) {
    const row = document.createElement('tr');
    for (const value of [
      String(session.index),
      session.stages.map(stage => `${stage.stage} ${stage.first}–${stage.last}`).join('；') || '—',
      session.stops.map(stop => `${stop.code} ${stop.time}`).join('；') || '—',
      session.residue.map(item => `${item.code} ${item.note}`).join('；') || '—',
    ]) {
      const cell = document.createElement('td');
      cell.textContent = value;
      row.append(cell);
    }
    sessionBody.append(row);
  }
  $('sessions').hidden = !(result.sessions || []).length;
  const anomalies = $('anomalies');
  const anomalyBody = anomalies.querySelector('tbody');
  anomalyBody.replaceChildren();
  (result.anomalies || []).forEach((item, index) => {
    const row = document.createElement('tr');
    for (const value of [text(item.time), text(item.code), item.message]) {
      const cell = document.createElement('td');
      cell.textContent = value;
      row.append(cell);
    }
    const seek = replay?.seeks?.[index];
    if (seek != null) {
      row.tabIndex = 0;
      row.classList.add('is-seek');
      row.dataset.seek = String(seek);
      const go = () => seekEntry(seek);
      row.addEventListener('click', go);
      row.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        go();
      });
    }
    anomalyBody.append(row);
  });
  anomalies.hidden = !(result.anomalies || []).length;
}

function renderFrameRow(entry, current) {
  const row = document.createElement('div');
  row.className = `frame-row status-${entry.status}${current ? ' is-current' : ''}`;
  row.dataset.index = String(entry.index);
  row.dataset.sa = entry.sa == null ? '' : entry.sa.toString(16);
  row.dataset.code = entry.code || '';
  row.dataset.status = entry.status;
  const name = document.createElement('span');
  name.className = 'frame-name';
  const control = entry.transport?.control ? ` · ${entry.transport.control}` : '';
  const title = [entry.code, entry.name].filter(Boolean).join(' ') || '—';
  const transport = transportText(entry);
  name.textContent = [title + control, transport, entry.keyReasons.join('、')].filter(Boolean).join(' · ');
  for (const value of [formatPlayhead(entry.time, replay?.origin || 0, timeMode), entry.direction, hexId(entry.id), hexSa(entry.sa)]) {
    const cell = document.createElement('span');
    cell.textContent = value;
    row.append(cell);
  }
  row.append(name);
  return row;
}

const frameList = $('frameList');
const frameSpacer = document.createElement('div');
frameSpacer.className = 'vscroll-spacer';
const frameWindow = document.createElement('div');
frameWindow.className = 'vscroll-window';
frameList.append(frameSpacer, frameWindow);
let visibleRows = [];

function paintFrameList() {
  visibleRows = entries.length ? filterEntries(entries, filterMode) : [];
  const height = frameList.clientHeight || 420;
  const start = Math.max(0, Math.floor(frameList.scrollTop / rowHeight) - 8);
  const end = Math.min(visibleRows.length, start + Math.ceil(height / rowHeight) + 16);
  frameList.dataset.count = String(visibleRows.length);
  frameSpacer.style.height = `${visibleRows.length * rowHeight}px`;
  frameWindow.style.transform = `translateY(${start * rowHeight}px)`;
  frameWindow.replaceChildren();
  const current = play[position];
  for (let index = start; index < end; index += 1) frameWindow.append(renderFrameRow(visibleRows[index], visibleRows[index].index === current));
}

function revealCurrent() {
  const current = play[position];
  const row = visibleRows.findIndex(entry => entry.index === current);
  if (row < 0) return;
  const top = row * rowHeight;
  const view = frameList.clientHeight || 420;
  if (top >= frameList.scrollTop && top + rowHeight <= frameList.scrollTop + view) return;
  frameList.scrollTo({top: Math.max(0, top - view / 2), behavior: smooth ? 'smooth' : 'auto'});
}

frameList.addEventListener('scroll', () => paintFrameList(), {passive: true});
frameWindow.addEventListener('click', (event) => {
  const row = event.target.closest('.frame-row');
  if (!row) return;
  seekEntry(Number(row.dataset.index));
});

function paintText(node, value) {
  if (!node) return;
  const next = value == null || value === '' ? '—' : String(value);
  if (node.textContent === next) return;
  node.textContent = next;
  node.classList.remove('flash');
  void node.offsetWidth;
  node.classList.add('flash');
}

function paintStage(snap) {
  const strip = $('stageStrip');
  strip.dataset.stage = snap.current || '';
  strip.dataset.residue = snap.residue ? '1' : '0';
  strip.dataset.session = snap.sessionIndex ? String(snap.sessionIndex) : '';
  $('stageState').textContent = snap.stage || '未开始';
  $('sessionLabel').textContent = snap.sessionIndex ? `会话 ${snap.sessionIndex}/${snap.sessionCount}` : '未进入主会话';
  for (const box of $('stageBoxes').querySelectorAll('[data-stage]')) {
    const current = box.dataset.stage === snap.current;
    box.classList.toggle('is-current', current);
    box.classList.toggle('is-done', snap.done.includes(box.dataset.stage));
    box.setAttribute('aria-current', current ? 'step' : 'false');
  }
  const lamp = $('stopLamp');
  if (!snap.stops.length) {
    lamp.textContent = '中止 / 错误：无';
    lamp.className = 'stop-lamp';
  } else {
    lamp.textContent = snap.stops.map(stop => `${stop.kind} · ${stop.code} · ${stop.reason}`).join('\n');
    lamp.className = `stop-lamp is-on${snap.stops.some(stop => stop.kind === '错误') ? ' is-error' : ''}`;
  }
  const sessionText = snap.sessionIndex ? `会话 ${snap.sessionIndex}/${snap.sessionCount}` : '—';
  paintText($('snapSession'), sessionText);
  paintText($('snapStage'), snap.stage || '未开始');
  paintText(document.querySelector('[data-metric="demandVoltage"]'), snap.demandVoltage?.text);
  paintText(document.querySelector('[data-metric="demandCurrent"]'), snap.demandCurrent?.text);
  paintText(document.querySelector('[data-metric="bcsVoltage"]'), snap.bcsVoltage?.text);
  paintText(document.querySelector('[data-metric="bcsCurrent"]'), snap.bcsCurrent?.text);
  paintText(document.querySelector('[data-metric="ccsVoltage"]'), snap.ccsVoltage?.text);
  paintText(document.querySelector('[data-metric="ccsCurrent"]'), snap.ccsCurrent?.text);
  paintText(document.querySelector('[data-metric="soc"]'), snap.soc?.text);
  paintText(document.querySelector('[data-metric="maxCellVoltage"]'), snap.maxCellVoltage?.text);
  paintText(document.querySelector('[data-metric="maxTemperature"]'), snap.maxTemperature?.text);
  paintText(document.querySelector('[data-metric="bsmAlarms"]'), snap.bsmAlarms.join('、'));
  paintText(document.querySelector('[data-metric="bro"]'), snap.bro);
  paintText(document.querySelector('[data-metric="cro"]'), snap.cro);
  paintText($('snapStops'), snap.stops.map(stop => `${stop.kind} · ${stop.code} · ${stop.reason}`).join('；'));
}

function paintFrame(entry) {
  $('frameTime').textContent = entry ? formatPlayhead(entry.time, replay?.origin || 0, timeMode) : '—';
  $('frameDirection').textContent = entry ? entry.direction : '—';
  $('frameId').textContent = entry ? hexId(entry.id) : '—';
  $('frameSa').textContent = entry ? hexSa(entry.sa) : '—';
  $('frameRaw').textContent = entry ? hexBytes(entry.raw) || '—' : '—';
  if (!entry) {
    $('frameName').textContent = '—';
    $('frameFields').textContent = '—';
    $('frameTransport').textContent = '—';
    return;
  }
  const control = entry.transport?.control ? ` · ${entry.transport.control}` : '';
  const title = [entry.code, entry.name].filter(Boolean).join(' ');
  $('frameName').textContent = `${title || '—'}${control}`;
  $('frameFields').textContent = entry.fields.length ? entry.fields.map(fieldLine).join('；') : '—';
  $('frameTransport').textContent = transportText(entry) || '—';
}

function updateButtons() {
  const idle = !entries.length;
  const done = !play.length || position >= play.length - 1;
  $('play').disabled = idle || playing;
  $('pause').disabled = !playing;
  $('resume').disabled = idle || playing || done;
  $('reset').disabled = idle;
  $('prevFrame').disabled = idle || position <= 0;
  $('nextFrame').disabled = idle || done;
}

function paint() {
  const entry = entries[play[position]] || null;
  const snap = !entries.length ? snapshotAt([], -1) : follow(play[position] ?? 0);
  paintStage(snap);
  paintFrame(entry);
  $('clock').textContent = entries.length ? formatPlayhead(playhead, replay.origin, timeMode) : '00:00.000';
  $('clock').dataset.mode = timeMode;
  const scrub = $('scrub');
  scrub.max = String(Math.max(0, play.length - 1));
  if (document.activeElement !== scrub) scrub.value = String(position);
  $('progressText').textContent = play.length ? `${position + 1} / ${play.length}` : '0 / 0';
  paintFrameList();
  revealCurrent();
  updateButtons();
  smooth = false;
}

function stop() {
  playing = false;
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  updateButtons();
}

function clearHint() {
  $('gapHint').hidden = true;
  $('gapHint').textContent = '';
}

function showHint(message) {
  $('gapHint').hidden = false;
  $('gapHint').textContent = message;
}

function loop(now) {
  if (!playing) return;
  const wall = lastWall ? Math.min(0.5, (now - lastWall) / 1000) : 0;
  lastWall = now;
  if (wall > 0) {
    const next = advanceCursor({
      entries,
      play,
      position,
      time: playhead,
      wallSeconds: wall,
      rate,
      skipGaps: $('skipGaps').checked,
      frameStep: $('frameStep').checked,
      gapThreshold: replay.gapThreshold,
    });
    position = next.position;
    playhead = next.time;
    if (next.hint) showHint(next.hint);
    if (next.done) playing = false;
  }
  smooth = false;
  paint();
  if (playing) raf = requestAnimationFrame(loop);
}

function start(wrap) {
  if (!play.length || playing) return;
  if (wrap && position >= play.length - 1) {
    position = 0;
    playhead = entries[play[0]].time;
  }
  if (position >= play.length - 1) return;
  playing = true;
  lastWall = 0;
  updateButtons();
  raf = requestAnimationFrame(loop);
}

function seekPosition(next, behavior) {
  if (!play.length) return;
  stop();
  position = Math.max(0, Math.min(next, play.length - 1));
  playhead = entries[play[position]].time;
  smooth = behavior === 'smooth';
  clearHint();
  paint();
}

function seekEntry(entryIndex) {
  if (!entries[entryIndex]) return;
  let next = play.indexOf(entryIndex);
  if (next < 0) {
    $('sessionLock').value = 'all';
    play = playIndexes(entries, 'all');
    next = play.indexOf(entryIndex);
  }
  if (next < 0) return;
  seekPosition(next, 'smooth');
}

function fillSessions() {
  const select = $('sessionLock');
  const previous = select.value || 'all';
  select.replaceChildren();
  const all = document.createElement('option');
  all.value = 'all';
  all.textContent = '全部按时间连续播放';
  select.append(all);
  const count = sessionCountOf(entries);
  for (let index = 1; index <= count; index += 1) {
    const option = document.createElement('option');
    option.value = String(index);
    option.textContent = `会话 ${index}`;
    select.append(option);
  }
  select.value = [...select.options].some(option => option.value === previous) ? previous : 'all';
}

function setRate(value) {
  rate = clampRate(value);
  $('customRate').value = String(rate);
  $('replay').dataset.rate = String(rate);
  for (const button of document.querySelectorAll('#rates [data-rate]')) {
    button.setAttribute('aria-pressed', String(Number(button.dataset.rate) === rate));
  }
}

function setFilter(mode) {
  filterMode = mode;
  for (const button of document.querySelectorAll('#filters [data-filter]')) {
    button.setAttribute('aria-pressed', String(button.dataset.filter === mode));
  }
  frameList.scrollTop = 0;
  paintFrameList();
  revealCurrent();
}

function loadReplay(ready) {
  stop();
  clearHint();
  replay = ready || {analysis: {edition: '', events: [], sessions: [], anomalies: []}, entries: [], origin: 0, seeks: [], skipped: []};
  entries = replay.entries || [];
  follow = createSnapshotFollower(entries);
  play = playIndexes(entries, 'all');
  position = 0;
  playhead = entries[0]?.time ?? 0;
  timeMode = 'relative';
  $('timeMode').textContent = '相对第一帧';
  $('timeMode').setAttribute('aria-pressed', 'false');
  $('clock').dataset.mode = 'relative';
  $('sessionLock').value = 'all';
  fillSessions();
  $('replayControls').disabled = entries.length === 0;
  $('replay').dataset.ready = entries.length ? '1' : '0';
  $('replay').dataset.frames = String(entries.length);
  setFilter('main');
  renderAnalysis();
  paint();
}

$('play').addEventListener('click', () => start(true));
$('resume').addEventListener('click', () => start(false));
$('pause').addEventListener('click', () => { stop(); paint(); });
$('reset').addEventListener('click', () => seekPosition(0, 'auto'));
$('prevFrame').addEventListener('click', () => seekPosition(stepFrame(play, position, -1), 'smooth'));
$('nextFrame').addEventListener('click', () => seekPosition(stepFrame(play, position, 1), 'smooth'));
$('prevKey').addEventListener('click', () => seekPosition(stepKey(entries, play, position, -1), 'smooth'));
$('nextKey').addEventListener('click', () => seekPosition(stepKey(entries, play, position, 1), 'smooth'));
$('scrub').addEventListener('input', () => seekPosition(Number($('scrub').value), 'auto'));
$('sessionLock').addEventListener('change', () => {
  play = playIndexes(entries, $('sessionLock').value);
  seekPosition(0, 'auto');
});
for (const button of document.querySelectorAll('#rates [data-rate]')) {
  button.addEventListener('click', () => setRate(button.dataset.rate));
}
$('customRate').addEventListener('change', () => setRate($('customRate').value));
$('timeMode').addEventListener('click', () => {
  timeMode = timeMode === 'relative' ? 'log' : 'relative';
  $('timeMode').textContent = timeMode === 'relative' ? '相对第一帧' : '原始日志时间';
  $('timeMode').setAttribute('aria-pressed', String(timeMode === 'log'));
  paint();
});
for (const button of document.querySelectorAll('#filters [data-filter]')) {
  button.addEventListener('click', () => setFilter(button.dataset.filter));
}

let worker = null;
function analysisWorker() {
  if (!worker) worker = new Worker('/gbt27930-worker.mjs', {type: 'module'});
  return worker;
}
function parseLog(file, jobId) {
  const job = analysisWorker();
  return new Promise((resolve, reject) => {
    const finish = (event) => {
      if (event.data?.jobId !== jobId) return;
      cleanup();
      if (event.data.type === 'error') reject(new Error(event.data.message || '解析失败'));
      else resolve(event.data);
    };
    const fail = () => {
      cleanup();
      reject(new Error('解析线程启动失败'));
    };
    function cleanup() {
      job.removeEventListener('message', finish);
      job.removeEventListener('error', fail);
    }
    job.addEventListener('message', finish);
    job.addEventListener('error', fail);
    job.postMessage({file, jobId});
  });
}
$('eventDetails').addEventListener('toggle', () => renderEvents(replay?.analysis?.events || []));
$('logFile').addEventListener('change', async () => {
  const token = ++generation;
  const file = $('logFile').files?.[0];
  if (!file) return;
  stop();
  $('fileNote').textContent = `${file.name} · 仅在当前浏览器解析`;
  $('emptyNote').hidden = true;
  $('fdNote').hidden = true;
  let parsed;
  try {
    parsed = await parseLog(file, token);
  } catch (error) {
    if (token !== generation) return;
    $('emptyNote').hidden = false;
    $('emptyNote').textContent = error.message || '解析失败';
    loadReplay(null);
    return;
  }
  if (token !== generation) return;
  const note = $('emptyNote');
  const fd = $('fdNote');
  if (!parsed.frameCount) {
    note.hidden = false;
    note.textContent = parsed.header
      ? '识别到 ZLG CANTest 表头，但没有读出数据帧。'
      : '未读出数据帧。这份文件既不是可解析的经典 ASC 或 BLF，也不是 ZLG CANTest 导出。';
  } else {
    note.hidden = !parsed.header;
    note.textContent = parsed.header ? parsed.unitNote : '';
  }
  if (parsed.fdLines?.length) {
    fd.hidden = false;
    fd.textContent = `识别到 ${parsed.fdLines.length} 行 CAN FD，不作为 27930 解码成功。也可先到格式转换页。`;
  }
  loadReplay(parsed.replay);
});

paint();
