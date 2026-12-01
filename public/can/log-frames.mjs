import {readBLF} from '../converters/blf.mjs';
import {isZlgCanTestHeader} from './zlg-header.mjs';
import {readClassicAsc} from './j1939.mjs';

const LOGG = [0x4c, 0x4f, 0x47, 0x47];
const SAMPLE_BYTES = 256 * 1024;

export async function sniffLog(blob) {
  const size = Number(blob?.size) || 0;
  const head = new Uint8Array(await blob.slice(0, Math.min(4, size)).arrayBuffer());
  if (head.length === 4 && LOGG.every((byte, index) => head[index] === byte)) return 'blf';
  return 'text';
}

// Look only at the leading lines. A ZLG export announces itself with the
// CANTest header and is rejected. An ASC log has a data row. The chosen
// parser then runs once, and it is never the ZLG parser.
export function classifyText(text) {
  const sample = String(text);
  const limit = Math.min(sample.length, SAMPLE_BYTES);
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

function unsupportedZlg() {
  const error = new Error('这一页只读取 ASC 和 BLF，不读取 ZLG 文本。');
  error.code = 'zlg-unsupported';
  return error;
}

function decodeSample(bytes, encoding) {
  try {
    return new TextDecoder(encoding).decode(bytes);
  } catch {
    return '';
  }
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
  return {format: 'blf', frames, skipped: [], fdLines};
}

export async function readTextLog(text) {
  if (classifyText(text) === 'zlg') throw unsupportedZlg();
  const parsed = readClassicAsc(text);
  return {format: 'asc', frames: parsed.frames, skipped: parsed.skipped, fdLines: parsed.fdLines};
}

function textEncoding(sample) {
  if (sample.length >= 2 && sample[0] === 0xff && sample[1] === 0xfe) return 'utf-16le';
  if (sample.length >= 2 && sample[0] === 0xfe && sample[1] === 0xff) return 'utf-16be';
  return '';
}

export async function readAnalysisLog(file) {
  if (await sniffLog(file) === 'blf') return readBlfLog(file);
  const size = Number(file?.size) || 0;
  const sample = new Uint8Array(await file.slice(0, Math.min(size, SAMPLE_BYTES)).arrayBuffer());
  const utf16 = textEncoding(sample);
  // GB18030 is checked only to reject a CANTest export. It is not parsed.
  const candidates = utf16 ? [utf16] : ['utf-8', 'gb18030'];
  for (const encoding of candidates) {
    if (classifyText(decodeSample(sample, encoding)) === 'zlg') throw unsupportedZlg();
  }
  const text = utf16 ? new TextDecoder(utf16).decode(await file.arrayBuffer()) : await file.text();
  return readTextLog(text);
}
