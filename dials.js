(() => {
    'use strict';

    const editorState = new WeakMap();
    const padded = value => String(value).padStart(2, '0');

    function milliseconds(input) {
        const match = /^(\d+):(\d{2})\.(\d{3})$/.exec(input.value);
        return match ? ((Number(match[1]) * 60 + Number(match[2])) * 1000 + Number(match[3])) : null;
    }

    function shortTime(value) {
        if (value == null) return '未設定';
        const minutes = padded(Math.floor(value / 60000));
        const seconds = padded(Math.floor(value / 1000) % 60);
        const fraction = String(value % 1000).padStart(3, '0').replace(/0+$/, '');
        return `${minutes}:${seconds}${fraction ? '.' + fraction : ''}`;
    }

    function mountField(field) {
        const source = field.querySelector('input[data-time]');
        const owner = editorState.get(field.closest('.dial-editor'));
        const unit = source.dataset.time === 'startMs' ? '開始' : '終了';
        const original = milliseconds(source);
        const digits = document.createElement('div');
        digits.className = 'dial-pair';
        field.querySelector('label').classList.add('dial-precision');
        field.querySelector('label').before(digits);
        const title = document.createElement('div');
        title.className = 'dial-title';
        title.textContent = unit + '時刻';
        digits.before(title);

        for (const [name, increment] of [['分', 60000], ['秒', 1000]]) {
            const wheel = document.createElement('div');
            wheel.className = 'dial-wheel';
            wheel.innerHTML = '<button type="button" class="dial-adjacent"></button><input class="dial-value" type="text" inputmode="numeric" role="spinbutton"><button type="button" class="dial-adjacent"></button>';
            const [previous, current, next] = wheel.children;
            current.setAttribute('aria-label', unit + '時刻の' + name);
            current.setAttribute('aria-valuemin', '0');
            const isSeconds = name === '秒';
            if (isSeconds) current.setAttribute('aria-valuemax', '59');
            previous.setAttribute('aria-label', unit + '時刻を1' + name + '戻す');
            next.setAttribute('aria-label', unit + '時刻を1' + name + '進める');
            const suffix = document.createElement('span');
            suffix.className = 'dial-unit';
            suffix.textContent = name;
            digits.append(wheel, suffix);

            const part = value => isSeconds ? Math.floor(value / 1000) % 60 : Math.floor(value / 60000);
            const base = original ?? 0;
            function display(value) {
                const selected = value ?? 0;
                previous.textContent = selected >= increment ? padded(part(selected - increment)) : '–';
                previous.disabled = selected < increment;
                current.value = value == null ? '' : padded(part(selected));
                current.placeholder = '–';
                if (value == null) {
                    current.removeAttribute('aria-valuenow');
                    current.setAttribute('aria-valuetext', '未設定');
                } else {
                    current.setAttribute('aria-valuenow', String(part(selected)));
                    current.removeAttribute('aria-valuetext');
                }
                next.textContent = padded(part(selected + increment));
            }

            function commit(value, restoreFocus = false) {
                if (value === original) {
                    display(original);
                    return;
                }
                source.value = String(value);
                source.dispatchEvent(new Event('change', { bubbles: true }));
                if (restoreFocus) {
                    const replacement = [...owner.root.querySelectorAll('.dial-value')].find(input =>
                        input.getAttribute('aria-label') === current.getAttribute('aria-label') &&
                        input.closest('.time-field').querySelector('input[data-time]').dataset.index === source.dataset.index);
                    replacement?.focus({ preventScroll: true });
                }
            }
            function step(direction, restoreFocus) {
                if (direction < 0 && base < increment) return;
                commit(base + direction * increment, restoreFocus);
            }

            function acceptEntry(restoreFocus = false) {
                const typed = current.value.trim();
                const number = Number(typed);
                if (!/^\d+$/.test(typed) || !Number.isSafeInteger(number) || (isSeconds && number > 59)) {
                    display(original);
                    return;
                }
                const result = base + (number - part(base)) * increment;
                if (Number.isSafeInteger(result)) commit(result, restoreFocus);
                else display(original);
            }

            previous.onclick = () => step(-1, true);
            next.onclick = () => step(1, true);
            current.onchange = () => acceptEntry();
            current.onkeydown = event => {
                switch (event.key) {
                    case 'ArrowUp':
                    case 'ArrowDown':
                        event.preventDefault();
                        step(event.key === 'ArrowUp' ? 1 : -1, true);
                        break;
                    case 'Enter':
                        event.preventDefault();
                        acceptEntry(true);
                        current.select();
                        break;
                    case 'Escape':
                        display(original);
                        break;
                }
            };
            wheel.addEventListener('wheel', event => {
                if (!event.deltaY || event.ctrlKey) return;
                event.preventDefault();
                step(event.deltaY > 0 ? 1 : -1, wheel.contains(document.activeElement));
            }, { passive: false });
            wheel.onpointerdown = event => {
                if (event.button !== 0 || !event.isPrimary) return;
                const origin = event.clientY;
                const pointer = event.pointerId;
                const listeners = new AbortController();
                let delta = 0;
                const track = move => {
                    if (move.pointerId !== pointer) return;
                    const nextDelta = Math.trunc((origin - move.clientY) / 24);
                    if (nextDelta === delta) return;
                    delta = nextDelta;
                    if (delta !== 0) wheel.setPointerCapture(pointer);
                    display(delta === 0 ? original : Math.max(0, base + delta * increment));
                };
                const finish = release => {
                    if (release.pointerId !== pointer) return;
                    listeners.abort();
                    if (release.type === 'pointercancel') display(original);
                    else if (delta !== 0) commit(Math.max(0, base + delta * increment), true);
                };
                const options = { signal: listeners.signal };
                window.addEventListener('pointermove', track, options);
                window.addEventListener('pointerup', finish, options);
                window.addEventListener('pointercancel', finish, options);
            };
            display(original);
        }
    }

    function mount(root, mediaKey) {
        const cards = [...root.querySelectorAll('.cut-card')];
        const stored = editorState.get(root);
        if (root.querySelector('.dial-cut-list')) return;
        const editor = stored?.mediaKey === mediaKey ? stored : { root, mediaKey, index: 0 };
        editorState.set(root, editor);
        root.classList.add('dial-editor');
        if (cards.length === 0) {
            editor.index = 0;
            return;
        }

        editor.index = Math.min(editor.index, cards.length - 1);
        const editing = document.createElement('div');
        editing.className = 'dial-editing';
        const heading = document.createElement('div');
        heading.className = 'dial-section-heading';
        const headingText = document.createElement('strong');
        const precision = document.createElement('button');
        precision.type = 'button';
        precision.className = 'dial-precision-toggle';
        precision.textContent = 'ミリ秒まで入力';
        precision.setAttribute('aria-expanded', String(Boolean(editor.precision)));
        editing.classList.toggle('show-precision', Boolean(editor.precision));
        precision.onclick = () => {
            editor.precision = !editor.precision;
            editing.classList.toggle('show-precision', editor.precision);
            precision.setAttribute('aria-expanded', String(editor.precision));
            if (editor.precision) grids[editor.index].querySelector('input[data-time]').focus();
        };
        heading.append(headingText, precision);
        editing.append(heading);

        const list = document.createElement('div');
        list.className = 'dial-cut-list';
        const listHeading = document.createElement('div');
        listHeading.className = 'dial-section-heading';
        const listTitle = document.createElement('strong');
        listTitle.textContent = '登録済みの区間';
        const add = root.querySelector('#addCut');
        add.addEventListener('click', () => { editor.index = cards.length; }, { capture: true });
        listHeading.append(listTitle, add);
        list.append(listHeading);

        const grids = cards.map(card => card.querySelector('.time-grid'));
        const selectors = cards.map((card, index) => {
            const start = milliseconds(card.querySelector('input[data-time="startMs"]'));
            const end = milliseconds(card.querySelector('input[data-time="endMs"]'));
            const row = document.createElement('div');
            row.className = 'dial-cut-row';
            const select = document.createElement('button');
            select.type = 'button';
            select.className = 'dial-cut-select';
            select.innerHTML = `<strong>カット${index + 1}</strong><span>${shortTime(start)} → ${shortTime(end)}</span>`;
            select.onclick = () => {
                editor.index = index;
                showSelected();
            };
            const preview = card.querySelector('[data-preview-cut]');
            preview.textContent = '▶ 試し再生';
            const remove = card.querySelector('[data-remove]');
            remove.setAttribute('aria-label', `カット${index + 1}を削除`);
            remove.addEventListener('click', () => {
                if (index < editor.index) editor.index -= 1;
            }, { capture: true });
            row.append(select, preview, remove);
            list.append(row);
            return select;
        });

        function showSelected() {
            headingText.textContent = `カット${editor.index + 1}を編集中`;
            grids.forEach((grid, index) => {
                const selected = index === editor.index;
                grid.hidden = !selected;
                selectors[index].setAttribute('aria-pressed', String(selected));
                selectors[index].parentElement.classList.toggle('is-selected', selected);
            });
        }

        editing.append(...grids);
        cards.forEach(card => card.remove());
        root.append(editing, list);
        grids.forEach(grid => grid.querySelectorAll('.time-field').forEach(mountField));
        showSelected();
    }

    window.CreaCutDials = { mount };
})();
