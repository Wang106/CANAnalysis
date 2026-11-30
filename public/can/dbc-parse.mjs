import {parseDbcFloatTypeLine, parseDbcMessageLine, parseDbcSignalLine, parseDbcValueLine} from './dbc-text.mjs';

const messageKey = (id, extended) => id + '_' + (extended ? 'x' : 's');

function finiteOr(value, fallback) {
  return Number.isFinite(value) ? value : fallback;
}

// Shared DBC document parser. SIG_VALTYPE_ is applied after every line so a
// float signal is not left as a scaled integer, and VAL_ tables stay attached
// for the offline page. Callers that need an error on an empty file throw
// themselves; this returns the empty collection so the offline page can clear
// its previous state instead of showing a parse failure.
export function createDbcAccumulator() {
  const messages = new Map();
  const signals = [];
  const floatTypes = new Map();
  const valueTables = [];
  let current = null;
  let finished = null;

  return {
    addLine(sourceLine) {
      finished = null;
      const line = String(sourceLine).replace(/\r$/, '').trim();
      if (!line) return;
      if (line.startsWith('BO_ ')) {
        const message = parseDbcMessageLine(line);
        if (!message) {
          current = null;
          return;
        }
        if (!Number.isSafeInteger(message.encoded)) throw Error('DBC 报文 ID 超出安全范围');
        const key = messageKey(message.id, message.extended);
        current = {
          key,
          id: message.id,
          encoded: message.encoded,
          extended: message.extended,
          realId: message.id,
          isExt: message.extended,
          name: message.name,
          dlc: message.dlc,
          sender: message.sender,
          signals: [],
          signalByName: Object.create(null),
          multiplexer: null,
        };
        messages.set(key, current);
        return;
      }
      if (line.startsWith('SG_ ') && current) {
        const parsed = parseDbcSignalLine(line);
        if (!parsed) return;
        const signal = {
          key: current.key + '::' + parsed.name,
          name: parsed.name,
          messageKey: current.key,
          messageId: current.id,
          encodedMessageId: current.encoded,
          messageExtended: current.extended,
          messageName: current.name,
          mux: parsed.mux,
          isMultiplexer: parsed.isMultiplexer,
          muxValue: parsed.muxValue,
          startBit: parsed.startBit,
          length: parsed.length,
          byteOrder: parsed.byteOrder,
          isSigned: parsed.isSigned,
          factor: finiteOr(parsed.factor, 1),
          offset: finiteOr(parsed.offset, 0),
          min: finiteOr(parsed.min, -Infinity),
          max: finiteOr(parsed.max, Infinity),
          unit: parsed.unit,
          receivers: parsed.receivers,
          floatType: 0,
          valueTable: null,
          precisionUnsupported: false,
          multiplexer: null,
        };
        current.signals.push(signal);
        signals.push(signal);
        if (current.signalByName[signal.name] === undefined) current.signalByName[signal.name] = signal;
        return;
      }
      if (line.startsWith('VAL_ ')) {
        const parsed = parseDbcValueLine(line);
        if (parsed) valueTables.push(parsed);
        return;
      }
      if (line.startsWith('SIG_VALTYPE_ ')) {
        const parsed = parseDbcFloatTypeLine(line);
        if (parsed) floatTypes.set(messageKey(parsed.id, parsed.extended) + '::' + parsed.name, parsed.floatType);
      }
    },
    finish() {
      if (finished) return finished;
      for (const parsed of valueTables) {
        const key = messageKey(parsed.encoded & 0x1fffffff, (parsed.encoded & 0x80000000) !== 0);
        const signal = messages.get(key)?.signalByName[parsed.name];
        if (signal) signal.valueTable = parsed.table;
      }
      for (const signal of signals) {
        signal.floatType = floatTypes.get(signal.key) || 0;
        signal.precisionUnsupported = signal.length > 53 && !signal.floatType;
        if (signal.floatType && signal.length !== (signal.floatType === 1 ? 32 : 64)) {
          throw Error('DBC 浮点信号 ' + signal.name + ' 的位长度无效');
        }
      }
      for (const message of messages.values()) {
        for (const signal of message.signals) {
          if (signal.isMultiplexer && !message.multiplexer) message.multiplexer = signal;
        }
        delete message.signalByName;
      }
      for (const signal of signals) {
        const mux = signal.muxValue === null ? null : messages.get(signal.messageKey)?.multiplexer;
        signal.multiplexer = mux ? {
          name: mux.name,
          startBit: mux.startBit,
          length: mux.length,
          byteOrder: mux.byteOrder,
          isSigned: mux.isSigned,
          factor: mux.factor,
          offset: mux.offset,
          floatType: mux.floatType || 0,
        } : null;
      }
      finished = {messages, signals};
      return finished;
    },
  };
}

export function parseDBC(text) {
  const parser = createDbcAccumulator();
  for (const line of String(text).split('\n')) parser.addLine(line);
  return parser.finish();
}

// Offline charts index messages by object key and still treat messageId as the
// DBC encoded id (extended bit set). The converter keeps the unmasked id.
export function offlineDbcView(parsed) {
  const messages = {};
  for (const message of parsed.messages.values()) {
    message.id = message.encoded;
    messages[message.key] = message;
  }
  for (const signal of parsed.signals) signal.messageId = signal.encodedMessageId;
  return {messages, signals: parsed.signals};
}
