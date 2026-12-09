(() => {
    'use strict';
    const storageKey = 'creacut.browser.settings.v1';
    const empty = () => ({schemaVersion: 1, sortMode: 'name', join: false, media: []});
    let settings = empty(), folderName = '', output = null, plan = null, worker = null;
    let entries = new Map(), warnings = [], exportToken = 0;
    let job = {state: 'idle', percent: 0, message: ''};
    const completed = new Set(), resultURLs = [];
    const natural = (a, b) => a.path.localeCompare(b.path, 'ja', {numeric: true, sensitivity: 'base'});
    try {
        const stored = JSON.parse(localStorage.getItem(storageKey));
        if (stored) { settings = validate(stored.settings); folderName = stored.folderName || ''; }
    } catch { /* A missing or unreadable local save starts a fresh project. */ }

    function validate(raw) {
        if (raw?.schemaVersion !== 1 || !Array.isArray(raw.media) ||
            !['name', 'manual'].includes(raw.sortMode) || typeof raw.join !== 'boolean') {
            throw Error('設定JSONの形式が正しくありません。');
        }
        const names = new Set();
        const media = raw.media.map(row => {
            if (typeof row.path !== 'string' || !/\.(mp4|mov)$/i.test(row.path) ||
                /[\\/:\x00-\x1f]/.test(row.path) || names.has(row.path.toLowerCase()) ||
                !Number.isInteger(row.bytes) || row.bytes < 0 ||
                !Number.isInteger(row.durationMs) || row.durationMs <= 0 ||
                !Array.isArray(row.cuts) || row.cuts.length > 3) throw Error('素材の設定が無効です。');
            names.add(row.path.toLowerCase());
            const cuts = row.cuts.map(cut => {
                for (const key of ['startMs', 'endMs']) {
                    if (cut[key] !== null && (!Number.isInteger(cut[key]) || cut[key] < 0 || cut[key] > row.durationMs)) {
                        throw Error('素材の長さに収まる時刻を指定してください。');
                    }
                }
                return {startMs: cut.startMs, endMs: cut.endMs};
            });
            return {...row, cuts};
        });
        return {schemaVersion: 1, sortMode: raw.sortMode, join: raw.join, media};
    }
    function persist() {
        localStorage.setItem(storageKey, JSON.stringify({settings, folderName}));
    }
    function project() {
        return structuredClone({
            settings, sourceFolder: folderName, outputFolder: output?.name || 'ダウンロード',
            media: settings.media.map(row => {
                const entry = entries.get(row.path);
                const matched = !!entry && entry.file.size === row.bytes && entry.durationMs === row.durationMs;
                return {...row, id: row.path, name: row.path, matched,
                    warning: matched ? '' : '素材フォルダを選択して再リンクしてください。'};
            }),
            warnings, job,
        });
    }
    function metadata(file) {
        return new Promise((resolve, reject) => {
            const video = document.createElement('video');
            const url = URL.createObjectURL(file);
            const clean = () => { clearTimeout(timeout); URL.revokeObjectURL(url); video.removeAttribute('src'); video.load(); };
            const timeout = setTimeout(() => { clean(); reject(Error('動画情報の読み込みがタイムアウトしました')); }, 20000);
            video.preload = 'metadata';
            video.onloadedmetadata = () => {
                const result = {file, durationMs: Math.round(video.duration * 1000), width: video.videoWidth, height: video.videoHeight};
                clean();
                if (result.durationMs > 0 && result.width > 0) resolve(result);
                else reject(Error('動画情報を取得できません'));
            };
            video.onerror = () => { clean(); reject(Error('このブラウザで読み込めない動画形式です')); };
            video.src = url;
        });
    }
    function releaseEntries() {
        for (const entry of entries.values()) if (entry.url) URL.revokeObjectURL(entry.url);
    }
    async function attach(files, newProject, name) {
        const next = new Map(), notices = [];
        for (const file of files) {
            if (!/\.(mp4|mov)$/i.test(file.name)) continue;
            if (file.webkitRelativePath && file.webkitRelativePath.split('/').length !== 2) continue;
            try { next.set(file.name, await metadata(file)); }
            catch (error) { notices.push(file.name + ' — ' + error.message); }
        }
        if (!next.size) throw Error(notices[0] || 'フォルダ直下に読み込めるMP4・MOVがありません。');
        releaseEntries();
        entries = next;
        if (newProject) settings = empty();
        folderName = name;
        warnings = notices;
        const known = new Set(settings.media.map(row => row.path));
        for (const [path, entry] of entries) {
            if (!known.has(path)) settings.media.push({path, bytes: entry.file.size, durationMs: entry.durationMs, cuts: []});
        }
        if (settings.sortMode === 'name') settings.media.sort(natural);
        plan = null;
        persist();
    }
    function chooseSource(newProject) {
        const input = document.getElementById('sourceFiles');
        return new Promise((resolve, reject) => {
            input.value = '';
            input.oncancel = () => resolve({cancelled: true});
            input.onchange = async () => {
                const files = [...input.files];
                if (!files.length) { resolve({cancelled: true}); return; }
                try {
                    await attach(files, newProject, files[0].webkitRelativePath.split('/')[0] || '選択した素材');
                    resolve(project());
                } catch (error) { reject(error); }
            };
            input.click();
        });
    }
    async function chooseOutput() {
        if (!window.showDirectoryPicker) {
            alert('このブラウザでは、書き出し後の「保存」リンクからダウンロードします。');
            return false;
        }
        try {
            const selected = await window.showDirectoryPicker({mode: 'readwrite'});
            output = selected;
            plan = null;
            return true;
        } catch (error) {
            if (error.name === 'AbortError') return false;
            throw error;
        }
    }
    async function exists(name) {
        if (!output) return false;
        try { await output.getFileHandle(name); return true; }
        catch (error) { if (error.name === 'NotFoundError') return false; throw error; }
    }
    async function makePlan(raw, rename) {
        const checked = validate(raw);
        const media = checked.sortMode === 'name' ? [...checked.media].sort(natural) : checked.media;
        const parts = [];
        for (const row of media.filter(row => !row.excluded)) {
            const entry = entries.get(row.path);
            for (let i = 0; i < row.cuts.length; i++) {
                const cut = row.cuts[i];
                if (cut.startMs === null || cut.endMs === null) throw Error(row.path + ' のカット' + (i + 1) + 'を設定してください。');
                if (cut.startMs >= cut.endMs) throw Error('終了時刻は開始時刻より後にしてください。');
                if (!entry || entry.file.size !== row.bytes || entry.durationMs !== row.durationMs) throw Error(row.path + ' を再リンクしてください。');
                if (entry.file.size >= 2147483648) throw Error('2 GiB未満の素材を選んでください。');
                parts.push({file: entry.file, start: cut.startMs / 1000, end: cut.endMs / 1000,
                    width: entry.width, height: entry.height, name: row.path.replace(/\.[^.]+$/, '') + '_cut' + (i + 1) + '.mp4'});
            }
        }
        if (!parts.length) throw Error('書き出すカット範囲を登録してください。');
        const items = checked.join ? [{name: 'CreaCut_join.mp4', parts}] : parts.map(part => ({name: part.name, parts: [part]}));
        const names = new Set(), conflicts = [];
        for (const item of items) {
            const original = item.name;
            let suffix = 2;
            while (names.has(item.name.toLowerCase()) || await exists(item.name)) {
                if (!rename) { conflicts.push(item.name); break; }
                item.name = original.replace(/\.mp4$/, '_' + suffix++ + '.mp4');
            }
            names.add(item.name.toLowerCase());
        }
        plan = {planId: crypto.randomUUID(), items, warnings: [], conflicts, rename,
            outputFolder: output?.name || 'ダウンロード', join: checked.join};
        return {planId: plan.planId, items: items.map(item => ({name: item.name})),
            warnings: [], conflicts, outputFolder: plan.outputFolder};
    }
    function runWorker(item, join, index, total) {
        return new Promise((resolve, reject) => {
            worker = new Worker('./range-worker.js?v=1.1.0');
            worker.onerror = () => reject(Error('動画処理に失敗しました。通信・素材形式・空きメモリを確認してください。'));
            worker.onmessage = ({data}) => {
                if (data.status) {
                    job.message = data.status;
                    job.percent = Math.floor(100 * (index + (data.percent || 0) / 100) / total);
                } else {
                    worker.terminate();
                    worker = null;
                    if (data.error) reject(Error(data.error));
                    else resolve(new Blob([data.bytes], {type: 'video/mp4'}));
                }
            };
            worker.postMessage({parts: item.parts, join});
        });
    }
    async function showDownload(name, blob) {
        const url = URL.createObjectURL(blob);
        resultURLs.push(url);
        const link = document.createElement('a');
        link.className = 'button secondary export-download';
        link.textContent = name + ' を保存';
        link.href = url;
        link.download = name;
        document.getElementById('downloads').append(link);
        try {
            const info = await metadata(new File([blob], name, {type: 'video/mp4'}));
            link.textContent = name + ' を保存（' + (info.durationMs / 1000).toFixed(3) + '秒）';
        } catch { /* The generated file remains downloadable if preview metadata is unavailable. */ }
    }
    async function execute(frozen, retry = false) {
        const token = ++exportToken;
        const target = output;
        if (!retry) {
            completed.clear();
            for (const url of resultURLs.splice(0)) URL.revokeObjectURL(url);
            document.getElementById('downloads').replaceChildren();
        }
        job = {state: 'running', percent: 0, message: '書き出しを準備中'};
        try {
            for (let i = 0; i < frozen.items.length; i++) {
                if (completed.has(i)) continue;
                const item = frozen.items[i];
                const blob = await runWorker(item, frozen.join, i, frozen.items.length);
                if (token !== exportToken) return;
                if (target) {
                    let name = item.name, suffix = 2;
                    while (await exists(name)) {
                        if (!frozen.rename) throw Error(name + ' が保存先にあります。別名保存で計画を作り直してください。');
                        name = item.name.replace(/\.mp4$/, '_' + suffix++ + '.mp4');
                    }
                    const fileHandle = await target.getFileHandle(name, {create: true});
                    const stream = await fileHandle.createWritable();
                    try { await stream.write(blob); await stream.close(); }
                    catch (error) { await stream.abort().catch(() => {}); throw error; }
                } else await showDownload(item.name, blob);
                completed.add(i);
                job.percent = Math.floor(100 * completed.size / frozen.items.length);
            }
            job = {state: 'completed', percent: 100, message: target ? '書き出し完了' : '書き出し完了。下のリンクから保存できます。'};
        } catch (error) {
            if (token !== exportToken) return;
            worker?.terminate();
            worker = null;
            job = {...job, state: 'failed', message: error.message};
        }
    }
    let frozenPlan = null;
    async function api(path, body = {}) {
        switch (path) {
            case '/api/state': return project();
            case '/api/job': return {...job};
            case '/api/source': return chooseSource(!!body.newProject);
            case '/api/save':
                settings = validate(body.settings);
                plan = null;
                persist();
                return {settings: structuredClone(settings)};
            case '/api/import':
                settings = validate(body.settings);
                plan = null;
                persist();
                return project();
            case '/api/confirm': {
                const row = settings.media.find(row => row.path === body.id), entry = entries.get(body.id);
                if (!row || !entry) throw Error('素材フォルダを選び直してください。');
                Object.assign(row, {bytes: entry.file.size, durationMs: entry.durationMs, cuts: []});
                delete row.sha256;
                persist();
                return project();
            }
            case '/api/plan': return makePlan(body.settings, !!body.rename);
            case '/api/start':
                if (!plan || body.planId !== plan.planId || plan.conflicts.length) throw Error('書き出し内容を確認し直してください。');
                frozenPlan = plan;
                plan = null;
                void execute(frozenPlan);
                return {...job};
            case '/api/cancel':
                exportToken++;
                worker?.terminate();
                worker = null;
                job = {...job, state: 'cancelled', message: '書き出しを中止しました。完了分は保存できます。'};
                return {...job};
            case '/api/retry':
                if (!frozenPlan) throw Error('書き出し内容を確認してください。');
                void execute(frozenPlan, true);
                return {...job};
            default: throw Error('この操作は利用できません。');
        }
    }
    window.CreaCutBrowser = {
        api, chooseOutput,
        mediaURL(id) {
            const entry = entries.get(id);
            if (!entry) return '';
            if (!entry.url) entry.url = URL.createObjectURL(entry.file);
            return entry.url;
        },
        async loadSample() {
            const response = await fetch('./sample.mp4');
            if (!response.ok) throw Error('サンプルの読み込みに失敗しました。');
            await attach([new File([await response.blob()], 'サンプル16秒.mp4', {type: 'video/mp4'})], false, 'サンプル');
        },
    };
})();
