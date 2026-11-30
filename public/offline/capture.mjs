import {workNow, shouldYield, queueWork} from './runtime.mjs';
/* ---------- ASC parser (async chunked, 可取消) ---------- */
const ASC_BUFFER_FRAMES = 8192;
export function createASCCollector(){
  const sources = {};
  const sourceOrder = [];
  let totalMessages=0, rejectedFrames=0, fdFrames=0;
  function flushEntry(entry){
    if(!entry.times.length) return;
    entry.timeBlocks.push(Float64Array.from(entry.times));
    entry.dataBlocks.push(Uint8Array.from(entry.data));
    entry.times.length=0;
    entry.data.length=0;
  }
  function addFrame(frame){
    const t=frame.time;
    const channel=String(frame.channel);
    const realId=frame.id;
    const isExt=!!frame.extended;
    const direction=frame.direction;
    const dlc=frame.dlc;
    const bytes=frame.bytes;
    const sourceKey=channel+'_'+direction;
    let source=sources[sourceKey];
    if(!source){
      source={key:sourceKey,channel,direction,label:`通道 ${channel} · ${direction}`,
              map:{},idOrder:[],totalMessages:0,tMin:Infinity,tMax:-Infinity,rejectedFrames:0};
      sources[sourceKey]=source;
      sourceOrder.push(sourceKey);
    }
    const key=realId+'_'+(isExt?'x':'s');
    let entry=source.map[key];
    if(!entry){
      entry={times:[],data:[],timeBlocks:[],dataBlocks:[],count:0,dlc,isExt,realId};
      source.map[key]=entry; source.idOrder.push(key);
    }else if(entry.dlc!==dlc){
      source.rejectedFrames++; rejectedFrames++; return;
    }
    entry.data.push(...bytes);
    entry.times.push(t);
    entry.count++;
    if(entry.times.length>=ASC_BUFFER_FRAMES) flushEntry(entry);
    if(t<source.tMin) source.tMin=t;
    if(t>source.tMax) source.tMax=t;
    source.totalMessages++;
    totalMessages++;
  }
  function addLine(line){
    if(!line || !String(line).trim()) return;
    const fd=window.__canCodec.parseAscCanFdLine(line);
    if(fd){
      fdFrames++;
      if(fd.kind!=='fd'){ rejectedFrames++; return; }
      addFrame(fd);
      return;
    }
    const parsed=window.__canCodec.parseClassicAscDataLine(line);
    if(!parsed) return;
    if(parsed.kind!=='data'){ rejectedFrames++; return; }
    addFrame(parsed);
  }
  return {sources,sourceOrder,addLine,addFrame,flushEntry,noteFd(){fdFrames++;},
          get totalMessages(){return totalMessages;},get rejectedFrames(){return rejectedFrames;},get fdFrames(){return fdFrames;}};
}
export function finalizeASC(collector, isCancelled){
  return new Promise(resolve=>{
    let sourceIndex=0, entryIndex=0, copyState=null;
    function finalize(){
      if(isCancelled && isCancelled()){ resolve({cancelled:true}); return; }
      const started=workNow();
      while(sourceIndex<collector.sourceOrder.length&&!shouldYield(started)){
        const source=collector.sources[collector.sourceOrder[sourceIndex]];
        if(entryIndex>=source.idOrder.length){ sourceIndex++; entryIndex=0; continue; }
        if(!copyState){
          const entry=source.map[source.idOrder[entryIndex]];
          collector.flushEntry(entry);
          copyState={entry,times:new Float64Array(entry.count),data:new Uint8Array(entry.count*entry.dlc),
                     blockIndex:0,timeOffset:0,dataOffset:0};
        }
        while(copyState.blockIndex<copyState.entry.timeBlocks.length&&!shouldYield(started)){
          const tb=copyState.entry.timeBlocks[copyState.blockIndex];
          const db=copyState.entry.dataBlocks[copyState.blockIndex];
          copyState.times.set(tb,copyState.timeOffset);
          copyState.data.set(db,copyState.dataOffset);
          copyState.timeOffset+=tb.length;
          copyState.dataOffset+=db.length;
          copyState.blockIndex++;
        }
        if(copyState.blockIndex>=copyState.entry.timeBlocks.length){
          const entry=copyState.entry;
          entry.times=copyState.times; entry.data=copyState.data; entry.count=entry.times.length;
          delete entry.timeBlocks; delete entry.dataBlocks;
          copyState=null; entryIndex++;
        }
      }
      if(sourceIndex<collector.sourceOrder.length){ queueWork(finalize); return; }
      resolve({sources:collector.sources,sourceOrder:collector.sourceOrder,
               totalMessages:collector.totalMessages,rejectedFrames:collector.rejectedFrames,fdFrames:collector.fdFrames});
    }
    finalize();
  });
}
export async function parseASC(text, onProgress, isCancelled){
  const total=text.length;
  const collector=createASCCollector();
  let pos=0;
  while(pos<=total){
    if(isCancelled&&isCancelled()) return {cancelled:true};
    const started=workNow();
    do{
      const nl=text.indexOf('\n',pos);
      const end=nl<0?total:nl;
      collector.addLine(text.slice(pos,end));
      pos=nl<0?total+1:nl+1;
    }while(pos<=total&&!shouldYield(started));
    if(onProgress) onProgress(Math.min(pos,total)/(total||1));
    if(pos<=total) await new Promise(resolve=>queueWork(resolve));
  }
  return finalizeASC(collector,isCancelled);
}
export function readBlobBuffer(blob){
  if(blob&&typeof blob.arrayBuffer==='function') return blob.arrayBuffer();
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result);
    reader.onerror=()=>reject(reader.error||new Error('文件切片读取失败'));
    reader.readAsArrayBuffer(blob);
  });
}
export async function parseASCFile(file, onProgress, isCancelled, chunkBytes){
  const size=file&&Number(file.size)||0;
  const chunkSize=Math.max(32,chunkBytes||2*1024*1024);
  const collector=createASCCollector();
  const decoder=new TextDecoder('utf-8');
  let offset=0,carry='';
  while(offset<size){
    if(isCancelled&&isCancelled()) return {cancelled:true};
    const end=Math.min(offset+chunkSize,size);
    const bytes=new Uint8Array(await readBlobBuffer(file.slice(offset,end)));
    const text=carry+decoder.decode(bytes,{stream:end<size});
    let pos=0;
    while(pos<text.length){
      const started=workNow();
      let nl;
      do{
        nl=text.indexOf('\n',pos);
        if(nl<0) break;
        collector.addLine(text.slice(pos,nl));
        pos=nl+1;
      }while(pos<text.length&&!shouldYield(started));
      if(nl<0) break;
      if(pos<text.length) await new Promise(resolve=>queueWork(resolve));
      if(isCancelled&&isCancelled()) return {cancelled:true};
    }
    carry=text.slice(pos);
    offset=end;
    if(onProgress) onProgress(offset/(size||1));
    await new Promise(resolve=>queueWork(resolve));
  }
  carry+=decoder.decode();
  if(carry) collector.addLine(carry);
  if(onProgress) onProgress(1);
  return finalizeASC(collector,isCancelled);
}


export async function parseBlfFile(file, onProgress, isCancelled){
  const collector=createASCCollector();
  let index=0;
  for await(const frame of window.__canLog.readBLF(file,{progress:onProgress})){
    if(isCancelled&&isCancelled()) return {cancelled:true};
    index++;
    if(frame.remote){ continue; }
    if(frame.fd) collector.noteFd();
    collector.addFrame({
      time:frame.time, channel:frame.channel, direction:frame.rx?'Rx':'Tx',
      id:frame.id, extended:frame.extended, dlc:frame.data.length, bytes:[...frame.data],
    });
    if(index%2000===0) await new Promise(resolve=>queueWork(resolve));
  }
  if(onProgress) onProgress(1);
  return finalizeASC(collector, isCancelled);
}
export async function isBlfFile(file){
  const head=new Uint8Array(await readBlobBuffer(file.slice(0,4)));
  return head.length===4&&head[0]===0x4c&&head[1]===0x4f&&head[2]===0x47&&head[3]===0x47;
}
