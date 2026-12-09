(()=>{
    'use strict';
    const $ = (selector)=>document.querySelector(selector);
    const dialControls = window;
    const state = {
        settings: {
            schemaVersion: 1,
            sortMode: 'name',
            join: false,
            media: []
        },
        canonicalSettings: null,
        media: [],
        active: null,
        plan: null,
        timer: 0,
        revision: 0,
        savedRevision: 0,
        saving: null,
        savingRevision: 0,
        job: null,
        drag: -1,
        sourceSelected: false,
        planRevision: 0,
        planning: false,
        starting: false,
        projectBusy: false,
        jobRequest: 0,
        jobApplied: 0,
        noticeTimer: 0,
        excluded: []
    };
    function editSnapshot() {
        return structuredClone({
            media: state.media,
            excluded: state.excluded,
            active: state.active,
            sortMode: state.settings.sortMode,
            join: state.settings.join
        });
    }
    const past = [], future = [];
    function updateHistoryButtons() {
        $('#undoBtn').disabled = !past.length;
        $('#redoBtn').disabled = !future.length;
    }
    function rememberEdit() {
        past.push(editSnapshot());
        if (past.length > 100) past.shift();
        future.length = 0;
        updateHistoryButtons();
    }
    function syncSelection(previous) {
        renderMedia();
        renderCuts();
        if (previous !== state.active) {
            stopPreview();
            updatePlayhead();
            void setPreview(activeMedia());
        }
    }
    function restoreEdit(from, to) {
        const snapshot = from.pop();
        if (!snapshot) return;
        to.push(editSnapshot());
        const previous = state.active;
        state.media = snapshot.media;
        state.excluded = snapshot.excluded;
        state.active = snapshot.active;
        state.settings.media = state.media;
        state.settings.sortMode = $('#sortMode').value = snapshot.sortMode;
        state.settings.join = $('#joinToggle').checked = snapshot.join;
        syncSelection(previous);
        updateHistoryButtons();
        queueSave();
    }
    function removeMedia(index) {
        const item = state.media[index];
        if (!item) return;
        rememberEdit();
        const previous = state.active;
        state.media.splice(index, 1);
        state.excluded.push({
            ...item,
            excluded: true,
            cuts: []
        });
        if (previous === item.id) {
            state.active = state.media[Math.min(index, state.media.length - 1)]?.id ?? null;
        }
        syncSelection(previous);
        queueSave();
    }
    const safe = (s)=>String(s ?? '').replace(/[&<>"']/g, (c)=>({
                '&': '&amp;',
                '<': '&lt;',
                '>': '&gt;',
                '"': '&quot;',
                "'": '&#39;'
            })[c] ?? c);
    function notice(message, error = false) {
        const n = $('#notice');
        n.textContent = message;
        n.classList.toggle('is-error', error);
        n.classList.toggle('visible', !!message);
        window.clearTimeout(state.noticeTimer);
        if (message) state.noticeTimer = window.setTimeout(()=>n.classList.remove('visible'), 5500);
    }
    function showError(error) {
        notice(error instanceof Error ? error.message : String(error), true);
    }
    async function api(path, body) {
        return window.CreaCutBrowser.api(path, body);
    }
    function projectSettings() {
        return {
            schemaVersion: 1,
            sortMode: state.settings.sortMode,
            join: state.settings.join,
            media: [
                ...state.media,
                ...state.excluded
            ].map((m)=>({
                    path: m.path,
                    bytes: m.bytes,
                    durationMs: m.durationMs,
                    sha256: m.sha256,
                    cuts: m.cuts.map((c)=>({
                            ...c
                        })),
                    ...m.excluded ? {
                        excluded: true
                    } : {}
                }))
        };
    }
    function savePending() {
        if (state.saving) return state.saving;
        if (state.savedRevision === state.revision) return Promise.resolve();
        const revision = state.revision;
        const settings = projectSettings();
        state.savingRevision = revision;
        setSaveState('saving');
        state.saving = api('/api/save', {
            settings
        }).then((result)=>{
            state.canonicalSettings = result.settings || settings;
            state.savedRevision = revision;
            setSaveState(revision === state.revision ? 'saved' : 'pending');
        }).catch((error)=>{
            setSaveState(revision === state.revision ? 'error' : 'pending');
            showError(error);
            throw error;
        }).finally(()=>{
            state.saving = null;
        });
        return state.saving;
    }
    async function flushSave() {
        while(state.savedRevision !== state.revision){
            window.clearTimeout(state.timer);
            const revision = state.saving ? state.savingRevision : state.revision;
            try {
                await savePending();
            } catch (error) {
                if (revision === state.revision) throw error;
            }
        }
    }
    function setSaveState(s) {
        const el = $('#saveState');
        if (el) {
            el.innerHTML = `<span class="save-dot"></span>${s === 'pending' ? '未保存' : s === 'saving' ? '保存中' : s === 'error' ? '保存に失敗' : '保存済み'}`;
            el.classList.toggle('save-error', s === 'error');
        }
    }
    async function reload() {
        try {
            await flushSave();
            const revision = state.revision;
            const request = ++state.jobRequest;
            const d = await api('/api/state');
            if (revision !== state.revision) return;
            invalidatePlan();
            state.sourceSelected = !!d.sourceFolder;
            state.canonicalSettings = d.settings;
            state.settings = {
                schemaVersion: d.settings?.schemaVersion || 1,
                sortMode: d.settings?.sortMode || 'name',
                join: !!d.settings?.join,
                media: []
            };
            state.media = d.media.filter((m)=>!m.excluded);
            state.excluded = d.media.filter((m)=>m.excluded);
            past.length = future.length = 0;
            updateHistoryButtons();
            state.settings.media = state.media;
            $('#sourceLabel').textContent = d.sourceFolder || '未選択';
            $('#outputLabel').textContent = d.outputFolder || 'ダウンロード';
            $('#sortMode').value = state.settings.sortMode;
            $('#joinToggle').checked = state.settings.join;
            if (!activeMedia()) {
                state.active = null;
                stopPreview();
                $('#previewFile').textContent = '素材未選択';
                updatePlayhead();
            }
            renderMedia();
            renderCuts();
            renderNudges();
            renderSourceWarnings(d.warnings ?? []);
            if (request > state.jobApplied) {
                state.jobApplied = request;
                showJob(d.job);
            }
        } catch (e) {
            showError(e);
        }
    }
    function queueSave() {
        state.revision++;
        invalidatePlan();
        setSaveState('pending');
        window.clearTimeout(state.timer);
        state.timer = window.setTimeout(async ()=>{
            const revision = state.revision;
            await state.saving?.catch(()=>{});
            if (revision === state.revision) await savePending().catch(()=>{});
        }, 500);
    }
    function invalidatePlan() {
        state.planRevision++;
        state.plan = null;
        renderPlan();
    }
    function mediaId(m, i) {
        return String(m.id ?? m.path ?? i);
    }
    function renderMedia() {
        const list = $('#mediaList');
        $('#mediaCount').textContent = String(state.media.length);
        if (!state.media.length) {
            list.innerHTML = state.sourceSelected ? '<li class="empty-state">素材一覧は空です</li>' : '<li class="empty-state">素材フォルダを選択してください</li>';
            return;
        }
        list.innerHTML = state.media.map((m, i)=>`<li class="media-item ${state.active === mediaId(m, i) ? 'selected' : ''}" draggable="true" data-index="${i}" data-id="${safe(mediaId(m, i))}"><span class="drag-grip" aria-hidden="true">⠿</span>
            <button class="media-select" data-select="${i}" aria-pressed="${state.active === mediaId(m, i)}">
            <span class="media-name">${safe(m.name || m.path || `素材 ${i + 1}`)}</span>
            <span class="media-info">${m.cuts?.length || 0}区間${m.durationMs ? ` · ${fmt(m.durationMs)}` : ''}${m.warning ? ` · ${safe(m.warning)}` : ''}</span></button>
            <button class="tiny-button remove" data-remove-media="${i}" aria-label="${safe(m.name || m.path)}を素材一覧から削除" title="素材一覧から削除（元動画は保持）">削除</button>
            <div class="order-controls">
            <button data-move="${i}" data-dir="-1" aria-label="${safe(m.name)}を上へ" ${i === 0 ? 'disabled' : ''}>↑</button>
            <button data-move="${i}" data-dir="1" aria-label="${safe(m.name)}を下へ" ${i === state.media.length - 1 ? 'disabled' : ''}>↓</button></div></li>`).join('');
        list.querySelectorAll('[data-select]').forEach((b)=>b.onclick = ()=>selectMedia(Number(b.dataset.select)));
        list.querySelectorAll('[data-remove-media]').forEach((b)=>b.onclick = ()=>removeMedia(Number(b.dataset.removeMedia)));
        list.querySelectorAll('[data-move]').forEach((b)=>b.onclick = ()=>moveMedia(Number(b.dataset.move), Number(b.dataset.move) + Number(b.dataset.dir)));
        list.querySelectorAll('.media-item').forEach((el)=>{
            el.ondragstart = (e)=>{
                state.drag = Number(el.dataset.index);
                if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
            };
            el.ondragover = (e)=>e.preventDefault();
            el.ondrop = (e)=>{
                e.preventDefault();
                moveMedia(state.drag, Number(el.dataset.index));
            };
        });
    }
    function renderSourceWarnings(warnings) {
        let panel = document.querySelector('#sourceWarnings');
        if (!panel) {
            panel = document.createElement('details');
            panel.id = 'sourceWarnings';
            panel.className = 'warning-list';
            panel.setAttribute('aria-live', 'polite');
            $('#mediaList').after(panel);
        }
        panel.hidden = !warnings.length;
        panel.innerHTML = `<summary>素材の注意事項 ${warnings.length}件</summary><ul>${warnings.map((message)=>`<li>${safe(message)}</li>`).join('')}</ul>`;
    }
    function moveMedia(from, to) {
        if (from < 0 || to < 0 || from >= state.media.length || to >= state.media.length || from === to) return;
        rememberEdit();
        const [m] = state.media.splice(from, 1);
        state.media.splice(to, 0, m);
        state.settings.media = state.media;
        state.settings.sortMode = 'manual';
        $('#sortMode').value = 'manual';
        renderMedia();
        queueSave();
    }
    function selectMedia(i) {
        const next = state.media[i];
        if (!next) return;
        const nextId = mediaId(next, i);
        if (state.active !== nextId) {
            stopPreview();
            state.active = nextId;
            renderMedia();
            renderCuts();
            setPreview(next);
        } else {
            renderMedia();
            renderCuts();
        }
    }
    function stopPreview() {
        const v = $('#preview');
        v.pause();
        v.ontimeupdate = updatePlayhead;
        delete v.dataset.mediaId;
        updateSeekAvailability();
        v.onloadedmetadata = null;
        v.onerror = null;
        v.removeAttribute('src');
        v.load();
        $('#previewPlaceholder').classList.remove('hidden');
    }
    function fmt(ms) {
        if (!Number.isFinite(ms)) return '00:00.000';
        ms = Math.max(0, Math.floor(ms));
        const m = Math.floor(ms / 60000), s = Math.floor(ms / 1000) % 60, x = ms % 1000;
        return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(x).padStart(3, '0')}`;
    }
    function parseTime(v) {
        const text = v.trim();
        if (/^\d+$/.test(text)) return Number(text);
        const p = text.split(':');
        if (p.length !== 2) return NaN;
        const mm = Number(p[0]), z = p[1].split('.'), ss = Number(z[0]), msText = z[1] || '0';
        if (!Number.isInteger(mm) || !Number.isInteger(ss) || ss > 59 || !/^\d{1,3}$/.test(msText)) return NaN;
        return (mm * 60 + ss) * 1000 + Number((msText + '000').slice(0, 3));
    }
    function activeMedia() {
        const i = state.media.findIndex((m, n)=>mediaId(m, n) === state.active);
        return i < 0 ? null : state.media[i];
    }
    function renderCuts() {
        const m = activeMedia(), root = $('#cutsEditor');
        if (!m) {
            root.innerHTML = '<div class="empty-state">素材を選ぶと範囲を編集できます</div>';
            return;
        }
        m.cuts = Array.isArray(m.cuts) ? m.cuts : [];
        root.innerHTML = `<div class="selected-file"><strong>${safe(m.name || m.path)}</strong><span>${m.cuts.length}範囲</span></div>` + m.cuts.map((c, i)=>`<div class="cut-card">
            <div class="cut-card-head"><strong>範囲 ${i + 1}</strong><div><button data-preview-cut="${i}" class="tiny-button">この範囲を試聴</button><button data-remove="${i}" class="tiny-button remove">削除</button></div></div>
            <div class="time-grid">${timeField('開始', i, 'startMs', c.startMs)}${timeField('終了', i, 'endMs', c.endMs)}</div></div>`).join('') + `<button id="addCut" class="add-cut" ${m.cuts.length >= 3 ? 'disabled' : ''}>＋ 範囲を追加 <span>${m.cuts.length}/3</span></button>`;
        root.querySelectorAll('input[data-time]').forEach((x)=>x.onchange = ()=>updateCut(Number(x.dataset.index), x.dataset.time, x.value));
        root.querySelectorAll('[data-set-playhead]').forEach((x)=>x.onclick = ()=>{
                const v = $('#preview');
                if (Number.isFinite(v.currentTime)) updateCut(Number(x.dataset.index), x.dataset.time, Math.round(v.currentTime * 1000));
            });
        root.querySelectorAll('[data-delta]').forEach((x)=>x.onclick = ()=>{
                const i = Number(x.dataset.index), k = x.dataset.time;
                updateCut(i, k, Math.max(0, (m.cuts[i][k] ?? 0) + Number(x.dataset.delta)));
            });
        root.querySelectorAll('[data-clear]').forEach((x)=>x.onclick = ()=>updateCut(Number(x.dataset.index), x.dataset.time, ''));
        root.querySelectorAll('[data-preview-cut]').forEach((x)=>x.onclick = ()=>previewCut(Number(x.dataset.previewCut)));
        root.querySelectorAll('[data-remove]').forEach((x)=>x.onclick = ()=>{
                rememberEdit();
                m.cuts.splice(Number(x.dataset.remove), 1);
                queueSave();
                renderMedia();
                renderCuts();
            });
        const add = $('#addCut');
        if (add) add.onclick = ()=>{
            if (m.cuts.length < 3) {
                rememberEdit();
                m.cuts.push({
                    startMs: null,
                    endMs: null
                });
                queueSave();
                renderMedia();
                renderCuts();
            }
        };
        dialControls.CreaCutDials?.mount(root, state.active);
    }
    function timeField(label, i, key, value) {
        const current = value == null ? '' : fmt(value);
        const marker = key === 'startMs' ? 'ここから' : 'ここまで';
        return `<div class="time-field"><label>${label}<input aria-label="範囲 ${i + 1} ${label} 分:秒.ミリ秒" data-time="${key}" data-index="${i}" type="text" inputmode="decimal" placeholder="00:00.000" value="${current}"></label>
            <div class="time-tools"><button class="tiny-button" data-set-playhead data-time="${key}" data-index="${i}">${marker}</button><button class="tiny-button" data-clear data-time="${key}" data-index="${i}">クリア</button>
            <div class="stepper"><span>分</span>
            <button data-delta="-60000" data-time="${key}" data-index="${i}" aria-label="1分戻す">−</button>
            <button data-delta="60000" data-time="${key}" data-index="${i}" aria-label="1分進める">＋</button><span>秒</span>
            <button data-delta="-1000" data-time="${key}" data-index="${i}" aria-label="1秒戻す">−</button>
            <button data-delta="1000" data-time="${key}" data-index="${i}" aria-label="1秒進める">＋</button><span>ms</span>
            <button data-delta="-1" data-time="${key}" data-index="${i}" aria-label="1ミリ秒戻す">−</button>
            <button data-delta="1" data-time="${key}" data-index="${i}" aria-label="1ミリ秒進める">＋</button></div></div><small>分:秒.ミリ秒（整数ms）</small></div>`;
    }
    function updateCut(i, key, value) {
        const m = activeMedia();
        if (!m?.cuts[i]) return;
        let n = value === '' ? null : typeof value === 'number' ? value : parseTime(value);
        if (n !== null && (!Number.isFinite(n) || !Number.isInteger(n))) {
            notice('時刻は分:秒.ミリ秒または整数ミリ秒で入力してください', true);
            renderCuts();
            return;
        }
        if (n !== null) {
            n = Math.max(0, Math.round(n));
            if (typeof m.durationMs === 'number' && Number.isInteger(m.durationMs)) n = Math.min(n, m.durationMs);
        }
        if (m.cuts[i][key] === n) {
            renderCuts();
            return;
        }
        rememberEdit();
        m.cuts[i][key] = n;
        state.settings.media = state.media;
        queueSave();
        renderCuts();
    }
    async function setPreview(m) {
        const v = $('#preview');
        $('#previewFile').textContent = m?.name || '素材未選択';
        if (!m) {
            stopPreview();
            return;
        }
        try {
            if (m.matched === false) {
                if (!await dialog(`「${m.name || 'この素材'}」を照合して再リンクしますか？`)) return;
                await flushSave();
                const confirmed = await api('/api/confirm', {
                    id: m.id
                });
                if (confirmed.cancelled) return;
                await reload();
                m = activeMedia() || m;
            }
        } catch (e) {
            showError(e);
            return;
        }
        if (activeMedia()?.id !== m.id) return;
        v.onerror = () => notice('このブラウザではプレビューできない形式です', true);
        v.onloadedmetadata = ()=>{
            $('#previewPlaceholder').classList.add('hidden');
            v.dataset.mediaId = String(m.id);
            updateSeekAvailability();
        };
        v.src = window.CreaCutBrowser.mediaURL(m.id);
        v.dataset.proxyAttempted = '0';
        v.load();
        return true;
    }
    async function previewCut(i) {
        const m = activeMedia(), cut = m?.cuts?.[i];
        if (!m || !cut) return;
        const v = $('#preview');
        if (v.dataset.mediaId !== String(m.id) && !await setPreview(m)) return;
        const seek = ()=>{
            const start = cut.startMs;
            if (start == null) {
                notice('範囲の開始時刻を設定してください', true);
                return;
            }
            v.currentTime = start / 1000;
            v.play().catch(()=>{});
        };
        if (v.readyState >= 1) seek();
        else v.addEventListener('loadedmetadata', seek, {
            once: true
        });
        v.ontimeupdate = ()=>{
            updatePlayhead();
            if (cut.endMs != null && v.currentTime * 1000 >= cut.endMs) {
                v.pause();
                v.ontimeupdate = updatePlayhead;
            }
        };
    }
    function updatePlayhead() {
        $('#playhead').textContent = fmt($('#preview').currentTime * 1000);
    }
    function updateSeekAvailability() {
        const v = $('#preview'), m = activeMedia(), disabled = !m || m.matched === false || v.readyState < 1;
        document.querySelectorAll('[data-seek]').forEach((b)=>b.disabled = disabled);
    }
    function renderNudges() {
        const r = $('#nudgeButtons');
        r.innerHTML = [
            -10,
            -5,
            -3,
            -1,
            -.5,
            .5,
            1,
            3,
            5,
            10
        ].map((n)=>`<button class="nudge" data-seek="${n}" aria-label="${n > 0 ? '進める' : '戻す'} ${Math.abs(n)}秒">${n > 0 ? '+' : ''}${n}</button>`).join('');
        r.querySelectorAll('[data-seek]').forEach((b)=>b.onclick = ()=>{
                const v = $('#preview');
                if (v.readyState < 1 || activeMedia()?.matched !== true) return;
                v.currentTime = Math.max(0, Math.min(v.duration || Infinity, v.currentTime + Number(b.dataset.seek)));
            });
        updateSeekAvailability();
    }
    function dialog(text) {
        $('#dialogText').textContent = text;
        const d = $('#confirmDialog');
        if (d.showModal) d.showModal();
        else return Promise.resolve(confirm(text));
        return new Promise((resolve)=>d.addEventListener('close', ()=>resolve(d.returnValue === 'yes'), {
                once: true
            }));
    }
    function setProjectBusy(busy) {
        state.projectBusy = busy;
        document.querySelector('.workspace').inert = busy;
        renderJobControls();
    }
    async function pick(which) {
        if (state.projectBusy || state.starting || jobRunning()) return;
        setProjectBusy(true);
        try {
            await flushSave();
            let body = {};
            if (which === 'source' && state.sourceSelected) {
                const d = $('#confirmDialog'), actions = d.querySelector('.dialog-actions');
                $('#dialogTitle').textContent = '素材フォルダの選択';
                $('#dialogText').textContent = '現在のプロジェクトに素材を再照合しますか？ 新しいプロジェクトを選ぶと、現在の編集設定は置き換わります。';
                actions.innerHTML = '<button value="cancel" class="button secondary">中止</button><button value="relink" class="button secondary">同じプロジェクトで再照合</button><button value="new" class="button danger">新しいプロジェクト</button>';
                d.returnValue = '';
                d.showModal();
                const choice = await new Promise((resolve)=>d.addEventListener('close', ()=>{
                        actions.innerHTML = '<button value="no" class="button secondary">戻る</button><button value="yes" class="button primary">続行</button>';
                        $('#dialogTitle').textContent = '確認';
                        resolve(d.returnValue);
                    }, {
                        once: true
                    }));
                if (choice === 'cancel' || !choice) return;
                if (choice === 'new') {
                    const ok = await dialog('新しい素材フォルダを選ぶと、現在のカット設定が置き換わります。続けますか？');
                    if (!ok) return;
                    body = {
                        newProject: true
                    };
                }
            }
            await flushSave();
            invalidatePlan();
            await api('/api/' + which, body);
            await reload();
        } catch (e) {
            showError(e);
        } finally{
            setProjectBusy(false);
        }
    }
    async function saveJson() {
        await flushSave();
        const settings = state.canonicalSettings || projectSettings();
        const blob = new Blob([
            JSON.stringify(settings, null, 2)
        ], {
            type: 'application/json'
        });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = '動画カット設定.creacut.json';
        link.click();
        window.setTimeout(()=>URL.revokeObjectURL(link.href), 1000);
        notice('設定JSONを保存しました');
    }
    function downloadSettings() {
        void saveJson().catch((error)=>showError(error));
    }
    function chooseImportAction() {
        const d = $('#confirmDialog'), text = $('#dialogText'), actions = d.querySelector('.dialog-actions');
        $('#dialogTitle').textContent = '設定の取り込み';
        text.textContent = '現在の設定をどうしますか？';
        actions.innerHTML = '<button value="cancel" class="button secondary">中止</button><button value="replace" class="button danger">置き換え</button><button value="save" class="button primary">保存して置き換え</button>';
        d.returnValue = '';
        d.showModal();
        return new Promise((resolve)=>d.addEventListener('close', ()=>{
                actions.innerHTML = '<button value="no" class="button secondary">戻る</button><button value="yes" class="button primary">続行</button>';
                $('#dialogTitle').textContent = '確認';
                resolve(d.returnValue);
            }, {
                once: true
            }));
    }
    async function importJson(file) {
        if (state.projectBusy || state.starting || jobRunning()) return;
        setProjectBusy(true);
        try {
            await flushSave();
            const settings = JSON.parse(await file.text());
            if (!settings || !Array.isArray(settings.media)) throw Error('設定JSONの形式が正しくありません');
            const action = await chooseImportAction();
            if (action === 'cancel' || !action) return;
            if (action === 'save') await saveJson();
            await flushSave();
            invalidatePlan();
            await api('/api/import', {
                settings
            });
            await reload();
            notice('設定を取り込みました');
        } catch (e) {
            showError(e);
        } finally{
            $('#jsonFile').value = '';
            setProjectBusy(false);
        }
    }
    async function makePlan() {
        if (state.planning || state.projectBusy || jobRunning()) return;
        invalidatePlan();
        state.planning = true;
        renderJobControls();
        try {
            await flushSave();
            const revision = state.planRevision;
            const plan = await api('/api/plan', {
                settings: projectSettings(),
                rename: $('#renameToggle').checked
            });
            if (revision === state.planRevision) {
                state.plan = plan;
                renderPlan();
            }
        } catch (error) {
            showError(error);
        } finally{
            state.planning = false;
            renderJobControls();
        }
    }
    function renderPlan() {
        const p = state.plan, r = $('#planResult');
        if (!p) {
            r.innerHTML = '';
            renderJobControls();
            return;
        }
        const { items, warnings, conflicts, outputFolder, joinFormat } = p;
        const destination = outputFolder ? `<div class="subtle">出力先　${safe(outputFolder)}</div>` : '';
        const format = joinFormat ? `　${joinFormat.width > joinFormat.height ? '横' : '縦'} ${joinFormat.width}×${joinFormat.height}・${joinFormat.fps} fps` : '';
        r.innerHTML = `<div class="plan-summary"><strong>出力予定 ${items.length} 件</strong>${conflicts.length ? `<span class="pill warning">同名 ${conflicts.length} 件</span>` : ''}${warnings.length ? `<span class="pill caution">警告 ${warnings.length} 件</span>` : ''}</div>
            ${destination}
            <ol class="plan-items">${items.map((x)=>`<li>${safe(x.name)}${format}</li>`).join('')}</ol>${warnings.length ? `<div class="warning-list"><strong>警告</strong><ul>${warnings.map((x)=>`<li>${safe(typeof x === 'string' ? x : JSON.stringify(x))}</li>`).join('')}</ul></div>` : ''}${conflicts.length ? `<div class="warning-list is-error"><strong>名前の重複</strong><ul>${conflicts.map((x)=>`<li>${safe(typeof x === 'string' ? x : x.name || JSON.stringify(x))}</li>`).join('')}</ul></div>` : ''}<button id="startFromPlan" class="button primary plan-button">この内容で実行</button>`;
        $('#startFromPlan').onclick = start;
        renderJobControls();
    }
    async function start() {
        if (!state.plan?.items.length || state.starting || state.projectBusy || jobRunning()) return;
        state.starting = true;
        renderJobControls();
        try {
            let plan = state.plan;
            if (plan.conflicts.length && !$('#renameToggle').checked) {
                if (!await dialog('同名の出力ファイルがあります。別名で保存して実行しますか？')) return;
                if (plan !== state.plan) return;
                $('#renameToggle').checked = true;
                await makePlan();
                plan = state.plan;
                if (!plan?.items.length || plan.conflicts.length) return;
            }
            if (!await dialog('表示された出力計画で書き出しを開始しますか？')) return;
            await flushSave();
            if (plan !== state.plan) return;
            const job = await api('/api/start', {
                planId: plan.planId
            });
            state.jobApplied = ++state.jobRequest;
            showJob(job);
            invalidatePlan();
            await pollJob();
        } catch (error) {
            showError(error);
        } finally{
            state.starting = false;
            renderJobControls();
        }
    }
    function jobRunning() {
        return [
            'running',
            'queued',
            'processing'
        ].includes(state.job?.state ?? '');
    }
    function jobInterrupted() {
        return [
            'failed',
            'error',
            'cancelled',
            'interrupted'
        ].includes(state.job?.state ?? '');
    }
    function renderJobControls() {
        const running = jobRunning();
        $('#sampleBtn').disabled = running || state.projectBusy;
        const disabled = running || state.starting || state.planning || state.projectBusy;
        const projectDisabled = running || state.starting || state.projectBusy;
        for (const selector of [
            '#sourceBtn',
            '#outputBtn',
            '#importBtn',
            '#importBtnCenter'
        ]){
            $(selector).disabled = projectDisabled;
        }
        $('#planBtn').disabled = disabled;
        $('#startBtn').hidden = true;
        $('#cancelBtn').hidden = !running;
        $('#retryBtn').hidden = !jobInterrupted();
        $('#cancelBtn').disabled = !running;
        $('#retryBtn').disabled = disabled;
        const startButton = $('#startFromPlan');
        if (startButton) startButton.disabled = disabled || !state.plan?.items.length;
    }
    function showJob(job) {
        const oldState = state.job?.state;
        state.job = job;
        const running = jobRunning();
        const interrupted = jobInterrupted();
        const complete = [
            'completed',
            'complete',
            'done'
        ].includes(job.state);
        $('#jobArea').classList.toggle('hidden', !running && !interrupted && !complete);
        $('#jobMessage').classList.toggle('is-error', interrupted);
        const message = job.message || (complete ? '書き出しが完了しました' : interrupted ? '書き出しが中断されました' : '書き出し中');
        const seconds = job.etaSeconds;
        const eta = running && seconds != null && seconds >= 0 ? `（残り約 ${Math.floor(seconds / 60)}分${seconds % 60}秒）` : '';
        $('#jobMessage').textContent = message + eta;
        const percent = Math.max(0, Math.min(100, Number(job.percent) || 0));
        $('#jobPercent').textContent = `${percent}%`;
        $('#jobProgress').value = percent;
        $('#jobProgress').classList.toggle('hidden', !running);
        renderJobControls();
        if (oldState !== job.state && (complete || interrupted)) notice(message, interrupted);
    }
    async function pollJob() {
        const request = ++state.jobRequest;
        try {
            const job = await api('/api/job');
            if (request > state.jobApplied) {
                state.jobApplied = request;
                showJob(job);
            }
        } catch  {}
    }
    async function bind() {
        $('#undoBtn').onclick = ()=>restoreEdit(past, future);
        $('#redoBtn').onclick = ()=>restoreEdit(future, past);
        $('#sourceBtn').onclick = ()=>pick('source');
        $('#outputBtn').onclick = async () => {
            try {
                const selected = await window.CreaCutBrowser.chooseOutput();
                if (selected) { await flushSave(); await reload(); }
            } catch (error) { showError(error); }
        };
        $('#sampleBtn').onclick = async () => {
            if (state.projectBusy || jobRunning()) return;
            setProjectBusy(true);
            try { await flushSave(); await window.CreaCutBrowser.loadSample(); await reload(); }
            catch (error) { showError(error); }
            finally { setProjectBusy(false); }
        };
        $('#refreshBtn').onclick = reload;
        $('#saveBtn').onclick = downloadSettings;
        $('#saveBtnCenter').onclick = downloadSettings;
        $('#importBtn').onclick = ()=>$('#jsonFile').click();
        $('#importBtnCenter').onclick = ()=>$('#jsonFile').click();
        $('#jsonFile').onchange = (e)=>$('#jsonFile').files?.[0] && importJson($('#jsonFile').files[0]);
        $('#planBtn').onclick = makePlan;
        $('#startBtn').onclick = start;
        $('#cancelBtn').onclick = async ()=>{
            if (await dialog('書き出しを中止しますか？')) {
                try {
                    await api('/api/cancel', {});
                    await pollJob();
                } catch (e) {
                    showError(e);
                }
            }
        };
        $('#retryBtn').onclick = async ()=>{
            try {
                await api('/api/retry', {});
                await pollJob();
            } catch (e) {
                showError(e);
            }
        };
        $('#sortMode').onchange = ()=>{
            rememberEdit();
            state.settings.sortMode = $('#sortMode').value;
            queueSave();
        };
        $('#nameSortBtn').onclick = ()=>{
            const ordered = [
                ...state.media
            ].sort((a, b)=>a.name.localeCompare(b.name, 'ja', {
                    numeric: true,
                    sensitivity: 'base'
                }));
            if (state.settings.sortMode === 'name' && ordered.every((m, i)=>m === state.media[i])) return;
            rememberEdit();
            state.settings.media = state.media = ordered;
            state.settings.sortMode = $('#sortMode').value = 'name';
            renderMedia();
            queueSave();
        };
        $('#joinToggle').onchange = ()=>{
            rememberEdit();
            state.settings.join = $('#joinToggle').checked;
            queueSave();
        };
        $('#renameToggle').onchange = invalidatePlan;
        $('#preview').ontimeupdate = updatePlayhead;
        await reload();
        setInterval(pollJob, 1600);
    }
    document.addEventListener('DOMContentLoaded', bind);
})();
