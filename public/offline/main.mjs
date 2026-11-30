import {
  parseDBC, codecBytes, extractRawAt, toPhysical, signalFitsDlc, signalIsActiveAt,
} from './dbc.mjs';
import {
  createASCCollector, finalizeASC, parseASC, parseASCFile, readBlobBuffer, parseBlfFile, isBlfFile,
} from './capture.mjs';
import {buildSeries, buildSeriesChunked} from './curves.mjs';
import {median, computeStats, computeStatsChunked, analyzeGaps} from './analysis.mjs';
import {state} from './state.mjs';
/* ============================================================
 * CAN 信号波形分析工具
 *  - DBC 解析 (BO_/SG_/VAL_/SIG_VALTYPE_)
 *  - ASC 解析 (按ID分组, 紧凑存储)
 *  - 信号提取 (Intel/Motorola 位序, 符号, factor/offset, 枚举)
 *  - 多曲线纵向堆叠, 横轴滚轮同步, 纵轴独立
 *  - 自动分析统计与问题检测
 * ============================================================ */

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e=document.createElement(tag); if(cls)e.className=cls; if(text!=null)e.textContent=text; return e; };
const escapeHtml = value => String(value == null ? '' : value).replace(/[&<>"']/g, ch=>({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
}[ch]));

/* 所有 CPU 密集型任务只连续占用主线程约一帧的一半，随后主动让出控制权。
 * 相比固定“每批 N 条”，时间预算能同时适配快慢不同的电脑与文件内容。 */
const WORK_BUDGET_MS = 8;
const workNow = ()=>performance.now();
const shouldYield = start=>workNow()-start>=WORK_BUDGET_MS;
const queueWork = fn=>setTimeout(fn,0);
const nextPaint = ()=>new Promise(resolve=>requestAnimationFrame(()=>resolve()));
function debounce(fn, wait){
  let timer=null;
  return function(...args){
    clearTimeout(timer);
    timer=setTimeout(()=>fn.apply(this,args),wait);
  };
}
function rafThrottle(fn){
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

let dbcFileName = '';
let ascFileData = null; // {sources, sourceOrder, totalMessages, rejectedFrames}
let ascFileName = '';
let charts = [];        // echarts instances
let yTargetChart = null; // 移动端 Y 范围输入作用于最后点选的曲线
let xAxisChart = null;  // shared x-axis chart at bottom
let syncing = false;
let lastX = {start:0, end:100};
const resizeAllCharts=rafThrottle(()=>{
  charts.forEach(c=>c.resize());
  if(xAxisChart) xAxisChart.resize();
});

/* ---------- file loading ---------- */
function readText(file, onProg){
  return new Promise((resolve,reject)=>{
    const r=new FileReader();
    r.onload=async()=>{
      const buf=new Uint8Array(r.result);
      /* 自动检测编码：先尝试 UTF-8（fatal 模式），失败则回退 GBK（中文 Windows 常见），
         再失败则回退 Latin-1。解决 DBC 文件中 "℃" 等非 ASCII 字符乱码问题。 */
      try{
        resolve(await decodeBytesChunked(buf,'utf-8',true,onProg?p=>onProg(.65+p*.35):null));
      }catch(e){
        try{
          resolve(await decodeBytesChunked(buf,'gbk',false,onProg?p=>onProg(.65+p*.35):null));
        }catch(e2){
          try{ resolve(await decodeBytesChunked(buf,'latin1',false,onProg?p=>onProg(.65+p*.35):null)); }
          catch(e3){ reject(e3); }
        }
      }
    };
    r.onerror=()=>reject(r.error);
    if(onProg) r.onprogress=e=>onProg(e.loaded/(e.total||1)*.65);
    r.readAsArrayBuffer(file);
  });
}
function decodeBytesChunked(bytes, encoding, fatal, onProgress){
  return new Promise((resolve,reject)=>{
    let decoder;
    try{ decoder=new TextDecoder(encoding,{fatal}); }
    catch(error){ reject(error); return; }
    const parts=[];
    const total=bytes.length;
    let offset=0;
    function step(){
      const started=workNow();
      try{
        do{
          const end=Math.min(offset+512*1024,total);
          parts.push(decoder.decode(bytes.subarray(offset,end),{stream:end<total}));
          offset=end;
        }while(offset<total&&!shouldYield(started));
      }catch(error){ reject(error); return; }
      if(onProgress) onProgress(offset/(total||1));
      if(offset<total){ queueWork(step); return; }
      resolve(parts.join(''));
    }
    step();
  });
}
function showLoading(txt, prog){
  $('loadingOverlay').classList.add('show');
  if(txt) $('loadTxt').textContent=txt;
  if(prog!=null) document.querySelector('#progressBar > div').style.width=(prog*100).toFixed(0)+'%';
}
function hideLoading(){ $('loadingOverlay').classList.remove('show'); document.querySelector('#progressBar > div').style.width='0'; }
function toast(msg){
  const t=$('toast'); t.textContent=msg; t.classList.add('show');
  clearTimeout(t._tm); t._tm=setTimeout(()=>t.classList.remove('show'),2200);
}
/* ---------- 长任务管理：输入拦截 + 动画 + 计时 + 取消 + 30s超时 ----------
 * opts.immediate=true 时立即显示动画（不等待500ms）
 * opts.minMs        最短显示时长（毫秒），避免快速动作动画一闪而过 */
let busyState = null;
let busyGen = 0;
function startBusy(text, cancelFn, opts){
  opts = opts || {};
  if(busyState) cleanupBusy();
  const gen = ++busyGen;
  const token = {cancelled:false};
  const ov = $('busyOverlay');
  busyState = {
    gen, token,
    startTime: Date.now(),
    cancelFn,
    minMs: opts.minMs || 0,
    showTimer: opts.immediate ? null : setTimeout(()=>{
      if(busyState && busyState.gen===gen){
        $('busyText').textContent = text;
        $('busyTimer').textContent = '0 s';
        ov.classList.add('show');
      }
    }, 500),
    watchdog: setTimeout(()=>{
      if(busyState && busyState.gen===gen) showBusy30Dialog();
    }, 30000),
    clock: setInterval(()=>{
      if(busyState && busyState.gen===gen) $('busyTimer').textContent = Math.floor((Date.now()-busyState.startTime)/1000)+' s';
    }, 250)
  };
  ov.classList.add('blocking');   // 立即拦截鼠标/滚轮输入
  if(opts.immediate){
    $('busyText').textContent = text;
    $('busyTimer').textContent = '0 s';
    ov.classList.add('show');
  }
  return token;
}
function cleanupBusy(){
  if(!busyState) return;
  clearTimeout(busyState.showTimer);
  clearTimeout(busyState.watchdog);
  clearTimeout(busyState.hideTimer);
  clearInterval(busyState.clock);
  $('busyOverlay').classList.remove('blocking','show');
  $('confirmOverlay').classList.remove('show');
  busy30Open = false;
  busyState = null;
}
function finishBusy(){
  if(!busyState) return;
  const remain = busyState.minMs - (Date.now() - busyState.startTime);
  const gen = busyState.gen;
  if(remain > 0){
    clearTimeout(busyState.hideTimer);
    busyState.hideTimer = setTimeout(()=>{
      if(busyState && busyState.gen===gen) cleanupBusy();
    }, remain);
  } else {
    cleanupBusy();
  }
}
$('busyCancel').onclick=()=>{
  if(!busyState) return;
  busyState.token.cancelled = true;
  const fn = busyState.cancelFn;
  cleanupBusy();
  if(fn) fn('cancel');
  toast('已取消当前动作');
};
/* 30秒确认框：询问是否继续执行（不再自动停止） */
let busy30Open = false;
let confirmAction = null;   // 通用确认框回调（如圆点确认）
function showBusy30Dialog(){
  if(busy30Open || !busyState) return;
  busy30Open = true;
  $('confirmOverlay').classList.add('show');
}
/* 通用确认框：text 为提示内容，yes/no 为确定/取消回调 */
function showConfirmBox(text, yes, no){
  $('busy30Text').textContent = text;
  confirmAction = {yes, no};
  busy30Open = false;
  $('confirmOverlay').classList.add('show');
}
$('busy30Yes').onclick=()=>{
  busy30Open = false;
  $('confirmOverlay').classList.remove('show');
  const a = confirmAction;
  confirmAction = null;
  if(a){ if(a.yes) a.yes(); return; }
  if(busyState){
    clearTimeout(busyState.watchdog);
    busyState.watchdog = setTimeout(()=>{ showBusy30Dialog(); }, 30000);
  }
};
$('busy30No').onclick=()=>{
  busy30Open = false;
  $('confirmOverlay').classList.remove('show');
  const a = confirmAction;
  confirmAction = null;
  if(a){ if(a.no) a.no(); return; }
  $('busyCancel').click();
};
/* 执行期间拦截键盘输入（取消按钮所在遮罩内的按键除外） */
document.addEventListener('keydown',(e)=>{
  if(busyState && !$('busyOverlay').contains(e.target)){ e.preventDefault(); e.stopPropagation(); }
}, true);
function fmtId(realId,isExt){ return '0x'+realId.toString(16).toUpperCase().padStart(isExt?7:3,'0')+(isExt?'x':''); }
function signalHasData(sig){
  const md=state.ascData&&state.ascData.map[sig.messageKey];
  if(!md||sig.precisionUnsupported||!signalFitsDlc(sig,md.dlc)) return false;
  if(sig.muxValue!=null){
    const msg=state.dbcData&&state.dbcData.messages[sig.messageKey];
    if(!msg||!msg.multiplexer) return false;
  }
  return true;
}
function signalUnavailableText(sig){
  if(sig.precisionUnsupported) return '[>53位暂不绘制]';
  const md=state.ascData&&state.ascData.map[sig.messageKey];
  if(md&&!signalFitsDlc(sig,md.dlc)) return '[数据长度不足]';
  if(sig.muxValue!=null){
    const msg=state.dbcData&&state.dbcData.messages[sig.messageKey];
    if(!msg||!msg.multiplexer) return '[缺少复用开关]';
  }
  return '[无数据]';
}

/* ---------- signal list UI ---------- */
function renderSignalList(){
  const list=$('sigList'); list.innerHTML='';
  if(!state.dbcData){ list.innerHTML='<div class="empty-hint">请先加载 DBC 文件</div>'; $('availCount').textContent='0'; return; }
  const q=$('searchInput').value.trim().toLowerCase();
  const msgs=Object.values(state.dbcData.messages).sort((a,b)=>a.realId-b.realId);
  const fragment=document.createDocumentFragment();
  let shown=0;
  for(const msg of msgs){
    let sigs=msg.signals;
    if(q){ sigs=sigs.filter(s=> (s.name+' '+msg.name+' '+fmtId(msg.realId,msg.isExt)).toLowerCase().includes(q)); }
    if(filterEmpty){ sigs=sigs.filter(signalHasData); }
    if(!sigs.length) continue;
    shown+=sigs.length;
    const g=el('div','msg-group');
    g.style.containIntrinsicSize=`auto ${34+sigs.length*28}px`;
    const mt=el('div','mtitle');
    mt.append(
      el('span','arrow','▾'),
      el('span','',msg.name),
      el('span','id',`${fmtId(msg.realId,msg.isExt)} · DLC${msg.dlc}`),
      el('span','cnt',`${sigs.length} 信号`)
    );
    const body=el('div');
    for(const s of sigs){
      const has = signalHasData(s);
      const it=el('div','sig-item'+(has?' hasdata':''));
      const cb=document.createElement('input'); cb.type='checkbox'; cb.dataset.key=s.messageKey+'::'+s.name;
      if(selectedSet.has(cb.dataset.key)) cb.checked=true;
      cb.addEventListener('change',()=>{
        if(cb.checked) selectedSet.add(cb.dataset.key); else selectedSet.delete(cb.dataset.key);
        invalidateSelectionResults();
        updateSelCount();
        renderPickedList();
      });
      const span=el('span','sname',s.name);
      if(state.ascData && !has) span.appendChild(el('span','nodata',signalUnavailableText(s)));
      const unit=el('span','sunit',s.unit?('['+s.unit+']'):'');
      it.append(cb,span,unit);
      it.addEventListener('click',e=>{ if(e.target!==cb){ cb.checked=!cb.checked; cb.dispatchEvent(new Event('change')); } });
      body.appendChild(it);
    }
    mt.addEventListener('click',()=>{ body.style.display = body.style.display==='none'?'block':'none'; mt.querySelector('.arrow').textContent = body.style.display==='none'?'▸':'▾'; });
    g.append(mt,body); fragment.appendChild(g);
  }
  if(shown) list.appendChild(fragment);
  else list.innerHTML='<div class="empty-hint">无匹配信号</div>';
  $('availCount').textContent=shown;
}
function renderPickedList(){
  const picked=$('sigPicked'); picked.innerHTML='';
  if(!state.dbcData){ picked.innerHTML='<div class="empty-hint">请先加载 DBC 文件</div>'; $('pickedCount').textContent='0'; return; }
  const sigs=selectedSignals();
  $('pickedCount').textContent=selectedSet.size;
  if(!sigs.length){ picked.innerHTML='<div class="empty-hint">勾选左侧信号后自动出现在此</div>'; return; }
  /* 测量最长名称宽度（无数据信号按"名称+[无数据]"一起计入，避免徽标与ID重叠），名称定宽使ID列对齐 */
  const ctx=document.createElement('canvas').getContext('2d');
  ctx.font='13px system-ui,sans-serif';
  let maxW=0;
  for(const s of sigs){
    const has = signalHasData(s);
    const label=has ? s.name : s.name+signalUnavailableText(s);
    maxW=Math.max(maxW,ctx.measureText(label).width);
  }
  const nameMinW=Math.ceil(maxW+6)+'px';
  for(const s of sigs){
    const has = signalHasData(s);
    const it=el('div','sig-item picked'+(has?' hasdata':''));
    const cb=document.createElement('input'); cb.type='checkbox'; cb.dataset.key=s.messageKey+'::'+s.name;
    cb.checked=true;
    cb.addEventListener('change',()=>{
      if(!cb.checked){
        it.classList.add('pending-remove');
        selectedSet.delete(cb.dataset.key);
        const leftCb=findLeftCb(cb.dataset.key);
        if(leftCb) leftCb.checked=false;
      } else {
        it.classList.remove('pending-remove');
        selectedSet.add(cb.dataset.key);
        const leftCb=findLeftCb(cb.dataset.key);
        if(leftCb) leftCb.checked=true;
      }
      invalidateSelectionResults();
      updateSelCount();
    });
    const realId=s.messageId & 0x1FFFFFFF;
    const isExt=(s.messageId & 0x80000000)!==0;
    const span=el('span','sname',s.name);
    span.style.width=nameMinW;   /* 名称列=最长名称宽度，完整显示且ID列对齐 */
    if(state.ascData && !has) span.appendChild(el('span','nodata',signalUnavailableText(s)));
    const sid=el('span','sid',fmtId(realId,isExt));
    const sright=el('span','sright');
    const unit=el('span','sunit',s.unit?('['+s.unit+']'):'');
    const msgInfo=el('span','smsg',s.messageName);
    sright.append(unit,msgInfo);
    /* 拖动排序：排序手柄或整行长按/移动均可进入拖动 */
    const drag=el('span','drag');
    const dUp=document.createElement('span'); dUp.className='d-up'; dUp.textContent='▲';
    const dDn=document.createElement('span'); dDn.className='d-dn'; dDn.textContent='▼';
    drag.append(dUp,dDn);
    drag.title='拖动排序';
    let sigDragActive=false;
    const startSigDrag=(e)=>{
      if(e.button!==0||sigDragActive) return;
      sigDragActive=true;
      e.preventDefault();
      e.stopPropagation();
      it.classList.add('dragging');
      it.style.position='relative';
      it.style.zIndex='5';
      document.body.style.userSelect='none';
      const startY=e.clientY;
      const grabOffset=startY-it.getBoundingClientRect().top;   /* 光标相对项顶部的距离 */
      let curTransform=0;
      let lastClientY=0;
      let scrollTimer=null;
      const stopScroll=()=>{ if(scrollTimer){ clearInterval(scrollTimer); scrollTimer=null; } };
      /* 更新位移 + 插入点（可被移动事件与自动滚动复用） */
      const applyDrag=(clientY)=>{
        const renderedTop=it.getBoundingClientRect().top;
        const layoutTop=renderedTop-curTransform;
        const desiredTop=clientY-grabOffset;
        curTransform=desiredTop-layoutTop;
        /* 项已在第一位时不再向上位移（避免被拖出窗口上边沿消失） */
        if(picked.firstElementChild===it && curTransform<0) curTransform=0;
        /* 项已在最后一位时不再向下位移，避免列表下方出现大片空白 */
        if(picked.lastElementChild===it && curTransform>0) curTransform=0;
        it.style.transform='translateY('+curTransform+'px)';
        const itMid=it.getBoundingClientRect().top+it.getBoundingClientRect().height/2;
        let insertBeforeEl=null;
        for(const s of picked.children){
          if(s===it) continue;
          const r=s.getBoundingClientRect();
          if(itMid<r.top+r.height/2){ insertBeforeEl=s; break; }
        }
        if(insertBeforeEl) picked.insertBefore(it,insertBeforeEl);
        else picked.appendChild(it);
      };
      const onMove=ev=>{
        lastClientY=ev.clientY;
        applyDrag(ev.clientY);
        /* 拖动到容器上/下边缘时自动滚动列表，滚到边界即停止 */
        const box=picked.getBoundingClientRect();
        const zone=28;
        const atEdge=(lastClientY<box.top+zone)||(lastClientY>box.bottom-zone);
        if(atEdge && !scrollTimer){
          scrollTimer=setInterval(()=>{
            const b=picked.getBoundingClientRect();
            const atTop=picked.scrollTop<=0;
            const atBottom=picked.scrollTop+picked.clientHeight>=picked.scrollHeight-1;
            if(lastClientY<b.top+zone){ if(!atTop) picked.scrollTop-=12; }
            else if(lastClientY>b.bottom-zone){ if(!atBottom) picked.scrollTop+=12; }
            else{ stopScroll(); return; }
            applyDrag(lastClientY);
          },40);
        }else if(!atEdge){
          stopScroll();
        }
      };
      const onUp=()=>{
        stopScroll();
        document.removeEventListener('mousemove',onMove);
        document.removeEventListener('mouseup',onUp);
        document.removeEventListener('pointermove',onMove);
        document.removeEventListener('pointerup',onUp);
        document.body.style.userSelect='';
        it.style.transform='';
        it.style.zIndex='';
        it.classList.remove('dragging');
        sigDragActive=false;
        /* 提交新顺序到 selectedSet */
        const keys=Array.from(picked.children).map(x=>x.querySelector('input').dataset.key);
        selectedSet.clear();
        keys.forEach(k=>selectedSet.add(k));
        sigOrderChanged=true;
        updateSelCount();
        /* 抑制紧随其后的 click 事件误触勾选 */
        it._dragJustEnded=true;
        setTimeout(()=>{ it._dragJustEnded=false; }, 150);
      };
      document.addEventListener('mousemove',onMove);
      document.addEventListener('mouseup',onUp);
      document.addEventListener('pointermove',onMove);
      document.addEventListener('pointerup',onUp);
    };
    drag.addEventListener('mousedown',startSigDrag);
    drag.addEventListener('pointerdown',startSigDrag);
    drag.addEventListener('click',e=>e.stopPropagation());
    /* 整行：长按400ms或快速移动进入拖动排序；单击仍切换勾选（取消选择） */
    let pressTimer=null;
    let pressActive=false;
    const cancelPress=()=>{ if(pressTimer){ clearTimeout(pressTimer); pressTimer=null; } };
    const enterDragByEvent=(ev)=>{
      if(!sigDragActive) startSigDrag({clientY:ev.clientY, button:0, preventDefault(){}, stopPropagation(){}});
    };
    const onRowPress=(e)=>{
      if(e.button!==0||e.target.closest('.drag')||e.target.tagName==='INPUT'||pressActive) return;
      pressActive=true;
      const sx=e.clientX, sy=e.clientY;
      let cleaned=false;
      const cleanup=()=>{
        if(cleaned) return;
        cleaned=true;
        cancelPress();
        pressActive=false;
        document.removeEventListener('mousemove',onPressMove);
        document.removeEventListener('mouseup',onPressUp);
        document.removeEventListener('pointermove',onPressMove);
        document.removeEventListener('pointerup',onPressUp);
      };
      const onPressMove=ev=>{
        if(Math.abs(ev.clientX-sx)+Math.abs(ev.clientY-sy)>5){
          cancelPress();
          enterDragByEvent(ev);
          cleanup();
        }
      };
      const onPressUp=()=>{ cleanup(); };
      pressTimer=setTimeout(()=>{ enterDragByEvent({clientY:sy}); cleanup(); }, 400);
      document.addEventListener('mousemove',onPressMove);
      document.addEventListener('mouseup',onPressUp);
      document.addEventListener('pointermove',onPressMove);
      document.addEventListener('pointerup',onPressUp);
    };
    it.addEventListener('mousedown',onRowPress);
    it.addEventListener('pointerdown',onRowPress);
    it.append(cb,span,sid,sright,drag);
    it.addEventListener('click',e=>{ if(it._dragJustEnded||e.target.closest('.drag')) return; if(e.target!==cb){ cb.checked=!cb.checked; cb.dispatchEvent(new Event('change')); } });
    picked.appendChild(it);
  }
}
function findLeftCb(key){
  const cbs=document.querySelectorAll('#sigList input[type=checkbox]');
  for(const c of cbs){ if(c.dataset.key===key) return c; }
  return null;
}
const selectedSet=new Set();
let filterEmpty=false;
let sigOrderChanged=false;   // 已选信号顺序是否被拖动修改
function updateSelCount(){
  $('selCount').textContent=selectedSet.size;
  $('pickedCount').textContent=selectedSet.size;
  updateStartBtn();
}
function updateStartBtn(){
  $('btnStart').disabled = !(state.dbcData && state.ascData && selectedSet.size>0);
}
function selectedSignals(){
  const out=[];
  for(const k of selectedSet){
    const [mk,sname]=k.split('::');
    const msg=state.dbcData.messages[mk];
    if(!msg) continue;
    const s=msg.signals.find(x=>x.name===sname);
    if(s) out.push(s);
  }
  return out;
}

/* ---------- chart rendering ---------- */
let analysisReady = false;   // 当前曲线是否已生成过分析结果
function emptyGuideMarkup(){
  return '<div id="emptyGuide" class="empty-guide"><b>三步开始分析</b><span class="steps">① 加载 DBC 文件 → ② 加载 ASC 或 BLF 日志 → ③ 选择信号并生成曲线</span></div>';
}
function showEmptyGuide(){
  const area=$('chartArea');
  if(area&&!area.querySelector('#emptyGuide')) area.insertAdjacentHTML('beforeend',emptyGuideMarkup());
}
function disposeCharts(){
  const st=$('btnStyleToggle'); if(st) st.disabled=true;   /* 无曲线时禁用样式切换 */
  if(fsMode) exitFullscreen();
  pinned = null; lastT = null; pinnedChart = null; hoveredChart = null;
  const cvo = $('crosshairOverlay');
  if(cvo){ cvo.classList.remove('show'); const l=cvo.querySelector('#chLine'); if(l) l.setAttribute('display','none'); }
  if(xAxisChart){try{xAxisChart.dispose();}catch(e){} xAxisChart=null;}
  charts.forEach(c=>{try{c.dispose();}catch(e){}});
  charts=[]; yTargetChart=null; $('chartArea').classList.remove('canalyzer-visible-limit'); $('chartArea').style.removeProperty('--canalyzer-visible-count'); $('chartArea').innerHTML=''; showEmptyGuide();
  $('app').classList.remove('mobile-charts');
  const sb=$('scBody'); if(sb) sb.innerHTML='';   /* 清空独立信号名称列 */
  const sh=document.querySelector('.side-head'); if(sh) sh.remove();   /* 移除侧栏表头 */
  $('xaxisContainer').innerHTML='';
  $('gctrls').classList.remove('show');
  $('btnAnalyze').disabled=true;
  $('btnAnalyze').textContent='报文分析';
  analysisReady=false;
  $('analysisDivider').classList.remove('show');
  $('analysisPanel').classList.add('hidden');
  $('analysisPanel').innerHTML='';
  $('gDots').classList.remove('active');
}
function invalidateSelectionResults(){
  analysisReady=false;
  $('analysisDivider').classList.remove('show');
  $('analysisPanel').classList.add('hidden');
  $('analysisPanel').innerHTML='';
  $('btnAnalyze').disabled=true;
  $('btnAnalyze').textContent='报文分析';
  if(charts.length) $('contentTitle').textContent='信号选择已变化，请重新生成曲线';
}
function buildTooltip(sig){
  return params=>{
    const p=params[0];
    if(!p) return '';
    let v=p.value[1];
    let extra='';
    if(sig.valueTable){
      const raw=Math.round((v-sig.offset)/(sig.factor||1));
      if(sig.valueTable[raw]!=null) extra=` <span style="color:#9aa4b2">(${escapeHtml(sig.valueTable[raw])})</span>`;
    }
    return `<div style="font-size:12px">${escapeHtml(sig.name)} = <b>${escapeHtml(typeof v==='number'?fmtSigValue(v, sig):v)}</b> ${escapeHtml(sig.unit)}${extra}</div>`;
  };
}
/* 曲线配色盘：10个高区分度颜色，按图表顺序循环分配（1-10、11-20…依次重复） */
const CURVE_COLORS=['#ff5252','#ffd700','#4a9eff','#3ddc84','#c77dff','#ff8fab','#2dd4bf','#ffb454','#7dd3fc','#a8d15c'];
let uiStyle = 'classic';   // 界面风格：'classic'=06c2dffb默认风格（侧栏内嵌卡片）| 'canalyzer'=最新风格（独立名称列）
function chartSkinColors(){
  const light=document.documentElement.dataset.skin==='light';
  return light
    ? {axis:'#475467',line:'#98a2b3',grid:'#e4e7ec',label:'#1f2430',curve:'#0b63ce'}
    : {axis:'#8b93a3',line:'#3a4150',grid:'#222732',label:'#ffffff',curve:'#4a9eff'};
}
window.chartSkinColors = chartSkinColors;
function makeOption(series, sig, stats, color){
  const tMin=state.ascData.tMin, tMax=state.ascData.tMax, theme=chartSkinColors();
  return {
    animation:false,
    grid:{left:78,right:8,top:0,bottom:0,containLabel:false},
    xAxis:{type:'value',min:tMin,max:tMax,
      axisLine:{show:false},
      axisLabel:{show:false},
      axisTick:{show:false},
      splitLine:{show:false}},
    yAxis:{type:'value',name:sig.unit||'',nameTextStyle:{color:theme.axis},
      axisLine:{lineStyle:{color:theme.line}},
      axisLabel:{color:theme.axis,formatter:v=>fmtSigValue(v, sig)},   /* 纵坐标按DBC分辨率精度 */
      splitLine:{lineStyle:{color:theme.grid}}},
    dataZoom:[
      {id:'xZoom',type:'inside',xAxisIndex:0,zoomOnMouseWheel:false,moveOnMouseWheel:false,moveOnMouseMove:true,moveOnMouseUp:true,filterMode:'none'},
      {id:'yZoom',type:'inside',yAxisIndex:0,zoomOnMouseWheel:false,moveOnMouseWheel:false,moveOnMouseMove:false,moveOnMouseUp:false,filterMode:'none'}
    ],
    tooltip:{trigger:'axis',backgroundColor:'transparent',borderColor:'transparent',borderWidth:0,padding:0,shadowBlur:0,shadowColor:'transparent',extraCssText:'box-shadow:none;background:transparent;padding:0;',axisPointer:{type:'none'},formatter:buildTooltip(sig)},
    series:[{
      type:'line',data:series,name:sig.name,showSymbol:false,symbol:'circle',symbolSize:4,
      clip:true, connectNulls:false,
      sampling:'lttb',large:true,progressive:3000,
      lineStyle:{width:1.2,color:color||theme.curve},
      itemStyle:{color:color||theme.curve,borderColor:color||theme.curve},
      emphasis:{disabled:true}
    }]
  };
}
function makeEmptyOption(sig){
  const tMin=state.ascData.tMin, tMax=state.ascData.tMax, theme=chartSkinColors();
  return {
    animation:false,
    title:{text:'无数据',left:'center',top:'middle',textStyle:{color:theme.axis,fontSize:14}},
    grid:{left:78,right:8,top:0,bottom:0,containLabel:false},
    xAxis:{type:'value',min:tMin,max:tMax,
      axisLine:{show:false},
      axisLabel:{show:false},
      axisTick:{show:false},
      splitLine:{show:false}},
    yAxis:{type:'value',name:sig.unit||'',nameTextStyle:{color:theme.axis},
      axisLine:{lineStyle:{color:theme.line}},
      axisLabel:{color:theme.axis,formatter:v=>fmtSigValue(v, sig)},   /* 纵坐标按DBC分辨率精度 */
      splitLine:{lineStyle:{color:theme.grid}}},
    dataZoom:[
      {id:'xZoom',type:'inside',xAxisIndex:0,zoomOnMouseWheel:false,moveOnMouseWheel:false,moveOnMouseMove:true,moveOnMouseUp:true,filterMode:'filter'}
    ]
  };
}
function makeXAxisOption(){
  const tMin=state.ascData.tMin, tMax=state.ascData.tMax, theme=chartSkinColors();
  return {
    animation:false,
    grid:{left:78,right:8,top:0,bottom:20},
    xAxis:{type:'value',min:tMin,max:tMax,
      axisLine:{lineStyle:{color:theme.line}},
      axisLabel:{color:theme.axis,formatter:v=>v.toFixed(2),margin:4},
      axisTick:{lineStyle:{color:theme.line}},
      splitLine:{show:false}},
    yAxis:{type:'value',show:false,min:0,max:1},
    dataZoom:[
      {id:'xZoom',type:'inside',xAxisIndex:0,zoomOnMouseWheel:false,moveOnMouseWheel:false,moveOnMouseMove:true,moveOnMouseUp:true,filterMode:'none'}
    ]
  };
}
function applyChartSkin(){
  const theme=chartSkinColors();
  charts.forEach(chart=>{
    const option={yAxis:{nameTextStyle:{color:theme.axis},axisLine:{lineStyle:{color:theme.line}},axisLabel:{color:theme.axis},splitLine:{lineStyle:{color:theme.grid}}}};
    if(chart._stats&&chart._stats.count===0) option.title={textStyle:{color:theme.axis}};
    if(uiStyle==='classic'&&chart._series){option.series=[{lineStyle:{color:theme.curve},itemStyle:{color:theme.curve,borderColor:theme.curve}}];chart._color=theme.curve;}
    try{chart.setOption(option);}catch(e){}
  });
  if(xAxisChart)try{xAxisChart.setOption({xAxis:{axisLine:{lineStyle:{color:theme.line}},axisLabel:{color:theme.axis},axisTick:{lineStyle:{color:theme.line}}}});}catch(e){}
  document.querySelectorAll('.cc-side .signame,.sc-row .lvval').forEach(node=>{node.style.color=theme.label;});
}
document.addEventListener('siteskinchange',applyChartSkin);
/* 测量某列内容的最宽显示宽度（real 以 max 值+单位为参考） */
function measureColumn(col){
  const tmp=document.createElement('span');
  tmp.style.cssText='position:absolute;visibility:hidden;white-space:nowrap;font:10px "Noto Sans CJK SC","Microsoft YaHei",system-ui,sans-serif;';
  document.body.appendChild(tmp);
  let maxW=0;
  charts.forEach(c=>{
    const sig=c._sig, st=c._stats;
    if(!sig || !st || st.count==null || st.count===0) return;
    let str='';
    if(col==='real') str=fmtSigValue(st.max, sig)+(sig.unit?(' '+sig.unit):'');
    else if(col==='min') str=fmtSigValue(st.min, sig);
    else str=fmtSigValue(st.max, sig);
    tmp.textContent=str;
    maxW=Math.max(maxW,tmp.offsetWidth);
  });
  tmp.remove();
  return Math.ceil(maxW)+6;   /* 含细线边框与内边距余量 */
}
/* 颜色修改框：一行可选的预设色方格（10个循环色+黑白灰）及更多颜色选择 */
let colorPop=null;
function applyColor(row, c){
  if(!row) return;
  row._color=c;
  const sw=row.querySelector('.swatch'); if(sw) sw.style.background=c;
  /* 信号名称保持白色，仅更新色块与曲线颜色 */
  const chart=row._chart;
  if(chart){
    chart._color=c;
    if(chart._series){
      try{ chart.setOption({series:[{lineStyle:{color:c}, itemStyle:{color:c, borderColor:c}}]}); }catch(e){}
    }
  }
}
function closeColorPop(){
  if(colorPop) colorPop.classList.remove('show');
  document.removeEventListener('pointerdown', onPopDown);
}
function onPopDown(e){
  if(colorPop && colorPop.classList.contains('show') && !colorPop.contains(e.target)) closeColorPop();
}
function buildColorPop(){
  const pop=el('div','color-pop');
  const grid=el('div','cp-grid');
  CURVE_COLORS.concat(['#ffffff','#9aa4b2','#000000']).forEach(c=>{
    const cell=el('div','cp-cell');
    cell.style.background=c;
    cell.title=c;
    cell.addEventListener('click', ()=>{
      applyColor(pop._row, c);
      closeColorPop();
    });
    grid.appendChild(cell);
  });
  pop.appendChild(grid);
  const more=el('div','cp-more');
  const inp=document.createElement('input');
  inp.type='color';
  inp.value='#4a9eff';
  inp.addEventListener('input', ()=>{ applyColor(pop._row, inp.value); });
  inp.addEventListener('change', ()=>{ applyColor(pop._row, inp.value); closeColorPop(); });
  more.appendChild(inp);
  more.appendChild(document.createTextNode('更多颜色'));
  pop.appendChild(more);
  document.body.appendChild(pop);
  return pop;
}
function pickColor(row){
  if(!colorPop) colorPop=buildColorPop();
  const sw=row.querySelector('.swatch');
  const r=sw ? sw.getBoundingClientRect() : {left:0,top:0,right:0,bottom:0};
  colorPop._row=row;
  colorPop.style.left=Math.max(4, Math.min(r.right+4, window.innerWidth-210))+'px';
  colorPop.style.top=Math.max(4, r.bottom+4)+'px';
  colorPop.classList.add('show');
  document.addEventListener('pointerdown', onPopDown);
}
/* 侧栏总宽 = 四列宽度之和 + 左右内边距(12)与列间间距(24)及色块(12)，列宽变化后调用 */
function updateSideTotal(){
  const cs=getComputedStyle(document.documentElement);
  const n=parseFloat(cs.getPropertyValue('--col-name'))||80;
  const r=parseFloat(cs.getPropertyValue('--col-real'))||56;
  const m=parseFloat(cs.getPropertyValue('--col-min'))||48;
  const x=parseFloat(cs.getPropertyValue('--col-max'))||48;
  document.documentElement.style.setProperty('--cc-side-w', (n+r+m+x+48)+'px');
}
/* 曲线区左侧名称列宽度：按当前信号中最长名称自动调整，保证每个信号名完整显示 */
function autoFitSideWidth(){
  const sigs=selectedSignals();
  if(!sigs.length) return;
  const tmp=document.createElement('span');
  tmp.style.cssText='position:absolute;visibility:hidden;white-space:nowrap;font:12px "Noto Sans CJK SC","Microsoft YaHei",system-ui,sans-serif;';
  document.body.appendChild(tmp);
  let maxW=0;
  for(const s of sigs){ tmp.textContent=s.name; maxW=Math.max(maxW,tmp.offsetWidth); }
  tmp.remove();
  if(uiStyle==='classic'){
    /* 默认风格（06c2dffb）：侧栏总宽 = 最长名称 + 内边距余量 */
    let width=Math.max(90, Math.ceil(maxW)+24);
    if(window.matchMedia('(max-width:760px), (max-height:520px)').matches){
      width=Math.min(width, Math.max(96, Math.floor(window.innerWidth*0.42)));
    }
    document.documentElement.style.setProperty('--cc-side-w', width+'px');
  } else {
    document.documentElement.style.setProperty('--col-name', Math.max(40, Math.ceil(maxW))+'px');
    updateSideTotal();
    if(window.matchMedia('(max-width:760px), (max-height:520px)').matches){
      document.documentElement.style.setProperty('--cc-side-w', Math.max(96, Math.floor(window.innerWidth*0.48))+'px');
    }
  }
}
function applyMobileChartMode(){
  const mobile=window.matchMedia('(max-width:760px), (max-height:520px)').matches;
  $('app').classList.toggle('mobile-charts', mobile&&charts.length>0);
  if(!mobile||!charts.length) return;
  const bar=$('sigBar');
  bar.classList.remove('expanded','resized');
  bar.classList.add('collapsed');
  bar.style.height='';
  bar.style.flex='';
  bar.style.transition='';
}
function applyCanalyzerVisibleLimit(){
  const area=$('chartArea');
  const enabled=uiStyle==='canalyzer'&&charts.length>0;
  area.classList.toggle('canalyzer-visible-limit',enabled);
  if(enabled) area.style.setProperty('--canalyzer-visible-count',Math.min(charts.length,10));
  else area.style.removeProperty('--canalyzer-visible-count');
  area.scrollTop=0;
}
function renderCharts(){
  disposeCharts();
  const sigs=selectedSignals();
  if(!sigs.length){ $('contentTitle').textContent='请选择至少一个信号'; return; }
  $('emptyGuide')?.remove();
  $('contentTitle').textContent=`正在渲染 ${sigs.length} 条曲线…`;
  const token = startBusy('正在渲染曲线…', ()=>{ token.cancelled=true; }, {immediate:true});
  let renderCount=0, emptyCount=0;
  /* 分两阶段渲染：先逐信号准备数据，再逐信号创建图表；
     每块边界都刷新计时，避免长渲染时计时显示卡住 */
  const cache=[];
  let idx=0;
  function tickTimer(){
    if(busyState) $('busyTimer').textContent = Math.floor((Date.now()-busyState.startTime)/1000)+' s';
  }
  function abortRender(){
    finishBusy();
    disposeCharts();
    $('contentTitle').textContent='渲染已取消';
  }
  function nextData(){
    tickTimer();
    if(token.cancelled){ abortRender(); return; }
    if(idx>=sigs.length){ idx=0; nextBuild(); return; }
    const sig=sigs[idx];
    const chk=()=>token.cancelled;
    buildSeriesChunked(sig, series=>{
      computeStatsChunked(series, sig, stats=>{
        cache.push({sig, series, stats});
        idx++;
        setTimeout(nextData,0);
      }, chk, abortRender);
    }, chk, abortRender);
  }
  function nextBuild(){
    tickTimer();
    if(token.cancelled){ abortRender(); return; }
    if(idx>=cache.length){
      const parts=[`已选择 ${sigs.length} 个信号，已渲染 ${renderCount} 条曲线`];
      if(emptyCount>0) parts.push(`未渲染 ${emptyCount} 个无数据信号`);
      $('contentTitle').textContent=parts.join('，');
      $('gctrls').classList.add('show');
      $('btnAnalyze').disabled=false;
      // add shared x-axis row at bottom (outside scrollable chartArea)
      const xRow=el('div','xaxis-row');
      xRow.appendChild(el('div','xaxis-spacer'));
      xRow.appendChild(el('div','cc-divider'));
      const xCd=el('div','xaxis-chart');
      xRow.appendChild(xCd);
      xRow.appendChild(el('span','xaxis-unit','时间/s'));
      $('xaxisContainer').appendChild(xRow);
      const st=$('btnStyleToggle'); if(st) st.disabled=false;   /* 生成完成启用样式切换 */
      if(uiStyle!=='classic'){
      // 侧栏表头（Name/Real/Min/Max），固定在信号列表顶部不随滚动
      const sideHead=el('div','side-head');
      sideHead.innerHTML='<span class="sh-name">Name</span><span class="sh-h" data-col="name"></span><span class="sh-swatch"></span><span class="sh-h" data-col="real"></span><span class="sh-real">Real</span><span class="sh-h" data-col="min"></span><span class="sh-min">Min</span><span class="sh-h" data-col="max"></span><span class="sh-max">Max</span>';
      const scEl=$('sideCol');
      scEl.insertBefore(sideHead, scEl.firstChild);
      /* 拖动表头分隔条调整对应列宽 */
      sideHead.querySelectorAll('.sh-h').forEach(h=>{
        h.addEventListener('pointerdown', e=>{
          e.preventDefault();
          e.stopPropagation();
          if(e.button!==0) return;
          const col=h.dataset.col;   /* 调整该细线左侧的列 */
          const startX=e.clientX;
          const cur=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--col-'+col))||(col==='name'?80:col==='real'?56:48);
          const onMove=ev=>{
            /* 只调整左侧列宽度，其他列保持不变，并同步侧栏总宽 */
            document.documentElement.style.setProperty('--col-'+col, Math.max(24, cur+(ev.clientX-startX))+'px');
            updateSideTotal();
          };
          const onUp=()=>{
            document.removeEventListener('pointermove',onMove);
            document.removeEventListener('pointerup',onUp);
            document.removeEventListener('mousemove',onMove);
            document.removeEventListener('mouseup',onUp);
            document.body.style.userSelect='';
          };
          document.body.style.userSelect='none';
          document.addEventListener('pointermove',onMove);
          document.addEventListener('pointerup',onUp);
          document.addEventListener('mousemove',onMove);
          document.addEventListener('mouseup',onUp);
        });
        /* 双击分隔条：按左侧列显示内容长度自动调整该列宽度，其他列不变 */
        h.addEventListener('dblclick', e=>{
          e.stopPropagation();
          const col=h.dataset.col;
          if(col==='name') autoFitSideWidth();        /* Name 列按最长名称适配 */
          else if(col==='real'){ document.documentElement.style.setProperty('--col-real', Math.max(24, measureColumn('real'))+'px'); updateSideTotal(); }
          else { document.documentElement.style.setProperty('--col-min', Math.max(24, measureColumn('min'))+'px'); updateSideTotal(); }
        });
      });
      }   /* end uiStyle!=='classic' */
      xAxisChart=echarts.init(xCd);
      xAxisChart.setOption(makeXAxisOption());
      setupSync();
      setupCrosshair();
      setupCrosshairBoxes();
      // 点击"生成曲线"后自动执行X轴和Y轴自适应
      resetZoom();
      fitAllY();
      autoFitSideWidth();   /* 名称列宽度按当前信号中最长名称自动调整 */
      setupYTargetControls();
      applyCanalyzerVisibleLimit();
      applyMobileChartMode();
      const si=$('searchInput'); if(si){ si.value=''; renderSignalList(); }   /* 生成完成后清空信号名称输入框 */
      setTimeout(resizeAllCharts,100);
      setTimeout(resizeAllCharts,300);
      setTimeout(resizeAllCharts,500);   /* 最终尺寸校正，确保首次渲染不空白 */
      setTimeout(()=>{ initCrosshairRight(); }, 400);   /* 竖虚线默认显示在所有曲线最右侧 */
      $('chartArea').scrollTop = 0;   /* 曲线区滚动归零 */
      if(renderCount>0) enterFullscreen('charts');
      finishBusy();
      return;
    }
    const {sig, series, stats}=cache[idx]; idx++;
    const card=el('div','chart-card');
    const has = series.length>0;
    const realId=sig.messageId & 0x1FFFFFFF;
    const isExt=(sig.messageId & 0x80000000)!==0;
    /* 分配曲线颜色：默认风格全部亮蓝；CANalyzer风格按顺序循环取色 */
    const color = uiStyle==='classic' ? chartSkinColors().curve : CURVE_COLORS[charts.length % CURVE_COLORS.length];
    if(uiStyle==='classic'){
      /* 默认风格（06c2dffb）：信号侧栏内嵌于曲线卡片（名称/Real/min/max 四行） */
      const side=el('div','cc-side');
      side.innerHTML = `
        <span class="signame">${escapeHtml(sig.name)}<span class="msgtip">${escapeHtml(sig.messageName)} ${fmtId(realId, isExt)}</span></span>
        ${has?`<span class="liveval"><span class="lvlabel">Real </span><span class="lvval"></span></span><span class="stat">min ${fmtSigValue(stats.min, sig)}</span><span class="stat">max ${fmtSigValue(stats.max, sig)}</span>`:'<span class="stat" style="color:var(--err)">无数据</span>'}`;
      const nmEl=side.querySelector('.signame');
      if(nmEl) nmEl.style.color=chartSkinColors().label;   /* 信号名称随页面皮肤保持可读 */
      const body=el('div','cc-body');
      const cd=el('div','chart');
      body.appendChild(cd);
      const divider=el('div','cc-divider');
      card.append(side,divider,body);
      $('chartArea').appendChild(card);
      if(has){
        renderCount++;
        const chart=echarts.init(cd);
        chart.setOption(makeOption(series,sig,stats,color));
        chart._series=series; chart._sig=sig; chart._stats=stats;
        chart._liveEl = side.querySelector('.liveval');
        chart._sideEl = side;
        chart._color = color;
        charts.push(chart);
      } else {
        emptyCount++;
        const chart=echarts.init(cd);
        chart.setOption(makeEmptyOption(sig));
        chart._sig=sig; chart._stats={count:0};
        chart._sideEl = side;
        chart._color = color;
        charts.push(chart);
      }
    } else {
      /* CANalyzer 风格（最新）：独立信号名称列（名称|色块|Real|Min|Max） */
      const body=el('div','cc-body');
      const cd=el('div','chart');
      body.appendChild(cd);
      card.append(body);
      $('chartArea').appendChild(card);
      const row=el('div','sc-row');
      row._color = color;
      row.innerHTML = `
        <span class="signame">${escapeHtml(sig.name)}<span class="msgtip">${escapeHtml(sig.messageName)} ${fmtId(realId, isExt)}</span></span>
        <span class="swatch" title="点击选择曲线颜色"></span>
        ${has?`<span class="liveval"><span class="lvval"></span></span><span class="stat c-min">${fmtSigValue(stats.min, sig)}</span><span class="stat c-max">${fmtSigValue(stats.max, sig)}</span>`:`<span class="liveval"><span class="lvval">无数据</span></span><span class="stat c-min"></span><span class="stat c-max"></span>`}`;
      const swEl=row.querySelector('.swatch');
      if(swEl){
        swEl.style.background=color;
        swEl.addEventListener('click', e=>{ e.stopPropagation(); pickColor(row); });
      }
      $('scBody').appendChild(row);
      const nmEl = row.querySelector('.signame');
      if(nmEl) nmEl.style.color = 'var(--txt2)';   /* CANalyzer风格：信号名称颜色与Min/Max一致 */
      if(has){
        renderCount++;
        const chart=echarts.init(cd);
        chart.setOption(makeOption(series,sig,stats,color));
        chart._series=series; chart._sig=sig; chart._stats=stats;
        chart._liveEl = row.querySelector('.liveval');
        chart._rowEl = row;
        chart._color = color;
        row._chart = chart;
        charts.push(chart);
      } else {
        emptyCount++;
        const chart=echarts.init(cd);
        chart.setOption(makeEmptyOption(sig));
        chart._sig=sig; chart._stats={count:0};
        chart._rowEl = row;
        chart._color = color;
        row._chart = chart;
        charts.push(chart);
      }
    }
    setTimeout(nextBuild,0);
  }
  nextData();
}

/* 跨图表数据点方框 + Real 实时值 + 底部时间标签 + 点击固定竖线：
   独立 SVG 覆盖层 + 全局鼠标监听，完全不依赖 ECharts 内部指针机制 */
function nearestIndex(series, t){
  if(!series || !series.length) return -1;
  let lo=0, hi=series.length-1, best=-1;
  while(lo<=hi){
    const mid=(lo+hi)>>1;
    if(series[mid][0]<=t){ best=mid; lo=mid+1; } else hi=mid-1;
  }
  return best;
}
/* 距离鼠标水平时间最近的圆点索引（在左右两个数据点之间取较近者） */
function nearestDataIdx(series, t){
  const idx = nearestIndex(series, t);
  if(idx < 0) return 0;
  if(idx+1 < series.length && series[idx+1][0] - t < t - series[idx][0]) return idx+1;
  return idx;
}
/* 依据DBC信号分辨率(factor)确定小数位数：factor=1→0位，factor=0.1→1位，factor=0.01→2位 */
function factorDecimals(factor){
  if(!factor || factor<=0 || !isFinite(factor)) return 0;
  const s = String(factor).toLowerCase();
  const e = s.indexOf('e');
  if(e >= 0){
    const m = s.match(/^(\d+(?:\.\d+)?)e([+-]?\d+)$/);
    if(m){
      const mantDec = m[1].indexOf('.') >= 0 ? m[1].length - m[1].indexOf('.') - 1 : 0;
      const exp = parseInt(m[2], 10);
      return Math.max(0, mantDec - exp);
    }
    return 0;
  }
  const i = s.indexOf('.');
  return i < 0 ? 0 : s.length - i - 1;
}
function fmtSigValue(v, sig){
  if(v==null || !isFinite(v)) return '';
  return v.toFixed(factorDecimals(sig && sig.factor));
}
function getSeriesValueAt(c, t){
  const series = c._series;
  if(!series || !series.length) return null;
  const idx = nearestDataIdx(series, t);
  if(idx<0 || idx>=series.length) return null;
  const p = series[idx];
  return (p && p[1]!=null) ? p[1] : null;
}
function setLiveReal(c, t){
  const lv = c._liveEl;
  if(!lv) return;
  const v = getSeriesValueAt(c, t);
  const valEl = lv.querySelector('.lvval');
  if(!valEl) return;
  valEl.innerHTML = '';
  if(v==null) return;
  const num = document.createElement('span');
  num.className = 'lvnum';
  num.textContent = fmtSigValue(v, c._sig);   /* 按DBC分辨率精度 */
  valEl.appendChild(num);
  valEl.appendChild(document.createTextNode(' '));
  const unit = document.createElement('span');
  unit.className = 'lvunit';
  unit.textContent = c._sig.unit || '';
  valEl.appendChild(unit);
}
let curXMin = 0, curXMax = 1;   // 当前X轴显示范围（随缩放同步）
const SVG_NS = 'http://www.w3.org/2000/svg';
let pinned = null;              // 点击固定的时间点（null=未固定）
let pinnedChart = null;         // 固定时悬停的图表实例
let hoveredChart = null;        // 当前悬停的图表实例
let lastT = null;               // 最近悬停时间
let lastOverlayX = 0;           // 最近悬停位置（相对覆盖层）
let lastClientX = 0, lastClientY = 0;   // 鼠标最近屏幕位置（判断离开方向用）
let moveHist = [];                      // 最近鼠标移动轨迹（用于离开方向判定）
/* 曲线显示区域边界（chartArea 顶部 → 底部横轴底部），竖线只在此区域内贯穿 */
function crosshairRegion(ovRect){
  let top = 0, bottom = ovRect.height;
  const ca = $('chartArea');
  if(ca){ const r = ca.getBoundingClientRect(); top = r.top - ovRect.top; }
  const xa = $('xaxisContainer');
  if(xa){ const r = xa.getBoundingClientRect(); bottom = r.bottom - ovRect.top; }
  return {top, bottom};
}
/* 将覆盖层裁剪区更新为曲线显示区域，竖线/方框/标签均不越界 */
function applyCrosshairClip(reg){
  const cr = $('chClipRect');
  if(!cr) return;
  cr.setAttribute('y', reg.top);
  cr.setAttribute('height', reg.bottom - reg.top);
}
function setupCrosshair(){
  if($('crosshairOverlay')) return;   // 已创建过，避免重复
  const ov = el('div');
  ov.id = 'crosshairOverlay';
  const svg = document.createElementNS(SVG_NS,'svg');
  svg.setAttribute('width','100%');
  svg.setAttribute('height','100%');
  /* 裁剪到曲线显示区域：竖线/方框/标签都不会溢出到其他区域 */
  const clipDefs = document.createElementNS(SVG_NS,'defs');
  const clipPath = document.createElementNS(SVG_NS,'clipPath');
  clipPath.id = 'chClip';
  const clipRect = document.createElementNS(SVG_NS,'rect');
  clipRect.id = 'chClipRect';
  clipRect.setAttribute('x','0');
  clipRect.setAttribute('y','0');
  clipRect.setAttribute('width','100%');
  clipRect.setAttribute('height','100%');
  clipPath.appendChild(clipRect);
  clipDefs.appendChild(clipPath);
  const clipGroup = document.createElementNS(SVG_NS,'g');
  clipGroup.setAttribute('clip-path','url(#chClip)');
  const boxGroup = document.createElementNS(SVG_NS,'g');
  boxGroup.id = 'chBoxGroup';
  const line = document.createElementNS(SVG_NS,'line');
  line.id = 'chLine';
  line.setAttribute('y1','0');
  line.setAttribute('stroke','#3ddc84');
  line.setAttribute('stroke-width','1');
  line.setAttribute('stroke-dasharray','5 3');
  line.setAttribute('display','none');
  const labelRect = document.createElementNS(SVG_NS,'rect');
  labelRect.id = 'chLabelRect';
  labelRect.setAttribute('rx','3');
  labelRect.setAttribute('fill','#4a9eff');
  const labelText = document.createElementNS(SVG_NS,'text');
  labelText.id = 'chLabelText';
  labelText.setAttribute('fill','#04121f');
  labelText.setAttribute('font-size','11');
  labelText.setAttribute('text-anchor','middle');
  clipGroup.append(boxGroup, line, labelRect, labelText);
  svg.append(clipDefs, clipGroup);
  ov.appendChild(svg);
  $('analysisWrap').appendChild(ov);

  const drawBox = (c, t, ovRect)=>{
    const box = c._boxEl;
    if(!box) return;
    const series = c._series;
    if(!series || !series.length){ box.setAttribute('display','none'); return; }
    const idx = nearestDataIdx(series, t);
    const p = series[idx];
    if(!p || p[1]==null){ box.setAttribute('display','none'); return; }
    const px = c.convertToPixel({xAxisIndex:0}, p[0]);   // 数据点自身时间，精确落在圆点上
    const py = c.convertToPixel({yAxisIndex:0}, p[1]);
    if(px==null || py==null || !isFinite(px) || !isFinite(py)){ box.setAttribute('display','none'); return; }
    /* 数据点超出曲线纵向可见范围时隐藏方框（避免跑到相邻图表区域） */
    const ch = c.getDom().clientHeight;
    if(py < 0 || py > ch){ box.setAttribute('display','none'); return; }
    const cr = c.getDom().getBoundingClientRect();
    if(cr.bottom < ovRect.top || cr.top > ovRect.bottom){ box.setAttribute('display','none'); return; }
    const bx = cr.left - ovRect.left + px;   // 方框精确落在数据圆点上（不随竖线偏移）
    const by = cr.top - ovRect.top + py;
    box.setAttribute('width','10');          // 保持方框原有大小（切换圆点显示不影响）
    box.setAttribute('height','10');
    box.setAttribute('display','block');
    box.setAttribute('x', bx-5);
    box.setAttribute('y', by-5);
  };
  const hideAllBoxes = ()=>{
    charts.forEach(c=>{ if(c._boxEl) c._boxEl.setAttribute('display','none'); });
  };
  const updateLabel = (t, x, ovH)=>{
    const labelStr = t.toFixed(3)+'s';
    labelText.textContent = labelStr;
    const tw = labelStr.length * 6.5 + 10;
    labelRect.setAttribute('x', x - tw/2);
    labelRect.setAttribute('y', ovH - 33);
    labelRect.setAttribute('width', tw);
    labelRect.setAttribute('height', 16);
    labelText.setAttribute('x', x);
    labelText.setAttribute('y', ovH - 21);
  };
  const hideCrosshair = ()=>{
    /* 未固定时鼠标离开曲线区域：竖线保留在鼠标最后位置，不隐藏 */
    resetHoverColors();   /* 离开：悬停颜色恢复默认 */
  };
  document.addEventListener('mousemove',(e)=>{
    lastClientX=e.clientX; lastClientY=e.clientY;   /* 记录鼠标位置供离开方向判断 */
    moveHist.push({x:e.clientX,y:e.clientY,t:Date.now()});
    if(moveHist.length>12) moveHist.shift();
    const tgt = e.target && e.target.closest ? (e.target.closest('.chart') || e.target.closest('.xaxis-chart')) : null;
    if(!tgt){ hideCrosshair(); return; }
    const rect = tgt.getBoundingClientRect();
    const plotW = rect.width - 86;   // 左78 + 右8
    const mx = e.clientX - rect.left;
    if(plotW<=0 || mx<78 || mx>rect.width-8){ hideCrosshair(); return; }
    const t = curXMin + (mx-78)/plotW*(curXMax-curXMin);
    if(!isFinite(t)){ hideCrosshair(); return; }
    const ovRect = ov.getBoundingClientRect();
    lastT = t;
    hoveredChart = tgt.classList.contains('xaxis-chart') ? null : charts.find(c=>c.getDom()===tgt);
    updateHoverColors(hoveredChart);   /* 悬停颜色跟随（固定状态下保持默认） */
    if(pinned != null) return;                 // 已固定：显示保持不变
    // 吸附最近数据点仅用于时间（Real值/标签），竖线与方框始终与鼠标同一竖线
    let snapT = t;
    const lineX = e.clientX - ovRect.left;
    if(hoveredChart){
      const series = hoveredChart._series;
      const idx = (series && series.length) ? nearestDataIdx(series, t) : -1;
      const p = series && series[idx];
      if(p && p[1]!=null) snapT = p[0];
    }
    lastOverlayX = lineX;
    const reg = crosshairRegion(ovRect);        // 竖线仅贯穿曲线显示区域
    applyCrosshairClip(reg);
    updateLabel(snapT, lineX, reg.bottom);
    charts.forEach(c=>setLiveReal(c, snapT));
    hideAllBoxes();
    if(hoveredChart) drawBox(hoveredChart, snapT, ovRect);   // 仅悬停图表显示方框（定在数据圆点上）
    line.setAttribute('display','block');      // 竖线实时显示
    line.setAttribute('x1', lineX);
    line.setAttribute('x2', lineX);
    line.setAttribute('y1', reg.top);
    line.setAttribute('y2', reg.bottom);
    ov.classList.add('show');
  });
  document.addEventListener('click',(e)=>{
    const tgt = e.target && e.target.closest ? (e.target.closest('.chart') || e.target.closest('.xaxis-chart')) : null;
    if(!tgt || lastT==null) return;
    const ovRect = ov.getBoundingClientRect();
    if(pinned == null){
      pinned = lastT;                          // 固定：显示竖线+方框+Real+标签
      pinnedChart = hoveredChart;
      const reg = crosshairRegion(ovRect);
      applyCrosshairClip(reg);
      line.setAttribute('display','block');
      /* 竖线吸附到固定时间点的数据圆点位置（与方框同一X） */
      if(pinnedChart && pinnedChart._series && pinnedChart._series.length){
        const pidx=nearestDataIdx(pinnedChart._series, pinned);
        const pp=pinnedChart._series[pidx];
        if(pp && pp[1]!=null){
          const ppx=pinnedChart.convertToPixel({xAxisIndex:0}, pp[0]);
          if(ppx!=null && isFinite(ppx)){
            const pcr=pinnedChart.getDom().getBoundingClientRect();
            lastOverlayX = pcr.left - ovRect.left + ppx;
          }
        }
      }
      line.setAttribute('x1', lastOverlayX);
      line.setAttribute('x2', lastOverlayX);
      line.setAttribute('y1', reg.top);
      line.setAttribute('y2', reg.bottom);
      updateLabel(pinned, lastOverlayX, reg.bottom);
      charts.forEach(c=>setLiveReal(c, pinned));
      hideAllBoxes();
      if(pinnedChart) drawBox(pinnedChart, pinned, ovRect);
      resetHoverColors();   /* 固定后悬停颜色保持默认（白色） */
      ov.classList.add('show');
    } else {
      pinned = null;                           // 取消固定：竖线保留在当前位置
      pinnedChart = null;
    }
  });
  document.addEventListener('keydown',(e)=>{
    if(e.key==='Escape' && pinned != null){
      pinned = null;                           // 取消固定：竖线保留在当前位置
      pinnedChart = null;
    }
  });
  document.addEventListener('mouseleave', hideCrosshair);
  /* 未固定时鼠标离开曲线区域：左/右边界离开（含斜向）按X吸附最近边缘；
     上/下边沿离开时按最近移动方向判定（水平主导则吸附边缘，竖直主导则保留最后位置） */
  $('chartArea').addEventListener('mouseleave', (e)=>{
    if(pinned != null) return;
    resetHoverColors();   /* 离开曲线区：悬停颜色恢复默认 */
    const r=$('chartArea').getBoundingClientRect();
    if(e.clientY > r.top && e.clientY < r.bottom){
      if(e.clientX <= r.left) snapCrosshairToEdge('left');
      else if(e.clientX >= r.right) snapCrosshairToEdge('right');
      return;
    }
    /* 上/下边沿离开：按最近移动方向判定（向左滑出但经过上/下边沿时也吸附最左） */
    const h=moveHist;
    if(h.length>=2){
      const a=h[0], b=h[h.length-1];
      const dx=Math.abs(b.x-a.x), dy=Math.abs(b.y-a.y);
      if(dx>dy){
        if(b.x<a.x) snapCrosshairToEdge('left');
        else if(b.x>a.x) snapCrosshairToEdge('right');
      }
    }
    /* 竖直主导（向上/下离开）：竖线保留在鼠标最后位置 */
  });
  /* 固定竖线后：页面/图表区滚动时方框跟随数据点移动 */
  $('chartArea').addEventListener('scroll', ()=>{ if(pinned != null) refreshPinnedDisplay(); });
  window.addEventListener('scroll', ()=>{ if(pinned != null) refreshPinnedDisplay(); });
  window.addEventListener('resize', ()=>{ if(pinned != null) refreshPinnedDisplay(); });
  /* 布局变化（面板开合/全屏/信号选择区等）时刷新固定显示，避免竖线与方框停留在旧位置 */
  let pinnedRefreshTimer = null;
  new ResizeObserver(()=>{
    if(pinned == null) return;
    clearTimeout(pinnedRefreshTimer);
    pinnedRefreshTimer = setTimeout(()=>{ if(pinned != null) refreshPinnedDisplay(); }, 80);
    setTimeout(()=>{ if(pinned != null) refreshPinnedDisplay(); }, 350);
  }).observe($('analysisWrap'));
}
/* 在指定时间/位置绘制十字线显示（竖线+时间标签+Real值+方框），供初始状态与默认位置使用 */
function drawCrosshairAt(t, lineX){
  const ov=$('crosshairOverlay');
  const line=$('chLine');
  if(!ov || !line) return;
  const ovRect=ov.getBoundingClientRect();
  lastT=t; lastOverlayX=lineX;
  const reg=crosshairRegion(ovRect);
  applyCrosshairClip(reg);
  line.setAttribute('display','block');
  line.setAttribute('x1',lineX);
  line.setAttribute('x2',lineX);
  line.setAttribute('y1',reg.top);
  line.setAttribute('y2',reg.bottom);
  const labelStr=t.toFixed(3)+'s';
  const lt=$('chLabelText'), lr=$('chLabelRect');
  if(lt && lr){
    lt.textContent=labelStr;
    const tw=labelStr.length*6.5+10;
    lr.setAttribute('x',lineX-tw/2);
    lr.setAttribute('y',reg.bottom-33);
    lr.setAttribute('width',tw);
    lr.setAttribute('height',16);
    lt.setAttribute('x',lineX);
    lt.setAttribute('y',reg.bottom-21);
  }
  charts.forEach(c=>setLiveReal(c,t));
  /* 方框精确落在数据圆点上（取首个有数据的图表） */
  charts.forEach(c=>{ if(c._boxEl) c._boxEl.setAttribute('display','none'); });
  const c0=charts.find(c=>c._series && c._series.length);
  if(c0) drawBoxAtPoint(c0, t, ovRect);
  ov.classList.add('show');
}
/* 在数据圆点位置绘制方框（边缘停留/初始状态时与竖线同在边缘） */
function drawBoxAtPoint(c, t, ovRect){
  const box=c._boxEl;
  if(!box) return;
  const series=c._series;
  if(!series || !series.length){ box.setAttribute('display','none'); return; }
  const idx=nearestDataIdx(series, t);
  const p=series[idx];
  if(!p || p[1]==null){ box.setAttribute('display','none'); return; }
  const px=c.convertToPixel({xAxisIndex:0}, p[0]);
  const py=c.convertToPixel({yAxisIndex:0}, p[1]);
  if(px==null || py==null || !isFinite(px) || !isFinite(py)){ box.setAttribute('display','none'); return; }
  const ch=c.getDom().clientHeight;
  if(py<0 || py>ch){ box.setAttribute('display','none'); return; }
  const cr=c.getDom().getBoundingClientRect();
  if(cr.bottom<ovRect.top || cr.top>ovRect.bottom){ box.setAttribute('display','none'); return; }
  box.setAttribute('width','10');   /* 保持方框原有大小 */
  box.setAttribute('height','10');
  box.setAttribute('display','block');
  box.setAttribute('x', cr.left-ovRect.left+px-5);
  box.setAttribute('y', cr.top-ovRect.top+py-5);
}
/* 悬停颜色跟随：CANalyzer风格Real数值颜色跟随曲线；默认风格信号名称变亮蓝；固定/离开恢复 */
function updateHoverColors(hoveredChart){
  if(pinned != null){ resetHoverColors(); return; }   /* 竖线固定期间保持默认颜色 */
  if(uiStyle==='canalyzer'){
    charts.forEach(c=>{
      const lv=c._liveEl; if(!lv) return;
      const ve=lv.querySelector('.lvval'); if(!ve) return;
      ve.style.color = (c===hoveredChart) ? c._color : chartSkinColors().label;
    });
  } else {
    charts.forEach(c=>{
      const side=c._sideEl; if(!side) return;
      const nm=side.querySelector('.signame'); if(!nm) return;
      nm.style.color = (c===hoveredChart) ? chartSkinColors().curve : chartSkinColors().label;   /* 默认风格：悬停曲线时名称亮蓝 */
    });
  }
}
function resetHoverColors(){
  if(uiStyle==='canalyzer'){
    charts.forEach(c=>{
      const lv=c._liveEl; if(!lv) return;
      const ve=lv.querySelector('.lvval'); if(!ve) return;
      ve.style.color=chartSkinColors().label;
    });
  } else {
    charts.forEach(c=>{
      const side=c._sideEl; if(!side) return;
      const nm=side.querySelector('.signame'); if(!nm) return;
      nm.style.color=chartSkinColors().label;
    });
  }
}
/* 生成曲线后：竖虚线默认显示在所有曲线最右侧 */
function initCrosshairRight(){
  if(!charts.length || !state.ascData) return;
  const ov=$('crosshairOverlay');
  if(!ov) return;
  const ovRect=ov.getBoundingClientRect();
  let lineX=ovRect.width-8;
  const c0=charts.find(c=>c._series && c._series.length);
  if(c0){
    const px=c0.convertToPixel({xAxisIndex:0}, state.ascData.tMax);
    if(px!=null && isFinite(px)){
      const cr=c0.getDom().getBoundingClientRect();
      lineX=cr.left-ovRect.left+px;
    }
  }
  drawCrosshairAt(state.ascData.tMax, lineX);
}
/* 鼠标向左/右离开曲线区域时，竖线停到曲线最左/最右侧 */
function snapCrosshairToEdge(side){
  if(!charts.length || !state.ascData) return;
  const ov=$('crosshairOverlay');
  if(!ov) return;
  const t = side==='left' ? curXMin : curXMax;
  const ovRect=ov.getBoundingClientRect();
  let lineX = side==='left' ? 78 : ovRect.width-8;
  const c0=charts.find(c=>c._series && c._series.length);
  if(c0){
    const px=c0.convertToPixel({xAxisIndex:0}, t);
    if(px!=null && isFinite(px)){
      const cr=c0.getDom().getBoundingClientRect();
      lineX=cr.left-ovRect.left+px;
    }
  }
  drawCrosshairAt(t, lineX);
}
/* 渲染完成后为每个信号图表创建/重建方框元素 */
function setupCrosshairBoxes(){
  const group = $('chBoxGroup');
  if(!group) return;
  while(group.firstChild) group.firstChild.remove();
  charts.forEach(c=>{
    const box = document.createElementNS(SVG_NS,'rect');
    box.setAttribute('width','10');
    box.setAttribute('height','10');
    box.setAttribute('rx','1');
    box.setAttribute('fill','rgba(255,255,255,0.12)');
    box.setAttribute('stroke','#ffffff');
    box.setAttribute('stroke-width','1');
    box.setAttribute('display','none');
    group.appendChild(box);
    c._boxEl = box;
  });
}
/* 横轴缩放后：以固定竖线为中心缩放并保持竖线与方框贴合 */
function refreshPinnedDisplay(){
  if(pinned == null || !pinnedChart) return;
  const ov = $('crosshairOverlay');
  const line = $('chLine');
  if(!ov || !line) return;
  const ovRect = ov.getBoundingClientRect();
  const series = pinnedChart._series;
  const idx = series && series.length ? nearestDataIdx(series, pinned) : -1;
  const p = series && series[idx];
  let lineX = lastOverlayX;
  if(p && p[1]!=null){
    const px = pinnedChart.convertToPixel({xAxisIndex:0}, p[0]);
    if(px!=null && isFinite(px)){
      const cr = pinnedChart.getDom().getBoundingClientRect();
      lineX = cr.left - ovRect.left + px;   /* 竖线跟随固定数据点（缩放/滚动后无偏移） */
    }
  }
  lastOverlayX = lineX;
  const reg = crosshairRegion(ovRect);
  applyCrosshairClip(reg);
  line.setAttribute('x1', lineX);
  line.setAttribute('x2', lineX);
  line.setAttribute('y1', reg.top);
  line.setAttribute('y2', reg.bottom);
  const labelStr = pinned.toFixed(3)+'s';
  const lt = $('chLabelText');
  const lr = $('chLabelRect');
  if(lt && lr){
    lt.textContent = labelStr;
    const tw = labelStr.length * 6.5 + 10;
    lr.setAttribute('x', lineX - tw/2);
    lr.setAttribute('y', reg.bottom - 33);
    lr.setAttribute('width', tw);
    lr.setAttribute('height', 16);
    lt.setAttribute('x', lineX);
    lt.setAttribute('y', reg.bottom - 21);
  }
  const box = pinnedChart._boxEl;
  if(box && p && p[1]!=null){
    const px = pinnedChart.convertToPixel({xAxisIndex:0}, p[0]);
    const py = pinnedChart.convertToPixel({yAxisIndex:0}, p[1]);
    if(px!=null && py!=null && isFinite(px) && isFinite(py)){
      const ch = pinnedChart.getDom().clientHeight;
      if(py < 0 || py > ch){ box.setAttribute('display','none'); return; }
      const cr = pinnedChart.getDom().getBoundingClientRect();
      box.setAttribute('width','10');   /* 保持方框原有大小 */
      box.setAttribute('height','10');
      box.setAttribute('display','block');
      box.setAttribute('x', cr.left - ovRect.left + px - 5);   /* 方框定在数据圆点上 */
      box.setAttribute('y', cr.top - ovRect.top + py - 5);
    }
  }
  charts.forEach(c=>setLiveReal(c, pinned));
}

/* Replace out-of-bounds y-values with null so the line breaks into separate segments.
   This ensures the out-of-range portion is truly empty (no line along the boundary)
   while keeping every visible point at its exact coordinate. */
function clipSeriesY(chart, lo, hi){
  const orig = chart._series;
  if(!orig || orig.length === 0) return;
  if(lo == null || hi == null){
    chart.setOption({series:[{data:orig}]});
    return;
  }
  const n = orig.length;
  const newData = new Array(n);
  for(let i = 0; i < n; i++){
    const p = orig[i];
    const v = p[1];
    if(v != null && (v < lo || v > hi)){
      newData[i] = [p[0], null];
    } else {
      newData[i] = p;
    }
  }
  chart.setOption({series:[{data:newData}]});
}

/* y auto-fit: 使用信号的全局最大最小值，并模拟鼠标在Y轴中心处进行一格滚轮缩放（放大范围，留出空间） */
function fitY(chart){
  const stats=chart._stats;
  if(!stats || stats.count===0) return;
  let ymin=stats.min, ymax=stats.max;
  if(ymin===ymax){ ymin-=1; ymax+=1; }
  /* 模拟鼠标在Y轴中心处进行一格滚轮缩放（zoom out, factor=1.2） */
  const center=(ymin+ymax)/2;
  const halfRange=(ymax-ymin)/2;
  ymin=center-halfRange*1.2;
  ymax=center+halfRange*1.2;
  chart.setOption({yAxis:{min:ymin,max:ymax}});
  clipSeriesY(chart, ymin, ymax);
  if(chart===yTargetChart) updateYInputs(chart);
}
function fitAllY(){ charts.forEach(c=>fitY(c)); if(pinned != null) refreshPinnedDisplay(); }

function updateYInputs(chart){
  const minEl=$('gYmin'), maxEl=$('gYmax');
  if(!minEl||!maxEl||!chart) return;
  const option=chart.getOption();
  const axis=option.yAxis&&option.yAxis[0];
  if(!axis) return;
  minEl.value=axis.min==null?'':String(axis.min);
  maxEl.value=axis.max==null?'':String(axis.max);
  const name=chart._sig&&chart._sig.name||'当前曲线';
  minEl.title=name+' Y 轴最小值';
  maxEl.title=name+' Y 轴最大值';
}
function setYTargetChart(chart){
  if(!chart||!charts.includes(chart)) return false;
  yTargetChart=chart;
  document.querySelectorAll('.chart-card.y-target').forEach(card=>card.classList.remove('y-target'));
  const card=chart.getDom().closest('.chart-card');
  if(card) card.classList.add('y-target');
  updateYInputs(chart);
  return true;
}
function applyYRange(){
  if(!yTargetChart&&charts.length) setYTargetChart(charts[0]);
  if(!yTargetChart) return false;
  const lo=parseFloat($('gYmin').value);
  const hi=parseFloat($('gYmax').value);
  if(!Number.isFinite(lo)||!Number.isFinite(hi)||lo>=hi) return false;
  yTargetChart.setOption({yAxis:{min:lo,max:hi}});
  clipSeriesY(yTargetChart,lo,hi);
  if(pinned!=null) refreshPinnedDisplay();
  return true;
}
function setupYTargetControls(){
  charts.forEach(chart=>{
    chart.getDom().addEventListener('pointerdown',()=>setYTargetChart(chart),{passive:true});
  });
  if(charts.length) setYTargetChart(charts[0]);
}

/* sync x-axis across charts + custom wheel zoom on axes */
function syncXAxis(nLo, nHi){
  curXMin = nLo; curXMax = nHi;
  charts.forEach(c=>c.setOption({xAxis:{min:nLo,max:nHi}}));
  if(xAxisChart) xAxisChart.setOption({xAxis:{min:nLo,max:nHi}});
  updateXInputs(nLo, nHi);
  if(pinned != null) refreshPinnedDisplay();   // 固定状态：竖线贴合方框
}
function updateXInputs(lo, hi){
  const minEl=$('gXmin'), maxEl=$('gXmax');
  if(!minEl||!maxEl) return;
  if(lo!=null) minEl.value=lo.toFixed(3);
  if(hi!=null) maxEl.value=hi.toFixed(3);
}
function setupSync(){
  /* capture-phase wheel on chartArea: if not on Y axis → scroll, else let chart handle Y zoom */
  const chartAreaEl=$('chartArea');
  chartAreaEl.addEventListener('wheel',(e)=>{
    /* check if mouse is on Y axis of the chart that received the event */
    let onYAxis=false;
    for(const c of charts){
      const dom=c.getDom();
      if(!dom.contains(e.target)) continue;
      const rect=dom.getBoundingClientRect();
      const mx=e.clientX-rect.left, my=e.clientY-rect.top;
      const h=rect.height;
      const opt=c.getOption();
      const grid=opt.grid||{left:78,top:0,bottom:0};
      const gL=typeof grid.left==='number'?grid.left:78;
      const gT=typeof grid.top==='number'?grid.top:0;
      const gB=typeof grid.bottom==='number'?grid.bottom:0;
      if(mx<=gL && my>=gT && my<=(h-gB)){ onYAxis=true; break; }
    }
    if(onYAxis) return; /* let chart's Y zoom handler work */
    e.preventDefault();
    e.stopImmediatePropagation();
    chartAreaEl.scrollTop += e.deltaY;
  },{passive:false,capture:true});

  charts.forEach(src=>{
    /* custom wheel: Y axis area → Y zoom (per chart, anchored at mouse) */
    const dom=src.getDom();
    dom.addEventListener('wheel',(e)=>{
      const rect=dom.getBoundingClientRect();
      const mx=e.clientX-rect.left, my=e.clientY-rect.top;
      const w=rect.width, h=rect.height;
      const opt=src.getOption();
      const grid=opt.grid||{left:78,right:8,top:0,bottom:0};
      const gL=typeof grid.left==='number'?grid.left:78;
      const gR=typeof grid.right==='number'?grid.right:8;
      const gT=typeof grid.top==='number'?grid.top:0;
      const gB=typeof grid.bottom==='number'?grid.bottom:0;
      const onYAxis = mx <= gL && my >= gT && my <= (h-gB);
      if(!onYAxis) return; /* let page scroll */
      e.preventDefault();
      const factor = e.deltaY > 0 ? 1.2 : 0.83;
      const yAx=opt.yAxis[0];
      let lo=yAx.min, hi=yAx.max;
      if(lo==null||hi==null){
        const st=src._stats;
        if(st&&st.count>0){ lo=st.min; hi=st.max; } else { lo=-1; hi=1; }
      }
      if(lo===hi){ lo-=1; hi+=1; }
      /* convert mouse Y pixel to data value (Y axis is bottom-to-top) */
      const plotH=h-gT-gB;
      const py=Math.max(0,Math.min(plotH, my-gT));
      const anchor=hi-(hi-lo)*(py/plotH);
      const nLo=anchor-(anchor-lo)*factor;
      const nHi=anchor+(hi-anchor)*factor;
      src.setOption({yAxis:{min:nLo,max:nHi}});
      clipSeriesY(src, nLo, nHi);
      if(pinned != null) refreshPinnedDisplay();   /* 纵轴缩放后固定方框跟随曲线 */
    },{passive:false});
  });
  /* x-axis chart: scroll anywhere → X zoom (synced, anchored at mouse) */
  if(xAxisChart){
    const dom=xAxisChart.getDom();
    dom.addEventListener('wheel',(e)=>{
      e.preventDefault();
      const rect=dom.getBoundingClientRect();
      const mx=e.clientX-rect.left;
      const w=rect.width;
      const opt=xAxisChart.getOption();
      const grid=opt.grid||{left:78,right:8};
      const gL=typeof grid.left==='number'?grid.left:78;
      const gR=typeof grid.right==='number'?grid.right:8;
      const xAx=opt.xAxis[0];
      let lo=xAx.min, hi=xAx.max;
      if(lo==null||hi==null){ lo=state.ascData.tMin; hi=state.ascData.tMax; }
      const plotW=w-gL-gR;
      /* 竖线已固定：以固定竖线为中心缩放；未固定：以鼠标位置为中心 */
      let anchor;
      if(pinned != null){
        anchor = pinned;
      } else {
        const px=Math.max(0,Math.min(plotW, mx-gL));
        anchor=lo+(hi-lo)*(px/plotW);
      }
      const factor = e.deltaY > 0 ? 1.2 : 0.83;
      const nLo=anchor-(anchor-lo)*factor;
      const nHi=anchor+(hi-anchor)*factor;
      syncXAxis(nLo, nHi);
    },{passive:false});
  }
}
function resetZoom(){
  const tMin=state.ascData.tMin, tMax=state.ascData.tMax;
  syncXAxis(tMin, tMax);
}

/* ---------- analysis panel ---------- */
function messageIntervalStats(source){
  if(!source||!source.map||!Array.isArray(source.idOrder)) return [];
  const rows=[];
  for(const key of source.idOrder){
    const entry=source.map[key];
    if(!entry) continue;
    const times=entry.times||[];
    const frameCount=times.length;
    let avgIntervalMs=null,minIntervalMs=null,maxIntervalMs=null;
    if(frameCount>1){
      let sum=0,min=Infinity,max=-Infinity;
      for(let i=1;i<frameCount;i++){
        const interval=(times[i]-times[i-1])*1000;
        sum+=interval;
        if(interval<min) min=interval;
        if(interval>max) max=interval;
      }
      avgIntervalMs=sum/(frameCount-1);
      minIntervalMs=min;
      maxIntervalMs=max;
    }
    rows.push({key,realId:entry.realId,isExt:entry.isExt,frameCount,avgIntervalMs,minIntervalMs,maxIntervalMs});
  }
  rows.sort((a,b)=>a.realId-b.realId||Number(a.isExt)-Number(b.isExt));
  return rows;
}
function formatIntervalMs(value){
  return value==null||!Number.isFinite(value)?'—':value.toFixed(3);
}
function renderMessageIntervalTable(){
  const rows=messageIntervalStats(state.ascData);
  let html='<section class="msg-stat-section"><h3 class="msg-stat-title">报文统计</h3><h4 class="msg-stat-subtitle">1. 帧间隔（时间差）统计</h4><div class="msg-stat-scroll"><table class="msg-stat-table"><thead><tr><th>CAN ID</th><th>报文名称</th><th>总帧数</th><th>平均帧间隔/ms</th><th>最小帧间隔/ms</th><th>最大帧间隔/ms</th></tr></thead><tbody>';
  for(const row of rows){
    const msg=state.dbcData&&state.dbcData.messages[row.key];
    const name=msg&&msg.name?msg.name:'DBC未定义';
    html+=`<tr><td>${fmtId(row.realId,row.isExt)}</td><td>${escapeHtml(name)}</td><td>${row.frameCount.toLocaleString()}</td><td>${formatIntervalMs(row.avgIntervalMs)}</td><td>${formatIntervalMs(row.minIntervalMs)}</td><td>${formatIntervalMs(row.maxIntervalMs)}</td></tr>`;
  }
  if(!rows.length) html+='<tr><td colspan="6">当前数据源没有可统计的报文</td></tr>';
  html+='</tbody></table></div><div class="msg-stat-note">帧间隔按当前通道与方向内、同一 CAN ID 的相邻时间戳计算；单帧报文显示“—”。</div></section>';
  return html;
}
function renderAnalysis(sigs){
  const panel=$('analysisPanel');
  const issues=[];
  const gapCache=new Map();
  const reportedGaps=new Set();
  // summary
  const dur=state.ascData.tMax-state.ascData.tMin;
  const rate=dur>0?(state.ascData.totalMessages/dur):0;
  const dbcIds=new Set(Object.keys(state.dbcData.messages));
  const unknownIds=state.ascData.idOrder.filter(k=>!dbcIds.has(k));
  let sumHtml=`<div class="a-summary">
    <span class="chip">数据源 <b>${escapeHtml(state.ascData.label)}</b></span>
    <span class="chip">报文总数 <b>${state.ascData.totalMessages.toLocaleString()}</b></span>
    <span class="chip">时间范围 <b>${state.ascData.tMin.toFixed(3)}–${state.ascData.tMax.toFixed(3)} s</b> (时长 ${dur.toFixed(3)} s)</span>
    <span class="chip">平均报文率 <b>${rate.toFixed(1)}</b> msg/s</span>
    <span class="chip">不同ID数 <b>${state.ascData.idOrder.length}</b></span>
    <span class="chip ${unknownIds.length?'warn':''}">未知ID(DBC未定义) <b>${unknownIds.length}</b></span>
    <span class="chip">已选信号 <b>${sigs.length}</b></span>
  </div>`;
  // unknown id issues
  unknownIds.forEach(k=>{
    const e=state.ascData.map[k];
    issues.push({sev:'warn', tag:fmtId(e.realId,e.isExt), text:`未知报文出现 <b>${e.count}</b> 次（DBC 中未定义，无法解析信号）`});
  });
  // per-signal analysis
  for(const sig of sigs){
    if(sig.precisionUnsupported){
      issues.push({sev:'err',tag:sig.name,text:`信号长度为 ${sig.length} 位，超过浏览器可精确绘制的 53 位整数范围，已跳过以避免显示错误数值`});
      continue;
    }
    const msg=state.dbcData.messages[sig.messageKey];
    if(sig.muxValue!=null&&(!msg||!msg.multiplexer)){
      issues.push({sev:'err',tag:sig.name,text:'DBC 定义了复用分支，但未找到对应的复用开关信号'});
      continue;
    }
    const md=state.ascData.map[sig.messageKey];
    const found = charts.find(c=>c._sig===sig);
    const series = (found && found._series) ? found._series : buildSeries(sig);
    const st=(found&&found._stats)?found._stats:computeStats(series,sig);
    if(md&&!signalFitsDlc(sig,md.dlc)){
      issues.push({sev:'err',tag:sig.name,text:`信号位定义超出 ASC 实际帧长度（${md.dlc} 字节），已跳过以避免用零补齐产生错误波形`});
      continue;
    }
    if(!md || st.count===0){
      issues.push({sev:'err', tag:sig.name, text:`信号无数据：报文 ${escapeHtml(sig.messageName)} 在 ASC 中未出现`});
      continue;
    }
    // out of range
    if(st.outRange>0 && sig.min!==-Infinity && sig.max!==Infinity){
      const pct=(st.outRange/st.count*100);
      issues.push({sev: pct>5?'err':'warn', tag:sig.name, text:`${st.outRange} 个采样(${pct.toFixed(1)}%) 超出物理范围 [${sig.min}, ${sig.max}] ${escapeHtml(sig.unit)}`});
    }
    // constant / stuck
    if(st.count>20 && st.allSame){
      issues.push({sev:'err', tag:sig.name, text:`信号长时间恒定 = ${st.min} ${escapeHtml(sig.unit)}（可能传感器故障或信号未更新）`});
    } else if(st.count>20 && st.std< (st.max-st.min)*0.0005 && st.max!==st.min){
      issues.push({sev:'warn', tag:sig.name, text:`信号变化极小 (σ=${st.std.toFixed(4)})，近恒定状态`});
    }
    // gaps / dropouts
    if(!gapCache.has(sig.messageKey)) gapCache.set(sig.messageKey,analyzeGaps(md));
    const g=gapCache.get(sig.messageKey);
    if(g && !reportedGaps.has(sig.messageKey) && g.med>0 && g.maxGap>g.med*3 && g.maxGap>g.med+0.005){
      reportedGaps.add(sig.messageKey);
      issues.push({sev:'warn', tag:sig.messageName, text:`报文周期约 ${(g.med*1000).toFixed(1)} ms，检测到 ${g.bigGaps} 处疑似丢帧，最大间隔 ${(g.maxGap*1000).toFixed(1)} ms${g.sampled?'（周期基于抽样估算）':''}`});
    }
    // extreme value near bounds (possible glitch)
    if(st.count>20 && sig.min!==-Infinity && sig.max!==Infinity){
      // detect single-point spikes beyond range then back
    }
  }
  let html=sumHtml+renderMessageIntervalTable();
  if(issues.length){
    html+=`<div style="font-size:12px;color:var(--txt2);margin:6px 0;">检测到 ${issues.length} 项分析结果：</div><div class="a-issues">`;
    for(const it of issues){
      const icon = it.sev==='err'?'⛔':'⚠';
      html+=`<div class="issue ${it.sev}"><span class="sev">${icon}</span><span class="tag">${escapeHtml(it.tag)}</span><span>${it.text}</span></div>`;
    }
    html+='</div>';
  } else {
    html+=`<div style="font-size:12px;color:var(--accent2);margin-top:4px;">✓ 未检测到明显异常</div>`;
  }
  panel.innerHTML=html;
  const minBtn=el('button','fs-btn');
  minBtn.id='anaMinimize';
  minBtn.title='最小化';
  minBtn.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 12h14"/></svg>';
  minBtn.onclick=()=>{
    if(fsMode==='analysis') exitFullscreen();
    hideAnalysisPanel();
  };
  panel.appendChild(minBtn);
  const anaFs=el('button','fs-btn');
  anaFs.id='anaFullscreen';
  anaFs.title='全屏显示分析';
  anaFs.innerHTML = fsMode==='analysis' ? ICON_COMPRESS : ICON_EXPAND;
  anaFs.onclick=()=>toggleAnalysisFullscreen();
  panel.appendChild(anaFs);
}

/* ---------- wire up UI ---------- */
/* 加载文本框"加载中."循环动画 */
let loadTxtTimer = null;
let navNoticeTimer = null;
function showPendingNavNotice(clientX, clientY){
  const notice=$('navNotice');
  notice.textContent='页面还未完成开发，不急不急～';
  notice.classList.remove('show');
  notice.style.left=Math.max(8,clientX+14)+'px';
  notice.style.top=Math.max(8,clientY+12)+'px';
  void notice.offsetWidth;   /* 重复点击时重新播放提示动画 */
  const rect=notice.getBoundingClientRect();
  if(rect.right>innerWidth-8) notice.style.left=Math.max(8,clientX-rect.width-14)+'px';
  if(rect.bottom>innerHeight-8) notice.style.top=Math.max(8,clientY-rect.height-12)+'px';
  notice.classList.add('show');
  clearTimeout(navNoticeTimer);
  navNoticeTimer=setTimeout(()=>notice.classList.remove('show'),1850);
}
$('topNav').addEventListener('click',event=>{
  const item=event.target.closest('.nav-item.pending');
  if(item) showPendingNavNotice(event.clientX,event.clientY);
});
function startLoadTxt(el){
  stopLoadTxt();
  let dots = 0;
  const update = ()=>{
    dots = (dots % 3) + 1;
    el.textContent = '加载中' + '.'.repeat(dots);
  };
  update();
  loadTxtTimer = setInterval(update, 400);
}
function stopLoadTxt(){
  if(loadTxtTimer){ clearInterval(loadTxtTimer); loadTxtTimer = null; }
}
$('btnDbc').onclick=()=>{ startLoadTxt($('dbcInfo')); $('fileDbc').click(); };
$('btnAsc').onclick=()=>{ startLoadTxt($('ascInfo')); $('fileAsc').click(); };
$('fileDbc').addEventListener('cancel',()=>{
  stopLoadTxt();
  $('dbcInfo').textContent=dbcFileName||'未加载';
  $('dbcInfo').classList.toggle('loaded',!!state.dbcData);
});
$('fileAsc').addEventListener('cancel',()=>{
  stopLoadTxt();
  $('ascInfo').textContent=ascFileName||'未加载';
  $('ascInfo').classList.toggle('loaded',!!ascFileData);
});

async function loadDbcText(name, txt, showBusy){
  const token = showBusy ? startBusy('解析 DBC 文件…', ()=>{ token.cancelled=true; }, {immediate:true}) : null;
  try{
    if(showBusy) await nextPaint();
    let lastPct=-1;
    const parsed = await parseDBC(txt, showBusy ? ()=>token.cancelled : null, showBusy?p=>{
      const pct=Math.round(p*100);
      if(pct!==lastPct){ lastPct=pct; $('busyText').textContent=`解析 DBC 文件… ${pct}%`; }
    }:null);
    if(showBusy && (token.cancelled || !parsed || parsed.cancelled)){
      $('dbcInfo').textContent=dbcFileName||'未加载';
      $('dbcInfo').classList.toggle('loaded',!!state.dbcData);
      toast('已取消 DBC 解析'); return;
    }
    if(!parsed||parsed.signals.length===0){
      $('dbcInfo').textContent='未加载'; $('dbcInfo').classList.remove('loaded');
      clearDbcState('DBC 文件无可识别信号');
      toast('DBC 文件无可识别信号'); return;
    }
    state.dbcData=parsed;
    dbcFileName=name;
    $('dbcInfo').textContent = name;   /* 显示文件路径+文件名 */
    $('dbcInfo').classList.add('loaded');
    if(charts.length) disposeCharts();   /* 重新加载 DBC 后立即清空旧曲线，避免显示过期数据 */
    $('sigToggle').classList.add('active');   /* 加载 DBC 后信号选择按钮高亮 */
    const signalPanel=$('sigBar');
    signalPanel.classList.remove('collapsed','resized');
    signalPanel.classList.add('expanded');
    signalPanel.style.height='';
    signalPanel.style.flex='';
    signalPanel.style.transition='';
    $('totalCount').textContent=state.dbcData.signals.length;
    selectedSet.clear();
    renderSignalList(); renderPickedList(); updateSelCount(); updateStartBtn();
    toast(`DBC 已加载：${state.dbcData.signals.length} 个信号`);
  }catch(err){
    $('dbcInfo').textContent='加载失败'; $('dbcInfo').classList.remove('loaded');
    clearDbcState('DBC 解析失败');
    toast('DBC 解析失败：'+err.message);
  }
  finally{ stopLoadTxt(); if(showBusy) finishBusy(); }
}
function clearDbcState(message){
  state.dbcData=null; dbcFileName='';
  selectedSet.clear();
  disposeCharts();
  renderSignalList(); renderPickedList(); updateSelCount(); updateStartBtn();
  $('contentTitle').textContent=message||'请加载有效的 DBC 文件';
}
function clearAscState(message){
  ascFileData=null; state.ascData=null; ascFileName='';
  const source=$('ascSource');
  source.innerHTML=''; source.classList.add('hidden');
  disposeCharts();
  renderSignalList(); renderPickedList(); updateSelCount(); updateStartBtn();
  $('contentTitle').textContent=message||'请加载有效的 ASC 文件';
}
function activateAscSource(sourceKey, announce){
  if(!ascFileData||!ascFileData.sources[sourceKey]) return;
  state.ascData=ascFileData.sources[sourceKey];
  disposeCharts();
  curXMin=state.ascData.tMin; curXMax=state.ascData.tMax;
  renderSignalList(); renderPickedList(); updateSelCount(); updateStartBtn();
  $('contentTitle').textContent=`已选择 ${state.ascData.label}，请选择信号并生成曲线`;
  if(announce) toast(`已切换至 ${state.ascData.label}：${state.ascData.totalMessages.toLocaleString()} 帧`);
}
function configureAscSources(parsed){
  const source=$('ascSource');
  source.innerHTML='';
  for(const key of parsed.sourceOrder){
    const item=parsed.sources[key];
    const option=document.createElement('option');
    option.value=key;
    option.textContent=`${item.label} · ${item.totalMessages.toLocaleString()} 帧`;
    source.appendChild(option);
  }
  source.classList.toggle('hidden',parsed.sourceOrder.length<=1);
  const first=parsed.sourceOrder[0];
  source.value=first;
  activateAscSource(first,false);
}
function showFdNote(count){
  const note=$('fdNote');
  if(!note) return;
  if(!count){ note.hidden=true; note.textContent=''; return; }
  note.hidden=false;
  note.textContent=`识别到 ${count} 帧 CAN FD，没有静默丢弃。也可先到格式转换页。`;
}
function applyParsedAsc(name, parsed){
  showFdNote(parsed&&parsed.fdFrames);
  if(!parsed||parsed.totalMessages===0){
    $('ascInfo').textContent='未加载'; $('ascInfo').classList.remove('loaded');
    clearAscState('日志无可识别数据帧');
    toast(parsed&&parsed.fdFrames?'CAN FD 已识别，但没有可绘制的数据帧':'日志无可识别数据帧'); return false;
  }
  ascFileData=parsed; ascFileName=name;
  $('ascInfo').textContent=name;
  $('ascInfo').classList.add('loaded');
  configureAscSources(parsed);
  const skipped=parsed.rejectedFrames?`，已跳过 ${parsed.rejectedFrames} 个非数据或无效帧`:'';
  toast(`日志已加载：${parsed.totalMessages.toLocaleString()} 帧${skipped}`);
  return true;
}
async function loadAscText(name, txt, showBusy){
  hideLoading();
  const token = showBusy ? startBusy('解析 ASC 文件…', ()=>{ token.cancelled=true; }, {immediate:true}) : null;
  try{
    if(showBusy) await nextPaint();
    let lastPct=-1;
    const parsed = await parseASC(txt, showBusy?p=>{
      const pct=Math.round(p*100);
      if(pct!==lastPct){ lastPct=pct; $('busyText').textContent=`解析 ASC 文件… ${pct}%`; }
    }:null, showBusy ? ()=>token.cancelled : null);
    if(showBusy && (token.cancelled || !parsed || parsed.cancelled)){
      $('ascInfo').textContent=ascFileName||'未加载';
      toast('已取消 ASC 解析'); return;
    }
    applyParsedAsc(name,parsed);
  }catch(err){
    $('ascInfo').textContent='加载失败'; $('ascInfo').classList.remove('loaded');
    clearAscState('ASC 解析失败');
    toast('ASC 解析失败：'+err.message);
  }
  finally{ stopLoadTxt(); if(showBusy) finishBusy(); }
}
async function loadAscFile(file, showBusy){
  hideLoading();
  const blf=await isBlfFile(file);
  const token=showBusy?startBusy(blf?'读取并解析 BLF 文件…':'读取并解析 ASC 文件…',()=>{ token.cancelled=true; },{immediate:true}):null;
  try{
    if(showBusy) await nextPaint();
    if(blf){
      let lastPct=-1;
      const parsed=await parseBlfFile(file, showBusy?p=>{
        const pct=Math.round((p||0)*100);
        if(pct!==lastPct){ lastPct=pct; $('busyText').textContent=`读取并解析 BLF 文件… ${pct}%`; }
      }:null, showBusy?()=>token.cancelled:null);
      if(showBusy && (token.cancelled || !parsed || parsed.cancelled)){
        $('ascInfo').textContent=ascFileName||'未加载';
        $('ascInfo').classList.toggle('loaded',!!ascFileData);
        toast('已取消日志解析'); return;
      }
      applyParsedAsc(file.name, parsed);
      return;
    }
    let lastPct=-1;
    const parsed=await parseASCFile(file,p=>{
      if(!showBusy) return;
      const pct=Math.round(p*100);
      if(pct!==lastPct){ lastPct=pct; $('busyText').textContent=`读取并解析 ASC 文件… ${pct}%`; }
    },showBusy?()=>token.cancelled:null);
    if(showBusy&&(token.cancelled||!parsed||parsed.cancelled)){
      $('ascInfo').textContent=ascFileName||'未加载';
      $('ascInfo').classList.toggle('loaded',!!ascFileData);
      toast('已取消 ASC 解析'); return;
    }
    applyParsedAsc(file.name,parsed);
  }catch(err){
    $('ascInfo').textContent='加载失败'; $('ascInfo').classList.remove('loaded');
    clearAscState('ASC 读取或解析失败');
    toast('ASC 读取或解析失败：'+err.message);
  }finally{
    stopLoadTxt();
    if(showBusy) finishBusy();
  }
}
$('ascSource').addEventListener('change',e=>activateAscSource(e.target.value,true));
$('fileDbc').onchange=async e=>{
  const f=e.target.files[0]; if(!f) return;
  $('btnDbc').classList.remove('primary');
  await nextPaint();
  try{ await loadDbcText(f.name,await readText(f),f.size>=50*1024); }
  catch(error){ stopLoadTxt(); $('dbcInfo').textContent='读取失败'; toast('DBC 读取失败：'+error.message); }
  finally{ e.target.value=''; }
};   /* 仅显示干净文件名（浏览器不提供真实路径） */
async function handleAscFileSelection(e){
  const input=e.currentTarget;
  if(input._handlingFileSelection) return;
  const f=input.files&&input.files[0]; if(!f) return;
  input._handlingFileSelection=true;
  ascFileSize=f.size; $('btnAsc').classList.remove('primary');
  const big=f.size>=50*1024*1024;
  stopLoadTxt();
  $('ascInfo').textContent=`${f.name}（读取中）`;
  $('ascInfo').classList.remove('loaded');
  await nextPaint();
  try{ await loadAscFile(f,big); }
  finally{ input.value=''; input._handlingFileSelection=false; }
}
/* iOS 某些版本只可靠触发 input，桌面浏览器通常还会继续触发 change；状态位避免重复解析。 */
$('fileAsc').addEventListener('input',handleAscFileSelection);
$('fileAsc').addEventListener('change',handleAscFileSelection);   /* 仅显示干净文件名（浏览器不提供真实路径） */

// expose for testing/automation
window.__can={
  parseDBC,parseASC,parseASCFile,extractRawAt,toPhysical,buildSeries,
  loadDbcText,loadAscText,loadAscFile,activateAscSource,renderCharts,renderAnalysis,selectedSet,
  signalFitsDlc,setYTargetChart,applyYRange,messageIntervalStats,
  get dbc(){return state.dbcData;},get asc(){return state.ascData;},get ascFile(){return ascFileData;},get charts(){return charts;}
};
$('searchInput').addEventListener('input', debounce(()=>renderSignalList(),120));
/* 信号选择框收起时，点击搜索输入框自动展开 */
$('searchInput').addEventListener('focus', ()=>{
  const bar=$('sigBar');
  if(bar.classList.contains('collapsed')){
    bar.classList.remove('collapsed');
    bar.classList.add('expanded');
    bar.classList.remove('resized');
    bar.style.height='';
    bar.style.flex='';
    bar.style.transition='';
    setTimeout(resizeAllCharts,250);
  }
});
/* 样式切换：默认风格(06c2dffb) ↔ CANalyzer风格(最新) */
$('btnStyleToggle').onclick=()=>{
  uiStyle = uiStyle==='classic' ? 'canalyzer' : 'classic';
  document.getElementById('app').classList.toggle('ui-classic', uiStyle==='classic');
  $('btnStyleToggle').textContent = uiStyle==='classic' ? '切换为CANalyzer风格' : '切换为默认风格';
  if(charts.length) renderCharts();
};
$('btnSelectAll').onclick=()=>{
  if(!state.dbcData) return;
  document.querySelectorAll('#sigList .sig-item input').forEach(cb=>{ cb.checked=true; selectedSet.add(cb.dataset.key); });
  invalidateSelectionResults();
  updateSelCount();
  renderPickedList();
};
$('btnClearAll').onclick=()=>{
  selectedSet.clear();
  document.querySelectorAll('#sigList .sig-item input').forEach(cb=>cb.checked=false);
  invalidateSelectionResults();
  updateSelCount();
  renderPickedList();
};
$('btnClearNoData').onclick=()=>{
  if(!selectedSet.size) return;
  let removed=0;
  for(const k of Array.from(selectedSet)){
    const [mk,sname]=k.split('::');
    const msg=state.dbcData && state.dbcData.messages[mk];
    if(!msg) continue;
    const s=msg.signals.find(x=>x.name===sname);
    if(s && !signalHasData(s)){ selectedSet.delete(k); removed++; }
  }
  if(removed>0){
    document.querySelectorAll('#sigList .sig-item input').forEach(cb=>{ if(!selectedSet.has(cb.dataset.key)) cb.checked=false; });
    invalidateSelectionResults();
    updateSelCount();
    renderPickedList();
    toast(`已清除 ${removed} 个无数据信号`);
  } else {
    toast('没有无数据信号');
  }
};
$('btnFilterEmpty').onclick=()=>{
  filterEmpty=!filterEmpty;
  $('btnFilterEmpty').classList.toggle('active',filterEmpty);
  renderSignalList();
};
$('btnStart').onclick=()=>{
  renderPickedList();
  const bar=$('sigBar');
  const wasCollapsed=bar.classList.contains('collapsed');
  bar.classList.remove('expanded');
  bar.classList.add('collapsed');
  $('analysisWrap').scrollTop=0;
  /* 等折叠动画结束后再渲染，避免折叠期间图表容器尺寸未定型导致首次曲线空白 */
  const delay=wasCollapsed?0:230;
  setTimeout(()=>{ renderCharts(); }, delay);
  setTimeout(resizeAllCharts,delay+400);
};
/* 信号选择按钮：动作执行中不接收新点击 + 闪烁提示 */
let sigToggleBusy=false;
function flashEl(el){
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
}
$('sigToggle').onclick=()=>{
  $('sigToggle').classList.add('active');   /* 点击后变亮蓝 */
  if(sigToggleBusy) return;
  sigToggleBusy=true;
  try{
    flashEl($('sigToggle'));
    const bar=$('sigBar');
    const expanded=bar.classList.contains('expanded');
    bar.classList.toggle('expanded', !expanded);
    bar.classList.toggle('collapsed', expanded);
    /* 收起信号选择区域且已生成曲线、信号顺序被拖动修改过时，同步曲线顺序 */
    if(expanded && charts.length && sigOrderChanged){
      sigOrderChanged=false;
      reorderChartsBySelection();
    }
  /* 收起或展开均清除用户拖动设置的固定高度：展开后恢复默认高度，直到再次拖动 */
  bar.classList.remove('resized');
  bar.style.height='';
  bar.style.flex='';
  bar.style.transition='';
  setTimeout(resizeAllCharts,250);
  } finally {
    sigToggleBusy=false;
  }
};
/* 按已选信号顺序重排曲线图表（DOM 卡片 + charts 数组，不重新解析数据） */
function reorderChartsBySelection(){
  const ca=$('chartArea');
  if(!ca || !charts.length) return;
  const sigs=selectedSignals();
  const byKey=new Map();
  charts.forEach(c=>{ byKey.set(c._sig.messageKey+'::'+c._sig.name, c); });
  const newCharts=[];
  sigs.forEach(s=>{
    const k=s.messageKey+'::'+s.name;
    const c=byKey.get(k);
    if(c && !newCharts.includes(c)){
      newCharts.push(c);
      const card=c.getDom().closest('.chart-card');
      if(card) ca.appendChild(card);
    }
  });
  /* 未匹配到的保持在末尾原顺序 */
  charts.forEach(c=>{ if(!newCharts.includes(c)) newCharts.push(c); });
  charts=newCharts;
  /* 侧栏名称行与曲线同步重排（仅 CANalyzer 风格有独立名称行） */
  if(uiStyle!=='classic'){
    const sc=$('scBody');
    if(sc) charts.forEach(c=>{ const row=c._rowEl; if(row) sc.appendChild(row); });
  }
  /* 按新顺序重新分配曲线颜色（默认风格全亮蓝；CANalyzer风格循环取色），信号名统一白色 */
  charts.forEach((c,i)=>{
    const color = uiStyle==='classic' ? chartSkinColors().curve : CURVE_COLORS[i % CURVE_COLORS.length];
    c._color=color;
    if(c._series){
      try{ c.setOption({series:[{lineStyle:{color:color}, itemStyle:{color:color, borderColor:color}}]}); }catch(e){}
    }
    const row=c._rowEl || c._sideEl;
    if(row){
      row._color=color;
      const sw=row.querySelector('.swatch'); if(sw) sw.style.background=color;
      const nmEl=row.querySelector('.signame'); if(nmEl) nmEl.style.color='var(--txt2)';
    }
  });
  /* 竖线固定时方框跟随最新布局 */
  if(pinned != null) refreshPinnedDisplay();
}
/* 分析面板显示/隐藏切换（由"报文分析"按钮控制） */
function syncAnalysisBtns(visible){
  $('btnAnalyze').textContent = visible ? '隐藏分析' : '显示分析';
}
function showAnalysisPanel(){
  $('analysisPanel').classList.remove('hidden');
  $('analysisDivider').classList.add('show');
  // split 50/50 on first show
  const wrap=$('analysisWrap');
  const h=wrap.clientHeight;
  const half=Math.floor(h/2);
  $('chartScrollWrap').style.flex='none';
  $('chartScrollWrap').style.height=(half-2)+'px';
  $('analysisPanel').style.flex='none';
  $('analysisPanel').style.height=(half-2)+'px';
  setTimeout(resizeAllCharts,50);
  syncAnalysisBtns(true);
}
function hideAnalysisPanel(){
  $('analysisPanel').classList.add('hidden');
  $('analysisDivider').classList.remove('show');
  $('chartScrollWrap').style.flex='';
  $('chartScrollWrap').style.height='';
  $('analysisPanel').style.flex='';
  $('analysisPanel').style.height='';
  setTimeout(resizeAllCharts,50);
  syncAnalysisBtns(false);
}
function runAnalysis(){
  const sigs=selectedSignals();
  if(!sigs.length) return;
  renderAnalysis(sigs);
  analysisReady=true;
  showAnalysisPanel();
}
$('btnAnalyze').onclick=()=>{
  if(!charts.length){ toast('请先生成曲线'); return; }
  if(!analysisReady){ runAnalysis(); return; }
  if($('analysisPanel').classList.contains('hidden')) showAnalysisPanel();
  else hideAnalysisPanel();
};
/* 全屏显示：曲线区域 / 报文分析 */
const ICON_EXPAND='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>';
const ICON_COMPRESS='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/></svg>';
let fsMode = null;   // null | 'charts' | 'analysis'
function updateFsIcons(){
  const gBtn=$('gFullscreen');
  if(gBtn) gBtn.innerHTML = fsMode==='charts' ? ICON_COMPRESS : ICON_EXPAND;
  const anaBtn=$('anaFullscreen');
  if(anaBtn) anaBtn.innerHTML = fsMode==='analysis' ? ICON_COMPRESS : ICON_EXPAND;
}
function enterFullscreen(mode){
  const el = mode==='charts' ? $('content') : $('analysisPanel');
  if(!el) return;
  el.classList.add('fullscreen');
  fsMode = mode;
  document.body.classList.add('fs-on');
  updateFsIcons();
  setTimeout(resizeAllCharts,60);
}
function exitFullscreen(){
  if(!fsMode) return;
  const el = fsMode==='charts' ? $('content') : $('analysisPanel');
  if(el) el.classList.remove('fullscreen');
  fsMode = null;
  document.body.classList.remove('fs-on');
  updateFsIcons();
  setTimeout(resizeAllCharts,60);
}
function toggleChartsFullscreen(){ fsMode==='charts' ? exitFullscreen() : enterFullscreen('charts'); }
function toggleAnalysisFullscreen(){ fsMode==='analysis' ? exitFullscreen() : enterFullscreen('analysis'); }
$('gFullscreen').onclick=toggleChartsFullscreen;
$('fsExit').onclick=toggleChartsFullscreen;
document.addEventListener('keydown',(e)=>{
  if(e.key==='Escape' && fsMode) exitFullscreen();
});
/* draggable divider */
(function(){
  const div=$('analysisDivider');
  let dragging=false, startY=0, startChartH=0, startPanelH=0, wrapH=0;
  div.addEventListener('mousedown',(e)=>{
    dragging=true;
    startY=e.clientY;
    const wrap=$('analysisWrap');
    wrapH=wrap.clientHeight;
    startChartH=$('chartScrollWrap').offsetHeight;
    startPanelH=$('analysisPanel').offsetHeight;
    document.body.style.cursor='row-resize';
    document.body.style.userSelect='none';
    e.preventDefault();
  });
  document.addEventListener('mousemove',(e)=>{
    if(!dragging) return;
    const dy=e.clientY-startY;
    let newChartH=startChartH+dy;
    let newPanelH=startPanelH-dy;
    if(newChartH<40) newChartH=40;
    if(newPanelH<40) newPanelH=40;
    $('chartScrollWrap').style.height=newChartH+'px';
    $('analysisPanel').style.height=newPanelH+'px';
    resizeAllCharts();
  });
  document.addEventListener('mouseup',()=>{
    if(!dragging) return;
    dragging=false;
    document.body.style.cursor='';
    document.body.style.userSelect='';
  });
})();
/* sigBar 底部可拖动调整高度 */
(function(){
  const handle=$('sigResizeHandle');
  const bar=$('sigBar');
  let dragging=false, startY=0, startH=0;
  handle.addEventListener('mousedown',(e)=>{
    dragging=true;
    startY=e.clientY;
    startH=bar.offsetHeight;
    bar.style.transition='none';
    document.body.style.cursor='row-resize';
    document.body.style.userSelect='none';
    e.preventDefault();
  });
  document.addEventListener('mousemove',(e)=>{
    if(!dragging) return;
    const dy=e.clientY-startY;
    let newH=startH+dy;
    if(newH<100) newH=100;
    bar.classList.add('resized');
    bar.style.height=newH+'px';
    bar.style.flex='none';
    resizeAllCharts();
  });
  document.addEventListener('mouseup',()=>{
    if(!dragging) return;
    dragging=false;
    document.body.style.cursor='';
    document.body.style.userSelect='';
  });
})();
/* 曲线区左侧信号名列与曲线之间的分界线：可左右拖动调整侧栏宽度（含横轴分隔线） */
(function(){
  const wrapEl=$('analysisWrap');
  let dragging=false, pointerId=null, startX=0, startW=120;
  wrapEl.addEventListener('pointerdown',(e)=>{
    const div=e.target.closest('.cc-divider');
    if(!div||e.button!==0) return;
    dragging=true;
    pointerId=e.pointerId;
    startX=e.clientX;
    const side=document.querySelector('.cc-side') || document.getElementById('sideCol');
    startW=side?side.offsetWidth:120;
    if(div.setPointerCapture) try{ div.setPointerCapture(pointerId); }catch(_){ }
    document.body.style.cursor='col-resize';
    document.body.style.userSelect='none';
    e.preventDefault();
  });
  document.addEventListener('pointermove',(e)=>{
    if(!dragging||e.pointerId!==pointerId) return;
    let w=startW+(e.clientX-startX);
    if(w<60) w=60;
    const maxW=window.matchMedia('(max-width:760px), (max-height:520px)').matches
      ? Math.max(120,Math.floor(window.innerWidth*0.72)) : 400;
    if(w>maxW) w=maxW;
    document.documentElement.style.setProperty('--cc-side-w', w+'px');
    resizeAllCharts();
  });
  const stopDrag=(e)=>{
    if(!dragging||(e&&e.pointerId!==pointerId)) return;
    dragging=false;
    pointerId=null;
    document.body.style.cursor='';
    document.body.style.userSelect='';
  };
  document.addEventListener('pointerup',stopDrag);
  document.addEventListener('pointercancel',stopDrag);
  /* 悬停任一分隔线：所有分隔线同时高亮 */
  let hoverCnt=0;
  wrapEl.addEventListener('mouseover',(e)=>{
    if(e.target.closest('.cc-divider')){ hoverCnt++; wrapEl.classList.add('divider-hover'); }
  });
  wrapEl.addEventListener('mouseout',(e)=>{
    if(e.target.closest('.cc-divider')){ hoverCnt=Math.max(0,hoverCnt-1); if(hoverCnt===0) wrapEl.classList.remove('divider-hover'); }
  });
  /* 双击分隔线：默认风格适配整个侧栏宽度；CANalyzer风格适配Max列 */
  wrapEl.addEventListener('dblclick',(e)=>{
    if(!e.target.closest('.cc-divider')) return;
    if(uiStyle==='classic'){
      const cv=document.createElement('canvas');
      const ctx=cv.getContext('2d');
      let maxW=0;
      document.querySelectorAll('.cc-side').forEach(side=>{
        const name=side.querySelector('.signame');
        if(name){
          const clone=name.cloneNode(true);
          const tip=clone.querySelector('.msgtip');
          if(tip) tip.remove();
          ctx.font='12px "Noto Sans CJK SC","Microsoft YaHei",system-ui,sans-serif';
          const w=ctx.measureText(clone.textContent.trim()).width;
          if(w>maxW) maxW=w;
        }
        side.querySelectorAll('.stat').forEach(st=>{
          ctx.font='10px "Noto Sans CJK SC","Microsoft YaHei",system-ui,sans-serif';
          const w=ctx.measureText(st.textContent.trim()).width;
          if(w>maxW) maxW=w;
        });
        const lv=side.querySelector('.liveval');
        if(lv){
          ctx.font='10px "Noto Sans CJK SC","Microsoft YaHei",system-ui,sans-serif';
          const w=ctx.measureText(lv.textContent.trim()).width;
          if(w>maxW) maxW=w;
        }
      });
      let w=Math.ceil(maxW)+16;
      if(w<60) w=60;
      if(w>400) w=400;
      document.documentElement.style.setProperty('--cc-side-w', w+'px');
      resizeAllCharts();
    } else {
      document.documentElement.style.setProperty('--col-max', Math.max(24, measureColumn('max'))+'px');
      updateSideTotal();
    }
  });
})();
/* 全局控制：圆点切换（1s 节流 + 闪烁） */
let gDotsBusy=false;   // 圆点切换动作执行中不接受新点击
let ascFileSize = null;   // 最近一次加载的 ASC 文件大小（字节）
function applyDots(on){
  if(gDotsBusy) return;
  gDotsBusy=true;
  const token = startBusy('切换圆点显示…', ()=>{ token.cancelled=true; }, {immediate:true});
  let i=0;
  function step(){
    if(token.cancelled){ finishBusy(); gDotsBusy=false; return; }
    if(i>=charts.length){ finishBusy(); gDotsBusy=false; return; }
    const c=charts[i]; i++;
    try{ c.setOption({series:[{showSymbol:on,symbolSize:on?4:0}]}); }catch(e){}
    if(busyState) $('busyTimer').textContent = Math.floor((Date.now()-busyState.startTime)/1000)+' s';
    setTimeout(step,0);
  }
  step();
}
$('gDots').onclick=()=>{
  if(gDotsBusy) return;   /* 当前动作执行中不接收新点击 */
  const btn=$('gDots');
  flashEl(btn);
  const turningOn = !btn.classList.contains('active');
  /* 数据量较大时先弹确认框 */
  const big = selectedSet.size >= 10 || (ascFileSize != null && ascFileSize >= 10*1024*1024);
  if(turningOn && big){
    showConfirmBox('数据量较大，显示圆点会比较卡哦~', ()=>{
      btn.classList.add('active');
      applyDots(true);
    }, ()=>{
      btn.classList.remove('active');
    });
    return;
  }
  btn.classList.toggle('active');
  applyDots(turningOn);
};
/* 全局控制：X轴自适应（重置缩放） */
$('gFitX').onclick=resetZoom;
/* 全局控制：Y轴自适应 */
$('gFitY').onclick=fitAllY;
/* 全局控制：X min/max 输入 */
function applyXRange(){
  const lo=parseFloat($('gXmin').value);
  const hi=parseFloat($('gXmax').value);
  if(isNaN(lo)||isNaN(hi)||lo>=hi) return;
  syncXAxis(lo, hi);
}
$('gXmin').addEventListener('change', applyXRange);
$('gXmax').addEventListener('change', applyXRange);
$('gYmin').addEventListener('change', applyYRange);
$('gYmax').addEventListener('change', applyYRange);
window.addEventListener('resize',()=>{ applyMobileChartMode(); resizeAllCharts(); },{passive:true});

// init
renderSignalList();
renderPickedList();
