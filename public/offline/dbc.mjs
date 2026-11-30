import {workNow, shouldYield, queueWork} from './runtime.mjs';
import {state} from './state.mjs';
/* ---------- DBC parser (async chunked, 可取消) ---------- */
export function parseDBC(text, isCancelled, onProgress){
  const accumulator=window.__canCodec.createDbcAccumulator();
  let pos=0;
  const total=text.length;
  return new Promise((resolve,reject)=>{
    function step(){
      if(isCancelled && isCancelled()){ resolve({cancelled:true}); return; }
      const started=workNow();
      try{
        do{
          const nl=text.indexOf('\n',pos);
          const end=nl<0?total:nl;
          accumulator.addLine(text.slice(pos,end));
          pos=nl<0?total+1:nl+1;
        }while(pos<=total&&!shouldYield(started));
      }catch(error){ reject(error); return; }
      if(onProgress) onProgress(Math.min(pos,total)/(total||1));
      if(pos<=total){ queueWork(step); return; }
      try{ resolve(window.__canCodec.offlineDbcView(accumulator.finish())); }
      catch(error){ reject(error); }
    }
    step();
  });
}

/* ---------- raw value extraction ----------
 * DBC standard: byteOrder 0 = Motorola (big-endian), 1 = Intel (little-endian)
 * Intel: startBit = LSB position, bits go startBit, startBit+1, ...
 * Motorola: startBit = MSB position, bits go in decreasing order within byte,
 *           wrapping from bit 0 of byte N to bit 7 of byte N+1
 */
export function codecBytes(data, base, dlc){
  if(data.subarray) return data.subarray(base, base+dlc);
  const out=new Uint8Array(Math.max(0, dlc));
  for(let i=0;i<dlc;i++) out[i]=data[base+i]||0;
  return out;
}
export function extractRawAt(data, base, dlc, sig){
  return window.__canCodec.unsignedRaw(codecBytes(data, base, dlc), sig);
}
export function toPhysical(data, sig){
  return window.__canCodec.decodePhysical(data, sig);
}
export function signalFitsDlc(sig, dlc){
  return window.__canCodec.signalFitsDlc(sig, dlc);
}
export function signalIsActiveAt(sig, data, base, dlc){
  if(sig.muxValue==null) return true;
  const msg=state.dbcData&&state.dbcData.messages[sig.messageKey];
  const muxer=msg&&msg.multiplexer;
  if(!muxer||muxer.precisionUnsupported||!signalFitsDlc(muxer,dlc)) return false;
  return extractRawAt(data,base,dlc,muxer)===sig.muxValue;
}

