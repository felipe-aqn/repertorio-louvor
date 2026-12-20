// Integração Supabase para o Átrio (catálogo global para admin + playlists por utilizador)
(() => {
  const SUPABASE_URL = 'https://fkuqxepbeyuwyeyyyqdk.supabase.co';
  const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_6JpZcpnkMO_Y9DsAwMcP0Q_VzqbJL-T';

  const sdk = window.supabase;
  const client =
    sdk && typeof sdk.createClient === 'function'
      ? sdk.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
          auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true
          }
        })
      : null;

  const state = {
    enabled: Boolean(client),
    user: null,
    role: 'guest' // 'guest' | 'member' | 'admin'
  };

  async function resolveRole(userId) {
    if (!client || !userId) return 'guest';
    const { data: prof, error } = await client
      .from('profiles')
      .select('role')
      .eq('id', userId)
      .maybeSingle();

    if (error) {
      console.warn('Falha ao consultar role em profiles:', error.message);
      return 'member';
    }
    return prof?.role === 'admin' ? 'admin' : 'member';
  }

  async function refreshSession(sessionOverride = undefined) {
    if (!client) return state;

    let session = sessionOverride;
    if (session === undefined) {
      const { data, error } = await client.auth.getSession();
      if (error) return state;
      session = data?.session || null;
    }

    state.user = session?.user || null;
    state.role = state.user ? await resolveRole(state.user.id) : 'guest';
    return state;
  }

  async function signIn(email, password) {
    if (!client) throw new Error('Supabase não inicializado.');
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error) throw error;
    await refreshSession(data?.session || null);
    return data.user;
  }

  async function signUp(email, password) {
    if (!client) throw new Error('Supabase não inicializado.');
    const { data, error } = await client.auth.signUp({ email, password });
    if (error) throw error;
    await refreshSession(data?.session || null);
    return data.user;
  }

  async function signOut() {
    if (!client) return;
    const { error } = await client.auth.signOut();
    state.user = null;
    state.role = 'guest';
    if (error) throw error;
  }

  async function fetchCatalog() {
    if (!client) return null;
    const { data, error } = await client
      .from('app_catalog')
      .select('data')
      .eq('id', 'main')
      .maybeSingle();
    if (error) throw error;
    return data?.data && typeof data.data === 'object' ? data.data : null;
  }

  async function saveCatalog(db) {
    if (!client || state.role !== 'admin') return false;
    const payload = {
      songs: Array.isArray(db?.songs) ? db.songs : [],
      ministers: Array.isArray(db?.ministers) ? db.ministers : [],
      types: Array.isArray(db?.types) ? db.types : [],
      categories: Array.isArray(db?.categories) ? db.categories : [],
      panelConfig: db?.panelConfig && typeof db.panelConfig === 'object' ? db.panelConfig : {},
      setlists: Array.isArray(db?.setlists) ? db.setlists : []
    };
    const { error } = await client
      .from('app_catalog')
      .upsert({ id: 'main', data: payload, updated_at: new Date().toISOString() });
    if (error) throw error;
    return true;
  }

  async function fetchUserPlaylists() {
    if (!client || !state.user) return null;
    const { data, error } = await client
      .from('user_playlists')
      .select('playlists')
      .eq('user_id', state.user.id)
      .maybeSingle();
    if (error) throw error;
    return Array.isArray(data?.playlists) ? data.playlists : null;
  }

  async function saveUserPlaylists(playlists) {
    if (!client || !state.user) return false;
    const { error } = await client
      .from('user_playlists')
      .upsert({
        user_id: state.user.id,
        playlists: Array.isArray(playlists) ? playlists : [],
        updated_at: new Date().toISOString()
      });
    if (error) throw error;
    return true;
  }

  window.AtrioCloud = {
    client,
    state,
    refreshSession,
    signIn,
    signUp,
    signOut,
    fetchCatalog,
    saveCatalog,
    fetchUserPlaylists,
    saveUserPlaylists,
    onAuthStateChange(cb) {
      if (!client) return;
      client.auth.onAuthStateChange(async (_event, session) => {
        await refreshSession(session || null);
        if (typeof cb === 'function') cb(state);
      });
    }
  };
})();