'use strict';
const el = id => document.getElementById(id);
const video = el('video');
let rows = [], active = null, nextID = 0, previous = [], following = [];
let previewURL = '', resultURL = '', worker = null, loadingSample = false;
const current = () => rows.find(row => row.id === active);
function snapshot() { return {rows: rows.map(row => ({...row})), active}; }
function remember() {
  previous.push(snapshot());
  if (previous.length > 100) previous.shift();
  following = [];
}
function restore(from,to) {
  if (!from.length || worker) return;
  to.push(snapshot());
  const state = from.pop();
  rows = state.rows;
  active = state.active;
  render(true);
}
function clearResult() {
  if (resultURL) URL.revokeObjectURL(resultURL);
  resultURL = '';
  el('download').hidden = true;
  el('download').removeAttribute('href');
  el('status').textContent = '';
}
function add(files) {
  if (!files.length || worker) return;
  remember();
  for (const file of files) rows.push({id:++nextID,file,start:0,end:null,duration:null});
  active = rows[rows.length-files.length].id;
  render(true);
}
function remove(id) {
  if (worker) return;
  remember();
  const pos = rows.findIndex(row => row.id===id);
  rows.splice(pos,1);
  if (active===id) active = rows[Math.min(pos,rows.length-1)]?.id ?? null;
  render(true);
}
function showPreview(row) {
  video.onloadedmetadata = video.onerror = null;
  video.pause();
  video.removeAttribute('src');
  video.load();
  if (previewURL) URL.revokeObjectURL(previewURL);
  previewURL = '';
  if (!row) return;
  previewURL = URL.createObjectURL(row.file);
  video.onloadedmetadata = () => {
    const selected = current();
    if (selected?.id !== row.id || !Number.isFinite(video.duration)) return;
    selected.duration = Math.round(video.duration*1000)/1000;
    if (selected.end === null) selected.end = selected.duration;
    controls();
  };
  video.onerror = () => {
    if (current() === row) el('status').textContent = 'ブラウザでプレビューできない形式です。秒数を指定して書き出しを試せます。';
  };
  video.src = previewURL;
}
function render(resetResult) {
  if (resetResult) clearResult();
  const list = el('list');
  list.replaceChildren();
  for (const row of rows) {
    const li = document.createElement('li');
    if (row.id===active) li.className = 'selected';
    const name = document.createElement('button'), del = document.createElement('button');
    name.textContent = name.title = row.file.name;
    del.textContent = '削除';
    del.setAttribute('aria-label',row.file.name+'を一覧から削除');
    del.onclick = () => remove(row.id);
    name.onclick = () => { if (!worker && row.id!==active) { active = row.id; render(true); } };
    li.append(name,del);
    list.append(li);
  }
  const row=current();
  el('filename').textContent = row ? row.file.name : '素材を選ぶとプレビューできます';
  if (video.dataset.id !== String(active)) {
    video.dataset.id = String(active);
    showPreview(row);
  } else if (row && row.duration===null && Number.isFinite(video.duration)) {
    row.duration = Math.round(video.duration*1000)/1000;
    if (row.end===null) row.end=row.duration;
  }
  controls();
}
function controls() {
  const row=current(), busy=!!worker;
  el('pick').disabled=busy;
  el('sample').disabled=busy || loadingSample;
  el('undo').disabled=busy || !previous.length;
  el('redo').disabled=busy || !following.length;
  el('range').disabled=busy || !row;
  el('export').disabled=busy || !row;
  el('cancel').hidden=!busy;
  el('list').querySelectorAll('button').forEach(b=>b.disabled=busy);
  el('start').value=row?.start ?? '';
  el('end').value=row?.end ?? '';
  document.querySelectorAll('#seek button').forEach(b=>b.disabled=!row || !Number.isFinite(video.duration));
}
function edit(key,value) {
  const row=current();
  if (!row || worker || row[key]===value) return;
  remember();
  row[key]=value;
  clearResult();
  controls();
}
function finish() {
  if(worker) worker.terminate();
  worker=null;
  controls();
}
el('pick').onclick=()=>el('files').click();
el('files').onchange=e=>{add([...e.target.files]);e.target.value='';};
el('sample').onclick=async()=>{
  loadingSample=true;
  controls();
  try {
    const res=await fetch('./sample.mp4');
    if(!res.ok) throw Error();
    add([new File([await res.blob()],'サンプル16秒.mp4',{type:'video/mp4'})]);
  } catch {el('status').textContent='サンプルを読み込めませんでした。';}
  finally {loadingSample=false;controls();}
};
el('undo').onclick=()=>restore(previous,following);
el('redo').onclick=()=>restore(following,previous);
for(const key of ['start','end']) {
  const field = el(key);
  let typing = false;
  field.onblur = () => { typing = false; };
  field.oninput = () => {
    const row = current();
    if (!row || worker) return;
    if (!typing) remember();
    typing = true;
    row[key] = field.value === '' ? null : field.valueAsNumber;
    clearResult();
    el('undo').disabled = false;
    el('redo').disabled = true;
  };
  el(key==='start'?'markStart':'markEnd').onclick=()=>edit(key,Math.round(video.currentTime*1000)/1000);
}
for(const delta of [-10,-5,-3,-1,-0.5,0.5,1,3,5,10]) {
  const b=document.createElement('button');
  b.textContent=delta>0?'+'+delta:String(delta);
  b.onclick=()=>{if(Number.isFinite(video.duration)) video.currentTime=Math.max(0,Math.min(video.duration,video.currentTime+delta));};
  el('seek').append(b);
}
el('cancel').onclick=()=>{finish();el('status').textContent='書き出しを中止しました。';};
el('export').onclick=()=>{
  const row=current();
  if(!row || worker) return;
  clearResult();
  const {file,duration}=row;
  const start=el('start').valueAsNumber, end=el('end').valueAsNumber;
  if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start||(duration!==null && end>duration)) {
    el('status').textContent='動画の長さに収まる開始秒と終了秒を指定してください。';
    return;
  }
  if(file.size>=2147483648) {el('status').textContent='2 GiB未満の素材を選んでください。';return;}
  row.start=start;
  row.end=end;
  video.pause();
  worker=new Worker('./cut-worker.js?v=1.0.0');
  controls();
  el('status').textContent='準備中…';
  worker.onerror=()=>{finish();el('status').textContent='書き出しに失敗しました。通信と空きメモリをご確認ください。';};
  worker.onmessage=({data})=>{
    if(data.status){el('status').textContent=data.status;return;}
    finish();
    if(data.error){el('status').textContent=data.error;return;}
    resultURL=URL.createObjectURL(new Blob([data.bytes],{type:'video/mp4'}));
    const link=el('download');
    link.href=resultURL;link.download=file.name.replace(/\.[^.]+$/,'')+'_'+start+'-'+end+'.mp4';
    link.hidden=false;
    el('status').textContent='書き出しが完了しました。「MP4を保存」を押してください。';
  };
  worker.postMessage({file,start,end});
};
render(false);