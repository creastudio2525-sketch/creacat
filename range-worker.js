'use strict';
const base = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/umd/ffmpeg-core';
self.onmessage = async ({data}) => {
    let stage = '動画処理エンジンの読み込み';
    try {
        self.postMessage({status: stage + '中…', percent: 0});
        importScripts(base + '.js');
        const core = await self.createFFmpegCore({
            mainScriptUrlOrBlob: base + '.js#' + btoa(JSON.stringify({wasmURL: base + '.wasm'})),
        });
        const {parts, join} = data;
        if (!parts?.length) throw Error('書き出す範囲がありません。');
        const run = args => {
            core.reset();
            core.exec('-hide_banner', '-y', ...args);
            if (core.ret !== 0) throw Error('動画処理に失敗しました。素材形式と空きメモリを確認してください。');
        };
        core.FS.mkdir('/media');
        const portrait = parts[0].height > parts[0].width;
        const width = portrait ? 1080 : 1920, height = portrait ? 1920 : 1080;
        for (let i = 0; i < parts.length; i++) {
            const part = parts[i];
            if (!(part.end > part.start && part.start >= 0)) throw Error('開始・終了時刻を確認してください。');
            stage = 'カット' + (i + 1) + 'の書き出し';
            self.postMessage({status: stage + '中…', percent: Math.floor(i / parts.length * 90)});
            const mounted = !!core.FS.filesystems.WORKERFS;
            if (mounted) core.FS.mount(core.FS.filesystems.WORKERFS, {blobs: [{name: 'input', data: part.file}]}, '/media');
            else core.FS.writeFile('/media/input', new Uint8Array(await part.file.arrayBuffer()));
            const duration = String(+(part.end - part.start).toFixed(3));
            core.setProgress(({time}) => self.postMessage({
                status: stage + '中…',
                percent: Math.min(95, Math.floor((i + Math.min(1, time / 1000000 / Number(duration))) / parts.length * 90)),
            }));
            let audio = false;
            core.setLogger(({message}) => { if (/Stream.*Audio:/.test(message)) audio = true; });
            core.reset();
            core.exec('-hide_banner', '-i', '/media/input');
            const args = ['-v', 'error', '-ss', String(part.start), '-i', '/media/input'];
            if (join && !audio) args.push('-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000');
            args.push('-t', duration, '-map', '0:v:0');
            if (join) {
                args.push('-map', audio ? '0:a:0' : '1:a:0',
                    '-vf', 'scale=' + width + ':' + height + ':force_original_aspect_ratio=decrease,pad=' + width + ':' + height + ':(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30',
                    '-af', 'aresample=48000,apad', '-ac', '2', '-ar', '48000');
            } else args.push('-map', '0:a:0?', '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2');
            args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20', '-pix_fmt', 'yuv420p',
                '-c:a', join ? 'pcm_s16le' : 'aac');
            if (!join) args.push('-movflags', '+faststart');
            args.push(join ? '/part' + i + '.mkv' : '/cut.mp4');
            run(args);
            if (mounted) core.FS.unmount('/media');
            else core.FS.unlink('/media/input');
        }
        if (join) {
            stage = 'カットの結合';
            self.postMessage({status: stage + '中…', percent: 95});
            core.FS.writeFile('/list.txt', parts.map((_, i) => "file '/part" + i + ".mkv'").join('\n'));
            run(['-v', 'error', '-f', 'concat', '-safe', '0', '-i', '/list.txt', '-c:v', 'copy',
                '-c:a', 'aac', '-movflags', '+faststart', '/cut.mp4']);
        }
        const bytes = core.FS.readFile('/cut.mp4');
        if (!bytes.length) throw Error('出力ファイルが空です。');
        self.postMessage({bytes: bytes.buffer}, [bytes.buffer]);
    } catch (error) {
        self.postMessage({error: stage + 'に失敗しました。' + (error.message || String(error))});
    }
};
