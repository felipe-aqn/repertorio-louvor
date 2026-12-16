// Montar Culto, Modo Ensaio, Configurações e Perfil
document.addEventListener('DOMContentLoaded', () => {
  const A = window.Atrio;
  if (!A) return;

  const { h, $, db, save, open, close, field, toast, norm } = A;

  const defaults = () => ({
    songs: [],
    ministers: [],
    types: ['Abertura', 'Adoração', 'Celebração', 'Oferta', 'Ceia'],
    setlists: [{ id: 'dom', name: 'Domingo Manhã', ids: [] }]
  });

  if (!Array.isArray(db.setlists) || !db.setlists.length) {
    db.setlists = defaults().setlists;
  }

  // ------------------------------------------------------------------
  // 1. MONTAR CULTO
  // ------------------------------------------------------------------
  let sid = db.setlists[0].id;
  const setOf = () => db.setlists.find((x) => x.id === sid) || db.setlists[0];

  function renderCulto() {
    if (!Array.isArray(db.setlists) || !db.setlists.length) {
      db.setlists = defaults().setlists;
    }

    const sl = setOf();
    sid = sl.id;
    sl.ids = (sl.ids || []).filter((id) => db.songs.some((s) => s.id === id));

    $('sets').replaceChildren(...db.setlists.map((x) => h('option', { value: x.id }, x.name)));
    $('sets').value = sid;

    const q = norm($('cq').value);
    const songOf = (id) => db.songs.find((s) => s.id === id);

    const src = db.songs
      .filter((s) => !q || norm(s.title + ' ' + (s.artist || '')).includes(q))
      .map((s) =>
        h(
          'div',
          { class: 'culto-item' },
          h('span', {}, s.title + ' · ' + (s.key || '?')),
          h(
            'button',
            {
              type: 'button',
              class: 'btn-chip',
              onclick: () => {
                sl.ids.push(s.id);
                save();
                renderCulto();
              }
            },
            '+ Adicionar'
          )
        )
      );

    $('c-src').replaceChildren(...src);
    if (!src.length) {
      $('c-src').append(h('div', { class: 'empty' }, 'Nenhuma música encontrada.'));
    }

    const move = (i, d) => {
      const j = i + d;
      if (j < 0 || j >= sl.ids.length) return;
      [sl.ids[i], sl.ids[j]] = [sl.ids[j], sl.ids[i]];
      save();
      renderCulto();
    };

    const items = sl.ids.map((id, i) => {
      const s = songOf(id);
      return h(
        'div',
        { class: 'culto-item' },
        h('span', {}, i + 1 + '. ' + s.title + ' · ' + (s.key || '?')),
        h(
          'div',
          { class: 'culto-item-actions' },
          h(
            'button',
            { type: 'button', class: 'btn-ghost btn-sm', 'aria-label': 'Subir', onclick: () => move(i, -1) },
            '↑'
          ),
          h(
            'button',
            { type: 'button', class: 'btn-ghost btn-sm', 'aria-label': 'Descer', onclick: () => move(i, 1) },
            '↓'
          ),
          h(
            'button',
            {
              type: 'button',
              class: 'btn-ghost btn-sm btn-danger',
              'aria-label': 'Remover',
              onclick: () => {
                sl.ids.splice(i, 1);
                save();
                renderCulto();
              }
            },
            '✕'
          )
        )
      );
    });

    $('c-list').replaceChildren(...items);
    if (!items.length) {
      $('c-list').append(h('div', { class: 'empty' }, 'Roteiro vazio. Adicione músicas ao lado.'));
    }
  }

  $('cq').oninput = renderCulto;
  $('sets').onchange = (e) => {
    sid = e.target.value;
    renderCulto();
  };

  $('set-new').onclick = () => {
    const n = (prompt('Nome do novo roteiro:') || '').trim();
    if (n) {
      const x = { id: Date.now().toString(36), name: n, ids: [] };
      db.setlists.push(x);
      sid = x.id;
      save();
      renderCulto();
    }
  };

  $('set-del').onclick = () => {
    if (db.setlists.length < 2) {
      toast('Mantenha ao menos um roteiro.');
      return;
    }
    if (confirm('Excluir o roteiro "' + setOf().name + '"?')) {
      db.setlists = db.setlists.filter((x) => x.id !== sid);
      sid = db.setlists[0].id;
      save();
      renderCulto();
    }
  };

  $('c-clear').onclick = () => {
    if (setOf().ids.length && confirm('Limpar o roteiro?')) {
      setOf().ids = [];
      save();
      renderCulto();
    }
  };

  $('c-copy').onclick = async () => {
    const sl = setOf();
    const lines = sl.ids
      .map((id, i) => {
        const s = db.songs.find((x) => x.id === id);
        if (!s) return null;
        const m = A.minOf(s.ministerId);
        return (
          i +
          1 +
          '. *' +
          s.title +
          '*' +
          (s.artist ? ' - ' + s.artist : '') +
          '\n   Tom: ' +
          (s.key || '?') +
          (m ? ' | Ministro: ' + m.name : '')
        );
      })
      .filter(Boolean);

    if (!lines.length) {
      toast('Roteiro vazio.');
      return;
    }

    const text = '*' + sl.name + '*\n\n' + lines.join('\n\n');
    try {
      await navigator.clipboard.writeText(text);
      toast('Roteiro copiado para o WhatsApp.');
    } catch {
      open('Copie o roteiro', [h('textarea', { rows: '10', class: 'full', readonly: '' }, text)]);
    }
  };

  // ------------------------------------------------------------------
  // 2. MODO ENSAIO E TRANSPOSIÇÃO DE CIFRAS
  // ------------------------------------------------------------------
  const SH = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const FL = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

  const idx = (n) => {
    const i = SH.indexOf(n);
    return i < 0 ? FL.indexOf(n) : i;
  };

  const shift = (n, st, flat) => {
    const i = idx(n);
    return i < 0 ? n : (flat ? FL : SH)[(((i + st) % 12) + 12) % 12];
  };

  // Reconhece acordes com extensões, tensões, baixos invertidos e parênteses
  const CHORD_TOKEN =
    /^[A-G][#b]?(?:maj|min|dim|aug|sus|add|m|M)?\d*(?:[#b+-]\d+|\([^)]*\)|sus\d*|add\d*|maj\d*|[°º+])*(?:\/[A-G][#b]?)?$/;

  const useFlat = (key, st) => {
    const root = (key || '').trim().match(/^[A-G][#b]?/)?.[0] || 'C';
    const isMinor = /^[A-G][#b]?m(?!aj)/i.test((key || '').trim());
    const target = shift(root, st, true);
    return isMinor
      ? ['D', 'G', 'C', 'F', 'Bb', 'Eb', 'Ab'].includes(target)
      : ['F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb'].includes(target);
  };

  function transposeLine(line, st, flat) {
    // Remove barras de compasso e parênteses externos apenas para testar se a linha é de acordes
    const tokens = line
      .replace(/[|()[\]]/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean);

    if (!tokens.length || !tokens.every((t) => CHORD_TOKEN.test(t))) {
      return line;
    }

    return line.replace(/\b([A-G][#b]?)(?![a-z]{2,})/g, (match) => shift(match, st, flat));
  }

  A.transposeLine = transposeLine;

  let st = 0;
  const eSong = () => db.songs.find((s) => s.id === $('e-song').value);

  function renderEnsaio() {
    const cur = $('e-song').value;
    $('e-song').replaceChildren(
      h('option', { value: '' }, 'Escolha uma música'),
      ...db.songs.map((s) => h('option', { value: s.id }, s.title))
    );
    $('e-song').value = db.songs.some((s) => s.id === cur) ? cur : '';

    const s = eSong();
    if (!s) {
      $('t-badge').textContent = '';
      $('e-sheet').textContent = 'Escolha uma música para ensaiar.';
      return;
    }

    const rawKey = (s.key || '').trim();
    const root = rawKey.match(/^[A-G][#b]?/)?.[0];
    const flat = useFlat(rawKey, st);
    const transposedKey = root ? shift(root, st, flat) + rawKey.slice(root.length) : rawKey || '?';

    $('t-badge').textContent =
      'Tom: ' + transposedKey + (st ? ' (' + (st > 0 ? '+' : '') + st + ')' : '');

    $('e-sheet').textContent = s.cifra
      ? s.cifra
          .split('\n')
          .map((l) => transposeLine(l, st, flat))
          .join('\n')
      : 'Esta música ainda não tem cifra. Cadastre em Editar.';
  }

  $('e-song').onchange = () => {
    st = 0;
    renderEnsaio();
  };
  $('t-down').onclick = () => {
    st--;
    renderEnsaio();
  };
  $('t-up').onclick = () => {
    st++;
    renderEnsaio();
  };
  $('t-zero').onclick = () => {
    st = 0;
    renderEnsaio();
  };
  $('e-play').onclick = () => {
    const s = eSong();
    s ? A.play(s) : toast('Escolha uma música.');
  };

  // ------------------------------------------------------------------
  // 3. CONFIGURAÇÕES (BACKUP & RESTAURAÇÃO)
  // ------------------------------------------------------------------
  $('settings').onclick = () => {
    const file = h('input', { type: 'file', accept: 'application/json' });
    file.onchange = async () => {
      try {
        const d = JSON.parse(await file.files[0].text());
        if (!Array.isArray(d.songs) || !Array.isArray(d.ministers) || !Array.isArray(d.types)) {
          throw new Error('Formato inválido');
        }
        if (!confirm('Substituir todos os dados atuais pelos do arquivo?')) return;
        const base = defaults();
        Object.assign(db, base, d);
        if (!Array.isArray(db.setlists) || !db.setlists.length) {
          db.setlists = base.setlists;
        }
        sid = db.setlists[0].id;
        save();
        close();
        A.render();
        renderCulto();
        renderEnsaio();
        toast('Dados importados.');
      } catch {
        toast('Arquivo inválido.');
      }
    };

    open('Configurações', [
      h(
        'p',
        { class: 'panel-subtitle' },
        'Os dados ficam só neste navegador. Arquivos de áudio locais não entram na exportação.'
      ),
      h(
        'div',
        { class: 'form-actions' },
        h(
          'button',
          {
            class: 'btn-secondary',
            type: 'button',
            onclick: () => {
              const url = URL.createObjectURL(
                new Blob([JSON.stringify(db, null, 2)], { type: 'application/json' })
              );
              const a = h('a', { href: url, download: 'atrio-backup.json' });
              a.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            }
          },
          'Exportar JSON'
        )
      ),
      field('Importar JSON', file),
      h(
        'div',
        { class: 'form-actions' },
        h(
          'button',
          {
            class: 'btn-danger btn-secondary',
            type: 'button',
            onclick: () => {
              if (confirm('Restaurar o padrão? Todos os dados serão apagados.')) {
                Object.keys(db).forEach((k) => delete db[k]);
                Object.assign(db, defaults());
                sid = db.setlists[0].id;
                save();
                close();
                A.render();
                renderCulto();
                renderEnsaio();
                toast('Padrão restaurado.');
              }
            }
          },
          'Restaurar padrão'
        )
      )
    ]);
  };

  // ------------------------------------------------------------------
  // 4. PERFIL DO MEMBRO
  // ------------------------------------------------------------------
  const ROLES = ['Vocal', 'Violão', 'Teclado', 'Guitarra', 'Baixo', 'Bateria', 'Mídia / Som', 'Liderança'];

  $('profile').onclick = () => {
    if (A.visitor) {
      toast('Entre com sua conta para editar o perfil.');
      return;
    }

    const s = A.session;
    const name = h('input', { value: s.name || '', required: '' });
    const phone = h('input', { type: 'tel', value: s.phone || '' });
    const boxes = ROLES.map((r) =>
      h('input', { type: 'checkbox', value: r, ...((s.roles || []).includes(r) ? { checked: '' } : {}) })
    );

    $('m-form').onsubmit = (e) => {
      e.preventDefault();
      const roles = boxes.filter((b) => b.checked).map((b) => b.value);
      const n = name.value.trim();

      if (!n || !roles.length) {
        toast('Informe o nome e ao menos uma função.');
        return;
      }

      const users = JSON.parse(localStorage.getItem('atrio_users') || '[]');
      if (users.some((u) => u.name.toLowerCase() === n.toLowerCase() && u.name.toLowerCase() !== s.name.toLowerCase())) {
        toast('Já existe alguém com esse nome.');
        return;
      }

      const i = users.findIndex((u) => u.name === s.name);
      if (i >= 0) {
        users[i] = { ...users[i], name: n, phone: phone.value.trim(), roles };
        localStorage.setItem('atrio_users', JSON.stringify(users));
      }

      Object.assign(s, { name: n, phone: phone.value.trim(), roles });
      const p = JSON.stringify(s);
      sessionStorage.setItem('atrio_active', p);
      if (localStorage.getItem('atrio_remember')) {
        localStorage.setItem('atrio_remember', p);
      }

      $('uname').textContent = s.name;
      $('urole').textContent = s.roles.join(', ');
      $('avatar').textContent = s.name
        .split(/\s+/)
        .filter(Boolean)
        .map((part) => part[0])
        .slice(0, 2)
        .join('')
        .toUpperCase();

      close();
      toast('Perfil atualizado.');
    };

    open('Editar perfil', [
      field('Nome e sobrenome', name),
      field('WhatsApp', phone),
      h(
        'div',
        { class: 'form-field' },
        h('label', {}, 'Eu sou:'),
        h('div', { class: 'chip-pick' }, ...ROLES.map((r, i) => h('label', {}, boxes[i], ' ' + r)))
      ),
      h('div', { class: 'form-actions' }, h('button', { class: 'btn-primary', type: 'submit' }, 'Salvar'))
    ]);
  };

  A.hooks.push(renderCulto, renderEnsaio);
  renderCulto();
  renderEnsaio();
});