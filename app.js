/* Enrutador móvil: lee de Supabase (GPS + programación sin nombres).
 * Los nombres solo existen en el "diccionario" que se carga en este celular (localStorage). */
(function () {
  'use strict';
  const SUPA = { url: 'https://myzoolpqznnvnkgjssck.supabase.co', key: 'sb_publishable_jfbPo2FJ4Scqut6mK1fxSQ__U7MVix9' };
  const BASES = [
    { nombre: 'INMEL Castilla', lat: 4.6337421644936105, lng: -74.1470218639981, radio_m: 150 },
    { nombre: 'INMEL Alquería', lat: 4.6009322405133695, lng: -74.13834045050636, radio_m: 150 }
  ];
  const C = window.Cumple, MIN = 60000;
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ls = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* sin almacenamiento */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* */ } }
  };
  const pad = n => String(n).padStart(2, '0');
  const fechaStr = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const hoyStr = () => fechaStr(new Date());
  const masDia = (dia, n) => { const d = new Date(`${dia}T12:00:00`); d.setDate(d.getDate() + n); return fechaStr(d); };
  const hora = t => { if (t == null) return '—'; const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const hace = t => { const m = Math.round((Date.now() - t) / MIN); return m < 1 ? 'ahora' : m < 60 ? `hace ${m} min` : `hace ${Math.floor(m / 60)} h ${m % 60} min`; };

  const S = {
    sesion: ls.get('sesion', null), dia: hoyStr(), zona: ls.get('zona', ''), vista: 'vSalidas', filtroAE: 'todos',
    prog: [], conocidas: new Set(), vehs: new Map(), pts: new Map(), maxId: 0, desde: null, res: null,
    dic: ls.get('diccionario', null), cargando: false, ultimaCarga: null, error: null
  };

  // ------------------------------------------------------------------ Supabase
  async function auth(cuerpo, tipo) {
    const r = await fetch(`${SUPA.url}/auth/v1/token?grant_type=${tipo}`, {
      method: 'POST', headers: { apikey: SUPA.key, 'Content-Type': 'application/json' }, body: JSON.stringify(cuerpo) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(r.status === 400 ? 'Correo o contraseña incorrectos.' : (j.msg || j.error_description || `Error ${r.status}`));
    S.sesion = { token: j.access_token, refresh: j.refresh_token, vence: Date.now() + (j.expires_in - 60) * 1000, email: j.user && j.user.email };
    ls.set('sesion', S.sesion);
  }
  async function token() {
    if (!S.sesion) throw new Error('sin sesión');
    if (Date.now() > S.sesion.vence) {
      try { await auth({ refresh_token: S.sesion.refresh }, 'refresh_token'); }
      catch (e) { cerrarSesion(); throw e; }
    }
    return S.sesion.token;
  }
  async function api(ruta, op = {}) {
    const t = await token();
    const r = await fetch(`${SUPA.url}/rest/v1/${ruta}`, {
      ...op, headers: { apikey: SUPA.key, Authorization: `Bearer ${t}`, 'Content-Type': 'application/json', ...(op.headers || {}) } });
    if (r.status === 401) { cerrarSesion(); throw new Error('La sesión venció. Entre de nuevo.'); }
    if (!r.ok) throw new Error(`Supabase ${r.status}`);
    return r.json();
  }
  const rpcPos = (placas, desde, despues) =>
    api('rpc/posiciones_compactas', { method: 'POST', body: JSON.stringify({ placas, desde, despues_de_id: despues }) });

  function agregarPuntos(r, mapa) {
    const t0 = new Date(r.desde).getTime();
    for (const [placa, m, lat, lng] of r.p) {
      let a = mapa.get(placa); if (!a) mapa.set(placa, a = []);
      a.push({ t: t0 + m * MIN, lat, lng });
    }
    for (const a of mapa.values()) a.sort((x, y) => x.t - y.t);
  }

  // ------------------------------------------------------------------ carga
  async function cargar(completo) {
    if (S.cargando) return;
    S.cargando = true; pintarEstado();
    try {
      if (completo || !S.vehs.size) {
        const v = await api('vehiculos?select=placa,zona,proceso,tipo_vehiculo');
        S.vehs = new Map(v.map(x => [x.placa, x])); S.conocidas = new Set(S.vehs.keys());
      }
      if (completo) {
        S.prog = await api(`programacion?dia=eq.${S.dia}&select=*&order=zona,inicio`);
        S.pts = new Map(); S.maxId = 0;
        S.desde = `${masDia(S.dia, -1)}T20:00:00`;
      }
      const placas = [...new Set(S.prog.map(f => C.corregirPlaca(f.placa, S.conocidas).placa))];
      if (placas.length) {
        const r = await rpcPos(placas, S.desde, S.maxId);
        agregarPuntos(r, S.pts); S.maxId = r.max_id;
      }
      S.ultimaCarga = Date.now(); S.error = null;
      calcular();
    } catch (e) { S.error = e.message; }
    S.cargando = false; pintar();
  }

  // ------------------------------------------------------------------ cálculo (igual que Cumplimiento del PC)
  const claveTrabajo = f => [f.zona, f.trabajo, f.direccion].map(x => (x || '').trim().toUpperCase()).join(' | ');
  function nombre(f) {
    if (!S.dic) return '';
    return S.dic.m[`${f.dia}|${f.tipo}|${f.placa}|${f.inicio || ''}`] || S.dic.m[`${f.dia}|${f.placa}`] || '';
  }
  function calcular() {
    const ahora = S.dia === hoyStr() ? Date.now() : null;
    const trabajos = new Map();
    for (const f of S.prog.filter(x => x.tipo === 'programado')) {
      const k = claveTrabajo(f);
      if (!trabajos.has(k)) trabajos.set(k, { info: f, filas: [] });
      const pc = C.corregirPlaca(f.placa, S.conocidas);
      trabajos.get(k).filas.push({ f, pc, pts: pc.sinGps ? [] : (S.pts.get(pc.placa) || []) });
    }
    for (const tr of trabajos.values()) {
      const ts = tr.filas.map(x => (x.turno = C.turno(S.dia, x.f.inicio, x.f.fin)));
      const inis = ts.map(t => t.ini).filter(v => v != null), fins = ts.map(t => t.fin).filter(v => v != null);
      tr.turno = { ini: inis.length ? Math.min(...inis) : null, fin: fins.length ? Math.max(...fins) : null };
      tr.horario = [...new Set(tr.filas.map(x => `${x.f.inicio || '?'}–${x.f.fin || '?'}`))].join(' / ');
      const fij = tr.filas.find(x => x.f.sitio_lat != null);
      const t0 = (tr.turno.ini ?? new Date(`${S.dia}T05:00:00`).getTime()) - 60 * MIN;
      const t1 = (tr.turno.fin ?? new Date(`${S.dia}T20:00:00`).getTime()) + 60 * MIN;
      tr.sitio = fij ? { lat: fij.f.sitio_lat, lng: fij.f.sitio_lng, origen: 'fijado' }
        : C.deducirSitio(tr.filas.filter(x => x.pts.length).map(x => ({ placa: x.pc.placa, pts: x.pts })), BASES, t0, t1);
      for (const x of tr.filas) {
        const tv = x.turno;
        x.h = x.pc.sinGps ? { estado: 'sin_gps', visitas: [], excursiones: [] } : C.hitosProgramado(x.pts, BASES, tr.sitio, tv, ahora);
        x.atrasoSalida = x.h.sale != null && tv.ini != null ? (x.h.sale - tv.ini) / MIN : null;
        x.atrasoSitio = x.h.llegaSitio != null && tv.ini != null ? (x.h.llegaSitio - tv.ini) / MIN : null;
        x.enBaseTarde = ahora && tv.ini != null && x.h.estado === 'en_base' && x.h.sale == null && ahora > tv.ini ? (ahora - tv.ini) / MIN : null;
      }
    }
    const turnos = S.prog.filter(x => x.tipo === 'emergencia').map(f => {
      const pc = C.corregirPlaca(f.placa, S.conocidas);
      const t = C.turno(S.dia, f.inicio, f.fin);
      const h = pc.sinGps ? { estado: 'sin_gps' } : C.hitosTurno(S.pts.get(pc.placa) || [], BASES, t, ahora);
      return { f, pc, t, h, atraso: h.sale != null && t.ini != null ? (h.sale - t.ini) / MIN : null,
        sinSalir: ahora && h.estado === 'no_ha_salido' ? (ahora - t.ini) / MIN : null };
    }).sort((a, b) => (a.f.zona || '').localeCompare(b.f.zona || '') || (a.t.ini ?? 0) - (b.t.ini ?? 0) || a.pc.placa.localeCompare(b.pc.placa));
    S.res = {
      trabajos: [...trabajos.values()].sort((a, b) => (a.info.zona || '').localeCompare(b.info.zona || '') || (a.turno.ini ?? Infinity) - (b.turno.ini ?? Infinity)),
      turnos, ahora
    };
  }

  // ------------------------------------------------------------------ pintar
  const ETQ = { en_base: 'En base', en_camino: 'En camino', en_sitio: 'En sitio', fuera_sitio: 'Fuera del sitio', en_bodega: 'En bodega',
    sin_reporte: 'Sin reporte', sin_gps: 'Sin GPS', fuera: 'Fuera', antes: 'Aún no inicia', no_ha_salido: 'No ha salido',
    salio: 'Salió', en_calle: 'En calle', volvio_base: 'Volvió a base', terminado: 'Turno terminado' };
  const chip = (e, extra = '') => `<span class="est ${e} ${extra}">${ETQ[e] || e}</span>`;
  const atr = m => m == null ? '' : m > 5 ? ` <span class="tarde">+${Math.round(m)}</span>` : ` <span class="atiempo">${m <= 0 ? Math.round(m) : '+' + Math.round(m)}</span>`;
  const enZona = f => !S.zona || (f.zona || '').toUpperCase() === S.zona;
  const placaHtml = (pc, f) => {
    const n = nombre(f);
    return `<div class="pl">${esc(pc.placa)}${pc.original ? ` <span class="corr">(prog. ${esc(pc.original)})</span>` : ''}</div>`
      + (n ? `<div class="nom">${esc(n)}</div>` : '');
  };

  function pintarEstado() {
    const el = $('estado');
    if (S.cargando) { el.textContent = 'Actualizando…'; return; }
    if (S.error) { el.innerHTML = `<span class="mal">${esc(S.error)}</span>`; return; }
    const n = S.prog.length;
    el.textContent = S.ultimaCarga ? `Actualizado ${hora(S.ultimaCarga)} · ${n ? n + ' filas de programación' : 'sin programación para este día'}${S.dic ? ' · con nombres' : ''}` : '';
  }

  function pintarSalidas() {
    const v = $('vSalidas');
    if (!S.res) { v.innerHTML = ''; return; }
    const trs = S.res.trabajos.filter(t => enZona(t.info));
    if (!trs.length) { v.innerHTML = `<div class="vacio">No hay programados para ${S.zona || 'este día'}.<br>La programación la sube el monitor del PC.</div>`; return; }
    const todas = trs.flatMap(t => t.filas);
    const salieron = todas.filter(x => x.h.sale != null || ['en_camino', 'en_sitio', 'fuera_sitio', 'en_bodega'].includes(x.h.estado)).length;
    const tardeBase = todas.filter(x => x.enBaseTarde != null && x.enBaseTarde > 5).length;
    const enSitio = todas.filter(x => x.h.estado === 'en_sitio').length;
    const sinGps = todas.filter(x => x.h.estado === 'sin_gps' || x.h.estado === 'sin_reporte').length;
    let h = `<div class="resumen"><div class="ok"><b>${salieron}</b><span>salieron</span></div><div class="ok"><b>${enSitio}</b><span>en sitio</span></div>`
      + `<div class="mal"><b>${tardeBase}</b><span>en base tarde</span></div><div class="gris"><b>${sinGps}</b><span>sin GPS/rep.</span></div></div>`;
    trs.forEach((t, i) => {
      h += `<div class="card"><div class="cardCab"><span class="z">${esc(t.info.zona || '')}</span><div class="t">${esc(t.info.trabajo || 'Trabajo')}</div>`
        + `<div class="d">${esc(t.info.direccion || '')}${t.info.circuito ? ' · ' + esc(t.info.circuito) : ''}</div>`
        + `<div class="d">${esc(t.horario)} · sitio ${t.sitio ? (t.sitio.origen === 'fijado' ? 'fijado' : 'deducido') : 'aún sin deducir'}</div></div>`;
      t.filas.forEach((x, j) => {
        const hh = x.h, partes = [];
        if (hh.sale != null) partes.push(`salió <b>${hora(hh.sale)}</b>${atr(x.atrasoSalida)}`);
        else if (x.enBaseTarde != null) partes.push(`<span class="tarde">en base +${Math.round(x.enBaseTarde)} min</span>`);
        else if (hh.amanecioFuera) partes.push('amaneció fuera de base');
        if (hh.llegaSitio != null) partes.push(`sitio <b>${hora(hh.llegaSitio)}</b>`);
        if (hh.excursiones && hh.excursiones.length) partes.push(`${hh.excursiones.length} salida(s) del sitio`);
        if (hh.saleSitio != null) partes.push(`dejó sitio <b>${hora(hh.saleSitio)}</b>`);
        if (hh.llegaBodega != null) partes.push(`bodega <b>${hora(hh.llegaBodega)}</b>`);
        const e = x.enBaseTarde != null && x.enBaseTarde > 5 ? chip('en_base', 'tardeBase') : chip(hh.estado);
        h += `<div class="veh" data-p="${i}:${j}"><div class="izq">${placaHtml(x.pc, x.f)}<div class="hitos">${esc(x.f.inicio || '')}–${esc(x.f.fin || '')}${x.f.equipo ? ' · ' + esc(x.f.equipo) : ''}${partes.length ? ' · ' + partes.join(' · ') : ''}</div></div>${e}</div>`;
      });
      h += '</div>';
    });
    v.innerHTML = h;
    v.querySelectorAll('[data-p]').forEach(el => el.onclick = () => {
      const [i, j] = el.dataset.p.split(':').map(Number); detalleProgramado(trs[i], trs[i].filas[j]);
    });
  }

  function pintarAE() {
    const v = $('vAE');
    if (!S.res) { v.innerHTML = ''; return; }
    let ts = S.res.turnos.filter(x => enZona(x.f));
    if (!ts.length) { v.innerHTML = `<div class="vacio">No hay turnos de emergencias para ${S.zona || 'este día'}.</div>`; return; }
    const cuenta = k => ts.filter(FILTROS[k]).length;
    let h = '<div class="filtroAE">' + Object.keys(FILTROS).map(k =>
      `<button data-f="${k}" class="${S.filtroAE === k ? 'act' : ''}">${NOMF[k]} ${cuenta(k)}</button>`).join('') + '</div>';
    ts = ts.filter(FILTROS[S.filtroAE]);
    h += '<div class="card">';
    ts.forEach((x, i) => {
      const partes = [];
      if (x.h.sale != null) partes.push(`salió <b>${hora(x.h.sale)}</b>${atr(x.atraso)}`);
      if (x.sinSalir != null) partes.push(`<span class="tarde">sin salir +${Math.round(x.sinSalir)} min</span>`);
      if (x.h.alIniciar) partes.push(`al iniciar: ${x.h.alIniciar === 'base' ? 'en base' : 'en calle'}`);
      if (x.h.regresa != null) partes.push(`regresó <b>${hora(x.h.regresa)}</b>`);
      if (x.h.km) partes.push(`${x.h.km.toFixed(1)} km`);
      h += `<div class="veh" data-t="${i}"><div class="izq">${placaHtml(x.pc, x.f)}<div class="hitos">${esc(x.f.zona || '')} · ${esc(x.f.inicio || '')}–${esc(x.f.fin || '')}${partes.length ? ' · ' + partes.join(' · ') : ''}</div></div>${chip(x.h.estado, x.sinSalir > 5 ? 'tardeBase' : '')}</div>`;
    });
    h += '</div>';
    v.innerHTML = h;
    v.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { S.filtroAE = b.dataset.f; pintarAE(); });
    v.querySelectorAll('[data-t]').forEach(el => el.onclick = () => detalleTurno(ts[Number(el.dataset.t)]));
  }
  const FILTROS = {
    todos: () => true,
    no_salen: x => x.h.estado === 'no_ha_salido',
    salieron: x => x.h.sale != null || ['salio', 'en_calle'].includes(x.h.estado),
    sin_dato: x => ['sin_gps', 'sin_reporte'].includes(x.h.estado),
    antes: x => x.h.estado === 'antes'
  };
  const NOMF = { todos: 'Todos', no_salen: 'No han salido', salieron: 'Salieron', sin_dato: 'Sin GPS', antes: 'Aún no inician' };

  function pintar() {
    pintarEstado();
    if (S.vista === 'vSalidas') pintarSalidas();
    if (S.vista === 'vAE') pintarAE();
    if (S.vista === 'vAjustes') pintarAjustes();
  }

  // ------------------------------------------------------------------ detalle
  function enlaces(p) {
    if (!p) return '';
    const f = n => Number(n).toFixed(6);
    return `<div class="links"><a href="https://www.google.com/maps/search/?api=1&query=${f(p.lat)},${f(p.lng)}" target="_blank" rel="noopener">📍 Maps</a>`
      + `<a href="https://waze.com/ul?ll=${f(p.lat)},${f(p.lng)}&navigate=yes" target="_blank" rel="noopener">🚘 Waze</a>`
      + `<a href="https://www.google.com/maps/dir/?api=1&destination=${f(p.lat)},${f(p.lng)}" target="_blank" rel="noopener">🧭 Cómo llegar</a>`
      + `<a href="https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${f(p.lat)},${f(p.lng)}" target="_blank" rel="noopener">👁️ Street View</a></div>`;
  }
  function abrirHoja(titulo, html) { $('hTit').textContent = titulo; $('hCuerpo').innerHTML = html; $('hoja').classList.remove('oculto'); }
  const li = (t, txt) => `<li><span>${hora(t)}</span><span>${txt}</span></li>`;
  function ultimoHtml(u) {
    if (!u) return '<p class="kv">Sin posiciones en este periodo.</p>';
    const b = C.baseDe(u, BASES);
    return `<p class="kv">Último reporte: <b>${hora(u.t)}</b> (${hace(u.t)})${b ? ` · en <b>${esc(b)}</b>` : ''}</p>` + enlaces(u);
  }
  function detalleProgramado(tr, x) {
    const h = x.h, ev = [];
    if (h.sale != null) ev.push([h.sale, `Sale de ${esc(h.baseSale || 'base')}`]);
    if (h.llegaSitio != null) ev.push([h.llegaSitio, 'Llega al sitio']);
    for (const e of h.excursiones || []) { ev.push([e.sale, 'Sale del sitio']); ev.push([e.vuelve, 'Vuelve al sitio']); }
    if (h.saleSitio != null) ev.push([h.saleSitio, 'Deja el sitio']);
    if (h.llegaBodega != null) ev.push([h.llegaBodega, `Llega a ${esc(h.baseLlega || 'bodega')}`]);
    ev.sort((a, b) => a[0] - b[0]);
    const n = nombre(x.f);
    abrirHoja(x.pc.placa,
      (n ? `<p class="kv"><b>${esc(n)}</b></p>` : '')
      + `<p class="kv">${esc(tr.info.trabajo || '')} · ${esc(tr.info.direccion || '')}</p>`
      + `<p class="kv">Horario <b>${esc(x.f.inicio || '?')}–${esc(x.f.fin || '?')}</b>${x.f.equipo ? ' · ' + esc(x.f.equipo) : ''} · ${chip(h.estado)}</p>`
      + (x.pc.sinGps ? '<p class="kv">Esta placa no aparece en el GPS de INMEL.</p>' : '')
      + (ev.length ? `<ul class="crono">${ev.map(e => li(e[0], e[1])).join('')}</ul>` : '<p class="kv">Aún sin movimientos registrados.</p>')
      + ultimoHtml(h.ultimo)
      + (tr.sitio ? `<h2>Sitio del trabajo (${tr.sitio.origen})</h2>${enlaces(tr.sitio)}` : ''));
  }
  function detalleTurno(x) {
    const h = x.h, ev = [];
    if (x.t.ini != null) ev.push([x.t.ini, 'Inicia turno']);
    if (h.sale != null) ev.push([h.sale, 'Sale de base']);
    if (h.regresa != null) ev.push([h.regresa, 'Regresa a base']);
    if (x.t.fin != null) ev.push([x.t.fin, 'Termina turno']);
    ev.sort((a, b) => a[0] - b[0]);
    const n = nombre(x.f);
    abrirHoja(x.pc.placa, (n ? `<p class="kv"><b>${esc(n)}</b></p>` : '')
      + `<p class="kv">Emergencias ${esc(x.f.zona || '')} · turno <b>${esc(x.f.inicio)}–${esc(x.f.fin)}</b> · ${chip(h.estado)}</p>`
      + `<ul class="crono">${ev.map(e => li(e[0], e[1])).join('')}</ul>` + ultimoHtml(h.ultimo));
  }

  // ------------------------------------------------------------------ buscar
  let tBuscar = null;
  function buscar() {
    const q = $('qPlaca').value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const r = $('rBuscar');
    if (q.length < 2) { r.innerHTML = '<p class="nota">Escriba al menos 2 caracteres. Busca en toda la flota de Zona 1 y Zona 2.</p>'; return; }
    const hits = [...S.vehs.values()].filter(v => v.placa.includes(q)).sort((a, b) => (a.placa.indexOf(q) - b.placa.indexOf(q)) || a.placa.localeCompare(b.placa)).slice(0, 30);
    if (!hits.length) { r.innerHTML = '<div class="vacio">Ninguna placa del GPS coincide.</div>'; return; }
    r.innerHTML = '<div class="card">' + hits.map(v => `<div class="veh" data-b="${esc(v.placa)}"><div class="izq"><div class="pl">${esc(v.placa)}</div>`
      + `<div class="hitos">${esc(v.zona || '')} · ${esc(v.proceso || '')} · ${esc(v.tipo_vehiculo || '')}</div></div></div>`).join('') + '</div>';
    r.querySelectorAll('[data-b]').forEach(el => el.onclick = () => detallePlaca(el.dataset.b));
  }
  async function detallePlaca(placa) {
    const v = S.vehs.get(placa) || {};
    abrirHoja(placa, '<p class="kv">Cargando el día…</p>');
    try {
      const dia = S.dia, m = new Map();
      agregarPuntos(await rpcPos([placa], `${dia}T00:00:00`, 0), m);
      const pts = (m.get(placa) || []).filter(p => p.t < new Date(`${masDia(dia, 1)}T00:00:00`).getTime());
      const ev = [];
      for (let i = 1; i < pts.length; i++) {
        const a = C.baseDe(pts[i - 1], BASES), b = C.baseDe(pts[i], BASES);
        if (a && !b) ev.push([pts[i - 1].t, `Sale de ${esc(a)}`]);
        if (!a && b) ev.push([pts[i].t, `Llega a ${esc(b)}`]);
      }
      let km = 0; for (let i = 1; i < pts.length; i++) km += C.distancia(pts[i - 1], pts[i]) / 1000;
      const progs = S.prog.filter(f => C.corregirPlaca(f.placa, S.conocidas).placa === placa);
      abrirHoja(placa, `<p class="kv">${esc(v.zona || '')} · ${esc(v.proceso || '')} · ${esc(v.tipo_vehiculo || '')}</p>`
        + (progs.length ? progs.map(f => `<p class="kv">Programado: <b>${esc(f.tipo === 'emergencia' ? 'Emergencias' : f.trabajo || '')}</b> ${esc(f.inicio || '')}–${esc(f.fin || '')}${nombre(f) ? ' · ' + esc(nombre(f)) : ''}</p>`).join('') : '<p class="kv">No está en la programación de este día.</p>')
        + `<p class="kv">${pts.length} reportes · ${km.toFixed(1)} km en el día</p>`
        + (ev.length ? `<ul class="crono">${ev.map(e => li(e[0], e[1])).join('')}</ul>` : '<p class="kv">Sin salidas ni llegadas a base este día.</p>')
        + ultimoHtml(pts[pts.length - 1]));
    } catch (e) { abrirHoja(placa, `<p class="error">${esc(e.message)}</p>`); }
  }

  // ------------------------------------------------------------------ diccionario (solo este celular)
  function pintarAjustes() {
    $('dicInfo').textContent = S.dic ? `Nombres cargados: ${Object.keys(S.dic.m).length} entradas, generado ${S.dic.generado.replace('T', ' ').slice(0, 16)}.` : 'Sin nombres: este celular muestra solo placas.';
    $('sesInfo').textContent = S.sesion ? `Conectado como ${S.sesion.email || '—'}.` : '';
  }
  async function cargarDiccionario(archivo) {
    try {
      const j = JSON.parse(await archivo.text());
      if (j.tipo !== 'diccionario_enrutador' || !Array.isArray(j.filas)) throw new Error('Ese archivo no es un diccionario del Enrutador.');
      const m = {};
      const junta = (k, n) => { m[k] = m[k] && !m[k].split(' · ').includes(n) ? `${m[k]} · ${n}` : n; };
      for (const [dia, tipo, placa, inicio, nom] of j.filas) { junta(`${dia}|${tipo}|${placa}|${inicio}`, nom); if (!m[`${dia}|${placa}`]) m[`${dia}|${placa}`] = nom; }
      S.dic = { generado: j.generado, m }; ls.set('diccionario', S.dic);
      alert(`Listo: ${j.filas.length} nombres guardados solo en este celular.\nYa puede borrar el archivo descargado.`);
      calcular(); pintar();
    } catch (e) { alert(e.message); }
  }

  // ------------------------------------------------------------------ arranque
  function cerrarSesion() {
    S.sesion = null; ls.del('sesion');
    $('app').classList.add('oculto'); $('login').classList.remove('oculto');
  }
  function mostrarApp() {
    $('login').classList.add('oculto'); $('app').classList.remove('oculto');
    cargar(true);
  }
  function irVista(id) {
    S.vista = id;
    document.querySelectorAll('.vista').forEach(s => s.classList.toggle('oculto', s.id !== id));
    document.querySelectorAll('nav button').forEach(b => b.classList.toggle('act', b.dataset.v === id));
    if (id === 'vBuscar') buscar();
    pintar(); window.scrollTo(0, 0);
  }

  $('fLogin').onsubmit = async ev => {
    ev.preventDefault(); $('lError').textContent = '';
    try { await auth({ email: $('lEmail').value.trim(), password: $('lClave').value }, 'password'); $('lClave').value = ''; mostrarApp(); }
    catch (e) { $('lError').textContent = e.message; }
  };
  $('dia').value = S.dia; $('dia').max = hoyStr();
  $('dia').onchange = () => { S.dia = $('dia').value || hoyStr(); cargar(true); };
  document.querySelectorAll('#zonas button').forEach(b => {
    b.classList.toggle('act', b.dataset.z === S.zona);
    b.onclick = () => { S.zona = b.dataset.z; ls.set('zona', S.zona); document.querySelectorAll('#zonas button').forEach(x => x.classList.toggle('act', x === b)); pintar(); };
  });
  $('btnAct').onclick = () => cargar(true);
  document.querySelectorAll('nav button').forEach(b => b.onclick = () => irVista(b.dataset.v));
  $('hCerrar').onclick = () => $('hoja').classList.add('oculto');
  $('qPlaca').oninput = () => { clearTimeout(tBuscar); tBuscar = setTimeout(buscar, 150); };
  $('dicArchivo').onchange = e => { if (e.target.files[0]) cargarDiccionario(e.target.files[0]); e.target.value = ''; };
  $('dicBorrar').onclick = () => { if (confirm('¿Borrar los nombres de este celular?')) { S.dic = null; ls.del('diccionario'); calcular(); pintar(); } };
  $('salir').onclick = () => { if (confirm('¿Cerrar sesión en este celular?')) cerrarSesion(); };

  // Cada minuto, solo con la página visible y si es hoy.
  setInterval(() => { if (S.sesion && !document.hidden && S.dia === hoyStr()) cargar(false); }, 60000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && S.sesion && S.dia === hoyStr() && S.ultimaCarga && Date.now() - S.ultimaCarga > 60000) cargar(false);
  });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  if (S.sesion) mostrarApp(); else cerrarSesion();
})();
