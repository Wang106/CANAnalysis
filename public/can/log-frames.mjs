import {readBLF} from '../converters/blf.mjs';
import {isZlgCanTestHeader, parseZlgCanTest} from './zlg-text.mjs';
import {readClassicAsc} from './j1939.mjs';

const LOGG = [0x4c, 0x4f, 0x47, 0x47];

export async function sniffLog(blob) {
  const size = Number(blob?.size) || 0;
  const head = new Uint8Array(await blob.slice(0, Math.min(4, size)).arrayBuffer());
  if (head.length === 4 && LOGG.every((byte, index) => head[index] === byte)) return 'blf';
  return 'text';
}

// Look only at the leading lines. A ZLG export announces itself with the
// CANTest header; an ASC log has a data row. The chosen parser then runs once.
export function classifyText(text) {
  const sample = String(text);
  const limit = Math.min(sample.length, 256 * 1024);
  let offset = 0;
  while (offset < limit) {
    const newline = sample.indexOf('\n', offset);
    const end = newline < 0 || newline > limit ? limit : newline;
    const line = sample.slice(offset, end).replace(/\r$/, '').replace(/^\uFEFF/, '').trim();
    offset = newline < 0 ? sample.length : newline + 1;
    if (!line || line.startsWith('//') || line.startsWith(';') || /^(date|base|Begin|End|no internal)\b/i.test(line)) continue;
    if (isZlgCanTestHeader(line)) return 'zlg';
    if (/^\d/.test(line) || /\bCANFD\b/i.test(line)) return 'asc';
  }
  return 'asc';
}

async function readBlfLog(blob) {
  const frames = [];
  const fdLines = [];
  let index = 0;
  for await (const frame of readBLF(blob)) {
    index += 1;
    if (frame.remote) continue;
    if (frame.fd) {
      fdLines.push(index);
      continue;
    }
    frames.push({
      time: frame.time,
      id: frame.id,
      data: [...frame.data],
      extended: frame.extended,
      direction: frame.rx ? 'Rx' : 'Tx',
      rx: frame.rx,
      sourceLine: index,
      fd: false,
    });
  }
  return {format: 'blf', frames, skipped: [], fdLines, header: false, unitNote: ''};
}

export async function readTextLog(text, {zlg = false} = {}) {
  const format = classifyText(text);
  if (format === 'zlg') {
    if (!zlg) {
      const error = new Error('这一页只读取 ASC 和 BLF，不读取 ZLG 文本。');
      error.code = 'zlg-unsupported';
      throw error;
    }
    const parsed = parseZlgCanTest(text);
    return {format: 'zlg', frames: parsed.frames, skipped: parsed.skipped, fdLines: [], header: parsed.header, unitNote: parsed.unitNote};
  }
  const parsed = readClassicAsc(text);
  return {format: 'asc', frames: parsed.frames, skipped: parsed.skipped, fdLines: parsed.fdLines, header: false, unitNote: ''};
}

export async function readAnalysisLog(file, options = {}) {
  if (await sniffLog(file) === 'blf') return readBlfLog(file);
  return readTextLog(await file.text(), options);
}
