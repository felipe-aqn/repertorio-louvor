document.addEventListener('DOMContentLoaded', () => {
  const $ = (id) => document.getElementById(id);

  const STYLES = ['Celebração', 'Adoração', 'Congregacional', 'Pentecostal', 'Avivados'];
  const GENERIC_COVER_URL = '';
  const LAST_SONG_KEY = 'atrio_last_song_id';
  const DATA_KEY = 'atrio_data';
  const VISITOR_TABS = new Set(['repertorio', 'playlists', 'ministros']);

  const DEFAULT_PANEL_CONFIG = {
    groupBy: 'style',
    ministerSize: 'large',
    showMinisterKey: true,
    showNowPlaying: false,
    glassEffect: true
  };

  const DEFAULT_CATEGORIES = [
    { id: 'style', name: 'Estilos', field: 'style', options: [...STYLES], deletable: false },
    { id: 'type', name: 'Tipos de louvor', field: 'type', options: ['Abertura', 'Adoração', 'Celebração', 'Oferta', 'Ceia'], deletable: false }
  ];

  function safeParse(raw) {
    try {
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  const rawSession = sessionStorage.getItem('atrio_active') || localStorage.getItem('atrio_remember');
  const session = safeParse(rawSession) || {
    mode: 'visitor',
    name: 'Visitante',
    roles: ['Somente leitura']
  };

  const h = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v);
    }
    kids.flat().forEach((c) => {
      if (c !== null && c !== undefined && c !== false) e.append(c);
    });
    return e;
  };

  const idb = {
    d: null,
    open() {
      return (
        this.d ||
        (this.d = new Promise((ok, no) => {
          if (!('indexedDB' in window)) {
            no(new Error('IndexedDB indisponível'));
            return;
          }
          const r = indexedDB.open('atrio_audio', 1);
          r.onupgradeneeded = () => r.result.createObjectStore('f');
          r.onsuccess = () => ok(r.result);
          r.onerror = () => no(r.error);
        }))
      );
    },
    async run(mode, fn) {
      const d = await this.open();
      return new Promise((ok, no) => {
        const t = d.transaction('f', mode);
        const r = fn(t.objectStore('f'));
        t.oncomplete = () => ok(r.result);
        t.onerror = () => no(t.error);
      });
    },
    put(k, v) { return this.run('readwrite', (s) => s.put(v, k)); },
    get(k) { return this.run('readonly', (s) => s.get(k)); },
    del(k) { return this.run('readwrite', (s) => s.delete(k)); }
  };

  const core = window.AtrioCore || {
    navigateWithFade(url) { window.location.href = url; },
    loadJson(key, fallback) {
      const parsed = safeParse(localStorage.getItem(key));
      return parsed ?? structuredClone(fallback);
    },
    saveJson(key, value) {
      try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
    }
  };

  const db = core.loadJson(DATA_KEY, {
    songs: [],
    ministers: [],
    types: ['Abertura', 'Adoração', 'Celebração', 'Oferta', 'Ceia'],
    categories: DEFAULT_CATEGORIES.map((c) => ({ ...c, options: [...c.options] })),
    panelConfig: { ...DEFAULT_PANEL_CONFIG },
    playlists: [{ id: 'fav', name: 'Favoritas', desc: 'Músicas que mais toco', ids: [] }],
    setlists: [{ id: 'dom', name: 'Domingo Manhã', ids: [] }]
  });

  function ensureCategoriesSchema() {
    if (!Array.isArray(db.categories)) {
      db.categories = DEFAULT_CATEGORIES.map((c) => ({ ...c, options: [...c.options] }));
    }
    db.categories.forEach((cat, idx) => {
      cat.id = cat.id || (idx === 0 ? 'style' : idx === 1 ? 'type' : 'cat_' + idx);
      cat.name = (cat.name || 'Categoria').trim();
      if (!cat.field) {
        cat.field = cat.id === 'style' ? 'style' : cat.id === 'type' ? 'type' : 'extra_' + cat.id;
      }
      cat.options = Array.isArray(cat.options)
        ? [...new Set(cat.options.map((o) => String(o || '').trim()).filter(Boolean))]
        : [];
      if (cat.id === 'type' || cat.field === 'type') {
        db.types = [...cat.options];
      }
    });
  }

  function normalizeDbShape() {
    db.songs = Array.isArray(db.songs) ? db.songs : [];
    db.ministers = Array.isArray(db.ministers) ? db.ministers : [];
    db.types = Array.isArray(db.types) ? db.types : ['Abertura', 'Adoração', 'Celebração', 'Oferta', 'Ceia'];
    db.panelConfig = { ...DEFAULT_PANEL_CONFIG, ...(db.panelConfig || {}) };
    db.playlists = Array.isArray(db.playlists) && db.playlists.length
      ? db.playlists
      : [{ id: 'fav', name: 'Favoritas', desc: 'Músicas que mais toco', ids: [] }];
    db.setlists = Array.isArray(db.setlists) && db.setlists.length
      ? db.setlists
      : [{ id: 'dom', name: 'Domingo Manhã', ids: [] }];

    ensureCategoriesSchema();

    db.ministers.forEach((m) => {
      if (typeof m.hiddenInRepertoire !== 'boolean') m.hiddenInRepertoire = false;
      if (m.status !== 'active' && m.status !== 'other') m.status = 'active';
    });
  }

  normalizeDbShape();

  const getStyleCat = () => db.categories.find((c) => c.id === 'style' || c.field === 'style');
  const getTypeCat = () => db.categories.find((c) => c.id === 'type' || c.field === 'type');

  let cloudSyncTimer = null;
  let isHydratingCloud = false;
  let cloudOpQueue = Promise.resolve();
  let pendingWriteCount = 0;

  function enqueueCloudOp(fn) {
    cloudOpQueue = cloudOpQueue.then(fn, fn);
    return cloudOpQueue;
  }

  const isCloudAdmin = () => Boolean(window.AtrioCloud?.state?.role === 'admin');
  const isCloudLoggedIn = () => Boolean(window.AtrioCloud?.state?.user);
  const isVisitor = () => !isCloudAdmin();

  let cur = null, sim = null, pos = 0, len = 240, loop = false, rand = false, blobUrl = '';
  let yt = null, ytTimer = null, ytApi = null;

  function applyRoleVisibility() {
    const admin = isCloudAdmin();
    document.body.classList.toggle('is-cloud-admin', admin);
    document.body.classList.toggle('is-visitor', !admin);
    if (window.Atrio) window.Atrio.visitor = !admin;

    document.querySelectorAll('.admin-only').forEach((el) => {
      el.hidden = !admin;
    });

    const leftSidebar = $('left-sidebar');
    const leftToggle = $('toggle-left-sidebar');
    if (leftSidebar) {
      leftSidebar.hidden = !admin;
      if (!admin) {
        leftSidebar.classList.add('is-collapsed');
      } else {
        try {
          leftSidebar.classList.toggle(
            'is-collapsed',
            localStorage.getItem('atrio_left_sidebar_collapsed') === '1'
          );
        } catch {}
      }
    }
    if (leftToggle) leftToggle.hidden = !admin;

    const activeTab = document.querySelector('.nav-tab.is-active')?.dataset.tab;
    if (!admin && activeTab && !VISITOR_TABS.has(activeTab)) {
      tab('repertorio');
    }

    const settingsBtn = $('settings');
    if (settingsBtn) settingsBtn.hidden = !admin;

    const uname = $('uname');
    const urole = $('urole');
    const topAvatar = $('avatar');

    if (admin) {
      if (uname) uname.textContent = session.name || 'Administrador';
      if (urole) urole.textContent = 'Admin';
      if (topAvatar) topAvatar.textContent = initials(session.name || 'AD');
    } else {
      if (uname) uname.textContent = 'Visitante';
      if (urole) urole.textContent = 'Modo local';
      if (topAvatar) topAvatar.textContent = 'V';
    }

    const exitBtn = $('exit');
    if (exitBtn) {
      if (admin) {
        exitBtn.textContent = 'Sair';
        exitBtn.onclick = async () => {
          sessionStorage.removeItem('atrio_active');
          localStorage.removeItem('atrio_remember');
          try { await window.AtrioCloud?.signOut?.(); } catch {}
          if (blobUrl) {
            URL.revokeObjectURL(blobUrl);
            blobUrl = '';
          }
          applyRoleVisibility();
          render();
          toast('Sessão de administrador encerrada.');
        };
      } else {
        exitBtn.textContent = 'Entrar como admin';
        exitBtn.onclick = () => core.navigateWithFade('login.html');
      }
    }
  }

  async function syncCloudNow() {
    const cloud = window.AtrioCloud;
    if (!cloud || !cloud.state?.enabled || isHydratingCloud) return false;

    pendingWriteCount++;
    return enqueueCloudOp(async () => {
      let ok = true;
      try {
        if (isCloudAdmin()) {
          const saved = await cloud.saveCatalog(db);
          if (!saved) ok = false;
        }
        if (isCloudLoggedIn()) {
          await cloud.saveUserPlaylists(db.playlists);
        }
      } catch (err) {
        ok = false;
        console.warn('Falha ao sincronizar com Supabase:', err);
        toast('Erro ao salvar na nuvem. Verifique sua sessão/permissão.');
      } finally {
        pendingWriteCount = Math.max(0, pendingWriteCount - 1);
      }
      return ok;
    });
  }

  const save = (opts = {}) => {
    core.saveJson(DATA_KEY, db);
    if (opts.skipCloud || isHydratingCloud) return Promise.resolve(true);
    clearTimeout(cloudSyncTimer);
    if (opts.immediate) return syncCloudNow();
    return new Promise((resolve) => {
      cloudSyncTimer = setTimeout(async () => {
        resolve(await syncCloudNow());
      }, 250);
    });
  };

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const initials = (n) =>
    (n || '?').trim().split(/\s+/).filter(Boolean).map((p) => p[0]).slice(0, 2).join('').toUpperCase() || '?';
  const norm = (s) => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const minOf = (id) => db.ministers.find((m) => m.id === id);
  const videoId = (u) => ((u || '').match(/(?:youtu\.be\/|[?&]v=|shorts\/|live\/|embed\/)([\w-]{11})/) || [])[1];

  const autoCoverCache = new Map();
  function buildAutoCover(title, style) {
    const key = `song|${title || 'Atrio'}|${style || ''}`;
    if (autoCoverCache.has(key)) return autoCoverCache.get(key);

    const palettes = {
      'Celebração': ['#1d2842', '#3a2b18', '#e0be78'],
      'Adoração': ['#121a2d', '#242e48', '#d2b77e'],
      'Congregacional': ['#162638', '#1f3b4d', '#cbd5e1'],
      'Pentecostal': ['#2a1822', '#4a231c', '#f0a85b'],
      'Avivados': ['#1b233b', '#38243d', '#e5c17b']
    };
    const [c1, c2, accent] = palettes[style] || ['#121826', '#222b3d', '#d2b77e'];

    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 320;
    const ctx = canvas.getContext('2d');

    const grad = ctx.createLinearGradient(0, 0, 320, 320);
    grad.addColorStop(0, c1);
    grad.addColorStop(1, c2);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 320, 320);

    ctx.fillStyle = accent;
    ctx.font = '700 68px "Cormorant Garamond", Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(initials(title), 160, 155);

    const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
    autoCoverCache.set(key, dataUrl);
    return dataUrl;
  }

  function buildGenericAmbientCover() {
    const theme = document.documentElement.getAttribute('data-theme') || 'azul-ouro';
    const key = `generic-bg|${theme}`;
    if (autoCoverCache.has(key)) return autoCoverCache.get(key);

    const themeMap = {
      'azul-ouro': ['#10131D', '#0F1C3F', '#D2B77E'],
      'mar-profundo': ['#031F37', '#144266', '#B7A597'],
      'terracota': ['#1A0C12', '#6D261F', '#F15A3A'],
      'midnight-fern': ['#0A1412', '#17322E', '#8FB8AE'],
      'midnight-noir': ['#0B1017', '#1C2733', '#AEBFCE'],
      'light': ['#ECECE8', '#B7C9D8', '#144266']
    };
    const [c1, c2, accent] = themeMap[theme] || themeMap['azul-ouro'];

    const canvas = document.createElement('canvas');
    canvas.width = 480;
    canvas.height = 480;
    const ctx = canvas.getContext('2d');

    const grad = ctx.createLinearGradient(0, 0, 480, 480);
    grad.addColorStop(0, c1);
    grad.addColorStop(1, c2);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 480, 480);

    const glowTop = ctx.createRadialGradient(140, 120, 20, 180, 160, 280);
    glowTop.addColorStop(0, accent + '55');
    glowTop.addColorStop(1, 'transparent');
    ctx.fillStyle = glowTop;
    ctx.fillRect(0, 0, 480, 480);

    const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
    autoCoverCache.set(key, dataUrl);
    return dataUrl;
  }

  function loadImageFromSrc(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Falha ao carregar imagem'));
      img.src = src;
    });
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Falha ao ler arquivo'));
      reader.onload = () => resolve(String(reader.result || ''));
      reader.readAsDataURL(file);
    });
  }

  function getSongCover(song) {
    if (!song) return GENERIC_COVER_URL.trim() || buildGenericAmbientCover();
    const custom = song.customCover || song.cover || '';
    if (custom) return custom;
    const vid = videoId(song.url);
    if (vid) return `https://img.youtube.com/vi/${vid}/hqdefault.jpg`;
    return buildAutoCover(song.title, song.style);
  }

  function syncAmbientBackground() {
    const bgImg = $('ambient-bg-img');
    if (!bgImg) return;

    const fallbackSrc = GENERIC_COVER_URL.trim() || buildGenericAmbientCover();
    let targetSong = cur;
    if (!targetSong) {
      try {
        const lastId = localStorage.getItem(LAST_SONG_KEY);
        if (lastId) targetSong = db.songs.find((s) => s.id === lastId) || null;
      } catch {}
    }
    const nextSrc = targetSong ? getSongCover(targetSong) : fallbackSrc;
    if (bgImg.getAttribute('src') !== nextSrc) bgImg.src = nextSrc;
    bgImg.onerror = () => {
      if (bgImg.src !== fallbackSrc) bgImg.src = fallbackSrc;
    };
  }

  new MutationObserver(syncAmbientBackground).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme']
  });

  function applyPanelConfig() {
    const cfg = db.panelConfig;
    document.body.classList.toggle('min-compact', cfg.ministerSize === 'compact');
    document.body.classList.add('no-now-playing');
    document.body.classList.toggle('glass-off', !cfg.glassEffect);
  }

  let toastTimer = null;
  const toast = (msg) => {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('is-visible'), 2500);
  };

  const avatar = (m, cls = 'avatar') =>
    h('span', { class: cls }, m && m.photo ? h('img', { src: m.photo, alt: m.name || '' }) : initials(m ? m.name : session.name));

  const F = { q: '', style: '', min: '', type: '', tone: '', forceMinisterId: '' };
  let order = [];
  let activeRightSheetKind = '';
  let queueIds = null;

  const tab = (n) => {
    if (!isCloudAdmin() && !VISITOR_TABS.has(n)) return;
    if (n !== 'repertorio') F.forceMinisterId = '';
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('is-active', p.id === 'panel-' + n));
    document.querySelectorAll('.nav-tab').forEach((b) => b.classList.toggle('is-active', b.dataset.tab === n));
    if (n === 'painel') renderPanelControl();
    if (n === 'playlists' && window.Atrio && typeof window.Atrio.renderPlaylists === 'function') {
      window.Atrio.renderPlaylists();
    }
  };

  $('nav').onclick = (e) => {
    const btn = e.target.closest('[data-tab]');
    if (btn) tab(btn.dataset.tab);
  };

  if ($('open-panel-ctrl')) $('open-panel-ctrl').onclick = () => tab('painel');
  if ($('see-all-mins')) $('see-all-mins').onclick = () => tab('ministros');
  $('logo').onclick = (e) => { e.preventDefault(); clearFilters(); tab('repertorio'); };

  const shuffle = () => {
    order = db.songs.map((s) => s.id).sort(() => Math.random() - 0.5);
    render();
  };

  function clearFilters() {
    Object.assign(F, { q: '', style: '', min: '', type: '', tone: '', forceMinisterId: '' });
    if ($('q')) $('q').value = '';
    render();
  }

  function opts(sel, label, vals, currentVal) {
    const unique = [...new Set(vals.filter(Boolean))];
    sel.replaceChildren(h('option', { value: '' }, label), ...unique.map((v) => h('option', { value: v }, v)));
    sel.value = unique.includes(currentVal) ? currentVal : '';
  }

  $('q').oninput = (e) => { F.q = e.target.value; renderSongs(); };
  if ($('f-key')) $('f-key').onchange = (e) => { F.forceMinisterId = ''; F.style = e.target.value; renderSongs(); };
  if ($('f-tone')) $('f-tone').onchange = (e) => { F.forceMinisterId = ''; F.tone = e.target.value; renderSongs(); };
  $('f-type').onchange = (e) => { F.forceMinisterId = ''; F.type = e.target.value; renderSongs(); };
  $('f-min').onchange = (e) => { F.forceMinisterId = ''; F.min = e.target.value; render(); };
  $('clear').onclick = clearFilters;
  $('shuffle').onclick = shuffle;

  $('add-type').onclick = async () => {
    if (!isCloudAdmin()) {
      toast('Apenas o administrador pode adicionar tipos de louvor.');
      return;
    }
    const t = (prompt('Nome do novo tipo de louvor:') || '').trim();
    if (t && !db.types.includes(t)) {
      db.types.push(t);
      await save({ immediate: true });
      render();
      toast('Tipo adicionado.');
    }
  };

  function visibleSongs() {
    const q = norm(F.q);
    const posMap = new Map(order.map((id, i) => [id, i]));
    const forcedMin = F.forceMinisterId ? minOf(F.forceMinisterId) : null;

    return db.songs
      .filter((s) => {
        const m = minOf(s.ministerId);
        if (forcedMin) {
          if (s.ministerId !== forcedMin.id) return false;
          return (
            (!q || norm([s.title, s.key, s.style, m && m.name, s.type, s.note].join(' ')).includes(q)) &&
            (!F.style || s.style === F.style) &&
            (!F.type || s.type === F.type) &&
            (!F.tone || (s.key || '').trim() === F.tone)
          );
        }
        if (m && m.hiddenInRepertoire) return false;
        return (
          (!q || norm([s.title, s.key, s.style, m && m.name, s.type, s.note].join(' ')).includes(q)) &&
          (!F.style || s.style === F.style) &&
          (!F.min || s.ministerId === F.min) &&
          (!F.type || s.type === F.type) &&
          (!F.tone || (s.key || '').trim() === F.tone)
        );
      })
      .sort((a, b) => (posMap.get(a.id) ?? 0) - (posMap.get(b.id) ?? 0));
  }

  function openSongPlaylistPicker(song) {
    const listBox = h('div', { class: 'pl-modal-list' });
    const draw = () => {
      if (!db.playlists.length) {
        listBox.replaceChildren(h('div', { class: 'empty' }, 'Crie uma playlist na aba Playlists primeiro.'));
        return;
      }
      listBox.replaceChildren(
        ...db.playlists.map((pl) => {
          pl.ids = Array.isArray(pl.ids) ? pl.ids : [];
          const has = pl.ids.includes(song.id);
          return h(
            'div',
            { class: 'culto-item' },
            h('span', {}, `${pl.name} (${pl.ids.length})`),
            h(
              'button',
              {
                type: 'button',
                class: has ? 'btn-ghost btn-sm' : 'btn-chip',
                onclick: async () => {
                  pl.ids = has ? pl.ids.filter((id) => id !== song.id) : [...pl.ids, song.id];
                  await save({ immediate: true });
                  draw();
                  toast(has ? `Removida de "${pl.name}".` : `Adicionada em "${pl.name}".`);
                  if (window.Atrio?.renderPlaylists) window.Atrio.renderPlaylists();
                }
              },
              has ? 'Remover' : '+ Adicionar'
            )
          );
        })
      );
    };
    draw();
    open(`Playlists — ${song.title}`, [listBox]);
  }

  function songCoverCard(s) {
    const m = minOf(s.ministerId);
    const isCurrent = cur && cur.id === s.id;
    const ytId = videoId(s.url);
    const coverImg = h('img', { src: getSongCover(s), alt: s.title, loading: 'lazy' });
    coverImg.onerror = () => { coverImg.src = buildAutoCover(s.title, s.style); };

    return h(
      'article',
      { class: 'spotify-song-card' + (isCurrent ? ' is-playing' : '') },
      h(
        'div',
        { class: 'song-cover-wrap' },
        coverImg,
        h(
          'div',
          { class: 'song-cover-badges' },
          h('span', { class: 'cover-pill' }, s.type || 'Louvor'),
          s.key ? h('span', { class: 'cover-pill' }, 'Tom ' + s.key) : s.style ? h('span', { class: 'cover-pill' }, s.style) : ''
        ),
        h('button', { type: 'button', class: 'cover-play-fab', title: 'Tocar ' + s.title, onclick: () => play(s) }, isCurrent ? '⏸' : '▶')
      ),
      h('div', { class: 'spotify-song-info' }, h('h4', { title: s.title }, s.title), h('small', {}, [m ? m.name : 'Sem ministro', s.key ? 'Tom ' + s.key : ''].filter(Boolean).join(' · '))),
      h(
        'div',
        { class: 'spotify-song-footer' },
        h(
          'div',
          { class: 'song-link-group' },
          h('button', { type: 'button', class: 'btn-ghost btn-sm', onclick: () => openSongPlaylistPicker(s) }, '+ Playlist'),
          ytId && /^https?:\/\//.test(s.url || '') ? h('a', { class: 'btn-ghost btn-sm', href: s.url, target: '_blank', rel: 'noopener' }, 'YouTube') : '',
          h('button', { type: 'button', class: 'btn-ghost btn-sm admin-only', hidden: !isCloudAdmin(), onclick: () => songForm(s) }, 'Editar'),
          h(
            'button',
            {
              type: 'button',
              class: 'btn-ghost btn-sm btn-danger admin-only',
              hidden: !isCloudAdmin(),
              onclick: async () => {
                if (!confirm('Excluir "' + s.title + '"?')) return;
                db.songs = db.songs.filter((x) => x.id !== s.id);
                db.playlists.forEach((pl) => { pl.ids = (pl.ids || []).filter((id) => id !== s.id); });
                if (cur && cur.id === s.id) {
                  cur = null; queueIds = null; activeRightSheetKind = '';
                  stopSim(); audio.pause(); audio.removeAttribute('src'); destroyYT(); syncNowPlayingPanel();
                }
                if (s.hasFile) idb.del(s.id).catch(() => {});
                render();
                const ok = await save({ immediate: true });
                if (ok) toast('Música excluída.');
              }
            },
            'Excluir'
          )
        )
      )
    );
  }

  function renderSongs() {
    const list = visibleSongs();
    const forcedMin = F.forceMinisterId ? minOf(F.forceMinisterId) : null;
    const basePoolCount = forcedMin
      ? db.songs.filter((s) => s.ministerId === forcedMin.id).length
      : db.songs.filter((s) => !(minOf(s.ministerId)?.hiddenInRepertoire)).length;

    $('count').textContent = `${list.length} de ${basePoolCount} músicas`;

    if (!list.length) {
      $('songs').replaceChildren(
        h('div', { class: 'empty' }, forcedMin ? `Nenhuma música encontrada para ${forcedMin.name}.` : db.songs.length ? 'Nenhuma música com esses filtros.' : 'Nenhuma música cadastrada ainda.')
      );
      return;
    }

    const mode = db.panelConfig.groupBy || 'style';
    const isFiltering = Boolean(F.q || F.style || F.min || F.type || F.tone || F.forceMinisterId);

    if (isFiltering || mode === 'grid') {
      const kids = [];
      if (forcedMin) {
        kids.push(
          h('div', { style: 'grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:4px;' },
            h('h3', { class: 'sec-title' }, `Músicas de ${forcedMin.name}`),
            h('button', { type: 'button', class: 'btn-ghost btn-sm', onclick: () => { F.forceMinisterId = ''; render(); } }, 'Voltar ao repertório geral')
          )
        );
      }
      kids.push(...list.map(songCoverCard));
      $('songs').replaceChildren(h('div', { class: 'shelf-grid' }, ...kids));
      return;
    }

    const groups = new Map();
    const fieldKey = mode === 'type' ? 'type' : 'style';
    const orderedKeys = mode === 'type' ? [...db.types] : [...STYLES];
    orderedKeys.forEach((k) => groups.set(k, []));
    list.forEach((song) => {
      const label = (song[fieldKey] || '').trim() || 'Outros';
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push(song);
    });

    const shelves = [];
    groups.forEach((items, label) => {
      if (!items.length) return;
      shelves.push(
        h('div', { class: 'shelf-block' },
          h('div', { class: 'shelf-header' }, h('h3', {}, label), h('span', {}, `${items.length} ${items.length === 1 ? 'música' : 'músicas'}`)),
          h('div', { class: 'shelf-track' }, ...items.map(songCoverCard))
        )
      );
    });
    $('songs').replaceChildren(...shelves);
  }

  function renderInlineSheet() {
    const box = $('rs-sheet-inline'), kindEl = $('rs-sheet-kind'), preEl = $('rs-sheet-pre');
    if ($('rs-cifra')) $('rs-cifra').classList.toggle('is-active', activeRightSheetKind === 'cifra');
    if ($('rs-letra')) $('rs-letra').classList.toggle('is-active', activeRightSheetKind === 'letra');
    if (!box || !kindEl || !preEl) return;
    if (!cur || !activeRightSheetKind) { box.hidden = true; preEl.textContent = ''; return; }
    kindEl.textContent = activeRightSheetKind === 'cifra' ? 'Cifra' : 'Letra';
    preEl.textContent = cur[activeRightSheetKind] || 'Não cadastrada para esta música.';
    box.hidden = false;
  }

  function syncNowPlayingPanel() {
    const discBox = $('p-disc'), rsCover = $('rs-cover'), rsVideo = $('rs-video');
    const rsTitle = $('rs-title'), rsSub = $('rs-sub'), rsDesc = $('rs-desc');
    if (rsVideo) { rsVideo.hidden = true; rsVideo.replaceChildren(); }
    if (!cur) {
      if (discBox) discBox.replaceChildren();
      if (rsCover) rsCover.replaceChildren(h('img', { src: buildAutoCover('Átrio', ''), alt: 'Nenhuma música selecionada' }));
      if (rsTitle) rsTitle.textContent = 'Nenhuma música';
      if (rsSub) rsSub.textContent = 'Dê play em uma música para ver aqui';
      if (rsDesc) { rsDesc.textContent = ''; rsDesc.hidden = true; }
      if ($('rs-cifra')) $('rs-cifra').disabled = true;
      if ($('rs-letra')) $('rs-letra').disabled = true;
      renderInlineSheet();
      syncAmbientBackground();
      return;
    }
    const coverSrc = getSongCover(cur);
    if (discBox) discBox.replaceChildren(h('img', { src: coverSrc, alt: cur.title }));
    if (rsCover) rsCover.replaceChildren(h('img', { src: coverSrc, alt: cur.title }));
    const m = minOf(cur.ministerId);
    if (rsTitle) rsTitle.textContent = cur.title;
    if (rsSub) rsSub.textContent = [m?.name, cur.key ? 'Tom ' + cur.key : '', cur.style, cur.type].filter(Boolean).join(' · ') || 'Átrio';
    if (rsDesc) { rsDesc.textContent = cur.note || ''; rsDesc.hidden = !cur.note; }
    const toggleSheet = (kind) => { activeRightSheetKind = activeRightSheetKind === kind ? '' : kind; renderInlineSheet(); };
    if ($('rs-cifra')) { $('rs-cifra').disabled = false; $('rs-cifra').onclick = () => toggleSheet('cifra'); }
    if ($('rs-letra')) { $('rs-letra').disabled = false; $('rs-letra').onclick = () => toggleSheet('letra'); }
    renderInlineSheet();
    syncAmbientBackground();
  }

  if ($('rs-sheet-close')) $('rs-sheet-close').onclick = () => { activeRightSheetKind = ''; renderInlineSheet(); };

  function ministerCard(m) {
    const n = db.songs.filter((s) => s.ministerId === m.id).length;
    const isHidden = Boolean(m.hiddenInRepertoire);
    const isActive = (m.status || 'active') === 'active';
    const admin = isCloudAdmin();

    return h(
      'div',
      { class: 'minister-card' },
      avatar(m),
      h('strong', {}, m.name),
      h('small', {}, 'Vocal' + (m.key ? ' · Tom base ' + m.key : '')),
      h('small', {}, `${n} músicas · ${isActive ? 'Em atividade' : 'Outros'}${isHidden ? ' · Oculto' : ''}`),
      h(
        'div',
        { class: 'song-link-group' },
        h('button', { type: 'button', class: 'btn-ghost btn-sm', onclick: () => { F.min = ''; F.forceMinisterId = m.id; tab('repertorio'); render(); } }, 'Ver músicas'),
        h('button', { type: 'button', class: 'btn-ghost btn-sm admin-only', hidden: !admin, onclick: async () => { m.status = isActive ? 'other' : 'active'; render(); await save({ immediate: true }); } }, isActive ? 'Mover p/ Outros' : 'Ativar'),
        h('button', { type: 'button', class: 'btn-ghost btn-sm admin-only', hidden: !admin, onclick: async () => { m.hiddenInRepertoire = !isHidden; render(); await save({ immediate: true }); } }, isHidden ? 'Mostrar' : 'Ocultar'),
        h('button', { type: 'button', class: 'btn-ghost btn-sm admin-only', hidden: !admin, onclick: () => minForm(m) }, 'Editar'),
        h('button', { type: 'button', class: 'btn-ghost btn-sm btn-danger admin-only', hidden: !admin, onclick: async () => {
          if (!confirm('Excluir ' + m.name + '?')) return;
          db.songs.forEach((s) => { if (s.ministerId === m.id) s.ministerId = ''; });
          db.ministers = db.ministers.filter((x) => x.id !== m.id);
          render();
          const ok = await save({ immediate: true });
          if (ok) toast('Ministro excluído.');
        } }, 'Excluir')
      )
    );
  }

  function renderPanelControl() {
    const root = $('panel-ctrl-root');
    if (!root || !isCloudAdmin()) return;
    ensureCategoriesSchema();
    const cfg = db.panelConfig;

    const groupSelect = h('select', { class: 'filter-select' },
      h('option', { value: 'style' }, 'Separar por Estilo'),
      h('option', { value: 'type' }, 'Separar por Tipo'),
      h('option', { value: 'grid' }, 'Grade única')
    );
    groupSelect.value = cfg.groupBy;
    groupSelect.onchange = async () => {
      cfg.groupBy = groupSelect.value;
      render();
      const ok = await save({ immediate: true });
      if (ok) toast('Organização atualizada.');
    };

    root.replaceChildren(
      h('div', { class: 'ctrl-grid' },
        h('div', { class: 'ctrl-card' }, h('h3', {}, 'Organização do Repertório'), groupSelect)
      )
    );
  }

  function render() {
    applyPanelConfig();
    applyRoleVisibility();
    ensureCategoriesSchema();

    const styleCat = getStyleCat();
    const typeCat = getTypeCat();

    if ($('f-key')) {
      if (styleCat) {
        $('f-key').hidden = false;
        opts($('f-key'), `Todos os ${styleCat.name.toLowerCase()}`, [...styleCat.options, ...db.songs.map((s) => s.style)], F.style);
      } else {
        F.style = '';
        $('f-key').hidden = true;
      }
    }

    if ($('f-type')) {
      if (typeCat) {
        $('f-type').hidden = false;
        opts($('f-type'), typeCat.name, [...typeCat.options, ...db.songs.map((s) => s.type)], F.type);
      } else {
        F.type = '';
        $('f-type').hidden = true;
      }
    }

    if ($('f-tone')) {
      const tones = [...new Set(db.songs.map((s) => (s.key || '').trim()).filter(Boolean))]
        .sort((a, b) => a.localeCompare(b));
      opts($('f-tone'), 'Todos os tons', tones, F.tone);
    }

    const repertoireMinisters = db.ministers.filter((m) => !m.hiddenInRepertoire);
    $('f-min').replaceChildren(h('option', { value: '' }, 'Todos os ministros'), ...repertoireMinisters.map((m) => h('option', { value: m.id }, m.name)));
    $('f-min').value = F.min;

    if (order.length !== db.songs.length || !db.songs.every((s) => order.includes(s.id))) {
      order = db.songs.map((s) => s.id).sort(() => Math.random() - 0.5);
    }

    $('artists').replaceChildren(
      ...repertoireMinisters.map((m) =>
        h('button', {
          type: 'button',
          class: 'artist' + (F.min === m.id ? ' is-selected' : ''),
          onclick: () => { F.forceMinisterId = ''; F.min = F.min === m.id ? '' : m.id; render(); }
        }, avatar(m), h('strong', {}, m.name || 'Ministro'), db.panelConfig.showMinisterKey ? h('small', {}, m.key ? 'Tom ' + m.key : 'Ministro') : '')
      )
    );

    renderSongs();
    syncNowPlayingPanel();
    (window.Atrio ? Atrio.hooks : []).forEach((fn) => fn());

    const activeMins = db.ministers.filter((m) => (m.status || 'active') === 'active');
    const otherMins = db.ministers.filter((m) => (m.status || 'active') !== 'active');
    $('mins').replaceChildren(
      h('div', { style: 'grid-column:1/-1;margin-bottom:4px;' }, h('h3', { class: 'sec-title' }, `Em atividade (${activeMins.length})`)),
      ...(activeMins.length ? activeMins.map(ministerCard) : [h('div', { class: 'empty' }, 'Nenhum ministro em atividade.')]),
      h('div', { style: 'grid-column:1/-1;margin-top:14px;margin-bottom:4px;' }, h('h3', { class: 'sec-title' }, `Outros (${otherMins.length})`)),
      ...(otherMins.length ? otherMins.map(ministerCard) : [h('div', { class: 'empty' }, 'Nenhum ministro em Outros.')])
    );
  }

  const open = (title, form) => { $('m-title').textContent = title; $('m-form').replaceChildren(...form); $('modal').hidden = false; };
  const close = () => { $('modal').hidden = true; };
  $('m-x').onclick = close;
  $('modal').onclick = (e) => { if (e.target === $('modal')) close(); };
  const field = (label, el) => h('div', { class: 'form-field' }, h('label', {}, label), el);
  const view = (s, kind) => open(`${s.title} — ${kind === 'cifra' ? 'Cifra' : 'Letra'}`, [h('pre', { class: 'sheet-pre' }, s[kind] || 'Ainda não cadastrada.')]);

  function songForm(s) {
    if (!isCloudAdmin()) return;
    const x = s || {};
    const title = h('input', { type: 'text', value: x.title || '', required: '' });
    const key = h('input', { type: 'text', value: x.key || '' });
    const typeCat = getTypeCat();
    const styleCat = getStyleCat();
    const typeSel = h('select', {}, h('option', { value: '' }, 'Selecione'), ...(typeCat?.options || []).map((t) => h('option', { value: t }, t)));
    typeSel.value = x.type || '';
    const styleSel = h('select', {}, h('option', { value: '' }, 'Selecione'), ...(styleCat?.options || []).map((st) => h('option', { value: st }, st)));
    styleSel.value = x.style || '';
    const minSel = h('select', {}, h('option', { value: '' }, 'Selecione'), ...db.ministers.map((m) => h('option', { value: m.id }, m.name)));
    minSel.value = x.ministerId || '';
    const url = h('input', { type: 'url', value: x.url || '' });

    // --- EDITOR VISUAL DE CAPA (ARRASTAR + ZOOM + CORTE) ---
    let coverDraft = x.customCover || x.cover || '';
    let cropImg = null;
    let cropDirty = false;
    let cropState = { zoom: 1, x: 0, y: 0 };

    const coverUrlInput = h('input', {
      type: 'url',
      placeholder: 'URL da capa (opcional)',
      value: /^https?:\/\//.test(coverDraft) ? coverDraft : ''
    });
    const coverFile = h('input', { type: 'file', accept: 'image/*' });

    const CROP_SIZE = 200;
    const cropCanvas = h('canvas', {
      width: CROP_SIZE,
      height: CROP_SIZE,
      style: `width:${CROP_SIZE}px;height:${CROP_SIZE}px;border-radius:12px;border:1px solid rgba(255,255,255,.16);background:#0f141e;cursor:grab;touch-action:none;flex-shrink:0;`
    });
    const cropCtx = cropCanvas.getContext('2d');

    const zoomInput = h('input', {
      type: 'range',
      min: '1',
      max: '3',
      step: '0.05',
      value: '1',
      style: 'width:100%;'
    });
    const zoomLabel = h('small', { style: 'opacity:.8;' }, 'Zoom: 1.00x');

    function drawCropToCanvas(ctx, size, img, st) {
      ctx.clearRect(0, 0, size, size);
      ctx.fillStyle = '#0f141e';
      ctx.fillRect(0, 0, size, size);
      if (!img) {
        ctx.fillStyle = 'rgba(255,255,255,.45)';
        ctx.font = '13px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('Sem capa', size / 2, size / 2);
        return;
      }
      const iw = img.naturalWidth || img.width || 1;
      const ih = img.naturalHeight || img.height || 1;
      const baseScale = Math.max(size / iw, size / ih);
      const scale = baseScale * st.zoom;
      const dw = iw * scale;
      const dh = ih * scale;
      const maxX = Math.max(0, (dw - size) / 2);
      const maxY = Math.max(0, (dh - size) / 2);
      st.x = Math.max(-maxX, Math.min(maxX, st.x));
      st.y = Math.max(-maxY, Math.min(maxY, st.y));
      const dx = (size - dw) / 2 + st.x;
      const dy = (size - dh) / 2 + st.y;
      ctx.drawImage(img, dx, dy, dw, dh);
    }

    function renderCrop() {
      drawCropToCanvas(cropCtx, CROP_SIZE, cropImg, cropState);
      zoomLabel.textContent = `Zoom: ${Number(cropState.zoom).toFixed(2)}x`;
    }

    function exportCroppedDataUrl(size = 600) {
      if (!cropImg) return '';
      const out = document.createElement('canvas');
      out.width = size;
      out.height = size;
      const ratio = size / CROP_SIZE;
      drawCropToCanvas(out.getContext('2d'), size, cropImg, {
        zoom: cropState.zoom,
        x: cropState.x * ratio,
        y: cropState.y * ratio
      });
      return out.toDataURL('image/jpeg', 0.84);
    }

    async function setCropSource(src, markDirty = false) {
      if (!src) {
        cropImg = null;
        cropState = { zoom: 1, x: 0, y: 0 };
        zoomInput.value = '1';
        cropDirty = markDirty;
        renderCrop();
        return;
      }
      try {
        cropImg = await loadImageFromSrc(src);
        cropState = { zoom: 1, x: 0, y: 0 };
        zoomInput.value = '1';
        cropDirty = markDirty;
        renderCrop();
      } catch {
        toast('Não foi possível carregar a imagem para edição.');
      }
    }

    let dragging = false;
    let lastX = 0;
    let lastY = 0;

    cropCanvas.addEventListener('pointerdown', (e) => {
      if (!cropImg) return;
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      cropCanvas.style.cursor = 'grabbing';
      cropCanvas.setPointerCapture?.(e.pointerId);
    });

    cropCanvas.addEventListener('pointermove', (e) => {
      if (!dragging || !cropImg) return;
      cropState.x += e.clientX - lastX;
      cropState.y += e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      cropDirty = true;
      renderCrop();
    });

    const stopDrag = () => {
      dragging = false;
      cropCanvas.style.cursor = 'grab';
    };
    cropCanvas.addEventListener('pointerup', stopDrag);
    cropCanvas.addEventListener('pointercancel', stopDrag);
    cropCanvas.addEventListener('pointerleave', stopDrag);

    zoomInput.oninput = () => {
      cropState.zoom = parseFloat(zoomInput.value) || 1;
      cropDirty = true;
      renderCrop();
    };

    coverFile.onchange = async () => {
      const f = coverFile.files?.[0];
      if (!f) return;
      try {
        const dataUrl = await readFileAsDataUrl(f);
        coverDraft = dataUrl;
        coverUrlInput.value = '';
        await setCropSource(dataUrl, true);
      } catch {
        toast('Não foi possível ler o arquivo da capa.');
      }
    };

    coverUrlInput.onchange = async () => {
      const val = coverUrlInput.value.trim();
      coverDraft = val;
      if (val) await setCropSource(val, false);
      else await setCropSource(getSongCover({ ...x, customCover: '', cover: '' }), false);
    };

    const centerBtn = h('button', {
      type: 'button',
      class: 'btn-ghost btn-sm',
      onclick: () => {
        cropState = { zoom: 1, x: 0, y: 0 };
        zoomInput.value = '1';
        cropDirty = Boolean(cropImg);
        renderCrop();
      }
    }, 'Centralizar');

    const clearCoverBtn = h('button', {
      type: 'button',
      class: 'btn-ghost btn-sm btn-danger',
      onclick: () => {
        coverDraft = '';
        coverUrlInput.value = '';
        coverFile.value = '';
        cropDirty = false;
        setCropSource('', false);
      }
    }, 'Remover capa');

    setCropSource(coverDraft || getSongCover(x), false);

    const cifra = h('textarea', { rows: '4' }); cifra.value = x.cifra || '';
    const letra = h('textarea', { rows: '4' }); letra.value = x.letra || '';
    const note = h('textarea', { rows: '2' }); note.value = x.note || '';
    const file = h('input', { type: 'file', accept: 'audio/*' });

    $('m-form').onsubmit = async (e) => {
      e.preventDefault();
      const rec = s || { id: uid() };
      let finalCover = (coverUrlInput.value.trim() || coverDraft || '').trim();
      if (cropDirty && cropImg) {
        try {
          finalCover = exportCroppedDataUrl(600);
        } catch {}
      }

      Object.assign(rec, {
        title: title.value.trim(),
        key: key.value.trim(),
        type: typeSel.value,
        style: styleSel.value,
        ministerId: minSel.value,
        url: url.value.trim(),
        customCover: finalCover,
        cover: finalCover,
        cifra: cifra.value,
        letra: letra.value,
        note: note.value.trim()
      });
      if (!rec.title) { toast('Informe o nome da música.'); return; }
      if (file.files[0]) {
        await idb.put(rec.id, file.files[0]).catch(() => {});
        rec.hasFile = true;
      }
      if (!s) db.songs.push(rec);
      close();
      render();
      const ok = await save({ immediate: true });
      if (ok) toast('Música salva.');
    };

    open(s ? 'Editar música' : 'Nova música', [
      h('div', { class: 'form-grid' },
        h('div', { class: 'form-row' }, field('Música', title), field('Tom', key)),
        h('div', { class: 'form-row' }, field('Tipo', typeSel), field('Estilo', styleSel)),
        field('Ministro', minSel),
        field('Link (YouTube / áudio)', url),
        h('div', { class: 'form-field' },
          h('label', {}, 'Capa da música (arraste para cortar)'),
          h('div', { style: 'display:flex;gap:14px;align-items:flex-start;flex-wrap:wrap;' },
            cropCanvas,
            h('div', { style: 'display:flex;flex-direction:column;gap:8px;flex:1;min-width:190px;' },
              coverFile,
              coverUrlInput,
              zoomLabel,
              zoomInput,
              h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;' }, centerBtn, clearCoverBtn)
            )
          )
        ),
        field('Áudio local', file),
        field('Cifra', cifra),
        field('Letra', letra),
        field('Observações', note),
        h('div', { class: 'form-actions' }, h('button', { class: 'btn-primary', type: 'submit' }, 'Salvar'))
      )
    ]);
  }

  function minForm(m) {
    if (!isCloudAdmin()) return;
    const x = m || {};
    const name = h('input', { type: 'text', value: x.name || '', required: '' });
    const key = h('input', { type: 'text', value: x.key || '' });
    const status = h('select', {}, h('option', { value: 'active' }, 'Em atividade'), h('option', { value: 'other' }, 'Outros'));
    status.value = x.status === 'other' ? 'other' : 'active';

    $('m-form').onsubmit = async (e) => {
      e.preventDefault();
      const d = { name: name.value.trim(), role: 'Vocal', key: key.value.trim(), status: status.value, hiddenInRepertoire: Boolean(x.hiddenInRepertoire), photo: x.photo || '' };
      if (!d.name) return;
      if (m) Object.assign(m, d);
      else db.ministers.push({ id: uid(), ...d });
      close();
      render();
      const ok = await save({ immediate: true });
      if (ok) toast('Ministro salvo.');
    };

    open(m ? 'Editar ministro' : 'Novo ministro', [
      h('div', { class: 'form-grid' },
        field('Nome', name), h('div', { class: 'form-row' }, field('Tom base', key), field('Situação', status)),
        h('div', { class: 'form-actions' }, h('button', { class: 'btn-primary', type: 'submit' }, 'Salvar'))
      )
    ]);
  }

  $('new-song').onclick = () => songForm(null);
  $('new-min').onclick = $('new-min2').onclick = () => minForm(null);

  const audio = $('audio');
  const real = () => !!audio.getAttribute('src');
  const loadYT = () => ytApi || (ytApi = new Promise((ok, no) => {
    window.onYouTubeIframeAPIReady = ok;
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => { ytApi = null; no(); };
    document.head.append(s);
  }));

  function destroyYT() {
    clearInterval(ytTimer);
    if (yt?.destroy) { try { yt.destroy(); } catch {} }
    yt = null;
    if ($('yt-box')) { $('yt-box').hidden = true; $('yt-box').replaceChildren(); }
  }

  async function playYT(s, vid) {
    audio.pause(); audio.removeAttribute('src');
    if (!$('yt-box')) return;
    $('yt-box').hidden = false;
    try { await loadYT(); } catch { destroyYT(); return; }
    if (cur !== s) return;
    $('yt-box').replaceChildren(h('div', { id: 'yt-player-frame' }));
    yt = new YT.Player('yt-player-frame', {
      width: '100%', height: '100%', videoId: vid, playerVars: { autoplay: 1, playsinline: 1 },
      events: { onStateChange: (e) => { $('p-play').textContent = e.data === 1 ? '⏸' : '▶'; if (e.data === 0) ended(); } }
    });
    ytTimer = setInterval(() => {
      if (!yt?.getDuration) return;
      len = yt.getDuration() || 0; pos = yt.getCurrentTime() || 0; paint();
    }, 500);
  }

  if ($('yt-close')) $('yt-close').onclick = () => { destroyYT(); $('p-play').textContent = '▶'; };
  const mmss = (t) => `${Math.floor((Number.isFinite(t) && t > 0 ? t : 0) / 60)}:${String(Math.floor((Number.isFinite(t) && t > 0 ? t : 0) % 60)).padStart(2, '0')}`;
  const paint = () => { $('p-bar').max = len || 100; $('p-bar').value = pos || 0; $('p-cur').textContent = mmss(pos); $('p-dur').textContent = mmss(len); };
  function stopSim() { clearInterval(sim); sim = null; }

  async function play(s, opts = {}) {
    if (!opts.keepQueue) queueIds = null;
    cur = s;
    try { localStorage.setItem(LAST_SONG_KEY, s.id); } catch {}
    stopSim(); pos = 0; len = 240;
    let src = /^https?:\/\//.test(s.url || '') ? s.url : '';
    if (s.hasFile) {
      const b = await idb.get(s.id).catch(() => null);
      if (b) { if (blobUrl) URL.revokeObjectURL(blobUrl); blobUrl = URL.createObjectURL(b); src = blobUrl; }
    }
    if (cur !== s) return;
    $('p-title').textContent = s.title;
    $('p-sub').textContent = [minOf(s.ministerId)?.name, s.key ? 'Tom ' + s.key : '', s.style].filter(Boolean).join(' · ') || 'Átrio';
    const vid = !s.hasFile && videoId(s.url);
    destroyYT(); syncNowPlayingPanel();
    if (vid) { $('p-play').textContent = '⏸'; paint(); playYT(s, vid); renderSongs(); return; }
    if (src) { audio.src = src; audio.play().catch(() => {}); }
    else { audio.removeAttribute('src'); sim = setInterval(() => { pos++; if (pos >= len) ended(); paint(); }, 1000); }
    $('p-play').textContent = '⏸'; paint(); renderSongs();
  }

  function playPlaylist(ids, startIndex = 0) {
    const validIds = (ids || []).filter((id) => db.songs.some((s) => s.id === id));
    if (!validIds.length) { toast('Adicione músicas nesta playlist primeiro.'); return; }
    queueIds = validIds;
    const firstSong = db.songs.find((s) => s.id === validIds[Math.max(0, Math.min(startIndex, validIds.length - 1))]);
    if (firstSong) play(firstSong, { keepQueue: true });
  }

  const toggle = () => {
    if (!cur) { const list = visibleSongs(); if (list.length) play(list[0]); return; }
    if (yt) { yt.getPlayerState?.() === 1 ? yt.pauseVideo() : yt.playVideo?.(); return; }
    if (real()) { audio.paused ? audio.play() : audio.pause(); }
    else if (sim) stopSim();
    else sim = setInterval(() => { pos++; paint(); }, 1000);
  };

  audio.onplay = () => ($('p-play').textContent = '⏸');
  audio.onpause = () => ($('p-play').textContent = '▶');
  audio.ontimeupdate = () => { pos = audio.currentTime; len = audio.duration || 0; paint(); };
  audio.onended = () => ended();
  $('p-play').onclick = () => { toggle(); if (cur && !real() && !yt) $('p-play').textContent = sim ? '⏸' : '▶'; };

  const step = (d) => {
    const l = queueIds?.length ? queueIds.map((id) => db.songs.find((s) => s.id === id)).filter(Boolean) : visibleSongs();
    if (!l.length) return;
    if (rand) { play(l[Math.floor(Math.random() * l.length)], { keepQueue: Boolean(queueIds) }); return; }
    const i = l.findIndex((s) => cur && s.id === cur.id);
    play(l[(i + d + l.length) % l.length], { keepQueue: Boolean(queueIds) });
  };

  const next = () => step(1);
  $('p-next').onclick = next;
  $('p-prev').onclick = () => step(-1);
  $('p-bar').oninput = (e) => { pos = +e.target.value; if (yt?.seekTo) yt.seekTo(pos, true); else if (real()) audio.currentTime = pos; paint(); };
  const ended = () => (loop && cur ? play(cur, { keepQueue: Boolean(queueIds) }) : next());
  $('p-loop').onclick = (e) => { loop = !loop; e.currentTarget.classList.toggle('on', loop); };
  $('p-shuf').onclick = (e) => { rand = !rand; e.currentTarget.classList.toggle('on', rand); };
  $('p-vol').oninput = (e) => { audio.volume = +e.target.value; yt?.setVolume?.(+e.target.value * 100); };
  audio.volume = 0.8;

  function bindCollapsibleSidebar(sidebarId, toggleId, storageKey) {
    const sidebar = $(sidebarId), toggleBtn = $(toggleId);
    if (!sidebar || !toggleBtn) return;
    const setCollapsed = (c) => {
      sidebar.classList.toggle('is-collapsed', Boolean(c));
      toggleBtn.setAttribute('aria-expanded', String(!c));
      try { localStorage.setItem(storageKey, c ? '1' : '0'); } catch {}
    };
    setCollapsed(localStorage.getItem(storageKey) === '1');
    toggleBtn.onclick = () => setCollapsed(!sidebar.classList.contains('is-collapsed'));
  }
  bindCollapsibleSidebar('left-sidebar', 'toggle-left-sidebar', 'atrio_left_sidebar_collapsed');
  bindCollapsibleSidebar('right-sidebar', 'toggle-right-sidebar', 'atrio_right_sidebar_collapsed');

  const rightSidebar = $('right-sidebar'), rsExpandBtn = $('rs-expand-btn');
  if (rightSidebar && rsExpandBtn) {
    const setExpanded = (ex) => {
      if (ex) rightSidebar.classList.remove('is-collapsed');
      rightSidebar.classList.toggle('is-expanded', Boolean(ex));
      try { localStorage.setItem('atrio_right_sidebar_expanded', ex ? '1' : '0'); } catch {}
    };
    setExpanded(localStorage.getItem('atrio_right_sidebar_expanded') === '1');
    rsExpandBtn.onclick = () => setExpanded(!rightSidebar.classList.contains('is-expanded'));
  }

  window.Atrio = {
    db, save, syncCloudNow, isCloudAdmin, isCloudLoggedIn,
    h, $, open, close, field, toast, render, play, playPlaylist,
    norm, minOf, session, visitor: isVisitor(), view,
    hooks: [() => {
      document.querySelector('.sidebar-left-footer')?.replaceChildren();
      document.querySelector('.sidebar-right-footer')?.replaceChildren();
    }],
    get cur() { return cur; },
    tab
  };

  (function bindMobileDrawer() {
    const burgerBtn = document.querySelector('.burger-menu-btn');
    if (!burgerBtn) return;
    const sourceTabs = Array.from(document.querySelectorAll('#nav [data-tab]'));
    const drawer = $('nav-drawer') || h('div', { id: 'nav-drawer', class: 'nav-drawer', 'aria-hidden': 'true' },
      ...sourceTabs.map((origBtn) => {
        const tabKey = origBtn.dataset.tab;
        return h('button', { type: 'button', class: 'nav-tab', 'data-tab': tabKey, onclick: () => { tab(tabKey); setOpen(false); } }, (origBtn.textContent || tabKey || '').trim());
      })
    );
    if (!drawer.parentNode) document.body.appendChild(drawer);
    const setOpen = (state) => {
      drawer.hidden = !state;
      drawer.classList.toggle('is-open', state);
      drawer.setAttribute('aria-hidden', String(!state));
      burgerBtn.setAttribute('aria-expanded', String(state));
    };
    setOpen(false);
    burgerBtn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); setOpen(!drawer.classList.contains('is-open')); });
    document.addEventListener('click', (e) => {
      if (drawer.classList.contains('is-open') && !drawer.contains(e.target) && !burgerBtn.contains(e.target)) setOpen(false);
    });
  })();

  async function hydrateFromCloud() {
    const cloud = window.AtrioCloud;
    if (!cloud || !cloud.state?.enabled) return;

    await enqueueCloudOp(async () => {
      if (pendingWriteCount > 0) return;
      clearTimeout(cloudSyncTimer);
      isHydratingCloud = true;
      try {
        await cloud.refreshSession();
        const catalog = await cloud.fetchCatalog();
        if (catalog) {
          if (Array.isArray(catalog.songs)) db.songs = catalog.songs;
          if (Array.isArray(catalog.ministers)) db.ministers = catalog.ministers;
          if (Array.isArray(catalog.types)) db.types = catalog.types;
          if (Array.isArray(catalog.categories)) db.categories = catalog.categories;
          if (catalog.panelConfig && typeof catalog.panelConfig === 'object') {
            db.panelConfig = { ...DEFAULT_PANEL_CONFIG, ...catalog.panelConfig };
          }
          if (Array.isArray(catalog.setlists)) db.setlists = catalog.setlists;
        }

        if (cloud.state.user) {
          const userPlaylists = await cloud.fetchUserPlaylists();
          if (Array.isArray(userPlaylists) && userPlaylists.length) {
            db.playlists = userPlaylists;
          }
        }

        normalizeDbShape();
        core.saveJson(DATA_KEY, db);
        render();
      } catch (err) {
        console.warn('Falha ao carregar dados do Supabase:', err);
      } finally {
        isHydratingCloud = false;
        applyRoleVisibility();
      }
    });
  }

  render();
  hydrateFromCloud();

  window.AtrioCloud?.onAuthStateChange?.(() => {
    if (pendingWriteCount === 0) hydrateFromCloud();
  });
});