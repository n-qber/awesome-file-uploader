// Awesome File Uploader
// Roda no "MAIN world" da página (mesmo contexto JS do site), desde o document_start.
// Intercepta a abertura do seletor de arquivos e mostra uma caixinha onde dá pra
// colar (Ctrl+V), arrastar, ou cair pro seletor normal.
//
// Pontos interceptados:
//   - clique (real ou via label/teclado) em <input type="file">
//   - HTMLInputElement.prototype.click()      (inclusive inputs fora do DOM)
//   - HTMLInputElement.prototype.showPicker()
//   - window.showOpenFilePicker()             (File System Access API, Chromium)
//
// Segurar Shift ao clicar abre o seletor normal direto.
(() => {
  'use strict';

  const FLAG = Symbol.for('awesome-file-uploader');
  if (window[FLAG]) return;
  window[FLAG] = true;

  const IMG_EXTS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.avif', '.svg', '.heic', '.heif', '.ico', '.tif', '.tiff'];
  const MIME_EXT = {
    'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
    'image/bmp': 'bmp', 'image/svg+xml': 'svg', 'image/avif': 'avif', 'image/tiff': 'tiff',
  };
  // Formatos para os quais dá pra converter via <canvas>, em ordem de preferência.
  const CONVERTIBLE = [['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/jpeg', 'jpeg'], ['image/webp', 'webp']];

  const proto = HTMLInputElement.prototype;
  const origClick = proto.click;
  const origShowPicker = proto.showPicker;
  const origOpenPicker = window.showOpenFilePicker;

  const handled = new WeakSet(); // eventos de clique já decididos
  let bypass = false;            // true enquanto abrimos o seletor nativo de propósito
  let shiftHeld = false;
  let session = null;            // caixinha aberta no momento

  // ---------------------------------------------------------------- helpers

  const isFileInput = (el) => !!el && el.localName === 'input' && el.type === 'file';
  const tokensOf = (accept) => String(accept || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const accepts = (tokens, name, type) => {
    if (!tokens.length) return true;
    name = name.toLowerCase();
    type = (type || '').toLowerCase();
    return tokens.some((t) =>
      t === '*/*' ? true
        : t.startsWith('.') ? name.endsWith(t)
        : t.endsWith('/*') ? type.startsWith(t.slice(0, -1))
        : type === t);
  };
  const allowsImages = (tokens) =>
    !tokens.length || tokens.some((t) => t === '*/*' || t.startsWith('image/') || IMG_EXTS.includes(t));
  const extFor = (type) => MIME_EXT[type] || (type.split('/')[1] || 'bin').replace(/\W.*/, '');

  function shouldIntercept(input) {
    if (bypass || shiftHeld) return false;
    if (input.disabled || input.webkitdirectory) return false;
    return allowsImages(tokensOf(input.accept));
  }

  function stamp() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }

  // Clipboard costuma entregar "image.png"; troca por um nome útil.
  function rename(file, index) {
    if (file.name && !/^image\.\w+$/i.test(file.name)) return file;
    const suffix = index ? `-${index + 1}` : '';
    return new File([file], `colado-${stamp()}${suffix}.${extFor(file.type)}`, { type: file.type, lastModified: Date.now() });
  }

  function convertTarget(tokens, file) {
    if (!file.type.startsWith('image/')) return null;
    const hit = CONVERTIBLE.find(([type, ext]) => accepts(tokens, `x.${ext}`, type));
    return hit && { type: hit[0], ext: hit[1] };
  }

  async function convert(file, { type, ext }) {
    const bmp = await createImageBitmap(file);
    const c = document.createElement('canvas');
    c.width = bmp.width;
    c.height = bmp.height;
    const ctx = c.getContext('2d');
    if (type === 'image/jpeg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); }
    ctx.drawImage(bmp, 0, 0);
    bmp.close?.();
    const blob = await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('toBlob'))), type, 0.92));
    if (blob.type !== type) throw new Error(`navegador não gera ${type}`);
    return new File([blob], `${file.name.replace(/\.[^.]*$/, '')}.${ext}`, { type, lastModified: Date.now() });
  }

  function filesFrom(dt) {
    if (!dt) return [];
    const out = [...(dt.files || [])];
    if (!out.length) {
      for (const it of dt.items || []) {
        if (it.kind === 'file') { const f = it.getAsFile(); if (f) out.push(f); }
      }
    }
    return out;
  }

  // DOM sem innerHTML (sites com Trusted Types quebrariam).
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (v === true) el.setAttribute(k, '');
      else if (v !== false && v != null) el.setAttribute(k, v);
    }
    el.append(...kids.flat().filter((k) => k != null && k !== false));
    return el;
  }

  // ------------------------------------------------------- interceptação

  // Rastreia Shift (para o "Shift+clique = seletor normal").
  const trackShift = (e) => { if (e.isTrusted) shiftHeld = e.shiftKey; };
  for (const t of ['keydown', 'keyup', 'pointerdown', 'mousedown']) addEventListener(t, trackShift, true);
  addEventListener('blur', (e) => { if (e.target === window) shiftHeld = false; }, true);

  function interceptEvent(e, input) {
    if (handled.has(e)) return;
    handled.add(e);
    if (e.shiftKey || !shouldIntercept(input)) return;
    e.preventDefault(); // cancela a abertura do seletor nativo
    openForInput(input);
  }

  // Cliques diretos no input, em <label for>, Enter/Espaço com foco no input...
  addEventListener('click', (e) => {
    const t = e.composedPath()[0];
    if (isFileInput(t)) interceptEvent(e, t);
  }, true);

  // input.click() programático — inclusive em inputs criados e nunca anexados ao DOM.
  // Mantém o evento de clique sendo disparado (o site pode escutá-lo), só cancela o default.
  proto.click = function click() {
    if (!isFileInput(this) || !shouldIntercept(this)) return origClick.call(this);
    const input = this;
    const onClick = (e) => interceptEvent(e, input);
    input.addEventListener('click', onClick, true);
    try { return origClick.call(input); } finally { input.removeEventListener('click', onClick, true); }
  };

  if (origShowPicker) {
    proto.showPicker = function showPicker() {
      if (isFileInput(this) && shouldIntercept(this)) { openForInput(this); return; }
      return origShowPicker.call(this);
    };
  }

  function openForInput(input) {
    open({
      tokens: tokensOf(input.accept),
      multiple: input.multiple,
      confirm(files) {
        const dt = new DataTransfer();
        for (const f of input.multiple ? files : files.slice(0, 1)) dt.items.add(f);
        input.files = dt.files;
        input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      },
      cancel() { input.dispatchEvent(new Event('cancel', { bubbles: true })); },
      native() {
        bypass = true;
        try { origClick.call(input); } finally { bypass = false; }
      },
    });
  }

  if (origOpenPicker) {
    window.showOpenFilePicker = function showOpenFilePicker(options = {}) {
      const tokens = [];
      for (const t of options.types || []) {
        for (const [mime, exts] of Object.entries(t.accept || {})) tokens.push(mime.toLowerCase(), ...[].concat(exts).map((x) => String(x).toLowerCase()));
      }
      if (shiftHeld || !allowsImages(tokens)) return origOpenPicker.call(window, options);
      return new Promise((resolve, reject) => open({
        tokens,
        multiple: !!options.multiple,
        confirm: (files) => resolve((options.multiple ? files : files.slice(0, 1)).map(fakeHandle)),
        cancel: () => reject(new DOMException('The user aborted a request.', 'AbortError')),
        native: () => origOpenPicker.call(window, options).then(resolve, reject),
      }));
    };
  }

  // Imita um FileSystemFileHandle só-leitura.
  function fakeHandle(file) {
    const handle = Object.create(window.FileSystemFileHandle?.prototype ?? Object.prototype);
    const def = (k, v) => Object.defineProperty(handle, k, { value: v, enumerable: true });
    def('kind', 'file');
    def('name', file.name);
    def('getFile', async () => file);
    def('isSameEntry', async (other) => other === handle);
    def('queryPermission', async () => 'granted');
    def('requestPermission', async () => 'granted');
    def('createWritable', async () => { throw new DOMException('Arquivo colado não pode ser gravado.', 'NotAllowedError'); });
    return handle;
  }

  // Enquanto a caixinha está aberta: paste/teclas/foco são nossos, o site não vê.
  // (Registrados no document_start, então rodam antes dos listeners do site.)
  addEventListener('paste', (e) => {
    if (!session) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    addFiles(filesFrom(e.clipboardData));
  }, true);

  addEventListener('keydown', (e) => {
    if (!session) return;
    e.stopImmediatePropagation(); // atalhos do site não disparam
    if (e.key === 'Escape') {
      e.preventDefault();
      finish(false);
    } else if (e.key === 'Enter' && !e.isComposing) {
      if (session.root.activeElement?.localName === 'button') return; // Enter num botão = clicar nele
      e.preventDefault();
      if (session.files.length) finish(true);
    }
  }, true);

  // Focus-traps de modais do site tentam roubar o foco de volta; esconde da vista deles.
  const hideFocus = (e) => {
    if (session && (e.composedPath()[0] === session.host || e.relatedTarget === session.host)) e.stopImmediatePropagation();
  };
  addEventListener('focusin', hideFocus, true);
  addEventListener('focusout', hideFocus, true);

  // ------------------------------------------------------------------- UI

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .backdrop {
      --bg: #fff; --fg: #1d1f24; --muted: #6b7080; --line: #d5d9e2; --soft: #f3f4f7;
      --accent: #4f6bed; --accent-soft: #eef1ff; --warn: #a86400; --err: #c0392b;
      position: fixed; inset: 0; display: grid; place-items: center;
      background: rgba(15, 17, 21, .45);
      font: 14px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--fg);
    }
    @media (prefers-color-scheme: dark) {
      .backdrop {
        --bg: #1f2126; --fg: #e8e9ec; --muted: #9a9fad; --line: #3a3e47; --soft: #2a2d33;
        --accent: #7088ff; --accent-soft: #262c45; --warn: #e3a54a; --err: #ff7b6b;
        background: rgba(0, 0, 0, .6);
      }
    }
    .panel {
      width: min(460px, calc(100vw - 32px)); max-height: calc(100vh - 32px); overflow: auto;
      background: var(--bg); border-radius: 14px; box-shadow: 0 20px 60px rgba(0, 0, 0, .35);
      padding: 16px; display: flex; flex-direction: column; gap: 12px;
    }
    .head { display: flex; align-items: center; gap: 8px; }
    .title { font-weight: 600; font-size: 15px; white-space: nowrap; }
    .sub { flex: 1; min-width: 0; color: var(--muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .zone {
      position: relative; border: 2px dashed var(--line); border-radius: 10px;
      padding: 26px 16px; text-align: center; color: var(--muted); cursor: text;
      transition: border-color .12s, background .12s;
    }
    .zone:focus-within, .zone.drag { border-color: var(--accent); background: var(--accent-soft); color: var(--fg); }
    .zone b { font-size: 15px; display: block; margin-bottom: 2px; color: var(--fg); }
    kbd { font: 12px ui-monospace, monospace; padding: 1px 5px; border: 1px solid var(--line); border-bottom-width: 2px; border-radius: 4px; background: var(--bg); }
    .sink { position: absolute; inset: 0; opacity: 0; caret-color: transparent; outline: none; overflow: hidden; color: transparent; cursor: text; }
    .list { display: flex; flex-direction: column; gap: 8px; }
    .list:empty { display: none; }
    .item { display: grid; grid-template-columns: 48px 1fr auto; gap: 10px; align-items: center; padding: 6px; border-radius: 8px; background: var(--soft); }
    .thumb { width: 48px; height: 48px; border-radius: 6px; background: var(--bg); }
    .info { min-width: 0; }
    .name { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .meta { font-size: 12px; color: var(--muted); }
    .meta .note { color: var(--warn); }
    .msg { font-size: 12px; color: var(--err); }
    .msg:empty { display: none; }
    .foot { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    .spacer { flex: 1; }
    .hint { font-size: 11px; color: var(--muted); }
    button {
      font: inherit; color: inherit; background: var(--bg); border: 1px solid var(--line);
      padding: 7px 12px; border-radius: 8px; cursor: pointer;
    }
    button:hover:not(:disabled) { background: var(--soft); }
    button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    button.primary { background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 500; }
    button.primary:hover:not(:disabled) { background: var(--accent); filter: brightness(1.08); }
    button:disabled { opacity: .45; cursor: default; }
    button.icon { border: 0; padding: 4px 8px; font-size: 16px; line-height: 1; background: transparent; color: var(--muted); }
  `;

  let sheet = null;
  function applyStyles(root) {
    try {
      if (!sheet) { sheet = new CSSStyleSheet(); sheet.replaceSync(CSS); }
      root.adoptedStyleSheets = [sheet]; // não sofre bloqueio de CSP como <style> inline
    } catch {
      root.append(h('style', null, CSS));
    }
  }

  function topModalDialog() {
    try { const ds = document.querySelectorAll('dialog:modal'); return ds[ds.length - 1] || null; } catch { return null; }
  }

  function open(opts) {
    if (session) finish(false);

    const host = document.createElement('awesome-file-uploader');
    const root = host.attachShadow({ mode: 'closed' });
    applyStyles(root);

    const s = { ...opts, host, root, files: [], busy: 0 };

    const msg = h('div', { class: 'msg', role: 'status' });
    const list = h('div', { class: 'list' });
    const sink = h('div', {
      class: 'sink', contenteditable: 'true', tabindex: '0', role: 'textbox', 'aria-label': 'Cole a imagem aqui',
      onbeforeinput: (e) => e.preventDefault(),
      ondrop: (e) => e.preventDefault(),
    });
    const zone = h('div', { class: 'zone' },
      h('b', null, 'Cole aqui'),
      h('span', null, h('kbd', null, 'Ctrl'), ' + ', h('kbd', null, 'V'), ' · ou arraste um arquivo'),
      sink);
    const sendBtn = h('button', { class: 'primary', disabled: true, onclick: () => finish(true) }, 'Enviar');

    const acceptLabel = s.tokens.length ? `aceita ${s.tokens.join(', ')}` : 'aceita qualquer arquivo';
    const panel = h('div', { class: 'panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Enviar arquivo' },
      h('div', { class: 'head' },
        h('span', { class: 'title' }, 'Enviar arquivo'),
        h('span', { class: 'sub', title: acceptLabel }, acceptLabel + (s.multiple ? ' · vários' : '')),
        h('button', { class: 'icon', title: 'Cancelar (Esc)', onclick: () => finish(false) }, '✕')),
      zone,
      list,
      msg,
      h('div', { class: 'foot' },
        h('button', { onclick: () => readClipboard(), title: 'Ler a área de transferência (pede permissão)' }, 'Colar'),
        h('button', { onclick: () => goNative(), title: 'Shift+clique no site também abre direto' }, 'Do computador…'),
        h('span', { class: 'spacer' }),
        h('button', { onclick: () => finish(false) }, 'Cancelar'),
        sendBtn),
      h('div', { class: 'hint' }, 'Enter envia · Esc cancela · Shift+clique no botão do site abre o seletor normal'));

    const backdrop = h('div', {
      class: 'backdrop',
      onmousedown: (e) => { if (e.target === backdrop) e.preventDefault(); },
      onclick: (e) => { if (e.target === backdrop) finish(false); },
    }, panel);

    // clicar em qualquer lugar "vazio" do painel devolve o foco pra zona de colar
    panel.addEventListener('mouseup', (e) => {
      if (!e.composedPath().some((n) => n.localName === 'button')) sink.focus();
    });

    let dragDepth = 0;
    panel.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; zone.classList.add('drag'); });
    panel.addEventListener('dragover', (e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
    panel.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; zone.classList.remove('drag'); } });
    panel.addEventListener('drop', (e) => {
      e.preventDefault();
      dragDepth = 0;
      zone.classList.remove('drag');
      addFiles(filesFrom(e.dataTransfer));
    });

    // Eventos de dentro da caixinha não chegam nos handlers de "clique fora" do site.
    for (const t of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'dragenter', 'dragover', 'dragleave', 'drop', 'wheel']) {
      host.addEventListener(t, (e) => e.stopPropagation());
    }

    root.append(backdrop);

    s.ui = { msg, list, sendBtn, sink };
    s.render = () => render(s);
    session = s;

    // Se o site tem um <dialog> modal aberto, o resto da página fica inerte: entra dentro dele.
    const container = topModalDialog() || document.documentElement;
    for (const [k, v] of Object.entries({
      all: 'initial', position: 'fixed', inset: '0', width: '100vw', height: '100vh', 'max-width': 'none', 'max-height': 'none',
      margin: '0', padding: '0', border: '0', background: 'transparent', overflow: 'visible', display: 'block', 'z-index': '2147483647',
    })) host.style.setProperty(k, v, 'important');
    container.append(host);
    try { host.popover = 'manual'; host.showPopover(); } catch { /* sem popover API: fica só com z-index */ }

    sink.focus();
  }

  function render(s) {
    const { list, sendBtn, msg } = s.ui;
    list.replaceChildren(...s.files.map((entry) => entry.el));
    const n = s.files.length;
    sendBtn.disabled = !n || s.busy > 0;
    sendBtn.textContent = n > 1 ? `Enviar (${n})` : 'Enviar';
    if (n) msg.textContent = '';
  }

  function itemEl(s, entry) {
    const { file, note } = entry;
    const kb = file.size / 1024;
    const size = kb < 1024 ? `${Math.max(1, Math.round(kb))} KB` : `${(kb / 1024).toFixed(1)} MB`;
    const canvas = h('canvas', { class: 'thumb', width: '96', height: '96' });
    drawThumb(canvas, file);
    return h('div', { class: 'item' },
      canvas,
      h('div', { class: 'info' },
        h('div', { class: 'name', title: file.name }, file.name),
        h('div', { class: 'meta' }, `${file.type || 'tipo desconhecido'} · ${size}`, note && h('span', { class: 'note' }, ` · ${note}`))),
      h('button', {
        class: 'icon', title: 'Remover',
        onclick: () => { s.files = s.files.filter((x) => x !== entry); s.render(); s.ui.sink.focus(); },
      }, '✕'));
  }

  // Miniatura via canvas (blob: URLs podem ser bloqueadas pelo CSP img-src do site).
  async function drawThumb(canvas, file) {
    const ctx = canvas.getContext('2d');
    const S = canvas.width;
    try {
      const bmp = await createImageBitmap(file);
      const r = Math.min(S / bmp.width, S / bmp.height, 1);
      const w = bmp.width * r, hh = bmp.height * r;
      ctx.drawImage(bmp, (S - w) / 2, (S - hh) / 2, w, hh);
      bmp.close?.();
    } catch {
      ctx.fillStyle = '#888';
      ctx.font = `bold ${S / 4}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText((file.name.split('.').pop() || '?').slice(0, 4).toUpperCase(), S / 2, S / 2);
    }
  }

  async function addFiles(incoming) {
    const s = session;
    if (!s) return;
    incoming = incoming.filter(Boolean);
    if (!incoming.length) {
      s.ui.msg.textContent = 'A área de transferência não tem imagem/arquivo. Copie a imagem (não o link) e tente de novo.';
      return;
    }
    if (!s.multiple) incoming = incoming.slice(0, 1);
    s.busy++;
    s.render();
    try {
      const entries = [];
      for (let [i, f] of incoming.entries()) {
        f = rename(f, incoming.length > 1 ? i : 0);
        let note = '';
        if (!accepts(s.tokens, f.name, f.type)) {
          const target = convertTarget(s.tokens, f);
          if (target) {
            try { f = await convert(f, target); note = `convertido para ${target.ext.toUpperCase()}`; } catch { note = 'formato pode não ser aceito pelo site'; }
          } else {
            note = 'formato pode não ser aceito pelo site';
          }
        }
        const entry = { file: f, note };
        entry.el = itemEl(s, entry);
        entries.push(entry);
      }
      if (session !== s) return;
      s.files = s.multiple ? [...s.files, ...entries] : entries;
    } finally {
      s.busy--;
      if (session === s) s.render();
    }
  }

  async function readClipboard() {
    const s = session;
    try {
      const items = await navigator.clipboard.read();
      const files = [];
      for (const it of items) {
        const type = it.types.find((t) => t.startsWith('image/'));
        if (type) files.push(new File([await it.getType(type)], `image.${extFor(type)}`, { type }));
      }
      if (session === s) addFiles(files);
    } catch {
      if (session === s) s.ui.msg.textContent = 'Este site não deixou ler a área de transferência pelo botão — use Ctrl+V.';
    }
    if (session === s) s.ui.sink.focus();
  }

  function close() {
    const s = session;
    session = null;
    try { s.host.hidePopover?.(); } catch { /* ok */ }
    s.host.remove();
    return s;
  }

  function finish(ok) {
    if (!session) return;
    if (ok && (!session.files.length || session.busy)) return;
    const s = close();
    if (ok) s.confirm(s.files.map((e) => e.file));
    else s.cancel();
  }

  function goNative() {
    if (!session) return;
    close().native(); // ainda dentro do clique do usuário → seletor nativo tem permissão de abrir
  }
})();
