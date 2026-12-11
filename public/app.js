/* Painel C.O.R.E · P.C.E.R.J — frontend (JavaScript puro, sem build) */
(() => {
  'use strict';

  // ================= ESTADO =================
  const S = {
    me: null,
    view: 'home',
    contests: [],
    reasons: [],
    members: null,        // conscritos (novo concurso)
    extra: [],            // adicionados por ID
    newSel: new Set(),
    search: '',
    contestId: null,
    contest: null,
    tab: 'score',
    presence: [],
    selected: new Set(),
    expanded: new Set(),
    sort: 'name',
    filter: 'all',
    flash: new Map(),
    modal: null,
    connected: true,
    applyProgress: null,
    stamp: null,          // modo carimbo: { delta, reason }
    stamped: new Set(),   // quem já levou o carimbo atual
    stampLock: new Set(), // proteção contra clique duplo
    q: '',                // busca na pontuação
    groupFilter: '',
    metas: { ref: null, data: null, loading: false, error: null, tab: 'total', all: false, open: new Set() },
  };

  const $app = document.getElementById('app');
  const $modal = document.getElementById('modal-root');
  const $toasts = document.getElementById('toasts');
  let socket = null;

  // ================= UTILITÁRIOS =================
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtTime = (ms) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const fmtDate = (ms) => new Date(ms).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const fmtDay = (ms) => new Date(ms).toLocaleDateString('pt-BR');
  const signed = (n) => (n > 0 ? `+${n}` : `${n}`);
  const isAdmin = () => S.me?.role === 'admin';
  const isViewer = () => S.me?.role === 'viewer';   // só vê o 📊 Metas CORE
  const canMetas = () => Boolean(S.me?.canMetas);
  window.AVATAR_FALLBACK = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#222"/><circle cx="20" cy="16" r="7" fill="#555"/><path d="M6 36c2-8 8-11 14-11s12 3 14 11" fill="#555"/></svg>');
  const avatar = (url, size = 32) => `<img class="av" src="${esc(url || AVATAR_FALLBACK)}" width="${size}" height="${size}" alt="" loading="lazy" onerror="this.onerror=null;this.src=AVATAR_FALLBACK" />`;

  const STATUS = {
    active: ['Em andamento', 'live'],
    finished: ['Encerrado · aguardando decisão', 'warn'],
    applying: ['Aplicando no Discord…', 'warn'],
    published: ['Finalizado', 'ok'],
  };

  async function api(method, url, body) {
    const res = await fetch(`/api${url}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 || (res.status === 403 && !data.adminOnly)) {
      S.me = null;
      renderLogin(res.status === 403 ? 'sem-permissao' : null);
      throw new Error('unauthorized');
    }
    if (!res.ok) throw new Error(data.error || 'Erro inesperado.');
    return data;
  }

  async function run(fn, okMsg) {
    try {
      const r = await fn();
      if (okMsg) toast(okMsg, 'ok');
      return r ?? true;
    } catch (err) {
      if (err.message !== 'unauthorized') toast(err.message, 'err');
      return undefined;
    }
  }

  function toast(text, type = 'info') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = text;
    $toasts.appendChild(el);
    setTimeout(() => el.classList.add('hide'), 3800);
    setTimeout(() => el.remove(), 4300);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    toast('Copiado!', 'ok');
  }

  // ================= MODAIS =================
  function openModal(html, { wide = false, onClose } = {}) {
    $modal.innerHTML = `<div class="backdrop" data-close="1"><div class="modal ${wide ? 'wide' : ''}" role="dialog">${html}</div></div>`;
    S.modalOnClose = onClose;
    $modal.querySelector('[autofocus]')?.focus();
  }

  function closeModal() {
    $modal.innerHTML = '';
    S.modal = null;
    const cb = S.modalOnClose;
    S.modalOnClose = null;
    if (cb) cb();
  }

  $modal.addEventListener('mousedown', (e) => {
    if (e.target.dataset.close) closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if ($modal.innerHTML) closeModal();
    else if (S.stamp) stopStamp();
  });

  function confirmModal({ title, body, confirmText = 'Confirmar', danger = false }) {
    return new Promise((resolve) => {
      let answered = false;
      openModal(`
        <h3>${esc(title)}</h3>
        <div class="modal-body">${body}</div>
        <div class="modal-actions">
          <button class="btn ghost" data-c="0">Cancelar</button>
          <button class="btn ${danger ? 'danger' : 'primary'}" data-c="1" autofocus>${esc(confirmText)}</button>
        </div>`, { onClose: () => !answered && resolve(false) });
      $modal.querySelectorAll('[data-c]').forEach((b) => b.addEventListener('click', () => {
        answered = true;
        closeModal();
        resolve(b.dataset.c === '1');
      }));
    });
  }

  // ================= LOGIN =================
  function renderLogin(forced) {
    const erro = forced || new URLSearchParams(location.search).get('erro');
    const text = {
      'sem-permissao': 'Você não tem permissão para acessar o painel. O acesso é liberado pelo Comando da C.O.R.E.',
      login: 'Não foi possível concluir o login. Tente novamente.',
    }[erro];
    $app.innerHTML = `
      <div class="login">
        <div class="login-card">
          <div class="login-logo">🦅</div>
          <h1>C.O.R.E</h1>
          <p class="muted">Painel de Recrutamento · Polícia Civil · Revoada RJ</p>
          ${text ? `<div class="alert err">${esc(text)}</div>` : ''}
          <a class="btn discord" href="/auth/login">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M20.3 4.4A19.8 19.8 0 0 0 15.4 3l-.6 1.3a18.4 18.4 0 0 0-5.6 0L8.6 3a19.7 19.7 0 0 0-4.9 1.5C.6 9.1-.3 13.6.1 18.1a19.9 19.9 0 0 0 6 3l1.3-2a12.9 12.9 0 0 1-2-1l.5-.4a14.2 14.2 0 0 0 12.2 0l.5.4c-.6.4-1.3.7-2 1l1.3 2a19.8 19.8 0 0 0 6-3c.5-5.2-.9-9.7-3.6-13.7ZM8 15.4c-1.2 0-2.2-1.1-2.2-2.4S6.8 10.6 8 10.6s2.2 1.1 2.2 2.4-1 2.4-2.2 2.4Zm8 0c-1.2 0-2.2-1.1-2.2-2.4s1-2.4 2.2-2.4 2.2 1.1 2.2 2.4-1 2.4-2.2 2.4Z"/></svg>
            Entrar com Discord
          </a>
          <p class="muted small">Acesso exclusivo do Comando e dos instrutores da C.O.R.E.</p>
        </div>
      </div>`;
  }

  // ================= LAYOUT =================
  function header() {
    return `
      <header class="top">
        <a class="brand" href="#/">
          <span class="brand-ico">🦅</span>
          <span><b>C.O.R.E</b><small>P.C.E.R.J · Recrutamento</small></span>
        </a>
        <div class="top-right">
          <span class="conn ${S.connected ? 'ok' : 'bad'}">${S.connected ? '● ao vivo' : '● reconectando…'}</span>
          ${isViewer() ? '' : '<button class="btn ghost sm" data-action="reasons">🎯 Motivos</button>'}
          ${canMetas() ? `<a class="btn ghost sm ${S.view === 'metas' ? 'active' : ''}" href="#/metas">📊 Metas CORE</a>` : ''}
          ${isAdmin() ? `
            <button class="btn ghost sm" data-action="settings">⚙️ Configurações</button>
            <a class="btn ghost sm" href="/api/backup" title="Baixar uma cópia completa do banco de dados">💾 Backup</a>` : ''}
          <span class="me">${avatar(S.me.avatar, 28)} <span>${esc(S.me.name)}</span>
            <span class="role-badge ${S.me.role}">${isAdmin() ? 'Comando' : isViewer() ? 'Metas' : 'Instrutor'}</span></span>
          <a class="btn ghost sm" href="/auth/logout">Sair</a>
        </div>
      </header>`;
  }

  function render() {
    if (!S.me) return renderLogin();
    let body = '';
    if (S.view === 'home') body = viewHome();
    else if (S.view === 'new') body = viewNew();
    else if (S.view === 'contest') body = viewContest();
    else if (S.view === 'metas') body = viewMetas();
    $app.innerHTML = header() + `<main>${body}</main>`;
    if (S.view === 'new') setupNewView();
    if (S.view === 'metas' && canMetas() && !S.metas.data && !S.metas.loading && !S.metas.error) loadMetas();
    S.flash.clear();
  }

  // ================= HOME =================
  function viewHome() {
    const setup = isAdmin() && S.me.setupMissing?.length
      ? `<div class="alert warn">⚙️ Falta configurar: <b>${S.me.setupMissing.map(esc).join(', ')}</b>.
          <button class="btn sm" data-action="settings">Abrir configurações</button></div>` : '';
    const cards = S.contests.map((c) => {
      const [label, cls] = STATUS[c.status] || [c.status, ''];
      return `
        <a class="card contest-card" href="#/concurso/${c.id}">
          <div class="row between"><h3>${esc(c.name)}</h3><span class="badge ${cls}">${label}</span></div>
          <div class="muted small">Criado por ${esc(c.created_by_name)} · ${fmtDate(c.created_at)}</div>
          <div class="chips">
            <span>👥 ${c.participant_count} participantes</span>
            <span>🎯 mínimo ${c.min_points} pts</span>
            ${c.status === 'published' ? `<span>✅ ${c.approved_count} aprovados</span>` : ''}
          </div>
        </a>`;
    }).join('');
    return `
      ${setup}
      <div class="page-head">
        <div><h1>Concursos</h1><p class="muted">Selecione um concurso para avaliar${isAdmin() ? ' ou inicie um novo' : ''}.</p></div>
        ${isAdmin() ? '<a class="btn primary" href="#/novo">+ Novo concurso</a>' : ''}
      </div>
      ${cards ? `<div class="grid-cards">${cards}</div>` : `
        <div class="empty"><div class="empty-ico">📋</div><h3>Nenhum concurso ainda</h3>
        <p class="muted">${isAdmin() ? 'Clique em <b>Novo concurso</b> e selecione os Conscritos.' : 'Aguarde o Comando iniciar um concurso.'}</p></div>`}`;
  }

  // ================= NOVO CONCURSO =================
  function historyBadge(history) {
    if (!history?.length) return '';
    const last = history[0];
    const what = last.eliminated_reason ? 'Eliminado' : last.decision === 'approved' ? 'Aprovado' : 'Reprovado';
    const cls = last.decision === 'approved' && !last.eliminated_reason ? 'hist ok' : 'hist';
    const tip = history.map((h) => `${h.name} (${fmtDay(h.published_at)}): ${h.eliminated_reason ? 'Eliminado — ' + h.eliminated_reason : h.decision === 'approved' ? 'Aprovado' : 'Reprovado'} · ${h.points} pts`).join('\n');
    return `<span class="${cls}" title="${esc(tip)}">↺ ${what} em ${fmtDay(last.published_at)}${history.length > 1 ? ` (+${history.length - 1})` : ''}</span>`;
  }

  function viewNew() {
    if (!isAdmin()) return '<div class="alert err">Apenas o Comando pode criar concursos.</div>';
    const today = new Date().toLocaleDateString('pt-BR');
    return `
      <div class="page-head"><div>
        <a class="back" href="#/">← Voltar</a>
        <h1>Novo concurso</h1>
        <p class="muted">Selecione os membros com o cargo <b>Conscrito</b> que vão participar.</p>
      </div></div>
      <div class="card form-row">
        <label>Nome do concurso<input id="f-name" value="Recrutamento C.O.R.E ${esc(today)}" maxlength="80" /></label>
        <label>Pontuação inicial<input id="f-initial" type="number" value="${S.me.defaults.initial}" /></label>
        <label>Nota mínima<input id="f-min" type="number" value="${S.me.defaults.min}" /></label>
      </div>
      <div class="card">
        <div class="toolbar">
          <input id="member-search" class="search" placeholder="🔎 Buscar por nome…" />
          <button class="btn ghost sm" data-action="new-select-visible">Selecionar visíveis</button>
          <button class="btn ghost sm" data-action="new-clear">Limpar seleção</button>
          <button class="btn ghost sm" data-action="new-reload">↻ Atualizar lista</button>
          <button class="btn ghost sm" data-action="new-by-id">＋ Adicionar por ID</button>
        </div>
        <div id="member-grid" class="member-grid"><div class="muted pad">Carregando Conscritos…</div></div>
        <p class="hint">As 11 etapas do roteiro padrão são criadas automaticamente. Dá para ajustar depois em “Etapas”.</p>
      </div>
      <div class="sticky-bar"><span id="new-count"></span>
        <button class="btn primary lg" data-action="new-start">✅ Confirmar início do concurso</button></div>`;
  }

  function allNewMembers() {
    const map = new Map();
    for (const m of [...(S.members || []), ...S.extra]) map.set(m.id, m);
    return [...map.values()];
  }

  function filteredMembers() {
    const q = S.search.trim().toLowerCase();
    const list = allNewMembers();
    return q ? list.filter((m) => m.displayName.toLowerCase().includes(q) || m.username.toLowerCase().includes(q)) : list;
  }

  function setupNewView() {
    const search = document.getElementById('member-search');
    if (search) {
      search.value = S.search;
      search.addEventListener('input', (e) => { S.search = e.target.value; renderMemberGrid(); });
    }
    renderMemberGrid();
  }

  function renderMemberGrid() {
    const grid = document.getElementById('member-grid');
    const count = document.getElementById('new-count');
    if (count) count.innerHTML = `<b>${S.newSel.size}</b> selecionado(s)`;
    if (!grid) return;
    if (!S.members) return loadMembers();
    const list = filteredMembers();
    if (!allNewMembers().length) {
      grid.innerHTML = '<div class="muted pad">Nenhum membro com o cargo Conscrito. Use “Adicionar por ID” ou confira as configurações.</div>';
      return;
    }
    grid.innerHTML = list.map((m) => `
      <button class="member ${S.newSel.has(m.id) ? 'on' : ''}" data-action="new-toggle" data-id="${m.id}">
        ${avatar(m.avatar, 36)}
        <span class="member-txt"><b>${esc(m.displayName)}</b><small>@${esc(m.username)}</small>${historyBadge(m.history)}</span>
        <span class="check">${S.newSel.has(m.id) ? '✓' : ''}</span>
      </button>`).join('') || `<div class="muted pad">Ninguém encontrado com “${esc(S.search)}”.</div>`;
  }

  async function loadMembers(force) {
    if (S.loadingMembers) return;
    S.loadingMembers = true;
    const list = await run(() => api('GET', `/members${force ? '?fresh=1' : ''}`));
    S.loadingMembers = false;
    S.members = list || [];
    renderMemberGrid();
  }

  function openAddById(onAdd) {
    openModal(`
      <h3>Adicionar por ID do Discord</h3>
      <div class="modal-body">
        <p class="hint">Um ID por linha. A pessoa precisa estar no servidor da C.O.R.E.</p>
        <textarea id="ids" autofocus placeholder="284719305512345678"></textarea>
      </div>
      <div class="modal-actions"><button class="btn ghost" data-a="x">Cancelar</button><button class="btn primary" data-a="ok">Buscar e adicionar</button></div>`);
    $modal.querySelector('[data-a="x"]').addEventListener('click', closeModal);
    $modal.querySelector('[data-a="ok"]').addEventListener('click', async () => {
      const ids = $modal.querySelector('#ids').value.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
      if (!ids.length) return toast('Cole pelo menos um ID.', 'err');
      const res = await run(() => api('POST', '/members/resolve', { ids }));
      if (!res) return;
      const ok = res.filter((m) => !m.error);
      res.filter((m) => m.error).forEach((m) => toast(`${m.id}: ${m.error}`, 'err'));
      if (ok.length) {
        closeModal();
        onAdd(ok);
      }
    });
  }

  async function startContest() {
    const name = document.getElementById('f-name').value.trim();
    const initialPoints = Number(document.getElementById('f-initial').value);
    const minPoints = Number(document.getElementById('f-min').value);
    if (!S.newSel.size) return toast('Selecione pelo menos um participante.', 'err');
    const chosen = allNewMembers().filter((m) => S.newSel.has(m.id));
    const ok = await confirmModal({
      title: 'Confirmar início do concurso?',
      body: `<p><b>${esc(name)}</b> · ${chosen.length} participantes · começam com <b>${initialPoints} pts</b> · mínimo <b>${minPoints} pts</b></p>
        <div class="name-list">${chosen.map((m) => esc(m.displayName)).join('<br>')}</div>`,
      confirmText: 'Iniciar concurso',
    });
    if (!ok) return;
    const r = await run(() => api('POST', '/contests', { name, initialPoints, minPoints, memberIds: [...S.newSel] }), 'Concurso iniciado!');
    if (r) {
      S.newSel.clear();
      S.extra = [];
      location.hash = `#/concurso/${r.id}`;
    }
  }

  // ================= CONCURSO =================
  const stageById = (id) => S.contest?.stages.find((s) => s.id === id);
  const groupById = (id) => S.contest?.groups.find((g) => g.id === id);
  const notesOf = (pid) => S.contest.notes.filter((n) => n.participant_id === pid);

  function viewContest() {
    const st = S.contest;
    if (!st) return '<div class="muted pad">Carregando concurso…</div>';
    const c = st.contest;
    const [label, cls] = STATUS[c.status] || [c.status, ''];
    const ps = st.participants;
    const active = ps.filter((p) => !p.eliminated_at);
    const above = active.filter((p) => p.points >= c.min_points).length;
    const avg = active.length ? Math.round(active.reduce((s, p) => s + p.points, 0) / active.length) : 0;
    const present = ps.filter((p) => p.present === 1).length;
    const elim = ps.length - active.length;

    let actions = '';
    if (isAdmin()) {
      if (c.status === 'active') actions = `<button class="btn ghost sm" data-action="add-participants">+ Participante</button>
        <button class="btn warn" data-action="finish">🏁 Encerrar concurso</button>`;
      if (c.status === 'finished') actions = `<button class="btn ghost sm" data-action="refresh-names" title="Busca os apelidos atuais no Discord">↻ Nomes do Discord</button>
        <button class="btn ghost sm" data-action="reopen">↺ Reabrir avaliação</button>`;
      if (c.status !== 'applying') actions += '<button class="btn ghost sm danger-text" data-action="delete-contest">Apagar</button>';
    }
    actions += `<a class="btn ghost sm" href="/api/contests/${c.id}/export.csv">📊 Planilha</a>`;

    const presence = S.presence.map((u) => `<span class="presence-user" title="${esc(u.name)}">${avatar(u.avatar, 26)}</span>`).join('');

    let content;
    if (c.status === 'active') content = stageBar(st) + tabs() + (S.tab === 'attendance' ? tabAttendance(st) : S.tab === 'groups' ? tabGroups(st) : tabScore(st));
    else if (c.status === 'finished') content = viewDecision(st);
    else if (c.status === 'applying') content = viewApplying();
    else content = viewPublished(st);

    return `
      <div class="page-head">
        <div>
          <a class="back" href="#/">← Concursos</a>
          <h1>${esc(c.name)} <span class="badge ${cls}">${label}</span></h1>
          <p class="muted small">Iniciado por ${esc(c.created_by_name)} · ${fmtDate(c.created_at)}${c.published_at ? ` · finalizado por ${esc(c.published_by)} em ${fmtDate(c.published_at)}` : ''}</p>
        </div>
        <div class="head-actions">
          <div class="presence" title="Instrutores nesta tela agora">${presence}<small>${S.presence.length} online</small></div>
          ${actions}
        </div>
      </div>
      <div class="stats">
        <div class="stat"><small>Participantes</small><b>${ps.length}</b></div>
        <div class="stat"><small>Presentes</small><b>${present}<span class="of">/${ps.length}</span></b></div>
        <div class="stat"><small>Média</small><b>${avg}</b></div>
        <div class="stat ok"><small>Acima do mínimo</small><b>${above}</b></div>
        <div class="stat bad"><small>Abaixo do mínimo</small><b>${active.length - above}</b></div>
        <div class="stat bad"><small>Eliminados</small><b>${elim}</b></div>
      </div>
      ${content}`;
  }

  function stageBar(st) {
    const cur = stageById(st.contest.current_stage_id);
    return `
      <div class="stage-bar card">
        <span class="stage-label">📍 Etapa atual</span>
        <select data-change="current-stage" class="stage-select">
          ${st.stages.map((s) => `<option value="${s.id}" ${s.id === cur?.id ? 'selected' : ''}>${s.time_label ? s.time_label + ' · ' : ''}${esc(s.name)}</option>`).join('')}
        </select>
        <span class="muted small">Os pontos lançados vão para esta etapa. Todos os instrutores veem a mudança.</span>
        <div class="spacer"></div>
        ${isAdmin() ? '<button class="btn ghost sm" data-action="stages">✏️ Etapas</button>' : ''}
      </div>`;
  }

  function tabs() {
    const t = (k, label) => `<button class="${S.tab === k ? 'on' : ''}" data-action="tab" data-t="${k}">${label}</button>`;
    return `<div class="tabs main-tabs">${t('score', '📊 Pontuação')}${t('attendance', '📋 Chamada')}${t('groups', '👥 Grupos')}</div>`;
  }

  function sortedParticipants(list) {
    const arr = [...list];
    const byName = (a, b) => a.display_name.localeCompare(b.display_name, 'pt-BR', { numeric: true });
    if (S.sort === 'points') arr.sort((a, b) => b.points - a.points || byName(a, b));
    else if (S.sort === 'points-asc') arr.sort((a, b) => a.points - b.points || byName(a, b));
    else arr.sort(byName);
    // eliminados sempre no fim
    arr.sort((a, b) => (a.eliminated_at ? 1 : 0) - (b.eliminated_at ? 1 : 0));
    return arr;
  }

  function sortSelect() {
    return `<select data-change="sort" class="sm-select">
      <option value="name" ${S.sort === 'name' ? 'selected' : ''}>Ordenar: nome</option>
      <option value="points" ${S.sort === 'points' ? 'selected' : ''}>Ordenar: maior pontuação</option>
      <option value="points-asc" ${S.sort === 'points-asc' ? 'selected' : ''}>Ordenar: menor pontuação</option>
    </select>`;
  }

  function badges(p) {
    const out = [];
    const g = groupById(p.group_id);
    if (g) out.push(`<span class="chip group">${esc(g.name)}</span>`);
    if (p.present === 0) out.push('<span class="chip bad">Faltou</span>');
    if (p.present === null && S.contest.contest.status === 'active') out.push('<span class="chip muted-chip">Sem chamada</span>');
    const n = notesOf(p.id).length;
    if (n) out.push(`<span class="chip notes-chip">💬 ${n}</span>`);
    const h = historyBadge(p.history);
    if (h) out.push(h);
    return out.join('');
  }

  function pointsBar(p, c) {
    const max = Math.max(c.initial_points, 1);
    const pct = Math.max(0, Math.min(100, (p.points / max) * 100));
    const minPct = Math.max(0, Math.min(100, (c.min_points / max) * 100));
    return `<div class="bar"><div class="fill ${p.points >= c.min_points ? 'ok' : 'bad'}" style="width:${pct}%"></div><div class="min-mark" style="left:${minPct}%"></div></div>`;
  }

  // ---------- Lançar pontos (usado pelo carimbo e pela janela do recruta) ----------
  const reasonsFor = (stageId) => {
    const key = stageById(stageId)?.key || 'geral';
    return S.reasons.filter((r) => r.stage_key === key || r.stage_key === 'geral');
  };

  async function launch({ pids, groupId, delta, reason, stageId, who }) {
    const body = { delta, reason, stageId, ...(groupId ? { groupId } : { participantIds: pids }) };
    const r = await run(() => api('POST', `/contests/${S.contestId}/points`, body));
    if (!r || r === true) return null;
    const alvo = who || (r.count > 1 ? `${r.count} recrutas` : '');
    toastUndo(`${signed(delta)} ${alvo ? 'em ' + alvo + ' · ' : ''}${reason}`, delta > 0 ? 'ok' : 'down', r.eventIds || []);
    return r;
  }

  /** Aviso com botão "Desfazer" por alguns segundos. */
  function toastUndo(text, type, eventIds) {
    const el = document.createElement('div');
    el.className = `toast undo-toast ${type}`;
    el.innerHTML = `<span>${esc(text)}</span>${eventIds.length ? '<button class="toast-undo">↶ Desfazer</button>' : ''}`;
    $toasts.appendChild(el);
    const kill = () => { el.classList.add('hide'); setTimeout(() => el.remove(), 400); };
    const timer = setTimeout(kill, 7000);
    el.querySelector('.toast-undo')?.addEventListener('click', async () => {
      clearTimeout(timer);
      el.querySelector('.toast-undo').disabled = true;
      for (const id of eventIds) await run(() => api('POST', `/contests/${S.contestId}/events/${id}/undo`));
      kill();
      toast('Lançamento desfeito.', 'ok');
    });
  }

  // ---------- Modo carimbo ----------
  function stampBar(st) {
    const stage = stageById(st.contest.current_stage_id);
    if (S.stamp) {
      const s = S.stamp;
      return `
        <div class="stamp-bar active ${s.delta > 0 ? 'up' : 'down'}">
          <span class="stamp-ico">🎯</span>
          <div class="stamp-txt">
            <b>Carimbando:</b> <span class="stamp-chip ${s.delta > 0 ? 'up' : 'down'} on">${signed(s.delta)} ${esc(s.reason)}</span>
            <div class="small">Agora <b>clique em cada recruta</b> que levou. ${S.stamped.size ? `<span class="ok-text">✓ ${S.stamped.size} aplicado(s)</span>` : ''} <span class="muted">· 📍 ${esc(stage?.name || '')}</span></div>
          </div>
          <button class="btn ghost sm" data-action="stamp-change">Trocar motivo</button>
          <button class="btn sm" data-action="stamp-stop">✖ Parar <span class="kbd">Esc</span></button>
        </div>`;
    }
    const list = reasonsFor(st.contest.current_stage_id);
    const chip = (r) => `<button class="stamp-chip ${r.delta > 0 ? 'up' : 'down'}" data-action="stamp-pick" data-rid="${r.id}">${signed(r.delta)} ${esc(r.label)}</button>`;
    return `
      <div class="stamp-bar">
        <div class="stamp-head"><span class="stamp-ico">🎯</span><div><b>Modo carimbo</b>
          <div class="small muted">Escolha um motivo e depois clique em todos os recrutas que levaram. Ideal quando o mesmo erro acontece com várias pessoas.</div></div></div>
        <div class="stamp-chips">
          ${list.filter((r) => r.delta < 0).map(chip).join('')}
          <span class="chip-sep"></span>
          ${list.filter((r) => r.delta > 0).map(chip).join('')}
          <button class="stamp-chip other" data-action="stamp-custom">✏️ Outro…</button>
        </div>
      </div>`;
  }

  async function stampApply(pid, rowEl) {
    if (!S.stamp || S.stampLock.has(pid)) return;
    const p = S.contest.participants.find((x) => x.id === pid);
    if (!p || p.eliminated_at) return toast('Eliminado não recebe pontos.', 'err');
    S.stampLock.add(pid);
    rowEl?.classList.add('stamping');
    const r = await launch({ pids: [pid], delta: S.stamp.delta, reason: S.stamp.reason, stageId: S.contest.contest.current_stage_id, who: shortName(p.display_name) });
    if (r) S.stamped.add(pid);
    setTimeout(() => { S.stampLock.delete(pid); }, 1200);
    render();
  }

  function stopStamp() {
    S.stamp = null;
    S.stamped.clear();
    render();
  }

  function openStampCustom() {
    openModal(`
      <h3>✏️ Carimbo com outro motivo</h3>
      <form id="sc-form" class="modal-body custom">
        <div class="seg sign"><button type="button" class="on bad" data-sign="-1">− Tirar</button><button type="button" data-sign="1">+ Dar</button></div>
        <input id="sc-value" type="number" min="1" placeholder="Pontos" required autofocus />
        <input id="sc-reason" placeholder="Motivo" maxlength="200" required style="flex:1" />
        <button class="btn primary" type="submit">Usar no carimbo</button>
      </form>`);
    let sign = -1;
    $modal.querySelectorAll('[data-sign]').forEach((b) => b.addEventListener('click', () => {
      sign = Number(b.dataset.sign);
      $modal.querySelectorAll('[data-sign]').forEach((x) => (x.className = ''));
      b.className = `on ${sign > 0 ? 'ok' : 'bad'}`;
    }));
    $modal.querySelector('#sc-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = Math.abs(Number($modal.querySelector('#sc-value').value));
      const reason = $modal.querySelector('#sc-reason').value.trim();
      if (!v || !reason) return;
      S.stamp = { delta: sign * v, reason };
      S.stamped.clear();
      closeModal();
      render();
    });
  }

  const shortName = (n) => String(n).replace(/^\s*\[.*?\]\s*/, '').replace(/\s*\|.*$/, '').trim() || n;

  // ---------- Aba Pontuação ----------
  function visibleScoreRows(ps) {
    const q = S.q.trim().toLowerCase();
    return ps.filter((p) => (!q || p.display_name.toLowerCase().includes(q))
      && (!S.groupFilter || String(p.group_id || '') === S.groupFilter));
  }

  function tabScore(st) {
    const c = st.contest;
    const all = sortedParticipants(st.participants);
    const ps = visibleScoreRows(all);
    const selectable = ps.filter((p) => !p.eliminated_at);
    const allSel = selectable.length && selectable.every((p) => S.selected.has(p.id));
    const stamping = !!S.stamp;
    const rows = ps.map((p) => {
      const elim = !!p.eliminated_at;
      const fl = S.flash.get(p.id);
      const done = S.stamped.has(p.id);
      return `
        <tr class="${S.selected.has(p.id) ? 'sel' : ''} ${fl ? 'flash-' + fl : ''} ${elim ? 'elim' : ''} ${stamping && !elim ? 'stampable' : ''} ${done ? 'stamped' : ''}"
            data-action="${stamping ? 'stamp-apply' : 'open-points'}" data-pid="${p.id}">
          <td class="chk" ${elim || stamping ? '' : `data-action="toggle-sel" data-pid="${p.id}"`}>${elim || stamping ? '' : `<input type="checkbox" ${S.selected.has(p.id) ? 'checked' : ''} tabindex="-1" />`}</td>
          <td class="num">${all.indexOf(p) + 1}</td>
          <td><div class="who">${avatar(p.avatar)}<span><b>${esc(p.display_name)}</b>
            <span class="badges">${elim ? `<span class="chip bad">⛔ Eliminado · ${esc(p.eliminated_reason)}</span>` : ''}${done ? '<span class="chip ok-chip">✓ carimbado</span>' : ''}${badges(p)}</span></span></div></td>
          <td class="pts-cell"><div class="pts ${p.points >= c.min_points ? 'ok' : 'bad'}">${p.points}</div>${pointsBar(p, c)}</td>
          <td class="quick">${stamping && !elim
            ? `<button class="btn sm stamp-btn ${S.stamp.delta > 0 ? 'up' : 'down'}" data-action="stamp-apply" data-pid="${p.id}">${signed(S.stamp.delta)}</button>`
            : `<button class="btn sm" data-action="open-points" data-pid="${p.id}">${elim ? 'Ver' : 'Pontuar'}</button>`}</td>
        </tr>`;
    }).join('');

    return `
      ${stampBar(st)}
      <div class="split">
        <section class="card table-card ${stamping ? 'stamp-mode' : ''}">
          <div class="toolbar">
            <input id="score-search" class="search" placeholder="🔎 Buscar recruta…" value="${esc(S.q)}" />
            ${st.groups.length ? `<select data-change="group-filter" class="sm-select">
              <option value="">Todos os grupos</option>
              ${st.groups.map((g) => `<option value="${g.id}" ${S.groupFilter === String(g.id) ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}
            </select>` : ''}
            <div class="spacer"></div>${sortSelect()}
          </div>
          <p class="hint">${stamping ? '🎯 <b>Modo carimbo ligado:</b> cada clique em um recruta aplica o motivo escolhido.' : 'Clique em um recruta para pontuar ou anotar. Para vários de uma vez, use o <b>modo carimbo</b> acima ou marque as caixinhas.'}</p>
          <table class="table">
            <thead><tr><th class="chk" ${stamping ? '' : 'data-action="toggle-all"'}>${stamping ? '' : `<input type="checkbox" ${allSel ? 'checked' : ''} tabindex="-1" />`}</th>
              <th>#</th><th>Recruta</th><th>Pontos</th><th></th></tr></thead>
            <tbody>${rows || '<tr><td colspan="5" class="muted pad">Ninguém encontrado.</td></tr>'}</tbody>
          </table>
        </section>
        <aside class="card feed">
          <h3>📡 Lançamentos ao vivo</h3>
          <div class="feed-list">${feedItems(st.events.slice(0, 200), true)}</div>
        </aside>
      </div>
      ${S.selected.size && !stamping ? `
        <div class="sticky-bar">
          <span><b>${S.selected.size}</b> selecionado(s)</span>
          <button class="btn ghost" data-action="clear-sel">Limpar</button>
          ${st.groups.length ? `<select data-change="bulk-group" class="sm-select"><option value="">Mover para grupo…</option>
            ${st.groups.map((g) => `<option value="${g.id}">${esc(g.name)}</option>`).join('')}<option value="0">Sem grupo</option></select>` : ''}
          <button class="btn primary lg" data-action="open-points-selected">Pontuar selecionados</button>
        </div>` : ''}`;
  }

  function feedItems(events, canUndo) {
    if (!events.length) return '<div class="muted small pad">Nenhum lançamento ainda.</div>';
    return events.map((e) => {
      const mine = e.instructor_id === S.me.id;
      return `
        <div class="ev ${e.undone_by_name ? 'undone' : ''}">
          <span class="ev-delta ${e.delta > 0 ? 'up' : 'down'}">${signed(e.delta)}</span>
          <div class="ev-body">
            <div><b>${esc(e.participant_name)}</b> · ${esc(e.reason)}${e.group_name ? ` <span class="chip group">${esc(e.group_name)}</span>` : ''}</div>
            <small class="muted">${e.stage_name ? `📍 ${esc(e.stage_name)} · ` : ''}${esc(e.instructor_name)} · ${fmtTime(e.created_at)}${e.undone_by_name ? ` · desfeito por ${esc(e.undone_by_name)}` : ''}</small>
          </div>
          ${canUndo && !e.undone_by_name && (mine || isAdmin()) ? `<button class="icon-btn" title="Desfazer" data-action="undo" data-eid="${e.id}">↶</button>` : ''}
        </div>`;
    }).join('');
  }

  // ---------- Aba Chamada ----------
  function tabAttendance(st) {
    const ps = sortedParticipants(st.participants);
    const pres = ps.filter((p) => p.present === 1).length;
    const abs = ps.filter((p) => p.present === 0).length;
    const terms = ps.filter((p) => p.term_signed).length;
    const rows = ps.map((p) => `
      <tr class="${p.eliminated_at ? 'elim' : ''}">
        <td><div class="who">${avatar(p.avatar)}<span><b>${esc(p.display_name)}</b>${p.eliminated_at ? '<span class="badges"><span class="chip bad">⛔ Eliminado</span></span>' : ''}</span></div></td>
        <td><div class="seg">
          <button class="${p.present === 1 ? 'on ok' : ''}" data-action="presence" data-pid="${p.id}" data-v="1">✅ Presente</button>
          <button class="${p.present === 0 ? 'on bad' : ''}" data-action="presence" data-pid="${p.id}" data-v="0">❌ Faltou</button>
        </div></td>
        <td><button class="btn sm ${p.term_signed ? 'ok-btn' : 'ghost'}" data-action="term" data-pid="${p.id}" data-v="${p.term_signed ? 0 : 1}">
          ${p.term_signed ? '✍️ Termo assinado' : '✍️ Marcar termo'}</button></td>
      </tr>`).join('');
    return `
      <section class="card table-card">
        <div class="toolbar">
          <span>✅ <b>${pres}</b> presentes · ❌ <b>${abs}</b> faltas · ⏳ <b>${ps.length - pres - abs}</b> sem chamada · ✍️ <b>${terms}</b> termos</span>
          <div class="spacer"></div>
          <button class="btn ghost sm" data-action="presence-all">Marcar todos sem chamada como presentes</button>
          <button class="btn ghost sm" data-action="term-all">Marcar termo de todos os presentes</button>
        </div>
        <table class="table plain"><thead><tr><th>Participante</th><th>Presença (14:10)</th><th>Termo (14:40)</th></tr></thead>
          <tbody>${rows}</tbody></table>
      </section>`;
  }

  // ---------- Aba Grupos ----------
  function tabGroups(st) {
    const ps = sortedParticipants(st.participants);
    const cards = st.groups.map((g) => {
      const members = ps.filter((p) => p.group_id === g.id);
      const total = members.filter((p) => !p.eliminated_at);
      const avg = total.length ? Math.round(total.reduce((s, p) => s + p.points, 0) / total.length) : 0;
      return `
        <div class="card group-card">
          <div class="row between">
            <h3>${esc(g.name)} <span class="muted small">· ${members.length} membros · média ${avg}</span></h3>
            <div class="row">
              <button class="icon-btn" title="Renomear" data-action="group-rename" data-gid="${g.id}">✏️</button>
              <button class="icon-btn" title="Apagar grupo" data-action="group-delete" data-gid="${g.id}">✕</button>
            </div>
          </div>
          <div class="name-chips">${members.map((p) => `<span class="${p.eliminated_at ? 'strike' : ''}">${esc(p.display_name)} <b>${p.points}</b></span>`).join('') || '<span class="muted small">Sem membros</span>'}</div>
          <button class="btn primary sm" style="margin-top:12px" data-action="group-points" data-gid="${g.id}" ${total.length ? '' : 'disabled'}>🎯 Lançar pontos para o grupo</button>
        </div>`;
    }).join('');
    const rows = ps.map((p) => `
      <tr class="${p.eliminated_at ? 'elim' : ''}">
        <td><div class="who">${avatar(p.avatar)}<b>${esc(p.display_name)}</b></div></td>
        <td><select data-change="group" data-pid="${p.id}" class="sm-select">
          <option value="">— Sem grupo —</option>
          ${st.groups.map((g) => `<option value="${g.id}" ${p.group_id === g.id ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}
        </select></td>
      </tr>`).join('');
    return `
      <div class="card toolbar-card">
        <form id="group-form" class="row wrap">
          <input id="group-name" placeholder="Nome do grupo (ex: Grupo A · Blindado 1)" maxlength="40" style="flex:1;min-width:220px" />
          <button class="btn primary" type="submit">+ Criar grupo</button>
        </form>
        <p class="hint">Use grupos nas avaliações em equipe (Banco Central, Paleto). Os pontos lançados no grupo vão para todos os membros ativos.</p>
      </div>
      <div class="group-grid">${cards || '<div class="muted pad">Nenhum grupo criado.</div>'}</div>
      <section class="card table-card"><h3 style="margin:4px 4px 10px">Distribuição</h3>
        <table class="table plain"><tbody>${rows}</tbody></table></section>`;
  }

  // ---------- Janela do recruta (abas: Pontuar · Observações · Histórico) ----------
  function openPointsModal({ pids = [], groupId = null }) {
    const st = S.contest;
    if (!st) return;
    const c = st.contest;
    const canScore = c.status === 'active';
    const single = pids.length === 1 && !groupId ? st.participants.find((p) => p.id === pids[0]) : null;
    const elim = single?.eliminated_at;
    const startTab = canScore && !elim ? 'score' : 'notes';
    S.modal = { type: 'points', pids, groupId, tab: single ? startTab : 'score', stageId: c.current_stage_id };

    openModal(`
      <div id="pm-head"></div>
      ${single ? `<div class="tabs pm-tabs" id="pm-tabs"></div>` : ''}
      <div class="modal-body">
        <div class="pm-tab" data-tab="score">
          ${canScore && !elim ? `
            <div class="pm-stage" id="pm-stage"></div>
            <div id="pm-done"></div>
            <div class="pm-cols">
              <div><h4 class="col-title down">🔴 Tirar pontos</h4><div class="reasons col" id="pm-neg"></div></div>
              <div><h4 class="col-title up">🟢 Dar pontos</h4><div class="reasons col" id="pm-pos"></div></div>
            </div>
            <details class="pm-custom"><summary>✏️ Outro valor ou motivo</summary>
              <form id="pm-custom" class="custom">
                <div class="seg sign"><button type="button" class="on bad" data-sign="-1">− Tirar</button><button type="button" data-sign="1">+ Dar</button></div>
                <input id="pm-value" type="number" min="1" placeholder="Pontos" required />
                <input id="pm-reason" placeholder="Motivo" maxlength="200" required />
                <button class="btn primary" type="submit">Lançar</button>
              </form>
            </details>` : '<p class="muted small">Este recruta não recebe mais pontos.</p>'}
        </div>
        ${single ? `
          <div class="pm-tab" data-tab="notes">
            <form id="pm-note" class="custom">
              <input id="pm-note-text" placeholder="Ex: boa liderança, nervoso na abordagem…" maxlength="1000" style="flex:1" />
              <button class="btn" type="submit">Anotar</button>
            </form>
            <div id="pm-notes"></div>
          </div>
          <div class="pm-tab" data-tab="hist"><div id="pm-history"></div></div>` : ''}
      </div>
      <div class="modal-actions">
        ${single && isAdmin() && c.status !== 'published' && c.status !== 'applying' ? (elim
          ? '<button class="btn ok-btn" data-pm="unelim">↺ Desfazer eliminação</button>'
          : '<button class="btn danger" data-pm="elim">⛔ Eliminar</button>') : ''}
        ${single && isAdmin() && c.status === 'active' ? '<button class="btn ghost danger-text" data-pm="remove">Remover do concurso</button>' : ''}
        <div class="spacer"></div>
        <button class="btn primary" data-pm="close">Fechar</button>
      </div>`, { wide: true });

    const root = $modal;
    let sign = -1;
    const who = single ? shortName(single.display_name) : groupId ? groupById(groupId)?.name : null;

    const flashDone = (delta, reason) => {
      const box = root.querySelector('#pm-done');
      if (!box) return;
      box.innerHTML = `<div class="done-banner ${delta > 0 ? 'up' : 'down'}">✅ <b>${signed(delta)}</b> aplicado · ${esc(reason)}</div>`;
      clearTimeout(S.doneTimer);
      S.doneTimer = setTimeout(() => { box.innerHTML = ''; }, 4000);
    };
    const lockButtons = (pressed) => {
      root.querySelectorAll('.reason').forEach((b) => { b.disabled = true; });
      pressed?.classList.add('pressed');
      setTimeout(() => {
        root.querySelectorAll('.reason').forEach((b) => { b.disabled = false; b.classList.remove('pressed'); });
      }, 1200);
    };
    const apply = async (delta, reason, btn) => {
      lockButtons(btn);
      const r = await launch({ pids, groupId, delta, reason, stageId: S.modal.stageId, who });
      if (r) flashDone(delta, reason);
      return !!r;
    };

    S.modal.drawReasons = () => {
      const neg = root.querySelector('#pm-neg');
      if (!neg) return;
      const list = reasonsFor(S.modal.stageId);
      const btn = (r) => `<button class="reason ${r.delta > 0 ? 'up' : 'down'}" data-reason="${r.id}"><b>${signed(r.delta)}</b> ${esc(r.label)}</button>`;
      neg.innerHTML = list.filter((r) => r.delta < 0).map(btn).join('') || '<span class="muted small">Nenhum motivo.</span>';
      root.querySelector('#pm-pos').innerHTML = list.filter((r) => r.delta > 0).map(btn).join('') || '<span class="muted small">Nenhum motivo.</span>';
      root.querySelectorAll('[data-reason]').forEach((b) => b.addEventListener('click', () => {
        const r = S.reasons.find((x) => x.id === Number(b.dataset.reason));
        if (r) apply(r.delta, r.label, b);
      }));
      const stage = stageById(S.modal.stageId);
      root.querySelector('#pm-stage').innerHTML = `📍 Etapa: <b>${esc(stage?.name || 'Sem etapa')}</b>
        <button type="button" class="link-btn" id="pm-stage-change">trocar</button>
        <select id="pm-stage-sel" class="hidden">${st.stages.map((s) => `<option value="${s.id}" ${s.id === S.modal.stageId ? 'selected' : ''}>${s.time_label ? s.time_label + ' · ' : ''}${esc(s.name)}</option>`).join('')}</select>`;
      root.querySelector('#pm-stage-change').addEventListener('click', () => {
        root.querySelector('#pm-stage-sel').classList.remove('hidden');
        root.querySelector('#pm-stage-change').classList.add('hidden');
      });
      root.querySelector('#pm-stage-sel').addEventListener('change', (e) => {
        S.modal.stageId = Number(e.target.value);
        S.modal.drawReasons();
      });
    };
    S.modal.drawReasons();

    root.querySelectorAll('[data-sign]').forEach((b) => b.addEventListener('click', () => {
      sign = Number(b.dataset.sign);
      root.querySelectorAll('[data-sign]').forEach((x) => (x.className = ''));
      b.className = `on ${sign > 0 ? 'ok' : 'bad'}`;
    }));
    root.querySelector('#pm-custom')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const v = Math.abs(Number(root.querySelector('#pm-value').value));
      const reason = root.querySelector('#pm-reason').value.trim();
      if (!v || !reason) return;
      if (await apply(sign * v, reason, null)) {
        root.querySelector('#pm-value').value = '';
        root.querySelector('#pm-reason').value = '';
      }
    });
    root.querySelector('#pm-note')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = root.querySelector('#pm-note-text');
      const text = input.value.trim();
      if (!text) return;
      if (await run(() => api('POST', `/contests/${S.contestId}/notes`, { participantId: single.id, text }), 'Observação salva.')) input.value = '';
    });
    root.querySelector('[data-pm="close"]').addEventListener('click', closeModal);
    root.querySelector('[data-pm="elim"]')?.addEventListener('click', () => openEliminate(single));
    root.querySelector('[data-pm="unelim"]')?.addEventListener('click', async () => {
      if (await run(() => api('POST', `/contests/${S.contestId}/participants/${single.id}/uneliminate`), 'Eliminação desfeita.')) closeModal();
    });
    root.querySelector('[data-pm="remove"]')?.addEventListener('click', () => removeParticipant(single));
    root.querySelector('#pm-tabs')?.addEventListener('click', (e) => {
      const b = e.target.closest('[data-t]');
      if (!b) return;
      S.modal.tab = b.dataset.t;
      updatePointsModal();
    });
    updatePointsModal();
  }

  function updatePointsModal() {
    if (S.modal?.type !== 'points' || !S.contest) return;
    const st = S.contest;
    const c = st.contest;
    const { pids, groupId } = S.modal;
    const head = $modal.querySelector('#pm-head');
    if (!head) return;

    $modal.querySelectorAll('.pm-tab').forEach((t) => t.classList.toggle('hidden', t.dataset.tab !== S.modal.tab));

    if (groupId) {
      const g = groupById(groupId);
      if (!g) return closeModal();
      const members = st.participants.filter((p) => p.group_id === g.id && !p.eliminated_at);
      head.innerHTML = `<h3>👥 ${esc(g.name)}</h3><p class="muted small">Cada clique vale para os ${members.length} membros ativos do grupo.</p>
        <div class="name-chips">${members.map((p) => `<span>${esc(p.display_name)} <b>${p.points}</b></span>`).join('')}</div>`;
      return;
    }
    const ps = st.participants.filter((p) => pids.includes(p.id));
    if (!ps.length) return closeModal();
    if (ps.length > 1) {
      head.innerHTML = `<h3>Pontuar ${ps.length} recrutas</h3><p class="muted small">Cada clique vale para todos abaixo.</p>
        <div class="name-chips">${ps.map((p) => `<span>${esc(p.display_name)} <b>${p.points}</b></span>`).join('')}</div>`;
      return;
    }
    const p = ps[0];
    const g = groupById(p.group_id);
    head.innerHTML = `
      <div class="pm-head">
        ${avatar(p.avatar, 48)}
        <div><h3>${esc(p.display_name)}</h3>
          <small class="muted">mínimo para aprovação: ${c.min_points} pts${g ? ` · ${esc(g.name)}` : ''}${p.present === 0 ? ' · faltou' : ''}</small>
          ${p.eliminated_at ? `<div class="alert err small">⛔ Eliminado por ${esc(p.eliminated_by)}: ${esc(p.eliminated_reason)}</div>` : ''}
          ${p.history?.length ? `<div class="small">${historyBadge(p.history)}</div>` : ''}
        </div>
        <div class="pts xl ${p.points >= c.min_points ? 'ok' : 'bad'}">${p.points}</div>
      </div>
      ${stageBreakdown(p)}`;

    const notes = notesOf(p.id);
    const evs = st.events.filter((e) => e.participant_id === p.id);
    const tabsEl = $modal.querySelector('#pm-tabs');
    if (tabsEl) {
      const t = (k, label) => `<button class="${S.modal.tab === k ? 'on' : ''}" data-t="${k}">${label}</button>`;
      tabsEl.innerHTML = (c.status === 'active' && !p.eliminated_at ? t('score', '🎯 Pontuar') : '')
        + t('notes', `💬 Observações (${notes.length})`) + t('hist', `📜 Histórico (${evs.length})`);
    }
    const notesBox = $modal.querySelector('#pm-notes');
    if (notesBox) {
      notesBox.innerHTML = notes.map((n) => `
        <div class="note"><div><b>${esc(n.author_name)}</b> <small class="muted">${fmtTime(n.created_at)}</small><div>${esc(n.text)}</div></div>
          ${(n.author_id === S.me.id || isAdmin()) && c.status !== 'published' ? `<button class="icon-btn" data-del-note="${n.id}" title="Apagar">✕</button>` : ''}</div>`).join('')
        || '<div class="muted small pad">Nenhuma observação ainda.</div>';
      notesBox.querySelectorAll('[data-del-note]').forEach((b) => b.addEventListener('click', () => run(() => api('DELETE', `/contests/${S.contestId}/notes/${b.dataset.delNote}`))));
    }
    const hist = $modal.querySelector('#pm-history');
    if (hist) {
      hist.innerHTML = `<div class="feed-list compact tall">${feedItems(evs, c.status === 'active')}</div>`;
      hist.querySelectorAll('[data-action="undo"]').forEach((b) => b.addEventListener('click', () => undo(Number(b.dataset.eid))));
    }
  }

  function stageBreakdown(p) {
    const t = S.contest.totals?.[p.id] || {};
    const items = S.contest.stages.filter((s) => t[s.id]).map((s) => `<span class="${t[s.id] > 0 ? 'up' : 'down'}">${esc(s.name)} <b>${signed(t[s.id])}</b></span>`);
    if (t.none) items.push(`<span class="${t.none > 0 ? 'up' : 'down'}">Sem etapa <b>${signed(t.none)}</b></span>`);
    return items.length ? `<div class="breakdown">${items.join('')}</div>` : '';
  }

  function openEliminate(p) {
    const reasons = S.me.eliminationReasons || [];
    openModal(`
      <h3>⛔ Eliminar ${esc(p.display_name)}?</h3>
      <div class="modal-body">
        <p class="muted small">A pessoa para de receber pontos e fica marcada como eliminada no relatório. Dá para desfazer.</p>
        <div class="reasons">${reasons.map((r) => `<button class="reason down" data-r="${esc(r)}">${esc(r)}</button>`).join('')}</div>
        <input id="el-reason" placeholder="Motivo da eliminação" maxlength="200" style="width:100%;margin-top:12px" autofocus />
      </div>
      <div class="modal-actions"><button class="btn ghost" data-a="x">Cancelar</button><button class="btn danger" data-a="ok">Eliminar</button></div>`);
    const input = $modal.querySelector('#el-reason');
    $modal.querySelectorAll('[data-r]').forEach((b) => b.addEventListener('click', () => { input.value = b.dataset.r; }));
    $modal.querySelector('[data-a="x"]').addEventListener('click', closeModal);
    $modal.querySelector('[data-a="ok"]').addEventListener('click', async () => {
      const reason = input.value.trim();
      if (!reason) return toast('Informe o motivo.', 'err');
      if (await run(() => api('POST', `/contests/${S.contestId}/participants/${p.id}/eliminate`, { reason }), `${p.display_name} eliminado.`)) closeModal();
    });
  }

  async function removeParticipant(p) {
    closeModal();
    const ok = await confirmModal({
      title: 'Remover participante?',
      body: `<p><b>${esc(p.display_name)}</b> sai do concurso e todo o histórico dele é apagado. Para desistência ou expulsão, prefira <b>Eliminar</b>.</p>`,
      confirmText: 'Remover', danger: true,
    });
    if (ok) await run(() => api('DELETE', `/contests/${S.contestId}/participants/${p.id}`), 'Participante removido.');
  }

  async function undo(eid) {
    await run(() => api('POST', `/contests/${S.contestId}/events/${eid}/undo`), 'Lançamento desfeito.');
  }

  // ---------- Etapas (Comando) ----------
  function openStages() {
    S.modal = { type: 'stages' };
    openModal(`
      <h3>✏️ Etapas do concurso</h3>
      <p class="muted small">O “tipo” define quais motivos aparecem para lançar pontos.</p>
      <div class="modal-body"><div id="stages-list"></div>
        <form id="stage-form" class="custom" style="margin-top:12px">
          <input id="st-time" placeholder="Hora" maxlength="10" style="width:80px" />
          <input id="st-name" placeholder="Nome da etapa" maxlength="80" required style="flex:1" />
          <select id="st-key">${Object.entries(S.me.stageKeys).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select>
          <button class="btn primary" type="submit">Adicionar</button>
        </form></div>
      <div class="modal-actions"><button class="btn ghost" data-a="x">Fechar</button></div>`, { wide: true });
    $modal.querySelector('[data-a="x"]').addEventListener('click', closeModal);
    $modal.querySelector('#stage-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = { name: $modal.querySelector('#st-name').value, time: $modal.querySelector('#st-time').value, key: $modal.querySelector('#st-key').value };
      if (await run(() => api('POST', `/contests/${S.contestId}/stages`, body))) {
        $modal.querySelector('#st-name').value = '';
        $modal.querySelector('#st-time').value = '';
      }
    });
    updateStagesModal();
  }

  function updateStagesModal() {
    if (S.modal?.type !== 'stages' || !S.contest) return;
    const box = $modal.querySelector('#stages-list');
    const used = new Set(S.contest.events.map((e) => e.stage_id));
    box.innerHTML = S.contest.stages.map((s) => `
      <div class="stage-row" data-sid="${s.id}">
        <input class="st-time" value="${esc(s.time_label)}" placeholder="Hora" maxlength="10" />
        <input class="st-name" value="${esc(s.name)}" maxlength="80" />
        <select class="st-key">${Object.entries(S.me.stageKeys).map(([k, v]) => `<option value="${k}" ${k === s.key ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>
        <button class="icon-btn" data-del-stage="${s.id}" title="${used.has(s.id) ? 'Tem pontos lançados' : 'Apagar'}" ${used.has(s.id) ? 'disabled' : ''}>✕</button>
      </div>`).join('');
    box.querySelectorAll('.stage-row').forEach((row) => {
      const sid = row.dataset.sid;
      const save = () => run(() => api('PATCH', `/contests/${S.contestId}/stages/${sid}`, {
        name: row.querySelector('.st-name').value, time: row.querySelector('.st-time').value, key: row.querySelector('.st-key').value,
      }));
      row.querySelectorAll('input').forEach((i) => i.addEventListener('change', save));
      row.querySelector('select').addEventListener('change', save);
    });
    box.querySelectorAll('[data-del-stage]').forEach((b) => b.addEventListener('click', () => run(() => api('DELETE', `/contests/${S.contestId}/stages/${b.dataset.delStage}`))));
  }

  // ---------- Decisão (encerrado) ----------
  function viewDecision(st) {
    const c = st.contest;
    const admin = isAdmin();
    let ps = sortedParticipants(st.participants);
    if (S.filter === 'approved') ps = ps.filter((p) => p.decision === 'approved');
    if (S.filter === 'rejected') ps = ps.filter((p) => p.decision === 'rejected');
    const nA = st.participants.filter((p) => p.decision === 'approved').length;
    const nR = st.participants.length - nA;
    const allSel = ps.length && ps.every((p) => S.selected.has(p.id));

    const rows = ps.map((p) => {
      const elim = !!p.eliminated_at;
      const nick = p.decision === 'approved'
        ? (p.new_nickname ? `<span class="nick-new">${esc(p.new_nickname)}</span>${p.nick_warning ? `<div class="warn-text small">⚠️ ${esc(p.nick_warning)}</div>` : ''}` : `<span class="warn-text small">⚠️ ${esc(p.nick_warning)}</span>`)
        : '<span class="muted small">—</span>';
      const open = S.expanded.has(p.id);
      return `
        <tr class="${S.selected.has(p.id) ? 'sel' : ''} dec-${p.decision} ${elim ? 'elim' : ''}" data-action="expand" data-pid="${p.id}">
          ${admin ? `<td class="chk" data-action="toggle-sel" data-pid="${p.id}"><input type="checkbox" ${S.selected.has(p.id) ? 'checked' : ''} tabindex="-1" /></td>` : ''}
          <td><div class="who">${avatar(p.avatar)}<span><b>${esc(p.display_name)}</b><span class="badges">${badges(p)}</span></span></div></td>
          <td><span class="pts sm ${p.points >= c.min_points ? 'ok' : 'bad'}">${p.points}</span></td>
          <td class="nick-cell">${nick}</td>
          <td class="dec">${elim
            ? `<span class="badge bad">⛔ Eliminado</span><div class="small muted">${esc(p.eliminated_reason)}</div>`
            : admin ? `<div class="seg">
                <button class="${p.decision === 'approved' ? 'on ok' : ''}" data-action="decide" data-pid="${p.id}" data-d="approved">✅ Aprovar</button>
                <button class="${p.decision === 'rejected' ? 'on bad' : ''}" data-action="decide" data-pid="${p.id}" data-d="rejected">❌ Reprovar</button></div>`
            : `<span class="badge ${p.decision === 'approved' ? 'ok' : 'bad'}">${p.decision === 'approved' ? 'Aprovado' : 'Reprovado'}</span>`}</td>
        </tr>
        ${open ? `<tr class="details"><td colspan="${admin ? 5 : 4}">${detailsBlock(p)}</td></tr>` : ''}`;
    }).join('');

    return `
      <div class="alert warn">🏁 Concurso encerrado. Todos foram pré-classificados pela nota mínima e os eliminados ficam reprovados. ${admin ? 'Revise e ajuste antes de aplicar.' : 'Aguardando a decisão do Comando.'}
        ${admin ? `<span class="inline-form">Nota mínima <input id="min-input" type="number" value="${c.min_points}" /> <button class="btn sm" data-action="apply-min">Aplicar nota mínima</button></span>` : ''}
      </div>
      <section class="card table-card">
        <div class="toolbar">
          <div class="tabs">
            <button class="${S.filter === 'all' ? 'on' : ''}" data-action="filter" data-f="all">Todos (${st.participants.length})</button>
            <button class="${S.filter === 'approved' ? 'on' : ''}" data-action="filter" data-f="approved">✅ Aprovados (${nA})</button>
            <button class="${S.filter === 'rejected' ? 'on' : ''}" data-action="filter" data-f="rejected">❌ Reprovados (${nR})</button>
          </div>
          <div class="spacer"></div>
          ${admin ? `<button class="btn ghost sm" data-action="select-group" data-d="approved">Selecionar aprovados</button>
            <button class="btn ghost sm" data-action="select-group" data-d="rejected">Selecionar reprovados</button>` : ''}
          ${sortSelect()}
        </div>
        <p class="hint">Clique em uma linha para ver pontos por etapa e observações.</p>
        <table class="table">
          <thead><tr>${admin ? `<th class="chk" data-action="toggle-all"><input type="checkbox" ${allSel ? 'checked' : ''} tabindex="-1" /></th>` : ''}
            <th>Participante</th><th>Pontos</th><th>Novo apelido</th><th>Decisão</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="5" class="muted pad">Ninguém nesta lista.</td></tr>'}</tbody>
        </table>
      </section>
      ${stageTable(st)}
      <details class="card history"><summary>📜 Histórico de lançamentos (${st.events.length})</summary>
        <div class="feed-list">${feedItems(st.events, false)}</div></details>
      ${admin ? `
        <div class="sticky-bar">
          ${S.selected.size ? `<span><b>${S.selected.size}</b> selecionado(s)</span>
            <button class="btn ok-btn" data-action="bulk-decide" data-d="approved">✅ Aprovar</button>
            <button class="btn danger" data-action="bulk-decide" data-d="rejected">❌ Reprovar</button><span class="sep"></span>`
            : `<span>✅ <b>${nA}</b> aprovados · ❌ <b>${nR}</b> reprovados</span>`}
          <button class="btn primary lg" data-action="apply">🦅 Aplicar resultado no Discord</button>
        </div>` : ''}`;
  }

  function detailsBlock(p) {
    const notes = notesOf(p.id);
    return `
      <div class="details-box">
        <div>${stageBreakdown(p) || '<span class="muted small">Sem pontos lançados.</span>'}</div>
        <div class="details-notes">
          ${notes.map((n) => `<div class="note"><div><b>${esc(n.author_name)}</b>: ${esc(n.text)}</div></div>`).join('') || '<span class="muted small">Sem observações.</span>'}
        </div>
        <button class="btn ghost sm" data-action="open-points" data-pid="${p.id}">💬 Anotar / ver tudo</button>
      </div>`;
  }

  function stageTable(st) {
    const ps = sortedParticipants(st.participants);
    const head = st.stages.map((s) => `<th title="${esc(s.name)}">${esc(s.time_label || '')}<div class="th-stage">${esc(s.name)}</div></th>`).join('');
    const rows = ps.map((p) => `<tr class="${p.eliminated_at ? 'elim' : ''}"><td class="sticky-col">${esc(p.display_name)}</td>
      ${st.stages.map((s) => { const v = st.totals?.[p.id]?.[s.id] || 0; return `<td class="num-cell ${v > 0 ? 'up' : v < 0 ? 'down' : ''}">${v ? signed(v) : '·'}</td>`; }).join('')}
      <td class="num-cell"><b>${p.points}</b></td></tr>`).join('');
    return `
      <details class="card history"><summary>📈 Desempenho por etapa</summary>
        <div class="scroll-x"><table class="table stage-table"><thead><tr><th class="sticky-col">Participante</th>${head}<th>Total</th></tr></thead>
        <tbody>${rows}</tbody></table></div>
      </details>`;
  }

  // ---------- Aplicando ----------
  function viewApplying() {
    const pr = S.applyProgress;
    const pct = pr && pr.total ? Math.round((pr.done / pr.total) * 100) : 5;
    return `
      <div class="card apply-card">
        <h3>🦅 Aplicando o resultado no Discord…</h3>
        <p class="muted">Entregando cargos, ajustando apelidos, enviando DMs e mensagens. Não feche esta tela.</p>
        <div class="progress big"><div style="width:${pct}%"></div></div>
        <p class="small muted">${pr ? `${pr.done} de ${pr.total} · ${esc(pr.name || '')}` : 'Preparando…'}</p>
      </div>`;
  }

  // ---------- Finalizado ----------
  function viewPublished(st) {
    const c = st.contest;
    const r = c.apply_result || {};
    const ps = sortedParticipants(st.participants);
    const rows = ps.map((p) => `
      <tr class="${p.eliminated_at ? 'elim' : ''}" data-action="expand" data-pid="${p.id}">
        <td><div class="who">${avatar(p.avatar)}<span><b>${esc(p.display_name)}</b><span class="badges">${badges(p)}</span></span></div></td>
        <td><span class="pts sm ${p.points >= c.min_points ? 'ok' : 'bad'}">${p.points}</span></td>
        <td><span class="badge ${p.decision === 'approved' ? 'ok' : 'bad'}">${p.eliminated_at ? '⛔ Eliminado' : p.decision === 'approved' ? '✅ Aprovado' : '❌ Reprovado'}</span></td>
        <td class="small">${esc(p.result_note || '')}</td>
      </tr>
      ${S.expanded.has(p.id) ? `<tr class="details"><td colspan="4">${detailsBlock(p)}</td></tr>` : ''}`).join('');

    return `
      <div class="alert ok">✅ Resultado aplicado no Discord por ${esc(c.published_by)}.
        ${r.logSent ? '📋 Log enviada.' : '<b>📋 Log NÃO enviada.</b>'} ${r.approvalSent ? '🦅 Mensagem de aprovados enviada.' : ''}
        <span class="spacer"></span>
        ${isAdmin() ? `<button class="btn ghost sm" data-action="resend" data-w="log">↻ Reenviar log</button>
          <button class="btn ghost sm" data-action="resend" data-w="approval">↻ Reenviar aprovados</button>` : ''}
      </div>
      ${r.errors?.length ? `<div class="alert warn"><div><b>⚠️ Itens para ajustar manualmente:</b><ul class="errors">${r.errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div></div>` : ''}
      ${st.policeText ? `
        <section class="card">
          <h3>🚓 Mensagem para o Discord da Polícia</h3>
          <p class="hint">Copie e cole no canal da Polícia. As menções viram marcações de verdade ao colar.</p>
          ${st.policeText.map((t, i) => `<div class="copy-block"><div class="row between"><span class="muted small">${st.policeText.length > 1 ? `Parte ${i + 1} · ` : ''}${t.length} caracteres</span>
            <button class="btn sm primary" data-action="copy-police" data-i="${i}">📋 Copiar</button></div><pre>${esc(t)}</pre></div>`).join('')}
        </section>` : ''}
      <section class="card table-card">
        <table class="table"><thead><tr><th>Participante</th><th>Pontos</th><th>Resultado</th><th>O que foi aplicado</th></tr></thead>
        <tbody>${rows}</tbody></table>
      </section>
      ${stageTable(st)}
      <details class="card history"><summary>📜 Histórico de lançamentos (${st.events.length})</summary>
        <div class="feed-list">${feedItems(st.events, false)}</div></details>`;
  }

  async function applyResult() {
    const st = S.contest;
    const approved = st.participants.filter((p) => p.decision === 'approved');
    const rejected = st.participants.filter((p) => p.decision !== 'approved');
    const warn = approved.filter((p) => !p.new_nickname || p.nick_warning).length;
    const ok = await confirmModal({
      title: 'Aplicar o resultado no Discord?',
      body: `
        <p>✅ <b>${approved.length}</b> aprovados · ❌ <b>${rejected.length}</b> reprovados/eliminados</p>
        <ul>
          <li>Aprovados recebem os cargos configurados e o apelido com <b>CORE</b> na patente</li>
          <li>As mensagens e ações seguem o que está em ⚙️ Configurações (DMs, cargo Conscrito, log e canal de aprovados)</li>
          <li>Um backup é salvo automaticamente</li>
        </ul>
        ${warn ? `<div class="alert warn small">⚠️ ${warn} aprovado(s) com aviso no novo apelido.</div>` : ''}
        <p class="danger-text small"><b>Isso não pode ser desfeito pelo painel.</b></p>`,
      confirmText: 'Aplicar agora',
    });
    if (!ok) return;
    S.applyProgress = null;
    await run(() => api('POST', `/contests/${S.contestId}/apply`), 'Aplicando no Discord…');
  }

  // ---------- Motivos ----------
  function openReasons() {
    S.modal = { type: 'reasons' };
    openModal(`
      <h3>🎯 Motivos de pontuação</h3>
      <p class="muted small">Os motivos “Geral” aparecem em todas as etapas. Os outros aparecem só na etapa do mesmo tipo.</p>
      <div class="modal-body"><div id="reasons-list"></div>
        ${isAdmin() ? `<form id="reason-form" class="custom" style="margin-top:12px">
          <select id="r-key">${Object.entries(S.me.stageKeys).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select>
          <input id="r-label" placeholder="Nome do motivo" maxlength="60" required style="flex:1" />
          <input id="r-delta" type="number" placeholder="Ex: -10 ou 5" required style="width:120px" />
          <button class="btn primary" type="submit">Adicionar</button>
        </form>` : ''}
      </div>
      <div class="modal-actions"><button class="btn ghost" data-a="x">Fechar</button></div>`, { wide: true });
    $modal.querySelector('[data-a="x"]').addEventListener('click', closeModal);
    $modal.querySelector('#reason-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = { stageKey: $modal.querySelector('#r-key').value, label: $modal.querySelector('#r-label').value, delta: Number($modal.querySelector('#r-delta').value) };
      if (await run(() => api('POST', '/reasons', body))) {
        $modal.querySelector('#r-label').value = '';
        $modal.querySelector('#r-delta').value = '';
      }
    });
    updateReasonsModal();
  }

  function updateReasonsModal() {
    if (S.modal?.type !== 'reasons') return;
    const el = $modal.querySelector('#reasons-list');
    el.innerHTML = Object.entries(S.me.stageKeys).map(([k, label]) => {
      const list = S.reasons.filter((r) => r.stage_key === k);
      if (!list.length) return '';
      return `<h4>${esc(label)}</h4>` + list.map((r) => `
        <div class="reason-row"><span class="ev-delta ${r.delta > 0 ? 'up' : 'down'}">${signed(r.delta)}</span><span>${esc(r.label)}</span>
          ${isAdmin() ? `<button class="icon-btn" data-del="${r.id}" title="Apagar">✕</button>` : ''}</div>`).join('');
    }).join('');
    el.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => run(() => api('DELETE', `/reasons/${b.dataset.del}`))));
  }

  // ---------- Configurações (Comando) ----------
  async function openSettings(fresh) {
    const data = await run(() => api('GET', `/settings${fresh ? '?fresh=1' : ''}`));
    if (!data) return;
    const s = data.settings;
    const roleColor = (r) => (r.color ? `#${r.color.toString(16).padStart(6, '0')}` : '#777');
    const roleList = (field, multi) => `<div class="role-list">${data.roles.map((r) => `
      <label class="role-item"><input type="${multi ? 'checkbox' : 'radio'}" name="${field}" value="${r.id}"
        ${multi ? (s[field].includes(r.id) ? 'checked' : '') : (s[field] === r.id ? 'checked' : '')} />
        <span class="dot" style="background:${roleColor(r)}"></span>${esc(r.name)}</label>`).join('')}</div>`;
    const chanSel = (field) => `<select name="${field}"><option value="">— escolher canal —</option>
      ${data.channels.map((ch) => `<option value="${ch.id}" ${s[field] === ch.id ? 'selected' : ''}># ${esc(ch.name)}</option>`).join('')}</select>`;
    const toggle = (field, label) => `<label class="toggle"><input type="checkbox" name="${field}" ${s[field] ? 'checked' : ''} /> ${label}</label>`;

    openModal(`
      <h3>⚙️ Configurações · ${esc(data.guild.name)}</h3>
      ${data.warnings.map((w) => `<div class="alert warn small">⚠️ ${esc(w)}</div>`).join('')}
      <form id="settings-form" class="modal-body settings">
        <div class="set-grid">
          <section><h4>👑 Comando (acesso total)</h4><p class="hint">Comando C.O.R.E, Subcomando…</p>${roleList('adminRoleIds', true)}</section>
          <section><h4>🎓 Instrutores (só pontuam)</h4><p class="hint">Cargos que podem avaliar.</p>${roleList('instructorRoleIds', true)}</section>
          <section><h4>🪖 Cargo Conscrito</h4><p class="hint">Dado pelo registro do bot. Define quem aparece para seleção.</p>${roleList('conscritoRoleId', false)}</section>
          <section><h4>🦅 Cargos dos aprovados</h4><p class="hint">Entregues ao aplicar o resultado.</p>${roleList('approvedRoleIds', true)}</section>
          <section><h4>📊 Quem vê as Metas CORE</h4><p class="hint">Só visualizam o ranking e os relatórios de ações. O Comando sempre vê e é quem ajusta.</p>${roleList('metasRoleIds', true)}</section>
        </div>
        <div class="set-grid two">
          <section><h4>📋 Canal de log</h4>${chanSel('logChannelId')}</section>
          <section><h4>🎖️ Canal de aprovados</h4>${chanSel('approvalChannelId')}</section>
          <section><h4>📊 Relatórios de ações (metas)</h4><p class="hint">Canal onde o webhook do bot da Polícia repassa os relatórios.</p>${chanSel('acoesChannelId')}
            <label class="hint" style="display:block;margin-top:8px">A semana começa no(a)
              <select name="acoesWeekStart">${['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'].map((d, i) => `<option value="${i}" ${Number(s.acoesWeekStart) === i ? 'selected' : ''}>${d}</option>`).join('')}</select></label></section>
          <section><h4>🏆 Ranking ao vivo</h4><p class="hint">O bot posta e vai editando o top da pontuação durante o concurso.</p>${chanSel('rankingChannelId')}</section>
        </div>
        <h4>Ao aplicar o resultado</h4>
        <div class="toggles">
          ${toggle('removeConscritoApproved', 'Remover cargo Conscrito dos aprovados')}
          ${toggle('removeConscritoRejected', 'Remover cargo Conscrito dos reprovados')}
          ${toggle('kickRejected', 'Remover reprovados do servidor (expulsar)')}
          ${toggle('dmApproved', 'Enviar DM de parabéns aos aprovados')}
          ${toggle('dmRejected', 'Enviar DM com resultado e pontos de melhoria aos reprovados')}
          ${toggle('policeMessage', 'Mostrar mensagem pronta para colar no Discord da Polícia')}
        </div>
        <p class="hint">Administradores fixos (variável ADMIN_USER_IDS): ${data.adminUserIds.map((i) => `<code>${esc(i)}</code>`).join(', ')}</p>
      </form>
      <div class="modal-actions">
        <button class="btn ghost" data-a="refresh">↻ Recarregar cargos e canais</button>
        <div class="spacer"></div>
        <button class="btn ghost" data-a="x">Cancelar</button>
        <button class="btn primary" data-a="save">Salvar</button>
      </div>`, { wide: true });
    $modal.querySelector('[data-a="x"]').addEventListener('click', closeModal);
    $modal.querySelector('[data-a="refresh"]').addEventListener('click', () => openSettings(true));
    $modal.querySelector('[data-a="save"]').addEventListener('click', async () => {
      const f = $modal.querySelector('#settings-form');
      const multi = (n) => [...f.querySelectorAll(`input[name="${n}"]:checked`)].map((i) => i.value);
      const single = (n) => f.querySelector(`input[name="${n}"]:checked`)?.value || '';
      const body = {
        adminRoleIds: multi('adminRoleIds'), instructorRoleIds: multi('instructorRoleIds'),
        approvedRoleIds: multi('approvedRoleIds'), conscritoRoleId: single('conscritoRoleId'), metasRoleIds: multi('metasRoleIds'),
        logChannelId: f.querySelector('[name="logChannelId"]').value, approvalChannelId: f.querySelector('[name="approvalChannelId"]').value,
        rankingChannelId: f.querySelector('[name="rankingChannelId"]').value,
        acoesChannelId: f.querySelector('[name="acoesChannelId"]').value,
        acoesWeekStart: Number(f.querySelector('[name="acoesWeekStart"]').value),
      };
      for (const k of ['removeConscritoApproved', 'removeConscritoRejected', 'kickRejected', 'dmApproved', 'dmRejected', 'policeMessage']) {
        body[k] = f.querySelector(`[name="${k}"]`).checked;
      }
      if (await run(() => api('PUT', '/settings', body), 'Configurações salvas.')) {
        closeModal();
        S.me = await api('GET', '/me');
        S.metas.data = null;
        S.metas.error = null;
        render();
      }
    });
  }

  // ================= METAS CORE (relatórios de ações) =================
  const fmtDM = (ms) => new Date(ms).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' });
  const fmtDMH = (ms) => new Date(ms).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const RESULT = { won: ['✅ Ganha', 'ok'], lost: ['❌ Perdida', 'bad'], cancelled: ['⛔ Cancelada · não conta', ''], unknown: ['❔ Sem resultado', 'warn'] };

  async function loadMetas(fresh) {
    const M = S.metas;
    M.loading = true;
    M.error = null;
    if (S.view === 'metas') render();
    try {
      const q = new URLSearchParams();
      if (M.ref) q.set('ref', M.ref);
      if (fresh) q.set('fresh', '1');
      if (M.all) q.set('all', '1');
      M.data = await api('GET', `/acoes?${q}`);
    } catch (err) {
      if (err.message !== 'unauthorized') M.error = err.message;
    } finally {
      M.loading = false;
      if (S.view === 'metas') render();
    }
  }

  function viewMetas() {
    if (!canMetas()) return '<div class="alert err">Você não tem acesso às Metas CORE. O acesso é liberado pelo Comando.</div>';
    const edit = isAdmin(); // só o Comando ajusta relatórios
    const M = S.metas;
    const d = M.data;
    const head = `
      <div class="page-head">
        <div><h1>📊 Metas CORE</h1><p class="muted">Ações da semana a partir do relatório de ações da Polícia.
          <b>CMD AÇÃO / Responsável pela ação</b> com CORE no nome conta <b>2 ações</b>. Ganhas e perdidas contam como participação; canceladas não contam.
          A semana segue a <b>Data/Horário da ação</b> escritos no relatório.</p></div>
        <div class="row gap">
          <button class="btn ghost sm" data-action="metas-week" data-dir="-1" ${!d ? 'disabled' : ''}>◀ Semana anterior</button>
          <button class="btn ghost sm" data-action="metas-week" data-dir="1" ${!d || d.end > Date.now() ? 'disabled' : ''}>Próxima ▶</button>
          <button class="btn ghost sm" data-action="metas-refresh" ${M.loading ? 'disabled' : ''}>↻ Atualizar</button>
          ${d ? `<a class="btn ghost sm" href="/api/acoes/export.csv?ref=${d.start}${M.all ? '&all=1' : ''}">⬇️ Planilha</a>` : ''}
        </div>
      </div>`;
    if (M.error) {
      return `${head}<div class="alert err">⚠️ ${esc(M.error)}
        ${/Configura/.test(M.error) ? '<button class="btn sm" data-action="settings">Abrir configurações</button>' : ''}</div>`;
    }
    if (!d) return `${head}<div class="empty"><div class="empty-ico">⏳</div><h3>Lendo os relatórios…</h3></div>`;

    const t = d.totals;
    const ranking = M.tab === 'won' ? d.rankingWon : d.rankingTotal;
    const medal = (i) => ['🥇', '🥈', '🥉'][i] || `${i + 1}º`;
    const rows = ranking.map((p, i) => `
      <tr>
        <td class="pos">${medal(i)}</td>
        <td><b>${esc(p.short)}</b><div class="muted small">${esc(p.name)}</div></td>
        <td class="num ${M.tab === 'total' ? 'hl' : ''}">${p.total}</td>
        <td class="num">${p.actions}</td>
        <td class="num">${p.asCmd ? `${p.asCmd} <span class="muted small">(×2)</span>` : '—'}</td>
        <td class="num ${M.tab === 'won' ? 'hl' : ''} good">${p.won}</td>
        <td class="num bad-text">${p.lost}</td>
        ${t.unknown ? `<td class="num muted">${p.unknown}</td>` : ''}
      </tr>`).join('');

    const reports = d.reports.map((r) => {
      const [label, cls] = RESULT[r.result] || RESULT.unknown;
      const people = r.parsed.people.map((p) => `<span class="pchip ${p.core ? 'core' : ''} ${p.cmd ? 'cmd' : ''}" title="${esc(p.name)}">
        ${p.cmd ? '⭐ ' : ''}${esc(p.name.replace(/^\s*\[.*?\]\s*/, '').replace(/\s*\|.*$/, '') || p.name)}${p.cmd && p.core ? ' <b>×2</b>' : ''}</span>`).join('');
      const open = M.open.has(r.id);
      return `
        <div class="report ${r.ignored || r.result === 'cancelled' ? 'ignored' : ''}">
          <div class="row between wrap">
            <div>${r.parsed.title ? `<b class="report-title">${esc(r.parsed.title)}</b> ` : ''}<span class="badge ${cls}">${label}${r.overridden ? ' · ajustado' : ''}</span>
              ${r.ignored ? '<span class="badge">🚫 não conta</span>' : ''}
              <span class="muted small">ação ${fmtDMH(r.at)} · por ${esc(r.author || '—')}${r.edited ? ' · editado' : ''}</span></div>
            ${edit ? `<div class="row gap">
              <button class="btn sm ${r.result === 'won' && r.overridden ? 'ok-btn' : 'ghost'}" data-action="metas-set" data-rid="${r.id}" data-r="won">✅ Ganha</button>
              <button class="btn sm ${r.result === 'lost' && r.overridden ? 'danger' : 'ghost'}" data-action="metas-set" data-rid="${r.id}" data-r="lost">❌ Perdida</button>
              ${r.overridden ? `<button class="btn ghost sm" data-action="metas-set" data-rid="${r.id}" data-r="auto" title="Voltar para o que o sistema leu (${esc((RESULT[r.autoResult] || RESULT.unknown)[0])})">↺ Automático</button>` : ''}
              <button class="btn ghost sm" data-action="metas-ignore" data-rid="${r.id}">${r.ignored ? '↩️ Contar de novo' : '🚫 Não contar'}</button>
              <button class="btn ghost sm" data-action="metas-open" data-rid="${r.id}">${open ? 'Esconder texto' : 'Ver texto'}</button>
            </div>` : `<button class="btn ghost sm" data-action="metas-open" data-rid="${r.id}">${open ? 'Esconder texto' : 'Ver texto'}</button>`}
          </div>
          <div class="pchips">${people || '<span class="muted small">⚠️ Nenhum policial reconhecido neste relatório.</span>'}</div>
          ${open ? `<pre class="report-text">${esc(r.text)}</pre>` : ''}
        </div>`;
    }).join('');

    return `${head}
      <div class="week-title"><h2>Semana de ${fmtDM(d.start)} a ${fmtDM(d.end - 1)}</h2>
        <label class="toggle small"><input type="checkbox" data-action="metas-all" ${M.all ? 'checked' : ''}/> Incluir quem não tem CORE no nome</label>
        ${M.loading ? '<span class="muted small">atualizando…</span>' : ''}</div>
      <div class="stat-row">
        <div class="stat"><b>${t.reports}</b><span>relatórios</span></div>
        <div class="stat good"><b>${t.won}</b><span>ganhas</span></div>
        <div class="stat bad"><b>${t.lost}</b><span>perdidas</span></div>
        ${t.unknown ? `<div class="stat warn"><b>${t.unknown}</b><span>sem resultado</span></div>` : ''}
        ${t.cancelled ? `<div class="stat"><b>${t.cancelled}</b><span>canceladas</span></div>` : ''}
        ${t.ignored ? `<div class="stat"><b>${t.ignored}</b><span>não contam</span></div>` : ''}
      </div>
      ${d.warning ? `<div class="alert err">⚠️ ${esc(d.warning)}</div>` : ''}
      ${t.unknown && edit ? '<div class="alert warn small">❔ Alguns relatórios não deixam claro se a ação foi ganha ou perdida. Marque abaixo em ✅ ou ❌. Eles já contam como participação.</div>' : ''}
      <div class="card">
        <div class="tabs">
          <button class="tab ${M.tab === 'total' ? 'on' : ''}" data-action="metas-tab" data-t="total">🏅 Ranking de ações</button>
          <button class="tab ${M.tab === 'won' ? 'on' : ''}" data-action="metas-tab" data-t="won">🏆 Ranking de vitórias</button>
        </div>
        ${ranking.length ? `<div class="tbl-wrap"><table class="tbl metas">
          <thead><tr><th></th><th>Policial</th><th>Ações</th><th>Particip.</th><th>Como CMD</th><th>Ganhas</th><th>Perdidas</th>${t.unknown ? '<th>Sem result.</th>' : ''}</tr></thead>
          <tbody>${rows}</tbody></table></div>
          <p class="hint">Ações = participações + 1 extra para cada vez como CMD da ação. Ganhas e perdidas seguem o mesmo peso.</p>`
        : '<p class="muted">Nenhuma ação nesta semana ainda.</p>'}
      </div>
      <h3>Relatórios da semana</h3>
      ${reports || '<div class="empty"><div class="empty-ico">📭</div><p class="muted">Nenhum relatório chegou nesta semana.</p></div>'}`;
  }

  async function metasAction(a, el) {
    const M = S.metas;
    switch (a) {
      case 'metas-week': {
        const dir = Number(el.dataset.dir);
        M.ref = dir < 0 ? M.data.start - 3600e3 : M.data.end + 3600e3;
        M.data = null;
        return loadMetas();
      }
      case 'metas-refresh': return loadMetas(true);
      case 'metas-tab': M.tab = el.dataset.t; return render();
      case 'metas-all': M.all = el.checked; return loadMetas();
      case 'metas-open': M.open.has(el.dataset.rid) ? M.open.delete(el.dataset.rid) : M.open.add(el.dataset.rid); return render();
      case 'metas-set':
      case 'metas-ignore': {
        const r = M.data.reports.find((x) => x.id === el.dataset.rid);
        if (!r) return;
        const body = a === 'metas-ignore'
          ? { result: r.overridden ? r.result : null, ignored: !r.ignored }
          : { result: el.dataset.r === 'auto' ? null : el.dataset.r, ignored: r.ignored };
        el.disabled = true;
        if (await run(() => api('POST', `/acoes/${r.id}`, body))) return loadMetas();
        el.disabled = false;
        return;
      }
    }
  }

  // ================= AÇÕES =================
  $app.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    const a = el.dataset.action;
    const pid = Number(el.dataset.pid);
    const cid = S.contestId;

    if (a.startsWith('metas-')) {
      if (a === 'metas-all') return;
      return metasAction(a, el);
    }
    switch (a) {
      case 'reasons': return openReasons();
      case 'settings': return openSettings();
      case 'tab': S.tab = el.dataset.t; S.selected.clear(); S.stamp = null; S.stamped.clear(); return render();

      // novo concurso
      case 'new-toggle': {
        const id = el.dataset.id;
        S.newSel.has(id) ? S.newSel.delete(id) : S.newSel.add(id);
        return renderMemberGrid();
      }
      case 'new-select-visible': filteredMembers().forEach((m) => S.newSel.add(m.id)); return renderMemberGrid();
      case 'new-clear': S.newSel.clear(); return renderMemberGrid();
      case 'new-reload': S.members = null; return loadMembers(true);
      case 'new-by-id': return openAddById((list) => {
        S.extra.push(...list);
        list.forEach((m) => S.newSel.add(m.id));
        renderMemberGrid();
      });
      case 'new-start': return startContest();

      // seleção
      case 'toggle-sel':
        e.stopPropagation();
        S.selected.has(pid) ? S.selected.delete(pid) : S.selected.add(pid);
        return render();
      case 'toggle-all': {
        let ps = S.contest.participants.filter((p) => S.contest.contest.status !== 'active' || !p.eliminated_at);
        if (S.contest.contest.status === 'finished' && S.filter !== 'all') ps = ps.filter((p) => p.decision === S.filter);
        const all = ps.every((p) => S.selected.has(p.id));
        ps.forEach((p) => (all ? S.selected.delete(p.id) : S.selected.add(p.id)));
        return render();
      }
      case 'clear-sel': S.selected.clear(); return render();
      case 'expand':
        if (e.target.closest('button, input, select, .chk')) return;
        S.expanded.has(pid) ? S.expanded.delete(pid) : S.expanded.add(pid);
        return render();

      // pontos
      case 'open-points': e.stopPropagation(); return openPointsModal({ pids: [pid] });
      case 'stamp-pick': {
        const r = S.reasons.find((x) => x.id === Number(el.dataset.rid));
        if (!r) return;
        S.stamp = { delta: r.delta, reason: r.label };
        S.stamped.clear();
        S.selected.clear();
        return render();
      }
      case 'stamp-custom': return openStampCustom();
      case 'stamp-change': S.stamp = null; S.stamped.clear(); return render();
      case 'stamp-stop': return stopStamp();
      case 'stamp-apply': e.stopPropagation(); return stampApply(pid, el.closest('tr'));
      case 'open-points-selected': return openPointsModal({ pids: [...S.selected] });
      case 'group-points': return openPointsModal({ groupId: Number(el.dataset.gid) });
      case 'undo': return undo(Number(el.dataset.eid));
      case 'stages': return openStages();
      case 'add-participants': return openAddById((list) => run(() => api('POST', `/contests/${cid}/participants`, { memberIds: list.map((m) => m.id) }), 'Participantes adicionados.'));

      // chamada
      case 'presence': return run(() => api('POST', `/contests/${cid}/attendance`, { participantIds: [pid], present: el.dataset.v === '1' }));
      case 'term': return run(() => api('POST', `/contests/${cid}/term`, { participantIds: [pid], signed: el.dataset.v === '1' }));
      case 'presence-all': {
        const ids = S.contest.participants.filter((p) => p.present === null).map((p) => p.id);
        if (!ids.length) return toast('Todos já têm chamada.', 'info');
        return run(() => api('POST', `/contests/${cid}/attendance`, { participantIds: ids, present: true }), `${ids.length} marcados como presentes.`);
      }
      case 'term-all': {
        const ids = S.contest.participants.filter((p) => p.present === 1 && !p.term_signed).map((p) => p.id);
        if (!ids.length) return toast('Nenhum presente sem termo.', 'info');
        return run(() => api('POST', `/contests/${cid}/term`, { participantIds: ids, signed: true }), `Termo marcado para ${ids.length}.`);
      }

      // grupos
      case 'group-rename': {
        const g = groupById(Number(el.dataset.gid));
        const name = prompt('Novo nome do grupo:', g?.name || '');
        if (name) return run(() => api('PATCH', `/contests/${cid}/groups/${g.id}`, { name }));
        return;
      }
      case 'group-delete': {
        const g = groupById(Number(el.dataset.gid));
        if (await confirmModal({ title: `Apagar ${g.name}?`, body: '<p>Os membros ficam sem grupo. Os pontos já lançados continuam.</p>', confirmText: 'Apagar', danger: true })) {
          return run(() => api('DELETE', `/contests/${cid}/groups/${g.id}`));
        }
        return;
      }

      // encerramento
      case 'finish': {
        const noCall = S.contest.participants.filter((p) => p.present === null).length;
        const ok = await confirmModal({
          title: 'Encerrar o concurso?',
          body: `<p>Os lançamentos são travados e todos são pré-classificados pela nota mínima (eliminados ficam reprovados).</p>
            ${noCall ? `<div class="alert warn small">⚠️ ${noCall} participante(s) sem chamada.</div>` : ''}
            <p class="muted small">Dá para reabrir depois, se precisar.</p>`,
          confirmText: 'Encerrar',
        });
        if (ok) { S.selected.clear(); await run(() => api('POST', `/contests/${cid}/finish`), 'Concurso encerrado.'); }
        return;
      }
      case 'reopen':
        if (await confirmModal({ title: 'Reabrir avaliação?', body: '<p>As decisões são descartadas e os pontos voltam a ser editáveis.</p>', confirmText: 'Reabrir' })) {
          await run(() => api('POST', `/contests/${cid}/reopen`), 'Avaliação reaberta.');
        }
        return;
      case 'delete-contest': {
        const finished = S.contest.contest.status === 'published';
        const body = finished
          ? `<p>O concurso <b>${esc(S.contest.contest.name)}</b> sai do painel e do histórico dos participantes.</p>
             <p class="muted small">Nada muda no Discord: cargos, apelidos e mensagens já enviadas continuam como estão. Um backup é salvo automaticamente antes de apagar.</p>`
          : '<p>Todos os pontos, observações e o histórico são apagados permanentemente.</p>';
        if (await confirmModal({ title: 'Apagar concurso?', body, confirmText: 'Apagar', danger: true })
          && (await run(() => api('DELETE', `/contests/${cid}`), 'Concurso apagado.'))) location.hash = '#/';
        return;
      }
      case 'refresh-names': return run(() => api('POST', `/contests/${cid}/refresh-names`), 'Nomes atualizados a partir do Discord.');

      // decisão
      case 'filter': S.filter = el.dataset.f; return render();
      case 'decide': return run(() => api('POST', `/contests/${cid}/decisions`, { decisions: { [pid]: el.dataset.d } }));
      case 'bulk-decide': {
        const decisions = {};
        S.selected.forEach((id) => {
          const p = S.contest.participants.find((x) => x.id === id);
          if (p && !(p.eliminated_at && el.dataset.d === 'approved')) decisions[id] = el.dataset.d;
        });
        if (await run(() => api('POST', `/contests/${cid}/decisions`, { decisions }))) { S.selected.clear(); render(); }
        return;
      }
      case 'select-group':
        S.selected = new Set(S.contest.participants.filter((p) => p.decision === el.dataset.d).map((p) => p.id));
        return render();
      case 'apply-min': {
        const v = Number(document.getElementById('min-input').value);
        return run(async () => {
          await api('PATCH', `/contests/${cid}`, { minPoints: v });
          await api('POST', `/contests/${cid}/apply-minimum`);
        }, `Nota mínima ${v} aplicada.`);
      }
      case 'apply': return applyResult();
      case 'resend': return run(() => api('POST', `/contests/${cid}/resend`, { what: el.dataset.w }), 'Mensagem reenviada.');
      case 'copy-police': return copyText(S.contest.policeText[Number(el.dataset.i)]);
    }
  });

  $app.addEventListener('change', (e) => {
    const t = e.target;
    const kind = t.dataset.change;
    if (t.dataset.action === 'metas-all') metasAction('metas-all', t);
    if (kind === 'sort') { S.sort = t.value; render(); }
    if (kind === 'group-filter') { S.groupFilter = t.value; render(); }
    if (kind === 'current-stage') run(() => api('POST', `/contests/${S.contestId}/current-stage`, { stageId: Number(t.value) }), 'Etapa atual alterada.');
    if (kind === 'group') run(() => api('POST', `/contests/${S.contestId}/groups/assign`, { participantIds: [Number(t.dataset.pid)], groupId: t.value ? Number(t.value) : null }));
    if (kind === 'bulk-group' && t.value !== '') {
      const groupId = Number(t.value) || null;
      run(() => api('POST', `/contests/${S.contestId}/groups/assign`, { participantIds: [...S.selected], groupId }), 'Grupo atualizado.')
        .then((ok) => { if (ok) { S.selected.clear(); render(); } });
    }
  });

  // busca na aba Pontuação: filtra enquanto digita sem perder o foco
  $app.addEventListener('input', (e) => {
    if (e.target.id !== 'score-search') return;
    S.q = e.target.value;
    const pos = e.target.selectionStart;
    render();
    const input = document.getElementById('score-search');
    input.focus();
    input.setSelectionRange(pos, pos);
  });

  $app.addEventListener('submit', (e) => {
    if (e.target.id === 'group-form') {
      e.preventDefault();
      const input = document.getElementById('group-name');
      const name = input.value.trim();
      if (!name) return;
      input.blur();
      run(() => api('POST', `/contests/${S.contestId}/groups`, { name }), `Grupo “${name}” criado.`);
    }
  });

  // redesenha o que chegou em tempo real assim que a pessoa sai do campo em que estava digitando
  $app.addEventListener('focusout', () => {
    if (!S.pendingRender) return;
    setTimeout(() => {
      const a = document.activeElement;
      if (a && $app.contains(a) && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA')) return;
      S.pendingRender = false;
      const y = window.scrollY;
      render();
      window.scrollTo(0, y);
    }, 0);
  });

  // ================= ROTAS =================
  function route() {
    const h = location.hash || '#/';
    const m = h.match(/^#\/concurso\/(\d+)/);
    if (m && isViewer()) { location.replace('#/metas'); return; }
    if (m) {
      const id = Number(m[1]);
      if (S.contestId !== id) {
        Object.assign(S, { contest: null, filter: 'all', tab: 'score', presence: [], applyProgress: null, stamp: null, q: '', groupFilter: '' });
        S.stamped.clear();
        S.selected.clear();
        S.expanded.clear();
      }
      S.view = 'contest';
      S.contestId = id;
      socket?.emit('join', id);
    } else {
      if (S.contestId) socket?.emit('leave');
      S.contestId = null;
      S.contest = null;
      S.view = h === '#/novo' ? 'new' : h === '#/metas' ? 'metas' : 'home';
      if (S.view === 'metas') Object.assign(S.metas, { data: null, error: null });
      if (S.view === 'new') { S.members = null; S.extra = []; }
      if (isViewer() && S.view !== 'metas') { location.replace('#/metas'); return; }
    }
    closeModal();
    render();
    window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', route);

  // ================= TEMPO REAL =================
  function updateConn() {
    const el = document.querySelector('.conn');
    if (!el) return;
    el.className = `conn ${S.connected ? 'ok' : 'bad'}`;
    el.textContent = S.connected ? '● ao vivo' : '● reconectando…';
  }

  function connectSocket() {
    socket = io({ transports: ['websocket', 'polling'] });
    socket.on('connect', () => {
      S.connected = true;
      if (S.contestId) socket.emit('join', S.contestId);
      if (!isViewer()) api('GET', '/contests').then((l) => { S.contests = l; if (S.view === 'home') render(); }).catch(() => {});
      updateConn();
    });
    socket.on('disconnect', () => { S.connected = false; updateConn(); });
    socket.on('connect_error', (err) => {
      if (err.message === 'unauthorized') { S.me = null; renderLogin('sem-permissao'); }
    });
    socket.on('contests:list', (list) => { S.contests = list; if (S.view === 'home') render(); });

    socket.on('contest:state', (st) => {
      if (st.contest.id !== S.contestId) return;
      const prev = S.contest;
      if (prev) {
        const old = new Map(prev.participants.map((p) => [p.id, p.points]));
        st.participants.forEach((p) => {
          const o = old.get(p.id);
          if (o !== undefined && o !== p.points) S.flash.set(p.id, p.points > o ? 'up' : 'down');
        });
        if (prev.contest.status !== st.contest.status) S.selected.clear();
      }
      const ids = new Set(st.participants.map((p) => p.id));
      S.selected.forEach((id) => !ids.has(id) && S.selected.delete(id));
      S.contest = st;
      // não redesenha a tela inteira enquanto alguém digita num campo do painel
      const active = document.activeElement;
      const typing = active && $app.contains(active) && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA');
      if (typing && active.id !== 'score-search') S.pendingRender = true;
      else {
        const y = window.scrollY;
        const pos = typing ? active.selectionStart : null;
        render();
        window.scrollTo(0, y);
        if (pos !== null) {
          const input = document.getElementById('score-search');
          input?.focus();
          input?.setSelectionRange(pos, pos);
        }
      }
      updatePointsModal();
      updateStagesModal();
    });

    socket.on('contest:deleted', (id) => {
      if (id === S.contestId) { toast('Este concurso foi apagado.', 'err'); location.hash = '#/'; }
    });
    socket.on('presence', (users) => {
      S.presence = users;
      const el = document.querySelector('.presence');
      if (el) el.innerHTML = users.map((u) => `<span class="presence-user" title="${esc(u.name)}">${avatar(u.avatar, 26)}</span>`).join('') + `<small>${users.length} online</small>`;
    });
    socket.on('reasons', (list) => { S.reasons = list; updateReasonsModal(); });
    socket.on('apply:progress', (p) => {
      S.applyProgress = p;
      if (S.contest?.contest.status === 'applying') render();
    });
    socket.on('apply:error', (m) => toast(`Falha ao aplicar: ${m}`, 'err'));
  }

  // ================= INÍCIO =================
  (async () => {
    try {
      S.me = await api('GET', '/me');
    } catch (err) {
      if (err.message !== 'unauthorized') renderLogin();
      return;
    }
    if (location.search) history.replaceState(null, '', '/' + location.hash);
    if (!isViewer()) {
      const [contests, reasons] = await Promise.all([api('GET', '/contests'), api('GET', '/reasons')]);
      S.contests = contests;
      S.reasons = reasons;
    }
    connectSocket();
    route();
  })();
})();
