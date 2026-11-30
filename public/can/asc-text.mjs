const ASC_DATA_RE = /^\s*([0-9]+\.?[0-9]*(?:[eE][-+]?[0-9]+)?)\s+(\d+)\s+([0-9A-Fa-f]+)([xX]?)\s+(Rx|Tx)\s+(\S+)\s+(\d+)\s*(.*)$/;

// Vector ASC CAN FD: time CANFD channel Rx|Tx id[x] [optional flag] brs esi dlc length data...
export function parseAscCanFdLine(line) {
  const tokens = String(line).replace(/\r$/, '').trim().split(/\s+/);
  if (!/^CANFD$/i.test(tokens[1] || '')) return null;
  const time = Number(tokens[0]);
  if (tokens.length < 8 || !Number.isFinite(time) || !/^\d+$/.test(tokens[2] || '') || !/^(Rx|Tx)$/i.test(tokens[3] || '')) return {kind: 'fd-invalid'};
  let index = 5;
  if (!/^[01]$/.test(tokens[index] || '')) index += 1;
  const idText = tokens[4] || '';
  const length = Number(tokens[index + 3]);
  const dlcToken = tokens[index + 2] || '';
  if (!/^[0-9a-f]+$/i.test(idText.replace(/x$/i, '')) || !/^[0-9a-f]+$/i.test(dlcToken) || !Number.isInteger(length) || length < 0 || length > 64) return {kind: 'fd-invalid'};
  const bytes = [];
  const data = tokens.slice(index + 4);
  for (let cursor = 0; cursor < length; cursor += 1) {
    const token = data[cursor];
    if (!token || !/^[0-9a-f]{1,2}$/i.test(token)) return {kind: 'fd-invalid'};
    bytes.push(Number.parseInt(token, 16));
  }
  return {
    kind: 'fd',
    time,
    channel: tokens[2],
    id: Number.parseInt(idText.replace(/x$/i, ''), 16),
    extended: /x$/i.test(idText),
    direction: /^tx$/i.test(tokens[3]) ? 'Tx' : 'Rx',
    rx: /^rx$/i.test(tokens[3]),
    dlc: bytes.length,
    bytes,
  };
}

export function parseClassicAscDataLine(line) {
  const match = String(line).replace(/\r$/, '').match(ASC_DATA_RE);
  if (!match) return null;
  const time = Number(match[1]);
  if (!Number.isFinite(time)) return null;
  const frameType = match[6].toLowerCase();
  const dlc = Number(match[7]);
  const id = parseInt(match[3], 16);
  if (frameType !== 'd' || !Number.isFinite(id) || dlc <= 0 || dlc > 64) return {kind: 'rejected'};
  const bytes = [];
  for (const token of (match[8] || '').split(/\s+/)) {
    if (/^[0-9A-Fa-f]{1,2}$/.test(token) && bytes.length < dlc) bytes.push(parseInt(token, 16));
  }
  if (bytes.length !== dlc) return {kind: 'rejected'};
  return {
    kind: 'data',
    time,
    channel: match[2],
    id,
    extended: match[4].toLowerCase() === 'x',
    direction: match[5],
    rx: match[5] === 'Rx',
    dlc,
    bytes,
  };
}
