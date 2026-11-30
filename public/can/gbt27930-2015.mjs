import {decodeFields, appendAnalysisHints} from './gbt27930-2015-fields.mjs';
import {framesFromClassicAsc} from './j1939.mjs';
export {framesFromClassicAsc};

// Offline GB/T 27930-2015 identification. Lengths, priorities and bit fields follow
// a checked reading of the 2015 message tables (see docs/gbt27930-2015.md). The
// standard text is not copied into this repository. This is not a conformance claim.
// 2011 and 2023 layouts are intentionally absent.

const CHARGER = 0x56;
const BMS = 0xF4;

const MESSAGES = [
  {code: 'CHM', name: '充电机握手', pgn: 0x2600, stage: '握手', length: 3, priority: 6, periodMs: 250, source: CHARGER, timeoutMs: 5000},
  {code: 'BHM', name: 'BMS握手', pgn: 0x2700, stage: '握手', length: 2, priority: 6, periodMs: 250, source: BMS, timeoutMs: 5000},
  {code: 'CRM', name: '充电机辨识', pgn: 0x0100, stage: '辨识', length: 8, priority: 6, periodMs: 250, source: CHARGER, timeoutMs: 5000},
  {code: 'CTS', name: '充电机时间同步', pgn: 0x0700, stage: '参数配置', length: 7, priority: 6, periodMs: 500, source: CHARGER, timeoutMs: 5000},
  {code: 'CML', name: '充电机最大输出能力', pgn: 0x0800, stage: '参数配置', length: 8, priority: 6, periodMs: 250, source: CHARGER, timeoutMs: 5000},
  {code: 'BRO', name: 'BMS充电准备就绪', pgn: 0x0900, stage: '参数配置', length: 1, priority: 4, periodMs: 250, source: BMS, timeoutMs: 5000},
  {code: 'CRO', name: '充电机输出准备就绪', pgn: 0x0a00, stage: '参数配置', length: 1, priority: 4, periodMs: 250, source: CHARGER, timeoutMs: 5000},
  {code: 'BCL', name: '电池充电需求', pgn: 0x1000, stage: '充电', length: 5, priority: 6, periodMs: 50, source: BMS, timeoutMs: 1000},
  {code: 'CCS', name: '充电机充电状态', pgn: 0x1200, stage: '充电', length: 7, lengths: [7, 8], priority: 6, periodMs: 50, source: CHARGER, timeoutMs: 1000},
  {code: 'BSM', name: '动力蓄电池状态信息', pgn: 0x1300, stage: '充电', length: 7, priority: 6, periodMs: 250, source: BMS},
  {code: 'BST', name: 'BMS中止充电', pgn: 0x1900, stage: '充电', length: 4, priority: 4, periodMs: 10, source: BMS},
  {code: 'CST', name: '充电机中止充电', pgn: 0x1a00, stage: '充电', length: 4, priority: 4, periodMs: 10, source: CHARGER},
  {code: 'BSD', name: 'BMS统计数据', pgn: 0x1c00, stage: '结束', length: 7, priority: 6, periodMs: 250, source: BMS, timeoutMs: 5000},
  {code: 'CSD', name: '充电机统计数据', pgn: 0x1d00, stage: '结束', length: 8, priority: 6, periodMs: 250, source: CHARGER, timeoutMs: 5000},
  {code: 'BEM', name: 'BMS错误报文', pgn: 0x1e00, stage: '错误', length: 4, priority: 2, periodMs: 250, source: BMS},
  {code: 'CEM', name: '充电机错误报文', pgn: 0x1f00, stage: '错误', length: 4, priority: 2, periodMs: 250, source: CHARGER},
  {code: 'BCP', name: '动力蓄电池充电参数', pgn: 0x0600, stage: '参数配置', length: 13, priority: 7, periodMs: 500, source: BMS, timeoutMs: 5000, transport: true},
  {code: 'BCS', name: '电池充电总状态', pgn: 0x1100, stage: '充电', length: 9, priority: 7, periodMs: 250, source: BMS, timeoutMs: 5000, transport: true},
  {code: 'BRM', name: 'BMS和车辆辨识', pgn: 0x0200, stage: '辨识', length: 49, lengths: [41, 49], priority: 7, periodMs: 250, source: BMS, timeoutMs: 5000, transport: true},
  {code: 'BMV', name: '单体动力蓄电池电压', pgn: 0x1500, stage: '充电', length: null, periodMs: 10000, source: BMS, unsupported: true},
  {code: 'BMT', name: '动力蓄电池温度', pgn: 0x1600, stage: '充电', length: null, periodMs: 10000, source: BMS, unsupported: true},
  {code: 'BSP', name: '动力蓄电池预留报文', pgn: 0x1700, stage: '充电', length: null, periodMs: 10000, source: BMS, unsupported: true},
];

export const GBT27930_COVERAGE = {
  edition: 'GB/T 27930-2015',
  offline: true,
  certification: false,
  sources: [
    'https://std.samr.gov.cn/gb/search/gbDetailed?id=71F772D80B0CD3A7E05397BE0A0AB82A',
    'https://canfd.net/gbt27930.html',
    'https://github.com/MisakaMikoto128/GBT27930-Sim/blob/main/charger/protocol_tables.py',
  ],
  decodedSingleFrame: ['CHM', 'BHM', 'CRM', 'CTS', 'CML', 'BRO', 'CRO', 'BCL', 'CCS', 'BSM', 'BST', 'CST', 'BSD', 'CSD', 'BEM', 'CEM'],
  decodedAfterTransport: ['BCP', 'BCS', 'BRM'],
  identifiedWithoutFieldDecode: [],
  unsupported: ['BMV', 'BMT', 'BSP', 'GB/T 27930-2011', 'GB/T 27930-2023'],
};

function u16(data, offset) {
  return data[offset] | (data[offset + 1] << 8);
}

function scaled(data, offset, length, scale, bias) {
  let raw = 0;
  for (let index = 0; index < length; index++) raw += data[offset + index] * (256 ** index);
  const value = raw * scale + bias;
  if (scale >= 1) return value;
  const places = Math.round(-Math.log10(scale));
  return Number(value.toFixed(places));
}

import {analyzeWithEdition} from './gbt27930-session.mjs';

function readyText(value) {
  if (value === 0x00) return '未完成';
  if (value === 0xaa) return '完成';
  if (value === 0xff) return '无效';
  return '未定义';
}

const SIMPLE_DECODERS = {
  BHM: (data) => [{name: '最高允许充电总电压', value: scaled(data, 0, 2, 0.1, 0), unit: 'V'}],
  CRM: (data) => [
    {name: '辨识结果', value: data[0] === 0xaa ? '成功' : data[0] === 0x00 ? '未成功' : '未定义', raw: data[0]},
    {name: '充电机编号', value: scaled(data, 1, 4, 1, 0)},
  ],
  CML: (data) => [
    {name: '最高输出电压', value: scaled(data, 0, 2, 0.1, 0), unit: 'V'},
    {name: '最低输出电压', value: scaled(data, 2, 2, 0.1, 0), unit: 'V'},
    {name: '最大输出电流', value: scaled(data, 4, 2, 0.1, -400), unit: 'A'},
    {name: '最小输出电流', value: scaled(data, 6, 2, 0.1, -400), unit: 'A'},
  ],
  BRO: (data) => [{name: '准备状态', value: readyText(data[0]), raw: data[0]}],
  CRO: (data) => [{name: '准备状态', value: readyText(data[0]), raw: data[0]}],
  BCL: (data) => [
    {name: '电压需求', value: scaled(data, 0, 2, 0.1, 0), unit: 'V'},
    {name: '电流需求', value: scaled(data, 2, 2, 0.1, -400), unit: 'A'},
    {name: '充电模式', value: data[4] === 0x01 ? '恒压' : data[4] === 0x02 ? '恒流' : '未定义', raw: data[4]},
  ],
  BSD: (data) => [
    {name: '中止荷电状态', value: data[0], unit: '%'},
    {name: '单体最低电压', value: scaled(data, 1, 2, 0.01, 0), unit: 'V'},
    {name: '单体最高电压', value: scaled(data, 3, 2, 0.01, 0), unit: 'V'},
    {name: '最低温度', value: data[5] - 50, unit: '℃'},
    {name: '最高温度', value: data[6] - 50, unit: '℃'},
  ],
  CSD: (data) => [
    {name: '累计充电时间', value: u16(data, 0), unit: 'min'},
    {name: '输出能量', value: scaled(data, 2, 2, 0.1, 0), unit: 'kW·h'},
    {name: '充电机编号', value: scaled(data, 4, 4, 1, 1)},
  ],
  BCP: (data) => [
    {name: '单体最高允许充电电压', value: scaled(data, 0, 2, 0.01, 0), unit: 'V'},
    {name: '最高允许充电电流', value: scaled(data, 2, 2, 0.1, -400), unit: 'A'},
    {name: '标称总能量', value: scaled(data, 4, 2, 0.1, 0), unit: 'kW·h'},
    {name: '最高允许充电总电压', value: scaled(data, 6, 2, 0.1, 0), unit: 'V'},
    {name: '最高允许温度', value: data[8] - 50, unit: '℃'},
    {name: '荷电状态', value: scaled(data, 9, 2, 0.1, 0), unit: '%'},
    {name: '当前电池电压', value: scaled(data, 11, 2, 0.1, 0), unit: 'V'},
  ],
  BCS: (data) => {
    const packed = u16(data, 4);
    return [
      {name: '充电电压测量值', value: scaled(data, 0, 2, 0.1, 0), unit: 'V'},
      {name: '充电电流测量值', value: scaled(data, 2, 2, 0.1, -400), unit: 'A'},
      {name: '最高单体电压', value: Number(((packed & 0x0fff) * 0.01).toFixed(2)), unit: 'V'},
      {name: '最高单体组号', value: packed >>> 12},
      {name: '荷电状态', value: data[6], unit: '%'},
      {name: '预估剩余充电时间', value: u16(data, 7), unit: 'min'},
    ];
  },
};

function decodePayload(message, data, memory) {
  const detailed = decodeFields(message, data, memory);
  if (detailed) return detailed;
  const simple = SIMPLE_DECODERS[message.code];
  return simple ? simple(data, memory) : [];
}

export const edition2015 = {
  id: '2015',
  coverage: GBT27930_COVERAGE,
  messages: MESSAGES,
  decode: decodePayload,
  hints: appendAnalysisHints,
  gaps: [{code: 'BCL', limitMs: 1000}, {code: 'CCS', limitMs: 1000}],
  mainAddresses: [0x56, 0xf4],
  stopCodes: ['BST', 'CST', 'BEM', 'CEM'],
  endCodes: ['BSD', 'CSD'],
};

export function analyze27930(frames, options = {}) {
  const requested = options.edition ?? '2015';
  if (requested !== '2015' && requested !== 'GB/T 27930-2015') throw new Error('GB/T 27930 版本 ' + requested + ' 尚未实现');
  return analyzeWithEdition(frames, edition2015);
}
