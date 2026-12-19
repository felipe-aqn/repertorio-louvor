document.addEventListener('DOMContentLoaded', () => {
  const $ = (id) => document.getElementById(id);

  const STYLES = ['Celebração', 'Adoração', 'Congregacional', 'Pentecostal', 'Avivados'];

  const GENERIC_COVER_URL = '';
  const LAST_SONG_KEY = 'atrio_last_song_id';

  const DEFAULT_PANEL_CONFIG = {
    groupBy: 'style',
    ministerSize: 'large',
    showMinisterKey: true,
    showNowPlaying: false,
    glassEffect: true
  };

  function safeParse(raw) {
    try {
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  const raw = sessionStorage.getItem('atrio_active') || localStorage.getItem('atrio_remember');
  const session = safeParse(raw);
  if (!session) {
    location.replace('index.html');
    return;
  }

  const visitor = session.mode === 'visitor';
  document.body.classList.toggle('is-visitor', visitor);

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
    put(k, v) {
      return this.run('readwrite', (s) => s.put(v, k));
    },
    get(k) {
      return this.run('readonly', (s) => s.get(k));
    },
    del(k) {
      return this.run('readwrite', (s) => s.delete(k));
    }
  };

  const KEY = 'atrio_data';
  const DEFAULT_CATEGORIES = [
    { id: 'style', name: 'Estilos', field: 'style', options: [...STYLES], deletable: false },
    { id: 'type', name: 'Tipos de louvor', field: 'type', options: ['Abertura', 'Adoração', 'Celebração', 'Oferta', 'Ceia'], deletable: false }
  ];

  const db = AtrioCore.loadJson(KEY, {
    songs: [],
    ministers: [],
    types: ['Abertura', 'Adoração', 'Celebração', 'Oferta', 'Ceia'],
    categories: DEFAULT_CATEGORIES.map((c) => ({ ...c, options: [...c.options] })),
    panelConfig: { ...DEFAULT_PANEL_CONFIG },
    playlists: [{ id: 'fav', name: 'Favoritas', desc: 'Músicas que mais toco', ids: [] }]
  });

  function normalizeDbShape() {
    db.songs = Array.isArray(db.songs) ? db.songs : [];
    db.ministers = Array.isArray(db.ministers) ? db.ministers : [];
    db.types = Array.isArray(db.types) ? db.types : ['Abertura', 'Adoração', 'Celebração', 'Oferta', 'Ceia'];
    db.panelConfig = { ...DEFAULT_PANEL_CONFIG, ...(db.panelConfig || {}) };
    db.playlists = Array.isArray(db.playlists) ? db.playlists : [];
    db.setlists = Array.isArray(db.setlists) ? db.setlists : [{ id: 'dom', name: 'Domingo Manhã', ids: [] }];

    ensureCategoriesSchema();

    db.ministers.forEach((m) => {
      if (typeof m.hiddenInRepertoire !== 'boolean') m.hiddenInRepertoire = false;
      if (m.status !== 'active' && m.status !== 'other') m.status = 'active';
    });
  }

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

  normalizeDbShape();

  const getStyleCat = () => db.categories.find((c) => c.id === 'style' || c.field === 'style');
  const getTypeCat = () => db.categories.find((c) => c.id === 'type' || c.field === 'type');
  const getCustomCats = () => db.categories.filter((c) => c.field !== 'style' && c.field !== 'type');
  const getSongCatValue = (song, cat) => {
    if (!song || !cat) return '';
    if (cat.field === 'style') return song.style || '';
    if (cat.field === 'type') return song.type || '';
    return (song.extraCategories && song.extraCategories[cat.id]) || '';
  };
  const setSongCatValue = (song, cat, val) => {
    if (!song || !cat) return;
    if (cat.field === 'style') {
      song.style = val;
    } else if (cat.field === 'type') {
      song.type = val;
    } else {
      song.extraCategories = song.extraCategories && typeof song.extraCategories === 'object' ? song.extraCategories : {};
      if (val) song.extraCategories[cat.id] = val;
      else delete song.extraCategories[cat.id];
    }
  };

  let cloudSyncTimer = null;
  let isHydratingCloud = false;

  const isCloudAdmin = () => Boolean(window.AtrioCloud?.state?.role === 'admin');
  const isCloudLoggedIn = () => Boolean(window.AtrioCloud?.state?.user);

  function applyRoleVisibility() {
    const canEditCatalog = isCloudAdmin() || (!window.AtrioCloud?.state?.enabled && !visitor);
    document.body.classList.toggle('is-cloud-admin', isCloudAdmin());
    document.querySelectorAll('.admin-only').forEach((el) => {
      el.hidden = !canEditCatalog;
    });
  }

  async function syncCloudNow() {
    const cloud = window.AtrioCloud;
    if (!cloud || !cloud.state?.enabled || isHydratingCloud) return;

    try {
      if (isCloudAdmin()) {
        await cloud.saveCatalog(db);
      }
      if (isCloudLoggedIn()) {
        await cloud.saveUserPlaylists(db.playlists);
      }
    } catch (err) {
      console.warn('Falha ao sincronizar com Supabase:', err);
    }
  }

  const save = (opts = {}) => {
    AtrioCore.saveJson(KEY, db);
    if (opts.skipCloud || isHydratingCloud) return;
    clearTimeout(cloudSyncTimer);
    cloudSyncTimer = setTimeout(syncCloudNow, 250);
  };

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const initials = (n) =>
    (n || '?')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((p) => p[0])
      .slice(0, 2)
      .join('')
      .toUpperCase() || '?';
  const norm = (s) =>
    (s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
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

    const glow = ctx.createRadialGradient(160, 60, 10, 160, 110, 190);
    glow.addColorStop(0, 'rgba(210, 183, 126, 0.28)');
    glow.addColorStop(1, 'rgba(210, 183, 126, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, 320, 320);

    ctx.strokeStyle = 'rgba(210, 183, 126, 0.35)';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(160, 148, 74, Math.PI, 0);
    ctx.lineTo(234, 215);
    ctx.moveTo(86, 148);
    ctx.lineTo(86, 215);
    ctx.stroke();

    ctx.fillStyle = accent;
    ctx.font = '700 68px "Cormorant Garamond", Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(initials(title), 160, 155);

    ctx.fillStyle = 'rgba(245, 242, 235, 0.72)';
    ctx.font = '600 18px "Plus Jakarta Sans", sans-serif';
    ctx.fillText((style || 'ÁTRIO').toUpperCase(), 160, 255);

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

    const glowBottom = ctx.createRadialGradient(360, 360, 20, 340, 340, 260);
    glowBottom.addColorStop(0, c2 + 'AA');
    glowBottom.addColorStop(1, 'transparent');
    ctx.fillStyle = glowBottom;
    ctx.fillRect(0, 0, 480, 480);

    ctx.strokeStyle = accent + '44';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(240, 225, 108, Math.PI, 0);
    ctx.lineTo(348, 325);
    ctx.moveTo(132, 225);
    ctx.lineTo(132, 325);
    ctx.stroke();

    const dataUrl = canvas.toDataURL('image/jpeg', 0.86);
    autoCoverCache.set(key, dataUrl);
    return dataUrl;
  }

  function getGenericAmbientImage() {
    const customUrl = (GENERIC_COVER_URL || '').trim();
    return customUrl || buildGenericAmbientCover();
  }

  function getSongCover(song) {
    if (!song) return getGenericAmbientImage();
    if (song.customCover) return song.customCover;
    const vid = videoId(song.url);
    if (vid) return `https://img.youtube.com/vi/${vid}/hqdefault.jpg`;
    return buildAutoCover(song.title, song.style);
  }

  function syncAmbientBackground() {
    const bgImg = $('ambient-bg-img');
    if (!bgImg) return;

    const canvasFallback = buildGenericAmbientCover();
    const fallbackSrc = getGenericAmbientImage();
    let targetSong = cur;

    if (!targetSong) {
      try {
        const lastId = localStorage.getItem(LAST_SONG_KEY);
        if (lastId) {
          targetSong = db.songs.find((s) => s.id === lastId) || null;
        }
      } catch {}
    }

    const nextSrc = targetSong ? getSongCover(targetSong) : fallbackSrc;
    if (bgImg.getAttribute('src') !== nextSrc) {
      bgImg.src = nextSrc;
    }

    bgImg.onerror = () => {
      const currentSrc = bgImg.getAttribute('src');
      if (currentSrc !== fallbackSrc) {
        bgImg.src = fallbackSrc;
      } else if (currentSrc !== canvasFallback) {
        bgImg.src = canvasFallback;
      }
    };
  }

  const themeObserver = new MutationObserver(() => {
    syncAmbientBackground();
  });
  themeObserver.observe(document.documentElement, {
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
  const toast = (t) => {
    const el = $('toast');
    if (!el) return;
    el.textContent = t;
    el.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('is-visible'), 2500);
  };

  const avatar = (m, cls = 'avatar') =>
    h(
      'span',
      { class: cls },
      m && m.photo ? h('img', { src: m.photo, alt: m.name || '' }) : initials(m ? m.name : session.name)
    );

  $('uname').textContent = visitor ? 'Visitante' : session.name || 'Membro';
  $('urole').textContent = visitor ? 'Somente leitura' : (session.roles || []).join(', ');
  const topAvatarEl = $('avatar');
  topAvatarEl.replaceChildren();
  if (!visitor && session.name) {
    topAvatarEl.append(initials(session.name));
  } else {
    topAvatarEl.append('V');
  }

  $('exit').onclick = async () => {
    sessionStorage.removeItem('atrio_active');
    localStorage.removeItem('atrio_remember');
    try {
      await window.AtrioCloud?.signOut?.();
    } catch {}
    if (blobUrl) {
      URL.revokeObjectURL(blobUrl);
      blobUrl = '';
    }
    AtrioCore.navigateWithFade('index.html');
  };

  const F = { q: '', style: '', min: '', type: '', forceMinisterId: '' };
  let order = [];
  let activeRightSheetKind = '';
  let queueIds = null;

  const tab = (n) => {
    if (n === 'painel' && (visitor || (window.AtrioCloud?.state?.enabled && !isCloudAdmin()))) return;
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

  if ($('open-panel-ctrl')) {
    $('open-panel-ctrl').onclick = () => tab('painel');
  }
  if ($('see-all-mins')) {
    $('see-all-mins').onclick = () => tab('ministros');
  }

  $('logo').onclick = (e) => {
    e.preventDefault();
    clearFilters();
    tab('repertorio');
  };

  const shuffle = () => {
    order = db.songs.map((s) => s.id).sort(() => Math.random() - 0.5);
    render();
  };

  function clearFilters() {
    Object.assign(F, { q: '', style: '', min: '', type: '', forceMinisterId: '' });
    $('q').value = '';
    render();
  }

  function opts(sel, label, vals, cur) {
    const unique = [...new Set(vals.filter(Boolean))];
    sel.replaceChildren(h('option', { value: '' }, label), ...unique.map((v) => h('option', { value: v }, v)));
    sel.value = unique.includes(cur) ? cur : '';
  }

  $('q').oninput = (e) => {
    F.q = e.target.value;
    renderSongs();
  };
  if ($('f-key')) {
    $('f-key').onchange = (e) => {
      F.forceMinisterId = '';
      F.style = e.target.value;
      renderSongs();
    };
  }
  $('f-type').onchange = (e) => {
    F.forceMinisterId = '';
    F.type = e.target.value;
    renderSongs();
  };
  $('f-min').onchange = (e) => {
    F.forceMinisterId = '';
    F.min = e.target.value;
    render();
  };
  $('clear').onclick = clearFilters;
  $('shuffle').onclick = shuffle;

  $('add-type').onclick = () => {
    if (!isCloudAdmin() && window.AtrioCloud?.state?.enabled) {
      toast('Apenas o administrador pode adicionar tipos de louvor.');
      return;
    }
    const t = (prompt('Nome do novo tipo de louvor:') || '').trim();
    if (t && !db.types.includes(t)) {
      db.types.push(t);
      save();
      render();
      toast('Tipo adicionado.');
    }
  };

  function visibleSongs() {
    const q = norm(F.q);
    const pos = new Map(order.map((id, i) => [id, i]));
    const forcedMin = F.forceMinisterId ? minOf(F.forceMinisterId) : null;

    return db.songs
      .filter((s) => {
        const m = minOf(s.ministerId);

        if (forcedMin) {
          if (s.ministerId !== forcedMin.id) return false;
          return (
            (!q || norm([s.title, s.key, s.style, m && m.name, s.type, s.note].join(' ')).includes(q)) &&
            (!F.style || s.style === F.style) &&
            (!F.type || s.type === F.type)
          );
        }

        if (m && m.hiddenInRepertoire) return false;

        return (
          (!q || norm([s.title, s.key, s.style, m && m.name, s.type, s.note].join(' ')).includes(q)) &&
          (!F.style || s.style === F.style) &&
          (!F.min || s.ministerId === F.min) &&
          (!F.type || s.type === F.type)
        );
      })
      .sort((a, b) => (pos.get(a.id) ?? 0) - (pos.get(b.id) ?? 0));
  }

  function openSongPlaylistPicker(song) {
    if (!Array.isArray(db.playlists)) db.playlists = [];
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
            h('span', {}, pl.name + ` (${pl.ids.length})`),
            h(
              'button',
              {
                type: 'button',
                class: has ? 'btn-ghost btn-sm' : 'btn-chip',
                onclick: () => {
                  if (has) {
                    pl.ids = pl.ids.filter((id) => id !== song.id);
                    toast(`Removida de "${pl.name}".`);
                  } else {
                    pl.ids.push(song.id);
                    toast(`Adicionada em "${pl.name}".`);
                  }
                  save();
                  draw();
                  if (window.Atrio && typeof window.Atrio.renderPlaylists === 'function') {
                    window.Atrio.renderPlaylists();
                  }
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
    coverImg.onerror = () => {
      coverImg.src = buildAutoCover(s.title, s.style);
    };

    const subText =
      [m ? m.name : 'Sem ministro', s.key ? 'Tom ' + s.key : ''].filter(Boolean).join(' · ');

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
        h(
          'button',
          {
            type: 'button',
            class: 'cover-play-fab',
            title: 'Tocar ' + s.title,
            onclick: () => play(s)
          },
          isCurrent ? '⏸' : '▶'
        )
      ),
      h(
        'div',
        { class: 'spotify-song-info' },
        h('h4', { title: s.title }, s.title),
        h('small', {}, subText)
      ),
      h(
        'div',
        { class: 'spotify-song-footer' },
        h(
          'div',
          { class: 'song-link-group' },
          h(
            'button',
            {
              type: 'button',
              class: 'btn-ghost btn-sm',
              title: 'Adicionar a uma playlist',
              onclick: () => openSongPlaylistPicker(s)
            },
            '+ Playlist'
          ),
          ytId && /^https?:\/\//.test(s.url || '')
            ? h('a', { class: 'btn-ghost btn-sm', href: s.url, target: '_blank', rel: 'noopener' }, 'YouTube')
            : '',
          h('button', { type: 'button', class: 'btn-ghost btn-sm admin-only', onclick: () => songForm(s) }, 'Editar'),
          h(
            'button',
            {
              type: 'button',
              class: 'btn-ghost btn-sm btn-danger admin-only',
              onclick: () => {
                if (confirm('Excluir "' + s.title + '"?')) {
                  db.songs = db.songs.filter((x) => x !== s);
                  db.playlists.forEach((pl) => {
                    pl.ids = (pl.ids || []).filter((id) => id !== s.id);
                  });
                  if (cur && cur.id === s.id) {
                    cur = null;
                    queueIds = null;
                    activeRightSheetKind = '';
                    stopSim();
                    audio.pause();
                    audio.removeAttribute('src');
                    destroyYT();
                    syncNowPlayingPanel();
                  }
                  if (s.hasFile) idb.del(s.id).catch(() => {});
                  save();
                  render();
                }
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
      : db.songs.filter((s) => {
          const m = minOf(s.ministerId);
          return !(m && m.hiddenInRepertoire);
        }).length;

    $('count').textContent = list.length + ' de ' + basePoolCount + ' músicas';

    if (!list.length) {
      $('songs').replaceChildren(
        h(
          'div',
          { class: 'empty' },
          forcedMin
            ? `Nenhuma música encontrada para ${forcedMin.name}.`
            : db.songs.length
            ? 'Nenhuma música com esses filtros.'
            : 'Nenhuma música cadastrada ainda. Use "+ Nova Música".'
        )
      );
      return;
    }

    const mode = db.panelConfig.groupBy || 'style';
    const isFiltering = Boolean(F.q || F.style || F.min || F.type || F.forceMinisterId);

    if (isFiltering || mode === 'grid') {
      const kids = [];
      if (forcedMin) {
        kids.push(
          h(
            'div',
            {
              style:
                'grid-column: 1 / -1; display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 4px;'
            },
            h('h3', { class: 'sec-title' }, `Músicas de ${forcedMin.name}`),
            h(
              'button',
              {
                type: 'button',
                class: 'btn-ghost btn-sm',
                onclick: () => {
                  F.forceMinisterId = '';
                  render();
                }
              },
              'Voltar ao repertório geral'
            )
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
        h(
          'div',
          { class: 'shelf-block' },
          h(
            'div',
            { class: 'shelf-header' },
            h('h3', {}, label),
            h('span', {}, `${items.length} ${items.length === 1 ? 'música' : 'músicas'}`)
          ),
          h('div', { class: 'shelf-track' }, ...items.map(songCoverCard))
        )
      );
    });

    $('songs').replaceChildren(...shelves);
  }

  function renderInlineSheet() {
    const box = $('rs-sheet-inline');
    const kindEl = $('rs-sheet-kind');
    const preEl = $('rs-sheet-pre');
    const cifraBtn = $('rs-cifra');
    const letraBtn = $('rs-letra');

    if (cifraBtn) cifraBtn.classList.toggle('is-active', activeRightSheetKind === 'cifra');
    if (letraBtn) letraBtn.classList.toggle('is-active', activeRightSheetKind === 'letra');

    if (!box || !kindEl || !preEl) return;

    if (!cur || !activeRightSheetKind) {
      box.hidden = true;
      preEl.textContent = '';
      return;
    }

    const isCifra = activeRightSheetKind === 'cifra';
    kindEl.textContent = isCifra ? 'Cifra' : 'Letra';
    preEl.textContent = cur[activeRightSheetKind] || (isCifra ? 'Cifra não cadastrada para esta música.' : 'Letra não cadastrada para esta música.');
    box.hidden = false;
  }

  function syncNowPlayingPanel() {
    const discBox = $('p-disc');
    const rsCover = $('rs-cover');
    const rsVideo = $('rs-video');
    const rsTitle = $('rs-title');
    const rsSub = $('rs-sub');
    const rsDesc = $('rs-desc');
    const rsCifra = $('rs-cifra');
    const rsLetra = $('rs-letra');

    if (rsVideo) {
      rsVideo.hidden = true;
      rsVideo.replaceChildren();
    }

    if (!cur) {
      if (discBox) discBox.replaceChildren();
      if (rsCover) {
        const placeholder = h('img', {
          src: buildAutoCover('Átrio', ''),
          alt: 'Nenhuma música selecionada'
        });
        rsCover.replaceChildren(placeholder);
      }
      if (rsTitle) rsTitle.textContent = 'Nenhuma música';
      if (rsSub) rsSub.textContent = 'Dê play em uma música para ver aqui';
      if (rsDesc) {
        rsDesc.textContent = '';
        rsDesc.hidden = true;
      }
      if (rsCifra) rsCifra.disabled = true;
      if (rsLetra) rsLetra.disabled = true;
      renderInlineSheet();
      syncAmbientBackground();
      return;
    }

    const coverSrc = getSongCover(cur);

    if (discBox) {
      const discImg = h('img', { src: coverSrc, alt: cur.title });
      discImg.onerror = () => {
        discImg.src = buildAutoCover(cur.title, cur.style);
      };
      discBox.replaceChildren(discImg);
    }

    if (rsCover) {
      const bigCover = h('img', { src: coverSrc, alt: cur.title });
      bigCover.onerror = () => {
        bigCover.src = buildAutoCover(cur.title, cur.style);
      };
      rsCover.replaceChildren(bigCover);
    }

    const m = minOf(cur.ministerId);
    if (rsTitle) rsTitle.textContent = cur.title;
    if (rsSub) {
      rsSub.textContent =
        [m && m.name, cur.key ? 'Tom ' + cur.key : '', cur.style, cur.type].filter(Boolean).join(' · ') || 'Átrio';
    }
    if (rsDesc) {
      if (cur.note) {
        rsDesc.textContent = cur.note;
        rsDesc.hidden = false;
      } else {
        rsDesc.textContent = '';
        rsDesc.hidden = true;
      }
    }

    const toggleSheet = (kind) => {
      activeRightSheetKind = activeRightSheetKind === kind ? '' : kind;
      renderInlineSheet();
    };

    if (rsCifra) {
      rsCifra.disabled = false;
      rsCifra.onclick = () => toggleSheet('cifra');
    }
    if (rsLetra) {
      rsLetra.disabled = false;
      rsLetra.onclick = () => toggleSheet('letra');
    }

    renderInlineSheet();
    syncAmbientBackground();
  }

  if ($('rs-sheet-close')) {
    $('rs-sheet-close').onclick = () => {
      activeRightSheetKind = '';
      renderInlineSheet();
    };
  }

  function ministerCard(m) {
    const n = db.songs.filter((s) => s.ministerId === m.id).length;
    const isHidden = Boolean(m.hiddenInRepertoire);
    const isActive = (m.status || 'active') === 'active';

    return h(
      'div',
      { class: 'minister-card' },
      avatar(m),
      h('strong', {}, m.name),
      h('small', {}, 'Vocal' + (m.key ? ' · Tom base ' + m.key : '')),
      h(
        'small',
        {},
        n + ' músicas · ' + (isActive ? 'Em atividade' : 'Outros') + (isHidden ? ' · Oculto no repertório' : '')
      ),
      h(
        'div',
        { class: 'song-link-group' },
        h(
          'button',
          {
            type: 'button',
            class: 'btn-ghost btn-sm',
            onclick: () => {
              F.min = '';
              F.forceMinisterId = m.id;
              tab('repertorio');
              render();
            }
          },
          'Ver músicas'
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'btn-ghost btn-sm admin-only',
            onclick: () => {
              m.status = isActive ? 'other' : 'active';
              save();
              render();
              toast(m.name + (m.status === 'active' ? ' movido para Em atividade.' : ' movido para Outros.'));
            }
          },
          isActive ? 'Mover p/ Outros' : 'Ativar'
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'btn-ghost btn-sm admin-only',
            onclick: () => {
              m.hiddenInRepertoire = !isHidden;
              if (m.hiddenInRepertoire && F.min === m.id) F.min = '';
              save();
              render();
              toast(
                m.hiddenInRepertoire
                  ? m.name + ' oculto do repertório.'
                  : m.name + ' visível novamente no repertório.'
              );
            }
          },
          isHidden ? 'Mostrar no repertório' : 'Ocultar no repertório'
        ),
        h('button', { type: 'button', class: 'btn-ghost btn-sm admin-only', onclick: () => minForm(m) }, 'Editar'),
        h(
          'button',
          {
            type: 'button',
            class: 'btn-ghost btn-sm btn-danger admin-only',
            onclick: () => {
              if (confirm('Excluir ' + m.name + '? As músicas ficam sem ministro.')) {
                db.songs.forEach((s) => {
                  if (s.ministerId === m.id) s.ministerId = '';
                });
                if (F.min === m.id) F.min = '';
                if (F.forceMinisterId === m.id) F.forceMinisterId = '';
                db.ministers = db.ministers.filter((x) => x !== m);
                save();
                render();
              }
            }
          },
          'Excluir'
        )
      )
    );
  }

  function renderPanelControl() {
    const root = $('panel-ctrl-root');
    if (!root || visitor) return;
    ensureCategoriesSchema();
    const cfg = db.panelConfig;

    const groupSelect = h(
      'select',
      { class: 'filter-select' },
      h('option', { value: 'style' }, 'Separar por Estilo (Celebração, Adoração...)'),
      h('option', { value: 'type' }, 'Separar por Tipo (Abertura, Oferta, Ceia...)'),
      h('option', { value: 'grid' }, 'Grade única (sem trilhas)')
    );
    groupSelect.value = cfg.groupBy;
    groupSelect.onchange = () => {
      cfg.groupBy = groupSelect.value;
      save();
      render();
      toast('Organização do repertório atualizada.');
    };

    const minSizeSelect = h(
      'select',
      { class: 'filter-select' },
      h('option', { value: 'large' }, 'Destaque grande (Spotify)'),
      h('option', { value: 'compact' }, 'Compacto')
    );
    minSizeSelect.value = cfg.ministerSize;
    minSizeSelect.onchange = () => {
      cfg.ministerSize = minSizeSelect.value;
      save();
      render();
      toast('Tamanho dos ministros atualizado.');
    };

    const mkToggle = (label, key) => {
      const cb = h('input', { type: 'checkbox', ...(cfg[key] ? { checked: '' } : {}) });
      cb.onchange = () => {
        cfg[key] = cb.checked;
        save();
        render();
        toast('Preferência salva no painel.');
      };
      return h('label', { class: 'ctrl-toggle' }, h('span', {}, label), cb);
    };

    const buildCategoryManagerCard = (cat) => {
      const optInput = h('input', {
        type: 'text',
        class: 'filter-select',
        placeholder: `Nova opção em ${cat.name}...`
      });

      const addOptFn = () => {
        const val = (optInput.value || '').trim();
        if (!val) {
          toast('Digite o nome da opção.');
          return;
        }
        if (cat.options.some((o) => norm(o) === norm(val))) {
          toast('Essa opção já existe nesta categoria.');
          return;
        }
        cat.options.push(val);
        if (cat.field === 'type') db.types = [...cat.options];
        optInput.value = '';
        save();
        render();
        renderPanelControl();
        toast(`Opção "${val}" adicionada em ${cat.name}.`);
      };

      optInput.onkeydown = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          addOptFn();
        }
      };

      const optionChips = cat.options.length
        ? cat.options.map((optName) =>
            h(
              'span',
              {
                style:
                  'display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border-radius:999px;background:var(--bg-input);font-size:0.8rem;'
              },
              h('span', {}, optName),
              h(
                'button',
                {
                  type: 'button',
                  class: 'btn-ghost btn-sm btn-danger',
                  style: 'padding:0 5px;min-height:auto;line-height:1.2;',
                  title: `Apagar "${optName}"`,
                  onclick: () => {
                    if (!confirm(`Apagar a opção "${optName}" de ${cat.name}?`)) return;
                    cat.options = cat.options.filter((o) => o !== optName);
                    if (cat.field === 'type') {
                      db.types = [...cat.options];
                      if (F.type === optName) F.type = '';
                    }
                    if (cat.field === 'style' && F.style === optName) F.style = '';
                    db.songs.forEach((s) => {
                      if (getSongCatValue(s, cat) === optName) {
                        setSongCatValue(s, cat, '');
                      }
                    });
                    save();
                    render();
                    renderPanelControl();
                    toast(`Opção "${optName}" removida.`);
                  }
                },
                '×'
              )
            )
          )
        : [h('small', { class: 'panel-subtitle' }, 'Nenhuma opção cadastrada nesta categoria.')];

      const headerActions = [
        h(
          'button',
          {
            type: 'button',
            class: 'btn-ghost btn-sm btn-danger',
            onclick: () => {
              if (!confirm(`Excluir a categoria "${cat.name}" e todas as opções dela?`)) return;
              db.categories = db.categories.filter((c) => c.id !== cat.id);
              if (cat.field === 'style') {
                F.style = '';
                if (db.panelConfig.groupBy === 'style') {
                  db.panelConfig.groupBy = 'grid';
                }
                db.songs.forEach((s) => {
                  s.style = '';
                });
              } else if (cat.field === 'type') {
                F.type = '';
                db.types = [];
                if (db.panelConfig.groupBy === 'type') {
                  db.panelConfig.groupBy = 'grid';
                }
                db.songs.forEach((s) => {
                  s.type = '';
                });
              } else {
                db.songs.forEach((s) => {
                  if (s.extraCategories && Object.prototype.hasOwnProperty.call(s.extraCategories, cat.id)) {
                    delete s.extraCategories[cat.id];
                  }
                });
              }
              save();
              render();
              renderPanelControl();
              toast(`Categoria "${cat.name}" excluída.`);
            }
          },
          'Excluir categoria'
        )
      ];

      return h(
        'div',
        { class: 'ctrl-card' },
        h(
          'div',
          { style: 'display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;' },
          h('h3', {}, cat.name),
          ...headerActions
        ),
        h('p', {}, 'Adicione ou apague opções desta categoria para atualizar os formulários e filtros.'),
        h(
          'div',
          { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;' },
          optInput,
          h('button', { type: 'button', class: 'btn-primary btn-sm', onclick: addOptFn }, '+ Opção')
        ),
        h('div', { style: 'display:flex;flex-wrap:wrap;gap:8px;' }, ...optionChips)
      );
    };

    const newCatNameInput = h('input', {
      type: 'text',
      class: 'filter-select',
      placeholder: 'Nome da nova categoria (ex.: Momento, Ocasião...)'
    });
    const newCatFirstOptionInput = h('input', {
      type: 'text',
      class: 'filter-select',
      placeholder: 'Primeira opção dentro dela (opcional)'
    });

    const createNewCategoryFn = () => {
      const catName = (newCatNameInput.value || '').trim();
      if (!catName) {
        toast('Informe o nome da nova categoria.');
        return;
      }
      if (db.categories.some((c) => norm(c.name) === norm(catName))) {
        toast('Já existe uma categoria com esse nome.');
        return;
      }
      const firstOpt = (newCatFirstOptionInput.value || '').trim();
      const newId = 'cat_' + uid();
      db.categories.push({
        id: newId,
        name: catName,
        field: 'extra_' + newId,
        options: firstOpt ? [firstOpt] : [],
        deletable: true
      });
      newCatNameInput.value = '';
      newCatFirstOptionInput.value = '';
      save();
      render();
      renderPanelControl();
      toast(`Categoria "${catName}" criada.`);
    };

    root.replaceChildren(
      h(
        'div',
        { style: 'display:flex;flex-direction:column;gap:20px;' },
        h(
          'div',
          { class: 'ctrl-grid' },
          h(
            'div',
            { class: 'ctrl-card' },
            h('h3', {}, 'Organização do Repertório'),
            h('p', {}, 'Define como as músicas com capa são separadas na tela principal para todos os usuários.'),
            groupSelect
          ),
          h(
            'div',
            { class: 'ctrl-card' },
            h('h3', {}, 'Ministros em Evidência'),
            h('p', {}, 'Ajuste o destaque dos avatares circulares no topo do repertório.'),
            minSizeSelect,
            mkToggle('Exibir tom base abaixo do nome do ministro', 'showMinisterKey')
          ),
          h(
            'div',
            { class: 'ctrl-card' },
            h('h3', {}, 'Aparência & Palco'),
            h('p', {}, 'Personalize os elementos visuais do dashboard.'),
            mkToggle('Ativar efeito vidro translúcido (Glassmorphism)', 'glassEffect')
          )
        ),
        h(
          'div',
          { style: 'display:flex;flex-direction:column;gap:12px;' },
          h('h3', { class: 'sec-title' }, 'Estilos, Tipos de Louvor e Categorias'),
          h(
            'div',
            { class: 'ctrl-card' },
            h('h3', {}, 'Criar Nova Categoria e Opções'),
            h('p', {}, 'Adicione uma nova categoria personalizada e já coloque uma opção inicial dentro dela.'),
            h('div', { class: 'form-row' }, newCatNameInput, newCatFirstOptionInput),
            h(
              'div',
              { class: 'form-actions' },
              h('button', { type: 'button', class: 'btn-primary btn-sm', onclick: createNewCategoryFn }, '+ Nova Categoria')
            )
          ),
          h('div', { class: 'ctrl-grid' }, ...db.categories.map(buildCategoryManagerCard))
        )
      )
    );
  }

  if ($('ctrl-reset')) {
    $('ctrl-reset').onclick = () => {
      db.panelConfig = { ...DEFAULT_PANEL_CONFIG };
      db.categories = DEFAULT_CATEGORIES.map((c) => ({ ...c, options: [...c.options] }));
      db.types = [...DEFAULT_CATEGORIES[1].options];
      save();
      render();
      renderPanelControl();
      toast('Controle de painel restaurado para o padrão.');
    };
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
        const extraStyles = db.songs.map((s) => s.style).filter(Boolean);
        const allStyles = [...new Set([...styleCat.options, ...extraStyles])];
        opts($('f-key'), `Todos os ${styleCat.name.toLowerCase()}`, allStyles, F.style);
      } else {
        F.style = '';
        $('f-key').hidden = true;
      }
    }
    if ($('f-type')) {
      if (typeCat) {
        $('f-type').hidden = false;
        const allTypes = [...new Set([...typeCat.options, ...db.songs.map((s) => s.type).filter(Boolean)])];
        opts($('f-type'), typeCat.name, allTypes, F.type);
      } else {
        F.type = '';
        $('f-type').hidden = true;
      }
    }

    const repertoireMinisters = db.ministers.filter((m) => !m.hiddenInRepertoire);
    if (F.min && !repertoireMinisters.some((m) => m.id === F.min)) {
      F.min = '';
    }
    if (F.forceMinisterId && !minOf(F.forceMinisterId)) {
      F.forceMinisterId = '';
    }

    $('f-min').replaceChildren(
      h('option', { value: '' }, 'Todos os ministros'),
      ...repertoireMinisters.map((m) => h('option', { value: m.id }, m.name))
    );
    $('f-min').value = F.min;

    if (order.length !== db.songs.length || !db.songs.every((s) => order.includes(s.id))) {
      order = db.songs.map((s) => s.id).sort(() => Math.random() - 0.5);
    }

    $('artists').replaceChildren(
      ...repertoireMinisters.map((m) =>
        h(
          'button',
          {
            type: 'button',
            class: 'artist' + (F.min === m.id ? ' is-selected' : ''),
            onclick: () => {
              F.forceMinisterId = '';
              F.min = F.min === m.id ? '' : m.id;
              render();
            }
          },
          avatar(m),
          h('strong', {}, m.name || 'Ministro'),
          db.panelConfig.showMinisterKey ? h('small', {}, m.key ? 'Tom ' + m.key : 'Ministro') : ''
        )
      )
    );
    if (!repertoireMinisters.length) {
      $('artists').append(
        h(
          'span',
          { class: 'panel-subtitle' },
          db.ministers.length
            ? 'Todos os ministros estão ocultos no repertório.'
            : 'Cadastre os ministros para vê-los aqui.'
        )
      );
    }

    renderSongs();
    syncNowPlayingPanel();
    (window.Atrio ? Atrio.hooks : []).forEach((f) => f());

    const activeMins = db.ministers.filter((m) => (m.status || 'active') === 'active');
    const otherMins = db.ministers.filter((m) => (m.status || 'active') !== 'active');

    if (!db.ministers.length) {
      $('mins').replaceChildren(h('div', { class: 'empty' }, 'Nenhum ministro cadastrado.'));
    } else {
      const sections = [];

      sections.push(
        h(
          'div',
          { style: 'grid-column: 1 / -1; margin-bottom: 4px;' },
          h('h3', { class: 'sec-title' }, `Em atividade (${activeMins.length})`)
        )
      );
      if (activeMins.length) {
        sections.push(...activeMins.map(ministerCard));
      } else {
        sections.push(h('div', { class: 'empty' }, 'Nenhum ministro em atividade no momento.'));
      }

      sections.push(
        h(
          'div',
          { style: 'grid-column: 1 / -1; margin-top: 14px; margin-bottom: 4px;' },
          h('h3', { class: 'sec-title' }, `Outros (${otherMins.length})`)
        )
      );
      if (otherMins.length) {
        sections.push(...otherMins.map(ministerCard));
      } else {
        sections.push(h('div', { class: 'empty' }, 'Nenhum ministro em Outros.'));
      }

      $('mins').replaceChildren(...sections);
    }
  }

  const open = (title, form) => {
    $('m-title').textContent = title;
    $('m-form').replaceChildren(...form);
    $('modal').hidden = false;
  };
  const close = () => {
    $('modal').hidden = true;
  };
  $('m-x').onclick = close;
  $('modal').onclick = (e) => {
    if (e.target === $('modal')) close();
  };
  const field = (label, el) => h('div', { class: 'form-field' }, h('label', {}, label), el);

  function view(s, kind) {
    open(s.title + ' — ' + (kind === 'cifra' ? 'Cifra' : 'Letra'), [
      h('pre', { class: 'sheet-pre' }, s[kind] || 'Ainda não cadastrada.')
    ]);
  }

  function songForm(s) {
    const x = s || {};
    const f = {};

    f.title = h('input', { type: 'text', placeholder: 'Nome da música', value: x.title || '', required: '' });
    f.key = h('input', { type: 'text', placeholder: 'Ex.: G, A, Bb, C#m', value: x.key || '' });

    ensureCategoriesSchema();
    const activeTypeCat = getTypeCat();
    const activeStyleCat = getStyleCat();

    if (activeTypeCat) {
      const typeOptions = [...new Set([...activeTypeCat.options, ...(x.type ? [x.type] : [])])];
      f.type = h('select', {}, h('option', { value: '' }, `Selecione ${activeTypeCat.name.toLowerCase()}`), ...typeOptions.map((t) => h('option', { value: t }, t)));
      f.type.value = x.type || '';
    }

    if (activeStyleCat) {
      const styleChoices = [...new Set([...activeStyleCat.options, ...(x.style ? [x.style] : [])])];
      f.style = h('select', {}, h('option', { value: '' }, `Selecione ${activeStyleCat.name.toLowerCase()}`), ...styleChoices.map((stName) => h('option', { value: stName }, stName)));
      f.style.value = x.style || '';
    }

    const customCatInputs = new Map();
    getCustomCats().forEach((cat) => {
      const currentVal = getSongCatValue(x, cat);
      const choices = [...new Set([...cat.options, ...(currentVal ? [currentVal] : [])])];
      const sel = h('select', {}, h('option', { value: '' }, `Selecione ${cat.name.toLowerCase()}`), ...choices.map((opt) => h('option', { value: opt }, opt)));
      sel.value = currentVal;
      customCatInputs.set(cat.id, sel);
    });

    f.ministerId = h('select', {}, h('option', { value: '' }, 'Selecione o ministro'), ...db.ministers.map((m) => h('option', { value: m.id }, m.name)));
    f.ministerId.value = x.ministerId || '';

    f.url = h('input', { type: 'url', placeholder: 'Link do áudio ou música (ex.: https://...)', value: x.url || '' });
    f.cifra = h('textarea', { rows: '4', placeholder: 'Cole ou escreva a cifra da música...' });
    f.cifra.value = x.cifra || '';
    f.letra = h('textarea', { rows: '4', placeholder: 'Cole ou escreva a letra da música...' });
    f.letra.value = x.letra || '';
    f.note = h('textarea', { rows: '2', placeholder: 'Observações sobre a música...' });
    f.note.value = x.note || '';

    let customCover = x.customCover || '';
    const coverInput = h('input', { type: 'file', accept: 'image/*' });
    const coverPreviewBox = h('div', { style: 'display:flex;align-items:center;gap:12px;flex-wrap:wrap;' });

    let renderSongModal = () => {};

    const adjustCurrentCover = () => {
      const tempSong = { title: f.title.value.trim() || 'Música', style: f.style.value, url: f.url.value.trim(), customCover };
      const sourceToCrop = getSongCover(tempSong);
      if (!sourceToCrop) return;

      const finishCrop = (nextCover) => {
        customCover = nextCover;
        renderSongModal();
      };

      const probe = new Image();
      probe.crossOrigin = 'anonymous';
      probe.onload = () => {
        try {
          const c = document.createElement('canvas');
          c.width = probe.naturalWidth || 480;
          c.height = probe.naturalHeight || 360;
          const ctx = c.getContext('2d');
          ctx.drawImage(probe, 0, 0, c.width, c.height);
          openCoverCropper(c.toDataURL('image/jpeg', 0.9), customCover, finishCrop);
        } catch {
          openCoverCropper(sourceToCrop, customCover, finishCrop);
        }
      };
      probe.onerror = () => openCoverCropper(sourceToCrop, customCover, finishCrop);
      probe.src = sourceToCrop;
    };

    const refreshCoverPreview = () => {
      const tempSong = { title: f.title.value.trim() || 'Música', style: f.style.value, url: f.url.value.trim(), customCover };
      const ytThumbUrl = videoId(tempSong.url) ? `https://img.youtube.com/vi/${videoId(tempSong.url)}/hqdefault.jpg` : '';
      const thumb = h('img', { src: getSongCover(tempSong), alt: 'Prévia da capa', style: 'width:76px;height:76px;border-radius:10px;object-fit:cover;' });
      thumb.onerror = () => {
        thumb.src = buildAutoCover(tempSong.title, tempSong.style);
      };

      const coverButtons = [h('button', { type: 'button', class: 'btn-ghost btn-sm', onclick: adjustCurrentCover }, 'Ajustar enquadre')];
      if (customCover) {
        coverButtons.push(
          h('button', { type: 'button', class: 'btn-ghost btn-sm', onclick: () => { customCover = ''; coverInput.value = ''; refreshCoverPreview(); } }, 'Restaurar capa automática')
        );
      }

      const statusLabel = customCover
        ? 'Capa personalizada ativa.'
        : ytThumbUrl
        ? 'Capa do YouTube ativa — você pode ajustar o enquadre.'
        : 'Capa gerada automaticamente pelo Átrio — você pode ajustar o enquadre.';

      coverPreviewBox.replaceChildren(
        thumb,
        h('div', { style: 'display:flex;flex-direction:column;gap:6px;' }, h('small', { class: 'panel-subtitle' }, statusLabel), h('div', { style: 'display:flex;flex-wrap:wrap;gap:6px;' }, ...coverButtons))
      );
    };

    coverInput.onchange = () => {
      const imgFile = coverInput.files[0];
      if (!imgFile) return;
      const blobUrlCover = URL.createObjectURL(imgFile);
      openCoverCropper(blobUrlCover, customCover, (nextCover) => {
        customCover = nextCover;
        coverInput.value = '';
        renderSongModal();
      });
    };

    const file = h('input', { type: 'file', accept: 'audio/*' });
    const fileInfo = x.hasFile ? h('small', { class: 'panel-subtitle' }, 'Já existe um áudio local salvo. Escolha outro arquivo apenas se quiser substituir.') : null;

    renderSongModal = () => {
      f.title.oninput = refreshCoverPreview;
      f.style.onchange = refreshCoverPreview;
      f.url.oninput = refreshCoverPreview;
      refreshCoverPreview();

      const ok = h('button', { class: 'btn-primary', type: 'submit' }, 'Salvar');

      $('m-form').onsubmit = async (e) => {
        e.preventDefault();
        const d = {};
        for (const k in f) d[k] = f[k].value.trim();
        if (!d.title) {
          toast('Informe o nome da música.');
          return;
        }

        const rec = s || { id: uid() };
        delete rec.artist;
        delete rec.bpm;
        delete rec.link;
        Object.assign(rec, d, { customCover });
        const nextExtraCats = {};
        customCatInputs.forEach((selEl, catId) => {
          const chosen = (selEl.value || '').trim();
          if (chosen) nextExtraCats[catId] = chosen;
        });
        if (Object.keys(nextExtraCats).length || rec.extraCategories) {
          rec.extraCategories = nextExtraCats;
        }

        if (file.files[0]) {
          try {
            await idb.put(rec.id, file.files[0]);
            rec.hasFile = true;
          } catch {
            toast('Não foi possível guardar o arquivo de áudio.');
          }
        }

        if (!s) db.songs.push(rec);
        save();
        close();
        render();
        toast('Música salva.');
      };

      open(s ? 'Editar música' : 'Nova música', [
        h(
          'div',
          { class: 'form-grid' },
          h('div', { class: 'form-row' }, field('Música', f.title), field('Tom', f.key)),
          ...(activeTypeCat || activeStyleCat
            ? [h('div', { class: 'form-row' }, activeTypeCat ? field(activeTypeCat.name, f.type) : null, activeStyleCat ? field(activeStyleCat.name, f.style) : null)]
            : []),
          field('Ministro que canta', f.ministerId),
          ...getCustomCats().map((cat) => field(cat.name, customCatInputs.get(cat.id))),
          field('Link da música / áudio', f.url),
          field('Capa da música (opcional — substitui a automática)', h('div', { class: 'form-grid' }, coverInput, coverPreviewBox)),
          field('Áudio local (opcional)', h('div', { class: 'form-grid' }, file, fileInfo)),
          field('Cifra', f.cifra),
          field('Letra', f.letra),
          field('Observações', f.note),
          h('div', { class: 'form-actions' }, ok)
        )
      ]);
    };

    renderSongModal();
  }

  function openImageCropper(sourceUrl, currentUrl, opts, onConfirm) {
    const isCircle = opts.shape === 'circle';
    const SIZE = 220;
    const OUT = opts.outSize || 400;
    let imgEl = null, zoom = 1, panX = 0, panY = 0, dragging = false, startX = 0, startY = 0;

    const canvas = h('canvas', { width: SIZE, height: SIZE, style: `width:220px;height:220px;border-radius:${isCircle ? '50%' : '14px'};cursor:grab;touch-action:none;background:var(--bg-input);display:block;margin:0 auto;` });
    const ctx = canvas.getContext('2d');

    const zoomInput = h('input', { type: 'range', min: '1', max: '3', step: '0.02', value: '1', style: 'width:100%' });
    const xInput = h('input', { type: 'range', min: '-120', max: '120', step: '1', value: '0', style: 'width:100%' });
    const yInput = h('input', { type: 'range', min: '-120', max: '120', step: '1', value: '0', style: 'width:100%' });

    function drawCrop() {
      ctx.clearRect(0, 0, SIZE, SIZE);
      ctx.save();
      if (isCircle) {
        ctx.beginPath();
        ctx.arc(SIZE / 2, SIZE / 2, SIZE / 2, 0, Math.PI * 2);
        ctx.clip();
      }
      if (imgEl) {
        const baseScale = Math.max(SIZE / imgEl.width, SIZE / imgEl.height);
        const drawW = imgEl.width * baseScale * zoom;
        const drawH = imgEl.height * baseScale * zoom;
        ctx.drawImage(imgEl, (SIZE - drawW) / 2 + panX, (SIZE - drawH) / 2 + panY, drawW, drawH);
      }
      ctx.restore();
    }

    function syncSliders() {
      zoomInput.value = String(zoom);
      xInput.value = String(Math.round(panX));
      yInput.value = String(Math.round(panY));
    }

    zoomInput.oninput = () => { zoom = parseFloat(zoomInput.value) || 1; drawCrop(); };
    xInput.oninput = () => { panX = parseFloat(xInput.value) || 0; drawCrop(); };
    yInput.oninput = () => { panY = parseFloat(yInput.value) || 0; drawCrop(); };

    canvas.onpointerdown = (e) => { dragging = true; canvas.style.cursor = 'grabbing'; startX = e.clientX - panX; startY = e.clientY - panY; canvas.setPointerCapture(e.pointerId); };
    canvas.onpointermove = (e) => { if (!dragging) return; panX = Math.max(-140, Math.min(140, e.clientX - startX)); panY = Math.max(-140, Math.min(140, e.clientY - startY)); syncSliders(); drawCrop(); };
    const stopDrag = (e) => { if (!dragging) return; dragging = false; canvas.style.cursor = 'grab'; if (e && canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId); };
    canvas.onpointerup = stopDrag;
    canvas.onpointercancel = stopDrag;

    const resetBtn = h('button', { type: 'button', class: 'btn-ghost btn-sm', onclick: () => { zoom = 1; panX = 0; panY = 0; syncSliders(); drawCrop(); } }, 'Centralizar');
    const cancelBtn = h('button', { type: 'button', class: 'btn-ghost', onclick: () => { if (sourceUrl.startsWith('blob:')) URL.revokeObjectURL(sourceUrl); onConfirm(currentUrl); } }, 'Voltar');
    const applyBtn = h('button', {
      type: 'button',
      class: 'btn-primary',
      onclick: () => {
        if (!imgEl) return;
        const outCanvas = document.createElement('canvas');
        outCanvas.width = OUT;
        outCanvas.height = OUT;
        const octx = outCanvas.getContext('2d');
        const ratio = OUT / SIZE;
        octx.save();
        if (isCircle) { octx.beginPath(); octx.arc(OUT / 2, OUT / 2, OUT / 2, 0, Math.PI * 2); octx.clip(); }
        const baseScale = Math.max(SIZE / imgEl.width, SIZE / imgEl.height);
        const drawW = imgEl.width * baseScale * zoom * ratio;
        const drawH = imgEl.height * baseScale * zoom * ratio;
        const drawX = ((SIZE - imgEl.width * baseScale * zoom) / 2 + panX) * ratio;
        const drawY = ((SIZE - imgEl.height * baseScale * zoom) / 2 + panY) * ratio;
        octx.drawImage(imgEl, drawX, drawY, drawW, drawH);
        octx.restore();
        const croppedDataUrl = outCanvas.toDataURL('image/jpeg', 0.86);
        if (sourceUrl.startsWith('blob:')) URL.revokeObjectURL(sourceUrl);
        onConfirm(croppedDataUrl);
      }
    }, 'Aplicar recorte');

    const tempImg = new Image();
    tempImg.onload = () => { imgEl = tempImg; drawCrop(); };
    tempImg.src = sourceUrl;

    open(opts.title || 'Ajustar imagem', [
      h('div', { class: 'form-grid' },
        h('small', { class: 'panel-subtitle', style: 'text-align:center' }, opts.hint || 'Arraste a imagem ou ajuste o zoom para encaixar.'),
        h('div', { style: 'padding:8px 0' }, canvas),
        field('Zoom', zoomInput),
        h('div', { class: 'form-row' }, field('Horizontal', xInput), field('Vertical', yInput)),
        h('div', { class: 'form-actions', style: 'justify-content:space-between;align-items:center' }, resetBtn, h('div', { style: 'display:flex;gap:8px' }, cancelBtn, applyBtn))
      )
    ]);
  }

  function openPhotoCropper(sourceUrl, currentPhoto, onConfirm) {
    openImageCropper(sourceUrl, currentPhoto, { shape: 'circle', outSize: 160, title: 'Ajustar foto na moldura', hint: 'Arraste a foto ou ajuste o zoom para encaixar no círculo.' }, onConfirm);
  }

  function openCoverCropper(sourceUrl, currentCover, onConfirm) {
    openImageCropper(sourceUrl, currentCover, { shape: 'square', outSize: 400, title: 'Ajustar capa da música', hint: 'Arraste a capa ou ajuste o zoom para encaixar no formato quadrado (1:1).' }, onConfirm);
  }

  function minForm(m) {
    const x = m || {};
    const nameParts = (x.name || '').trim().split(/\s+/).filter(Boolean);
    const f = {
      firstName: h('input', { type: 'text', placeholder: 'Nome (obrigatório)', value: nameParts[0] || '', required: '' }),
      lastName: h('input', { type: 'text', placeholder: 'Sobrenome (opcional)', value: nameParts.slice(1).join(' ') }),
      key: h('input', { type: 'text', placeholder: 'Ex.: G, A, Bb', value: x.key || '' }),
      status: h('select', {}, h('option', { value: 'active' }, 'Em atividade'), h('option', { value: 'other' }, 'Outros')),
      hiddenInRepertoire: h('input', { type: 'checkbox', ...(x.hiddenInRepertoire ? { checked: '' } : {}) }),
      photo: h('input', { type: 'file', accept: 'image/*' })
    };
    f.status.value = x.status === 'other' ? 'other' : 'active';
    let photo = x.photo || '';
    const previewWrap = h('div', { class: 'form-row' });

    const renderMinModal = () => {
      const refreshPreview = () => {
        const full = [f.firstName.value.trim(), f.lastName.value.trim()].filter(Boolean).join(' ');
        const actions = photo
          ? [
              h('button', { type: 'button', class: 'btn-ghost btn-sm', onclick: () => openPhotoCropper(photo, photo, (nextPhoto) => { photo = nextPhoto; renderMinModal(); }) }, 'Ajustar enquadre'),
              h('button', { type: 'button', class: 'btn-ghost btn-sm', onclick: () => { photo = ''; f.photo.value = ''; refreshPreview(); } }, 'Remover foto')
            ]
          : [];
        previewWrap.replaceChildren(h('div', { style: 'display:flex;align-items:center;gap:12px;flex-wrap:wrap;' }, avatar({ name: full || 'Ministro', photo }, 'avatar'), ...actions));
      };
      f.firstName.oninput = refreshPreview;
      f.lastName.oninput = refreshPreview;
      f.photo.onchange = () => {
        const file = f.photo.files[0];
        if (!file) return;
        const blobUrlImg = URL.createObjectURL(file);
        openPhotoCropper(blobUrlImg, photo, (nextPhoto) => { photo = nextPhoto; f.photo.value = ''; renderMinModal(); });
      };
      refreshPreview();

      $('m-form').onsubmit = (e) => {
        e.preventDefault();
        const first = f.firstName.value.trim();
        const fullName = [first, f.lastName.value.trim()].filter(Boolean).join(' ');
        if (!first) { toast('Informe o nome do ministro.'); return; }
        const d = { name: fullName, role: 'Vocal', key: f.key.value.trim(), status: f.status.value === 'other' ? 'other' : 'active', hiddenInRepertoire: Boolean(f.hiddenInRepertoire.checked), photo };
        if (m) Object.assign(m, d);
        else db.ministers.push({ id: uid(), ...d });
        if (d.hiddenInRepertoire && m && F.min === m.id) F.min = '';
        save();
        close();
        render();
        toast('Ministro salvo.');
      };

      open(m ? 'Editar ministro' : 'Novo ministro', [
        h('div', { class: 'form-grid' },
          h('div', { class: 'form-row' }, field('Nome', f.firstName), field('Sobrenome (opcional)', f.lastName)),
          h('div', { class: 'form-row' }, field('Tom base', f.key), field('Situação na aba Ministros', f.status)),
          h('label', { style: 'display:flex;align-items:center;gap:8px;font-size:0.85rem;cursor:pointer;' }, f.hiddenInRepertoire, 'Ocultar este ministro na tela de Repertório'),
          field('Foto', f.photo),
          previewWrap,
          h('div', { class: 'form-actions' }, h('button', { class: 'btn-primary', type: 'submit' }, 'Salvar'))
        )
      ]);
    };
    renderMinModal();
  }

  $('new-song').onclick = () => songForm(null);
  $('new-min').onclick = $('new-min2').onclick = () => minForm(null);

  const audio = $('audio');
  let cur = null, sim = null, pos = 0, len = 240, loop = false, rand = false, blobUrl = '';
  const real = () => !!audio.getAttribute('src');

  let yt = null, ytTimer = null, ytApi = null;
  const loadYT = () =>
    ytApi ||
    (ytApi = new Promise((ok, no) => {
      window.onYouTubeIframeAPIReady = ok;
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.onerror = () => { ytApi = null; no(); };
      document.head.append(s);
    }));

  function destroyYT() {
    clearInterval(ytTimer);
    if (yt && yt.destroy) { try { yt.destroy(); } catch {} }
    yt = null;
    const ytBox = $('yt-box');
    if (ytBox) { ytBox.hidden = true; ytBox.replaceChildren(); }
  }

  async function playYT(s, vid) {
    audio.pause();
    audio.removeAttribute('src');
    const ytBox = $('yt-box');
    if (!ytBox) return;
    ytBox.hidden = false;
    try { await loadYT(); } catch { destroyYT(); toast('Sem conexão com o YouTube.'); return; }
    if (cur !== s) return;
    const target = h('div', { id: 'yt-player-frame' });
    ytBox.replaceChildren(target);
    yt = new YT.Player('yt-player-frame', {
      width: '100%', height: '100%', videoId: vid, playerVars: { autoplay: 1, playsinline: 1 },
      events: {
        onStateChange: (e) => { $('p-play').textContent = e.data === 1 ? '⏸' : '▶'; if (e.data === 0) ended(); },
        onError: () => toast('Este vídeo não permite tocar aqui.')
      }
    });
    ytTimer = setInterval(() => {
      if (!yt || !yt.getDuration) return;
      len = yt.getDuration() || 0;
      pos = yt.getCurrentTime() || 0;
      paint();
    }, 500);
  }

  if ($('yt-close')) {
    $('yt-close').onclick = () => { destroyYT(); $('p-play').textContent = '▶'; };
  }

  const mmss = (t) => { const safe = Number.isFinite(t) && t > 0 ? t : 0; return Math.floor(safe / 60) + ':' + String(Math.floor(safe % 60)).padStart(2, '0'); };
  const paint = () => { $('p-bar').max = len || 100; $('p-bar').value = pos || 0; $('p-cur').textContent = mmss(pos); $('p-dur').textContent = mmss(len); };
  function stopSim() { clearInterval(sim); sim = null; }

  async function play(s, opts = {}) {
    if (!opts.keepQueue) queueIds = null;
    cur = s;
    try { localStorage.setItem(LAST_SONG_KEY, s.id); } catch {}
    stopSim();
    pos = 0; len = 240;
    let src = /^https?:\/\//.test(s.url || '') ? s.url : '';
    if (s.hasFile) {
      const b = await idb.get(s.id).catch(() => null);
      if (b) { if (blobUrl) URL.revokeObjectURL(blobUrl); blobUrl = URL.createObjectURL(b); src = blobUrl; }
    }
    if (cur !== s) return;
    const m = minOf(s.ministerId);
    $('p-title').textContent = s.title;
    $('p-sub').textContent = [m && m.name, s.key ? 'Tom ' + s.key : '', s.style].filter(Boolean).join(' · ') || 'Átrio';
    const vid = !s.hasFile && videoId(s.url);
    destroyYT();
    syncNowPlayingPanel();
    if (vid) { $('p-play').textContent = '⏸'; paint(); playYT(s, vid); renderSongs(); return; }
    if (!src) toast('Sem áudio: adicione um link ou arquivo local. Tocando só o andamento.');
    if (src) { audio.src = src; audio.play().catch(() => toast('Não foi possível tocar este link.')); }
    else { audio.removeAttribute('src'); sim = setInterval(() => { pos++; if (pos >= len) ended(); paint(); }, 1000); }
    $('p-play').textContent = '⏸';
    paint();
    renderSongs();
  }

  function playPlaylist(ids, startIndex = 0) {
    const validIds = (ids || []).filter((id) => db.songs.some((s) => s.id === id));
    if (!validIds.length) { toast('Adicione músicas nesta playlist primeiro.'); return; }
    const idx = Math.max(0, Math.min(startIndex, validIds.length - 1));
    queueIds = validIds;
    const firstSong = db.songs.find((s) => s.id === validIds[idx]);
    if (firstSong) play(firstSong, { keepQueue: true });
  }

  const toggle = () => {
    if (!cur) { const list = visibleSongs(); if (list.length) play(list[0]); return; }
    if (yt) { if (yt.getPlayerState && yt.getPlayerState() === 1) yt.pauseVideo(); else if (yt.playVideo) yt.playVideo(); return; }
    if (real()) { audio.paused ? audio.play() : audio.pause(); }
    else if (sim) { stopSim(); }
    else { sim = setInterval(() => { pos++; paint(); }, 1000); }
  };

  audio.onplay = () => ($('p-play').textContent = '⏸');
  audio.onpause = () => ($('p-play').textContent = '▶');
  audio.ontimeupdate = () => { pos = audio.currentTime; len = audio.duration || 0; paint(); };
  audio.onended = () => ended();

  $('p-play').onclick = () => { toggle(); if (cur && !real() && !yt) $('p-play').textContent = sim ? '⏸' : '▶'; };

  const step = (d) => {
    const l = queueIds && queueIds.length ? queueIds.map((id) => db.songs.find((s) => s.id === id)).filter(Boolean) : visibleSongs();
    if (!l.length) return;
    if (rand) { play(l[Math.floor(Math.random() * l.length)], { keepQueue: Boolean(queueIds) }); return; }
    const i = l.findIndex((s) => cur && s.id === cur.id);
    play(l[(i + d + l.length) % l.length], { keepQueue: Boolean(queueIds) });
  };

  function next() { step(1); }
  $('p-next').onclick = next;
  $('p-prev').onclick = () => step(-1);
  $('p-bar').oninput = (e) => { pos = +e.target.value; if (yt && yt.seekTo) yt.seekTo(pos, true); else if (real()) audio.currentTime = pos; paint(); };
  const ended = () => (loop && cur ? play(cur, { keepQueue: Boolean(queueIds) }) : next());
  $('p-loop').onclick = (e) => { loop = !loop; e.currentTarget.classList.toggle('on', loop); };
  $('p-shuf').onclick = (e) => { rand = !rand; e.currentTarget.classList.toggle('on', rand); };
  $('p-vol').oninput = (e) => { audio.volume = +e.target.value; if (yt && yt.setVolume) yt.setVolume(+e.target.value * 100); };
  audio.volume = 0.8;

  function bindCollapsibleSidebar(sidebarId, toggleId, storageKey) {
    const sidebar = $(sidebarId), toggleBtn = $(toggleId);
    if (!sidebar || !toggleBtn) return;
    function setCollapsed(collapsed) {
      sidebar.classList.toggle('is-collapsed', Boolean(collapsed));
      toggleBtn.setAttribute('aria-expanded', String(!collapsed));
      toggleBtn.title = collapsed ? 'Maximizar aba' : 'Minimizar aba';
      toggleBtn.setAttribute('aria-label', collapsed ? 'Maximizar aba' : 'Minimizar aba');
      try { localStorage.setItem(storageKey, collapsed ? '1' : '0'); } catch {}
    }
    let saved = false;
    try { saved = localStorage.getItem(storageKey) === '1'; } catch {}
    setCollapsed(saved);
    toggleBtn.onclick = () => setCollapsed(!sidebar.classList.contains('is-collapsed'));
  }

  bindCollapsibleSidebar('left-sidebar', 'toggle-left-sidebar', 'atrio_left_sidebar_collapsed');
  bindCollapsibleSidebar('right-sidebar', 'toggle-right-sidebar', 'atrio_right_sidebar_collapsed');

  const RS_EXPAND_KEY = 'atrio_right_sidebar_expanded';
  const rightSidebar = $('right-sidebar'), rsExpandBtn = $('rs-expand-btn');

  function setRightSidebarExpanded(expanded) {
    if (!rightSidebar) return;
    if (expanded) rightSidebar.classList.remove('is-collapsed');
    rightSidebar.classList.toggle('is-expanded', Boolean(expanded));
    if (rsExpandBtn) {
      rsExpandBtn.classList.toggle('is-active', Boolean(expanded));
      rsExpandBtn.setAttribute('aria-pressed', String(Boolean(expanded)));
      rsExpandBtn.title = expanded ? 'Tamanho normal da aba' : 'Ampliar área da música';
      rsExpandBtn.setAttribute('aria-label', expanded ? 'Tamanho normal da aba' : 'Ampliar área da música');
    }
    try { localStorage.setItem(RS_EXPAND_KEY, expanded ? '1' : '0'); } catch {}
  }

  if (rightSidebar && rsExpandBtn) {
    let savedExpanded = false;
    try { savedExpanded = localStorage.getItem(RS_EXPAND_KEY) === '1'; } catch {}
    setRightSidebarExpanded(savedExpanded);
    rsExpandBtn.onclick = () => setRightSidebarExpanded(!rightSidebar.classList.contains('is-expanded'));
  }

  function cleanSidebarFooters() {
    document.querySelector('.sidebar-left-footer')?.replaceChildren();
    document.querySelector('.sidebar-right-footer')?.replaceChildren();
  }

  window.Atrio = {
    db, save, syncCloudNow, isCloudAdmin, isCloudLoggedIn,
    h, $, open, close, field, toast, render, play, playPlaylist,
    norm, minOf, session, visitor, view,
    hooks: [cleanSidebarFooters],
    get cur() { return cur; },
    tab
  };

  (function bindMobileDrawerAndPalette() {
    const burgerBtn = document.querySelector('.burger-menu-btn, [aria-label*="menu" i], [aria-label*="tracinho" i]') || $('burger-menu') || $('menu-toggle') || $('hamburguer');
    if (!burgerBtn) return;
    let drawer = document.querySelector('.nav-drawer, .mobile-menu, .mobile-nav-drawer') || $('nav-drawer') || $('mobile-drawer') || $('drawer');
    if (!drawer) {
      const sourceTabs = Array.from(document.querySelectorAll('#nav [data-tab], .main-nav [data-tab], [data-tab]'));
      if (sourceTabs.length) {
        drawer = h('div', { id: 'nav-drawer', class: 'nav-drawer', 'aria-hidden': 'true' }, ...sourceTabs.map((origBtn) => {
          const tabKey = origBtn.dataset.tab;
          return h('button', { type: 'button', class: 'nav-tab', 'data-tab': tabKey, onclick: () => { tab(tabKey); setDrawerOpen(false); } }, (origBtn.textContent || tabKey || '').trim());
        }));
        document.body.appendChild(drawer);
      }
    }
    if (!drawer) return;
    const setDrawerOpen = (openState) => {
      drawer.hidden = !openState;
      drawer.classList.toggle('is-open', openState);
      drawer.classList.toggle('open', openState);
      drawer.classList.toggle('active', openState);
      drawer.setAttribute('aria-hidden', String(!openState));
      burgerBtn.setAttribute('aria-expanded', String(openState));
    };
    setDrawerOpen(false);
    burgerBtn.addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation();
      const isCurrentlyOpen = drawer.classList.contains('is-open') || drawer.classList.contains('open') || (!drawer.hidden && drawer.getAttribute('aria-hidden') === 'false');
      setDrawerOpen(!isCurrentlyOpen);
    });
    drawer.addEventListener('click', (e) => {
      const targetTabBtn = e.target.closest('[data-tab]');
      if (targetTabBtn?.dataset.tab) { e.preventDefault(); tab(targetTabBtn.dataset.tab); setDrawerOpen(false); return; }
      if (e.target.closest('button, a')) setTimeout(() => setDrawerOpen(false), 60);
    });
    document.addEventListener('click', (e) => {
      const isOpen = drawer.classList.contains('is-open') || drawer.getAttribute('aria-hidden') === 'false';
      if (isOpen && !drawer.contains(e.target) && !burgerBtn.contains(e.target)) setDrawerOpen(false);
    });
  })();

  async function hydrateFromCloud() {
    const cloud = window.AtrioCloud;
    if (!cloud || !cloud.state?.enabled) return;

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
        if (Array.isArray(userPlaylists)) {
          db.playlists = userPlaylists;
        }
      }

      normalizeDbShape();
      save({ skipCloud: true });
      render();
    } catch (err) {
      console.warn('Falha ao carregar dados do Supabase:', err);
    } finally {
      isHydratingCloud = false;
      applyRoleVisibility();
    }
  }

  render();
  hydrateFromCloud();

  window.AtrioCloud?.onAuthStateChange?.(() => {
    hydrateFromCloud();
  });
});