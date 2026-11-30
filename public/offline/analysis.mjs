import {workNow, shouldYield, queueWork} from './runtime.mjs';
/* ---------- stats & analysis ---------- */
export function median(arr){
  if(!arr.length) return 0;
  const s=arr.slice().sort((a,b)=>a-b);
  const m=s.length>>1;
  return s.length&1 ? s[m] : (s[m-1]+s[m])/2;
}
export function computeStats(series, sig){
  if(!series.length) return {count:0};
  let min=Infinity,max=-Infinity,sum=0,outRange=0;
  const first=series[0][1]; let allSame=true;
  for(let k=0;k<series.length;k++){
    const v=series[k][1];
    if(v<min)min=v; if(v>max)max=v; sum+=v;
    if(v!==first) allSame=false;
    if(v<sig.min||v>sig.max) outRange++;
  }
  const mean=sum/series.length;
  let sq=0; for(let k=0;k<series.length;k++){ const d=series[k][1]-mean; sq+=d*d; }
  const std=Math.sqrt(sq/series.length);
  return {count:series.length,min,max,mean,std,outRange,allSame,
          t0:series[0][0],t1:series[series.length-1][0],
          duration:series[series.length-1][0]-series[0][0]};
}
/* 分片异步计算统计：让出主线程，保证取消按钮与页面及时响应 */
export function computeStatsChunked(series, sig, cb, check, onCancel){
  const n=series.length;
  if(!n){ cb({count:0}); return; }
  let idx=0, min=Infinity,max=-Infinity,sum=0,outRange=0;
  const first=series[0][1]; let allSame=true;
  function pass1(){
    if(check && check()){ if(onCancel) onCancel(); return; }
    const started=workNow();
    do{
      const v=series[idx][1];
      if(v<min)min=v; if(v>max)max=v; sum+=v;
      if(v!==first) allSame=false;
      if(v<sig.min||v>sig.max) outRange++;
    }while(++idx<n&&!shouldYield(started));
    if(idx<n){ queueWork(pass1); return; }
    const mean=sum/n;
    idx=0; let sq=0;
    function pass2(){
      if(check && check()){ if(onCancel) onCancel(); return; }
      const started=workNow();
      do{ const d=series[idx][1]-mean; sq+=d*d; }while(++idx<n&&!shouldYield(started));
      if(idx<n){ queueWork(pass2); return; }
      const std=Math.sqrt(sq/n);
      cb({count:n,min,max,mean,std,outRange,allSame,
          t0:series[0][0],t1:series[n-1][0],
          duration:series[n-1][0]-series[0][0]});
    }
    pass2();
  }
  pass1();
}
export function analyzeGaps(md){
  if(!md||md.times.length<4) return null;
  const n=md.times.length;
  const sampleLimit=100000;
  const stride=Math.max(1,Math.ceil((n-1)/sampleLimit));
  const intervals=[];
  for(let i=1;i<n;i+=stride){
    const gap=md.times[i]-md.times[i-1];
    if(gap>0) intervals.push(gap);
  }
  if(!intervals.length) return null;
  const med=median(intervals);
  let maxGap=0,bigGaps=0;
  for(let i=1;i<n;i++){
    const gap=md.times[i]-md.times[i-1];
    if(gap>maxGap) maxGap=gap;
    if(med>0&&gap>med*3) bigGaps++;
  }
  return {med,maxGap,bigGaps,n,sampled:stride>1};
}

