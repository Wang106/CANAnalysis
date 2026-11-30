import {applyScale, decodePhysical, signalFitsDlc, unsignedRaw} from './codec.mjs';
import {parseDbcFloatTypeLine, parseDbcMessageLine, parseDbcSignalLine, parseDbcValueLine} from './dbc-text.mjs';
import {createDbcAccumulator, offlineDbcView, parseDBC} from './dbc-parse.mjs';
import {parseAscCanFdLine, parseClassicAscDataLine} from './asc-text.mjs';

globalThis.__canCodec = {
  applyScale,
  decodePhysical,
  signalFitsDlc,
  unsignedRaw,
  parseDbcMessageLine,
  parseDbcSignalLine,
  parseDbcValueLine,
  parseDbcFloatTypeLine,
  parseDBC,
  createDbcAccumulator,
  offlineDbcView,
  parseClassicAscDataLine,
  parseAscCanFdLine,
};
