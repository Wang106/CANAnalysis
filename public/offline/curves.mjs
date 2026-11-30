import {workNow, shouldYield, queueWork} from './runtime.mjs';
import {codecBytes, signalFitsDlc, signalIsActiveAt, toPhysical} from './dbc.mjs';
import {state} from './state.mjs';
/* ---------- build series ---------- */
export function buildSeries(sig){
  if(sig.precisionUnsupported) return [];
  const md=state.ascData.map[sig.messageKey];
  if(!md||!signalFitsDlc(sig,md.dlc)) return [];
  const n=md.times.length;
  const out=[];
  const dlc=md.dlc;
  for(let i=0;i<n;i++){
    if(!signalIsActiveAt(sig,md.data,i*dlc,dlc)) continue;
    out.push([md.times[i], toPhysical(codecBytes(md.data, i*dlc, dlc),sig)]);
  }
  return out;
}
/* 分片异步构建序列：让出主线程，保证取消按钮与页面及时响应 */
export function buildSeriesChunked(sig, cb, check, onCancel){
  if(sig.precisionUnsupported){ cb([]); return; }
  const md=state.ascData.map[sig.messageKey];
  if(!md||!signalFitsDlc(sig,md.dlc)){ cb([]); return; }
  const n=md.times.length;
  const out=new Array(n);
  const dlc=md.dlc;
  let i=0, outCount=0;
  function step(){
    if(check && check()){ if(onCancel) onCancel(); return; }
    const started=workNow();
    do{
      if(!signalIsActiveAt(sig,md.data,i*dlc,dlc)) continue;
      out[outCount++]=[md.times[i], toPhysical(codecBytes(md.data, i*dlc, dlc),sig)];
    }while(++i<n&&!shouldYield(started));
    if(i<n){ queueWork(step); }
    else{ out.length=outCount; cb(out); }
  }
  if(!n){ cb([]); return; }
  step();
}

