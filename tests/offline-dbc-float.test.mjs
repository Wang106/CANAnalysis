import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {decodePhysical} from '../public/can/codec.mjs';
import {offlineDbcView, parseDBC} from '../public/can/dbc-parse.mjs';

const dbc = [
  'VERSION ""',
  'BO_ 768 Float32: 8 ECU',
  ' SG_ F32 : 0|32@1+ (1,0) [0|10] "" ECU',
  'BO_ 769 Float64: 8 ECU',
  ' SG_ F64 : 0|64@1+ (2,-1) [0|10] "" ECU',
  'BO_ 770 Wide: 8 ECU',
  ' SG_ Counter64 : 0|64@1+ (1,0) [0|1] "" ECU',
  'SIG_VALTYPE_ 768 F32 : 1;',
  'SIG_VALTYPE_ 769 F64 : 2;',
].join('\n');

const offline = readFileSync('public/offline.html', 'utf8') + readFileSync('public/offline/dbc.mjs', 'utf8');
assert.match(offline, /createDbcAccumulator/);
assert.match(offline, /offlineDbcView/);
assert.match(offline, /function toPhysical\(data, sig\)\{\s*return window\.__canCodec\.decodePhysical\(data, sig\);/);
assert.doesNotMatch(offline, /toPhysical\(raw, sig\)/);
assert.doesNotMatch(offline, /applyScale/);

const view = offlineDbcView(parseDBC(dbc));
const f32 = view.signals.find(signal => signal.name === 'F32');
const f64 = view.signals.find(signal => signal.name === 'F64');
const wide = view.signals.find(signal => signal.name === 'Counter64');
assert.equal(f32.floatType, 1);
assert.equal(f64.floatType, 2);
assert.equal(f32.precisionUnsupported, false);
assert.equal(f64.precisionUnsupported, false);
assert.equal(wide.precisionUnsupported, true);
assert.equal(view.messages['768_s'].realId, 768);
assert.equal(f32.messageId, 768);

const float32 = Uint8Array.of(0x00, 0x00, 0xc0, 0x3f, 0, 0, 0, 0);
const float64 = Uint8Array.of(0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0xf8, 0x3f);
assert.equal(decodePhysical(float32, f32), 1.5);
assert.notEqual(decodePhysical(float32, f32), 0x3fc00000);
assert.equal(decodePhysical(float64, f64), 2);
assert.throws(() => parseDBC('BO_ 1 Bad: 8 E\n SG_ F32 : 0|16@1+ (1,0) [0|1] "" E\nSIG_VALTYPE_ 1 F32 : 1;\n'), /位长度无效/);

console.log('PASS: offline DBC view decodes IEEE floats instead of scaling their bits');
