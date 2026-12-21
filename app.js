document.addEventListener('DOMContentLoaded', () => {
  const htmlEl = document.documentElement;
  const LEAVE_DELAY_MS = 320;
  let isNavigatingAway = false;

  function safeGet(storage, key, fallback = null) {
    try {
      const val = storage.getItem(key);
      return val !== null ? val : fallback;
    } catch {
      return fallback;
    }
  }

  function safeSet(storage, key, value) {
    try {
      storage.setItem(key, value);
    } catch {
      // Ignora falhas de quota ou modo privado restrito
    }
  }

  function navigateWithFade(url, delay = LEAVE_DELAY_MS) {
    if (!url || isNavigatingAway) return;
    isNavigatingAway = true;
    document.body.classList.add('is-leaving');
    setTimeout(() => {
      window.location.href = url;
    }, delay);
  }

  window.addEventListener('pageshow', () => {
    isNavigatingAway = false;
    document.body.classList.remove('is-leaving');
  });

  // ------------------------------------------------------------------
  // 1. PALETAS COMPARTILHADAS
  // ------------------------------------------------------------------
  const THEME_KEY = 'atrio_theme';
  const THEMES = [
    'azul-ouro',
    'mar-profundo',
    'terracota',
    'midnight-fern',
    'midnight-noir',
    'light'
  ];
  const btnThemeToggle = document.getElementById('btn-theme-toggle');
  const themePopover = document.getElementById('theme-popover');
  const themeOptions = document.querySelectorAll('[data-set-theme]');

  function applyTheme(themeName) {
    const resolved = THEMES.includes(themeName) ? themeName : 'azul-ouro';
    htmlEl.setAttribute('data-theme', resolved);
    safeSet(localStorage, THEME_KEY, resolved);

    themeOptions.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.setTheme === resolved);
    });
  }

  applyTheme(safeGet(localStorage, THEME_KEY, 'azul-ouro'));

  function closeThemePopover() {
    if (!themePopover || !btnThemeToggle) return;
    themePopover.setAttribute('hidden', '');
    btnThemeToggle.setAttribute('aria-expanded', 'false');
  }

  if (btnThemeToggle && themePopover) {
    btnThemeToggle.addEventListener('click', (e) => {
      e.stopPropagation();
      const isHidden = themePopover.hasAttribute('hidden');
      if (isHidden) {
        themePopover.removeAttribute('hidden');
        btnThemeToggle.setAttribute('aria-expanded', 'true');
      } else {
        closeThemePopover();
      }
    });

    themeOptions.forEach((btn) => {
      btn.addEventListener('click', () => {
        applyTheme(btn.dataset.setTheme);
        closeThemePopover();
      });
    });

    document.addEventListener('click', (e) => {
      if (!themePopover.contains(e.target) && e.target !== btnThemeToggle) {
        closeThemePopover();
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !themePopover.hasAttribute('hidden')) {
        closeThemePopover();
      }
    });
  } else if (btnThemeToggle) {
    btnThemeToggle.addEventListener('click', () => {
      const current = htmlEl.getAttribute('data-theme') || 'azul-ouro';
      const idx = THEMES.indexOf(current);
      applyTheme(THEMES[(idx + 1) % THEMES.length]);
    });
  }

  // ------------------------------------------------------------------
  // 2. TRANSIÇÃO SUAVE EM LINKS INTERNOS
  // ------------------------------------------------------------------
  document.addEventListener('click', (e) => {
    const link = e.target.closest('a[href]');
    if (!link || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return;
    }

    const href = link.getAttribute('href');
    if (
      !href ||
      href.startsWith('#') ||
      href.startsWith('http://') ||
      href.startsWith('https://') ||
      href.startsWith('mailto:') ||
      href.startsWith('tel:') ||
      link.target === '_blank'
    ) {
      return;
    }

    e.preventDefault();
    navigateWithFade(href);
  });

  // ------------------------------------------------------------------
  // 3. MOSTRAR / OCULTAR SENHA
  // ------------------------------------------------------------------
  document.querySelectorAll('.toggle-pass').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.dataset.target);
      if (input) {
        input.type = input.type === 'password' ? 'text' : 'password';
      }
    });
  });

  // ------------------------------------------------------------------
  // 4. ACESSO COMO VISITANTE
  // ------------------------------------------------------------------
  const btnEnterVisitor = document.getElementById('btn-enter-visitor');
  if (btnEnterVisitor) {
    btnEnterVisitor.addEventListener('click', () => {
      navigateWithFade('dashboard.html');
    });
  }

  const btnVisitorLogin = document.getElementById('btn-visitor-login');
  if (btnVisitorLogin) {
    btnVisitorLogin.addEventListener('click', () => {
      navigateWithFade('dashboard.html');
    });
  }

  // Expõe utilitários para o dashboard.js e extras.js
  window.AtrioCore = {
    applyTheme,
    navigateWithFade,
    loadJson(key, fallback) {
      try {
        const raw = safeGet(localStorage, key);
        return raw ? JSON.parse(raw) : structuredClone(fallback);
      } catch {
        return structuredClone(fallback);
      }
    },
    saveJson(key, value) {
      safeSet(localStorage, key, JSON.stringify(value));
    }
  };
});