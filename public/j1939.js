const $ = (id) => document.getElementById(id);
let current = null;
let worker = null;
const rowHeight = 48;

function hexBytes(bytes) {
  return bytes.map(value => value.toString(16).toUpperCase().padStart(2, '0')).join(' ');
}

function hex(value) {
  return value == null ? '—' : value.toString(16).toUpperCase();
}

function text(value) {
  return value == null || value === '' ? '—' : String(value);
}

function parseNumber(value) {
  const token = value.trim();
  if (!token) return null;
  if (/^0x[0-9a-f]+$/i.test(token) || /[a-f]/i.test(token)) return Number.parseInt(token.replace(/^0x/i, ''), 16);
  if (/^\d+$/.test(token)) return Number(token);
  return null;
}

function address(event) {
  if (event.format === 'PDU2') return `GE ${hex(event.groupExtension)}`;
  if (event.destination == null) return '—';
  return event.destination === 0xff ? '全局 255' : hex(event.destination);
}

function eventRow(event) {
  const row = document.createElement('tr');
  const raw = (event.trace || []).map(frame => `L${frame.sourceLine ?? '—'} ${frame.id.toString(16).toUpperCase()} ${hexBytes(frame.raw)}`).join(' | ');
  const payload = event.status === 'reassembled' ? `载荷 ${hexBytes(event.raw)} | ${raw}` : raw;
  for (const value of [text(event.time), event.pgn == null ? '—' : `${hex(event.pgn)} (${event.pgn})`, text(event.format), hex(event.sa), address(event), event.transport ? `${event.status} ${event.transport}` : event.status, payload]) {
    const cell = document.createElement('td');
    cell.textContent = value;
    row.append(cell);
  }
  row.dataset.status = event.status;
  if (event.pgn != null) row.dataset.pgn = String(event.pgn);
  if (event.sa != null) row.dataset.sa = String(event.sa);
  return row;
}

function padRow(height) {
  const row = document.createElement('tr');
  const cell = document.createElement('td');
  cell.colSpan = 7;
  cell.style.height = `${height}px`;
  cell.style.padding = '0';
  cell.style.border = '0';
  row.append(cell);
  return row;
}

function render() {
  if (!current) return;
  const pgn = parseNumber($('pgnFilter').value);
  const sa = parseNumber($('saFilter').value);
  const events = current.result.events.filter(event => (pgn == null || event.pgn === pgn) && (sa == null || event.sa === sa));
  const summary = $('summary');
  summary.hidden = false;
  summary.replaceChildren();
  for (const item of [current.result.edition, '离线', `显示 ${events.length} 条`, `CAN FD ${current.fdLines.length} 行`]) {
    const node = document.createElement('span');
    node.textContent = item;
    summary.append(node);
  }
  const table = $('events');
  const wrap = $('eventScroll');
  const body = table.querySelector('tbody');
  table.hidden = events.length === 0;
  wrap.dataset.count = String(events.length);
  const paintAll = () => {
    body.replaceChildren();
    for (const event of events) body.append(eventRow(event));
  };
  if (events.length <= 80) {
    wrap.onscroll = null;
    paintAll();
  } else {
    const paint = () => {
      const height = wrap.clientHeight || 480;
      const start = Math.max(0, Math.floor(wrap.scrollTop / rowHeight) - 4);
      const end = Math.min(events.length, start + Math.ceil(height / rowHeight) + 8);
      body.replaceChildren();
      if (start) body.append(padRow(start * rowHeight));
      for (let index = start; index < end; index += 1) body.append(eventRow(events[index]));
      if (end < events.length) body.append(padRow((events.length - end) * rowHeight));
    };
    wrap.onscroll = paint;
    paint();
  }
  const anomalyBody = $('anomalies').querySelector('tbody');
  anomalyBody.replaceChildren();
  for (const item of current.result.anomalies) {
    const row = document.createElement('tr');
    for (const value of [text(item.time), text(item.code), item.message]) {
      const cell = document.createElement('td');
      cell.textContent = value;
      row.append(cell);
    }
    anomalyBody.append(row);
  }
  $('anomalies').hidden = current.result.anomalies.length === 0;
  const note = $('formatNote');
  if (current.fdLines.length) {
    note.hidden = false;
    note.textContent = `识别到 ${current.fdLines.length} 行 CAN FD，不作为 J1939-21 解码成功。`;
  } else {
    note.hidden = true;
    note.textContent = '';
  }
}

function analysisWorker() {
  if (!worker) worker = new Worker('/j1939-worker.mjs', {type: 'module'});
  return worker;
}

let generation = 0;
$('logFile').addEventListener('change', async () => {
  const file = $('logFile').files?.[0];
  if (!file) return;
  const jobId = ++generation;
  $('fileNote').textContent = `${file.name} · 仅在当前浏览器解析`;
  $('formatNote').hidden = true;
  const job = analysisWorker();
  const parsed = await new Promise((resolve, reject) => {
    const onMessage = (event) => {
      if (event.data?.jobId !== jobId) return;
      job.removeEventListener('message', onMessage);
      if (event.data.type === 'error') reject(new Error(event.data.message || '解析失败'));
      else resolve(event.data);
    };
    job.addEventListener('message', onMessage);
    job.postMessage({file, jobId});
  }).catch((error) => {
    if (jobId !== generation) return null;
    $('formatNote').hidden = false;
    $('formatNote').textContent = error.message || '解析失败';
    return null;
  });
  if (!parsed || jobId !== generation) return;
  current = {result: parsed.result, fdLines: parsed.fdLines || []};
  $('eventScroll').scrollTop = 0;
  render();
});
$('pgnFilter').addEventListener('input', render);
$('saFilter').addEventListener('input', render);
