import {decodePhysical, rawBits, signalFitsDlc} from '../can/codec.mjs';
import {parseDBC as parseDbcDocument} from '../can/dbc-parse.mjs';

export {signalFitsDlc};

export function parseDBC(text){
  const parsed=parseDbcDocument(text);
  if(!parsed.messages.size||!parsed.signals.length)throw Error('DBC 中未找到可解析的报文和信号');
  return parsed;
}

function pickSignal(signal){
  return {startBit:signal.startBit,length:signal.length,byteOrder:signal.byteOrder,isSigned:signal.isSigned,factor:signal.factor,offset:signal.offset,floatType:signal.floatType||0};
}

export function serializableSignal(signal){
  return {...pickSignal(signal),key:signal.key,name:signal.name,messageKey:signal.messageKey,messageId:signal.messageId,messageExtended:signal.messageExtended,messageName:signal.messageName,unit:signal.unit||'',muxValue:signal.muxValue,multiplexer:signal.multiplexer?{...signal.multiplexer}:null,precisionUnsupported:!!signal.precisionUnsupported};
}

export function decodeSignal(data,signal){
  return decodePhysical(data,signal);
}

export function signalActive(data,signal){
  if(signal.muxValue===null||signal.muxValue===undefined)return true;
  if(!signal.multiplexer||!signalFitsDlc(signal.multiplexer,data.length))return false;
  return Number(rawBits(data,signal.multiplexer))===signal.muxValue;
}
