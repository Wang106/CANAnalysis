export const $ = id => document.getElementById(id);
export const el = (tag, cls, text) => { const e=document.createElement(tag); if(cls)e.className=cls; if(text!=null)e.textContent=text; return e; };
export const escapeHtml = value => String(value == null ? '' : value).replace(/[&<>"']/g, ch=>({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
}[ch]));
export const WORK_BUDGET_MS = 8;
export const workNow = ()=>performance.now();
export const shouldYield = start=>workNow()-start>=WORK_BUDGET_MS;
export const queueWork = fn=>setTimeout(fn,0);
export const nextPaint = ()=>new Promise(resolve=>requestAnimationFrame(()=>resolve()));

export function debounce(fn, wait){
  let timer=null;
  return function(...args){
    clearTimeout(timer);
    timer=setTimeout(()=>fn.apply(this,args),wait);
  };
}
export function rafThrottle(fn){
  let queued=false, lastArgs=null, lastThis=null;
  return function(...args){
    lastArgs=args; lastThis=this;
    if(queued) return;
    queued=true;
    requestAnimationFrame(()=>{
      queued=false;
      const callArgs=lastArgs, callThis=lastThis;
      lastArgs=lastThis=null;
      fn.apply(callThis,callArgs);
    });
  };
}
