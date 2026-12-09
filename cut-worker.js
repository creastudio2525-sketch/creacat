'use strict';
const base = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/umd/ffmpeg-core';
self.onmessage = async ({data}) => {
  let stage = '動画処理エンジンの読み込み';
  try {
    self.postMessage({status: stage + '中…'});
    importScripts(base + '.js');
    const wasmURL = base + '.wasm';
    const core = await self.createFFmpegCore({mainScriptUrlOrBlob:base + '.js#' + btoa(JSON.stringify({wasmURL}))});
    stage = '素材の読み込み';
    const {file,start,end} = data;
    if (!(end > start && start >= 0 && Number.isFinite(end))) throw Error('範囲を確認してください。');
    if (core.FS.filesystems.WORKERFS) {
      core.FS.mkdir('/media');
      core.FS.mount(core.FS.filesystems.WORKERFS,{blobs:[{name:'input',data:file}]},'/media');
    } else {
      core.FS.mkdir('/media');
      core.FS.writeFile('/media/input',new Uint8Array(await file.arrayBuffer()));
    }
    stage = 'MP4の書き出し';
    self.postMessage({status:'MP4を書き出しています…'});
    let errorLog = '';
    core.setLogger(({message}) => { if (message) errorLog = message; });
    core.setProgress(({time}) => {
      if (time > 0) self.postMessage({status:'書き出し中　' + Math.min(99,Math.floor(time / 10000 / (end-start))) + '%'});
    });
    core.exec('-v','error','-ss',String(start),'-i','/media/input','-t',String(+(end-start).toFixed(3)),
      '-map','0:v:0','-map','0:a:0?','-vf','pad=ceil(iw/2)*2:ceil(ih/2)*2',
      '-c:v','libx264','-preset','ultrafast','-crf','20','-pix_fmt','yuv420p','-c:a','aac','-movflags','+faststart','/cut.mp4');
    if (core.ret !== 0) throw Error(errorLog || '素材の形式や空きメモリを確認してください。');
    const bytes = core.FS.readFile('/cut.mp4');
    if (!bytes.length) throw Error('出力ファイルが空です。');
    self.postMessage({bytes:bytes.buffer},[bytes.buffer]);
  } catch (err) {
    self.postMessage({error:stage + 'に失敗しました。' + (err.message || String(err))});
  }
};