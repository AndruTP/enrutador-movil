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
    dic: ls.get('diccionario', null), cargando: false, ultimaCarga: null, error: null,
    ult: new Map(), cat: new Map(), foco: null, radio: 200, capas: ls.get('mapaCapas', { prog: true, ae: true, otros: true }), mapa: null, ajustar: true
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
        S.hsePlacas = new Set(v.filter(x => /^HSEQ/i.test(x.proceso || '')).map(x => x.placa));
      }
      if (completo) {
        S.prog = await api(`programacion?dia=eq.${S.dia}&select=*&order=zona,inicio`);
        S.pts = new Map(); S.maxId = 0;
        S.desde = `${masDia(S.dia, -1)}T20:00:00`;
      }
      const placas = [...new Set([...S.prog.map(f => C.corregirPlaca(f.placa, S.conocidas).placa), ...(S.hsePlacas || [])])];
      if (placas.length) {
        const r = await rpcPos(placas, S.desde, S.maxId);
        agregarPuntos(r, S.pts); S.maxId = r.max_id;
      }
      const u = await api('rpc/ultimas_posiciones', { method: 'POST',
        body: JSON.stringify({ desde: `${masDia(S.dia, -1)}T20:00:00`, hasta: `${masDia(S.dia, 1)}T00:00:00` }) });
      S.ult = new Map(u.map(([placa, f, lat, lng]) => [placa, { t: new Date(f).getTime(), lat, lng }]));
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
      const fh = tr.filas.find(x => x.f.criticidad || x.f.supervision);
      tr.hse = fh ? { criticidad: fh.f.criticidad, supervision: fh.f.supervision, prioridad: fh.f.prioridad, ot: fh.f.ot,
        ssl: S.dic ? S.dic.m[`${fh.f.dia}|ssl|${fh.f.placa}|${fh.f.inicio || ''}`] || '' : '' } : null;
      const hseMap = new Map([...(S.hsePlacas || [])].filter(p => S.pts.has(p)).map(p => [p, S.pts.get(p)]));
      tr.visHse = C.visitasHse(tr.sitio, hseMap, t0, Math.min(t1, ahora ?? Infinity));
      tr.alertaHse = !!(tr.hse && /presencial/i.test(tr.hse.supervision || '') && ahora && tr.turno.ini != null
        && ahora > tr.turno.ini + 60 * MIN && !tr.visHse.some(v => !v.paso));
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
    // Qué es cada placa hoy (para el mapa). Emergencias: el turno en curso o el más cercano.
    const cat = new Map();
    for (const tr of trabajos.values()) for (const x of tr.filas) if (!x.pc.sinGps && !cat.has(x.pc.placa))
      cat.set(x.pc.placa, { tipo: 'prog', x, tr, estado: x.enBaseTarde > 5 ? 'tarde' : x.h.estado });
    const t = ahora ?? new Date(`${S.dia}T12:00:00`).getTime();
    const distT = x => x.t.ini == null ? Infinity : (t >= x.t.ini && t <= (x.t.fin ?? x.t.ini) ? 0 : Math.min(Math.abs(t - x.t.ini), Math.abs(t - (x.t.fin ?? x.t.ini))));
    for (const x of turnos) {
      if (x.pc.sinGps) continue;
      const prev = cat.get(x.pc.placa);
      if (!prev || (prev.tipo === 'ae' && distT(x) < distT(prev.x)))
        cat.set(x.pc.placa, { tipo: 'ae', x, estado: x.sinSalir > 5 ? 'tarde' : x.h.estado });
    }
    S.cat = cat;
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
    const sinHse = trs.filter(t => t.alertaHse).length;
    let h = `<div class="resumen"><div class="ok"><b>${salieron}</b><span>salieron</span></div><div class="ok"><b>${enSitio}</b><span>en sitio</span></div>`
      + `<div class="mal"><b>${tardeBase}</b><span>en base tarde</span></div><div class="gris"><b>${sinGps}</b><span>sin GPS/rep.</span></div></div>`
      + (sinHse ? `<p class="nota" style="margin:-4px 0 10px"><span class="tarde">🦺 ${sinHse} trabajo(s) con supervisión presencial sin visita de vehículo HSE.</span></p>` : '');
    trs.forEach((t, i) => {
      h += `<div class="card"><div class="cardCab"><button class="btnMapa" data-m="${i}">🗺️ Mapa</button><span class="z">${esc(t.info.zona || '')}</span><div class="t">${esc(t.info.trabajo || 'Trabajo')}</div>`
        + `<div class="d">${esc(t.info.direccion || '')}${t.info.circuito ? ' · ' + esc(t.info.circuito) : ''}</div>`
        + `<div class="d">${esc(t.horario)} · sitio ${t.sitio ? (t.sitio.origen === 'fijado' ? 'fijado' : 'deducido') : 'aún sin deducir'}</div>${hseHtml(t)}</div>`;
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
    v.querySelectorAll('[data-m]').forEach(b => b.onclick = () => verEnMapa({ tipo: 'trabajo', tr: trs[Number(b.dataset.m)] }));
    v.querySelectorAll('[data-p]').forEach(el => el.onclick = () => {
      const [i, j] = el.dataset.p.split(':').map(Number); detalleProgramado(trs[i], trs[i].filas[j]);
    });
  }

  function hseHtml(t) {
    const p = t.hse, real = (t.visHse || []).filter(x => !x.paso);
    if (!p && !real.length) return '';
    const crit = p && p.criticidad ? `<span class="crit ${esc(p.criticidad.toLowerCase())}">${esc(p.criticidad)}</span> ` : '';
    const plan = p ? `${crit}${esc(p.supervision || '')}${p.ssl ? ' · ' + esc(p.ssl) : ''}` : '';
    const vis = real.length ? real.map(x => `<b>${esc(x.placa)}</b> ${hora(x.llega)}–${hora(x.sale)}`).join(' · ')
      : t.alertaHse ? '<span class="tarde">sin visita HSE</span>' : '<span class="gris">sin visita aún</span>';
    return `<div class="hseL">🦺 ${plan}${plan ? '<br>' : ''}Visita: ${vis}</div>`;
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
    if (S.vista === 'vMapa') pintarMapa();
    if (S.vista === 'vHse') pintarHse();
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
      + `<button class="secundario" id="hMapa">🗺️ Ver el trabajo en el mapa</button>`
      + ultimoHtml(h.ultimo)
      + (tr.sitio ? `<h2>Sitio del trabajo (${tr.sitio.origen})</h2>${enlaces(tr.sitio)}` : ''));
    $('hMapa').onclick = () => verEnMapa({ tipo: 'trabajo', tr });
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
      + `<ul class="crono">${ev.map(e => li(e[0], e[1])).join('')}</ul>`
      + (x.pc.sinGps ? '' : `<button class="secundario" id="hMapa">🗺️ Ver en el mapa</button>`) + ultimoHtml(h.ultimo));
    if (!x.pc.sinGps) $('hMapa').onclick = () => verEnMapa({ tipo: 'turno', x });
  }



  // ------------------------------------------------------------------ HSE: seguimiento a los vehículos HSEQ
  /** Paradas de ≥ 10 min (puntos a ≤ 150 m del primero del grupo), fuera de las bases. */
  function paradas(pts) {
    const out = [];
    let i = 0;
    while (i < pts.length) {
      let j = i;
      while (j + 1 < pts.length && C.distancia(pts[i], pts[j + 1]) <= 150) j++;
      const dur = pts[j].t - pts[i].t;
      if (dur >= 10 * MIN && !C.baseDe(pts[i], BASES)) {
        const g = pts.slice(i, j + 1);
        out.push({ llega: pts[i].t, sale: pts[j].t, min: dur / MIN, lat: g.reduce((a, p) => a + p.lat, 0) / g.length, lng: g.reduce((a, p) => a + p.lng, 0) / g.length, fin: j === pts.length - 1, inicio: i === 0 });
      }
      i = j + 1;
    }
    return out;
  }
  /** ¿A qué corresponde una parada? Trabajo programado cuyo sitio está cerca, o vehículos programados/AE presentes. */
  function asociar(par) {
    const tr = S.res && S.res.trabajos.find(t => t.sitio && C.distancia(t.sitio, par) <= 250);
    const con = [];
    for (const [placa, c] of S.cat) {
      const pts = S.pts.get(placa) || [];
      if (pts.some(p => p.t >= par.llega - 5 * MIN && p.t <= par.sale + 5 * MIN && C.distancia(p, par) <= 200)) con.push({ placa, c });
    }
    return { tr, con };
  }
  function pintarHse() {
    const v = $('vHse');
    if (!S.res) { v.innerHTML = ''; return; }
    const ahora = S.res.ahora;
    const lista = [...(S.hsePlacas || [])].filter(p => !S.zona || ((S.vehs.get(p) || {}).zona || '').toUpperCase() === S.zona).map(placa => {
      const veh = S.vehs.get(placa) || {};
      const pts = (S.pts.get(placa) || []).filter(p => fechaStr(new Date(p.t)) === S.dia);
      const u = S.ult.get(placa) || pts[pts.length - 1];
      let sale = null;
      for (let i = 1; i < pts.length; i++) if (C.baseDe(pts[i - 1], BASES) && !C.baseDe(pts[i], BASES)) { sale = pts[i - 1].t; break; }
      let km = 0; for (let i = 1; i < pts.length; i++) km += C.distancia(pts[i - 1], pts[i]) / 1000;
      const par = paradas(pts).map(p => ({ ...p, ...asociar(p) }));
      let estado = 'sin_reporte', txt = 'Sin reporte hoy';
      if (u) {
        const b = C.baseDe(u, BASES);
        if (ahora && ahora - u.t > 30 * MIN) { estado = 'sin_reporte'; txt = `Sin reporte (${hace(u.t)})`; }
        else if (b) { estado = 'en_base'; txt = 'En base'; }
        else {
          const ult = par[par.length - 1];
          if (ult && ult.fin && ult.tr) { estado = 'en_sitio'; txt = 'En trabajo'; }
          else { estado = 'en_calle'; txt = 'En calle'; }
        }
      }
      return { placa, veh, pts, u, sale, km, par, estado, txt };
    }).sort((a, b) => ['en_sitio', 'en_calle', 'en_base', 'sin_reporte'].indexOf(a.estado) - ['en_sitio', 'en_calle', 'en_base', 'sin_reporte'].indexOf(b.estado) || a.placa.localeCompare(b.placa));
    const cuenta = e => lista.filter(x => x.estado === e).length;
    const sinVisita = S.res.trabajos.filter(t => t.alertaHse && (!S.zona || (t.info.zona || '').toUpperCase() === S.zona));
    let h = `<div class="resumen"><div class="ok"><b>${cuenta('en_sitio')}</b><span>en trabajo</span></div><div class="ok"><b>${cuenta('en_calle')}</b><span>en calle</span></div>`
      + `<div class="warn"><b>${cuenta('en_base')}</b><span>en base</span></div><div class="gris"><b>${cuenta('sin_reporte')}</b><span>sin reporte</span></div></div>`;
    if (sinVisita.length) h += `<div class="card"><div class="cardCab"><div class="t tarde">Presenciales sin visita HSE (${sinVisita.length})</div>`
      + sinVisita.map(t => `<div class="d">${esc(t.info.zona || '')} · <b>${esc(t.info.trabajo || '')}</b> · ${esc(t.horario)}${t.hse && t.hse.criticidad ? ' · ' + esc(t.hse.criticidad) : ''}${t.hse && t.hse.ssl ? ' · ' + esc(t.hse.ssl) : ''}</div>`).join('') + '</div></div>';
    if (!lista.length) h += '<div class="vacio">No hay vehículos HSEQ en el GPS para esta zona.</div>';
    h += lista.map((x, i) => {
      const parHtml = x.par.length ? x.par.map(p => {
        const que = p.inicio ? '<span class="gris">amaneció aquí (antes de salir)</span>' + (p.tr ? ` · ${esc(p.tr.info.trabajo || '')}` : '') : p.tr ? `<b>${esc(p.tr.info.trabajo || 'Trabajo')}</b> (${esc(p.tr.info.zona || '')})`
          : p.con.length ? 'con ' + p.con.slice(0, 4).map(o => `<b>${esc(o.placa)}</b>${o.c.tipo === 'ae' ? ' (AE)' : ''}`).join(', ')
          : `<a href="https://www.google.com/maps/search/?api=1&query=${p.lat.toFixed(6)},${p.lng.toFixed(6)}" target="_blank" rel="noopener">sin trabajo asociado ↗</a>`;
        return `<div class="hitos">${hora(p.llega)}–${p.fin ? 'ahora' : hora(p.sale)} (${Math.round(p.min)} min) · ${que}</div>`;
      }).join('') : '<div class="hitos">Sin paradas de 10 min o más.</div>';
      return `<div class="card"><div class="veh" data-h="${i}"><div class="izq"><div class="pl">${esc(x.placa)} <span class="nom">${esc(x.veh.tipo_vehiculo || '')} · ${esc(x.veh.zona || '')}</span></div>`
        + `<div class="hitos">${x.sale ? `salió <b>${hora(x.sale)}</b> · ` : ''}${x.km.toFixed(1)} km${x.u ? ` · último ${hora(x.u.t)}` : ''}</div></div>${chip(x.estado).replace(/>[^<]*</, `>${esc(x.txt)}<`)}</div>`
        + `<div style="padding:0 11px 9px">${parHtml}</div></div>`;
    }).join('');
    v.innerHTML = h;
    v.querySelectorAll('[data-h]').forEach(el => el.onclick = () => {
      const x = lista[Number(el.dataset.h)];
      if (x.pts.length) verEnMapa({ tipo: 'placa', placa: x.placa, pts: x.pts }); else detallePlaca(x.placa);
    });
  }

  // ------------------------------------------------------------------ mapa (Leaflet se carga solo al abrirlo)
  const COL = { en_sitio: '#1f9e8c', salio: '#1f9e8c', en_bodega: '#1f9e8c', en_camino: '#2f7fd1', fuera_sitio: '#2f7fd1', en_calle: '#2f7fd1',
    en_base: '#d49a2a', volvio_base: '#d49a2a', no_ha_salido: '#d49a2a', tarde: '#d9453b', terminado: '#7d8a96', antes: '#7d8a96',
    sin_reporte: '#7d8a96', fuera: '#7d8a96', otro: '#37474f', hse: '#f07c1b' };
  const ETQ2 = { ...ETQ, tarde: 'Tarde en base', otro: 'Sin programación', hse: '🦺 HSE' };
  let leafletListo = null;
  // Primero la copia local (vendor/); si no está, la de cdnjs.
  const LEAFLET = [['vendor/leaflet/leaflet.css', 'vendor/leaflet/leaflet.js'],
    ['https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css', 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js']];
  function cargarDe(css, js) {
    return new Promise((ok, mal) => {
      const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = css; document.head.appendChild(l);
      const sc = document.createElement('script'); sc.src = js;
      sc.onload = ok; sc.onerror = () => { l.remove(); sc.remove(); mal(); }; document.head.appendChild(sc);
    });
  }
  function cargarLeaflet() {
    if (window.L) return Promise.resolve();
    if (leafletListo) return leafletListo;
    leafletListo = cargarDe(...LEAFLET[0]).catch(() => cargarDe(...LEAFLET[1]))
      .catch(() => { leafletListo = null; throw new Error('No se pudo cargar el mapa (falta la carpeta vendor/leaflet en GitHub y no hay acceso a cdnjs).'); });
    return leafletListo;
  }
  function altoMapa() {
    const el = $('mapa');
    const alto = window.innerHeight - document.querySelector('header').offsetHeight - document.querySelector('nav').offsetHeight - $('mapaBarra').offsetHeight;
    el.style.height = Math.max(240, alto) + 'px';
    if (S.mapa) S.mapa.invalidateSize();
  }
  async function abrirMapa() {
    pintarEstado();
    try { await cargarLeaflet(); } catch (e) { $('mapaBarra').innerHTML = `<p class="error">${esc(e.message)}</p>`; return; }
    if (!S.mapa) {
      const m = S.mapa = L.map('mapa', { zoomControl: false, attributionControl: true }).setView([4.62, -74.14], 12);
      const calles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' });
      const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 19, attribution: '© Esri' });
      calles.addTo(m);
      L.control.layers({ Calles: calles, Satélite: sat }, null, { position: 'topright' }).addTo(m);
      L.control.zoom({ position: 'bottomleft' }).addTo(m);
      S.capa = L.layerGroup().addTo(m);
      for (const b of BASES) {
        L.circle([b.lat, b.lng], { radius: b.radio_m, color: '#d49a2a', weight: 1, fillOpacity: 0.08, interactive: false }).addTo(m);
        L.marker([b.lat, b.lng], { icon: L.divIcon({ className: 'sitioIco', html: '🏭', iconSize: [24, 24] }), interactive: false }).addTo(m);
      }
      // Fondo tenue (gris) por defecto para que resalten los vehículos; el botón 🎨 le devuelve el color.
      const color = L.DomUtil.create('button', 'miPos btnColor'); color.title = 'Color del mapa';
      const aplicarColor = () => { const c = ls.get('mapaColor', false); $('mapa').classList.toggle('tenue', !c); color.innerHTML = c ? '◐' : '🎨'; };
      $('mapa').appendChild(color); L.DomEvent.disableClickPropagation(color);
      color.onclick = () => { ls.set('mapaColor', !ls.get('mapaColor', false)); aplicarColor(); };
      aplicarColor();
      const btn = L.DomUtil.create('button', 'miPos'); btn.innerHTML = '◎'; btn.title = 'Mi ubicación';
      $('mapa').appendChild(btn); L.DomEvent.disableClickPropagation(btn);
      btn.onclick = () => m.locate({ setView: true, maxZoom: 16, enableHighAccuracy: true });
      m.on('locationfound', e => {
        if (S.yo) m.removeLayer(S.yo);
        S.yo = L.circleMarker(e.latlng, { radius: 8, color: '#fff', weight: 3, fillColor: '#1a73e8', fillOpacity: 1 }).addTo(m);
      });
      m.on('locationerror', () => alert('No se pudo obtener su ubicación (revise el permiso del navegador).'));
      m.on('popupopen', e => {
        const b = e.popup.getElement().querySelector('[data-det]');
        if (b) b.onclick = () => { m.closePopup(); abrirDetalle(b.dataset.det); };
      });
      window.addEventListener('resize', altoMapa);
      // Lejos (zoom bajo) los íconos se achican para no taparse.
      const escala = () => { const z = m.getZoom(); $('mapa').classList.toggle('zLejos', z < 13); $('mapa').classList.toggle('zMedio', z === 13 || z === 14); };
      m.on('zoomend', escala); escala();
    }
    pintarMapa();
  }
  function verEnMapa(foco) {
    $('hoja').classList.add('oculto');
    S.foco = foco; S.ajustar = true;
    irVista('vMapa');
  }
  function abrirDetalle(placa) {
    const c = S.cat.get(placa);
    if (c && c.tipo === 'prog') detalleProgramado(c.tr, c.x);
    else if (c && c.tipo === 'ae') detalleTurno(c.x);
    else detallePlaca(placa);
  }
  function nombreDe(placa) { const c = S.cat.get(placa); return c ? nombre(c.x.f) : ''; }
  function popupHtml(placa, p, extra = '') {
    const c = S.cat.get(placa), v = S.vehs.get(placa) || {}, n = nombreDe(placa);
    const que = c ? (c.tipo === 'prog' ? `${esc(c.tr.info.trabajo || 'Programado')} · ${esc(c.x.f.inicio || '')}–${esc(c.x.f.fin || '')}`
      : `Emergencias · ${esc(c.x.f.inicio)}–${esc(c.x.f.fin)}`) : `${esc(v.proceso || '')} · ${esc(v.tipo_vehiculo || '')}`;
    const est = c ? c.estado : (S.hsePlacas && S.hsePlacas.has(placa) ? 'hse' : 'otro');
    const f = k => Number(k).toFixed(6);
    return `<div class="pp"><b>${esc(placa)}</b> <span style="color:${COL[est] || '#555'};font-weight:600">${ETQ2[est] || est}</span>`
      + (n ? `<div>${esc(n)}</div>` : '') + `<div class="pl2">${que}</div><div class="pl2">Reporte ${hora(p.t)} (${hace(p.t)})${extra}</div>`
      + `<div class="acc"><button data-det="${esc(placa)}">Detalle</button><a href="https://www.google.com/maps/dir/?api=1&destination=${f(p.lat)},${f(p.lng)}" target="_blank" rel="noopener">Maps</a>`
      + `<a href="https://waze.com/ul?ll=${f(p.lat)},${f(p.lng)}&navigate=yes" target="_blank" rel="noopener">Waze</a></div></div>`;
  }
  // Íconos por tipo de vehículo (silueta blanca sobre el color del estado).
  const W = 'fill="#fff"';
  const RUEDAS = (a, b) => `<circle cx="${a}" cy="17" r="2.2" ${W}/><circle cx="${b}" cy="17" r="2.2" ${W}/>`;
  const SVG = {
    carro: `<path ${W} d="M3 15.5v-3.2c0-.6.4-1.1 1-1.2l1.6-.3 1.9-3.6c.3-.6.9-.9 1.5-.9h5.9c.6 0 1.2.3 1.5.8l2.3 3.6 1.4.3c.6.1 1 .6 1 1.2v3.3z"/>${RUEDAS(7, 17)}`,
    camion: `<path ${W} d="M2 5.5h11.5v9.8H2zM14.5 8.5h3.6l3.4 3.8v3H14.5z"/>${RUEDAS(6, 17.5)}`,
    grua: `<path ${W} d="M2 10.5h11v4.8H2zM14 8.5h3.6l3.4 3.8v3H14z"/><path d="M4 10.5 L12.5 3.5 L13.2 9" stroke="#fff" stroke-width="1.8" fill="none" stroke-linecap="round"/>${RUEDAS(6, 17.5)}`,
    moto: `<circle cx="5.5" cy="15.5" r="3.2" fill="none" stroke="#fff" stroke-width="2"/><circle cx="18.5" cy="15.5" r="3.2" fill="none" stroke="#fff" stroke-width="2"/><path ${W} d="M8.5 15l3-5h4l1.4-2.5h2.3v1.6h-1.3L16.6 11l2.4 3.6-1.3.9-2.2-3.1h-2.4L10.4 16z"/>`
  };
  function tipoIcono(placa) {
    const v = S.vehs.get(placa) || {};
    const t = (v.tipo_vehiculo || '').toUpperCase(), pr = (v.proceso || '').toUpperCase();
    if (t.includes('MOTO')) return 'moto';
    if (pr.includes('GRUA') || t.includes('GRUA')) return 'grua';
    if (t.includes('CAMION') && !t.includes('CAMIONETA') || t.includes('CANASTA') || t.includes('VOLQ')) return 'camion';
    return 'carro';
  }
  function marcador(placa, p, { etiqueta = false, grande = false, extra = '' } = {}) {
    const c = S.cat.get(placa), est = c ? c.estado : (S.hsePlacas && S.hsePlacas.has(placa) ? 'hse' : 'otro');
    const viejo = S.res && S.res.ahora && S.res.ahora - p.t > 30 * MIN;
    const tam = grande ? 34 : c || est === 'hse' ? 28 : 24;
    const html = `<div class="mk${viejo ? ' viejo' : ''}" style="background:${COL[est] || COL.otro};width:${tam}px;height:${tam}px">`
      + `<svg viewBox="0 0 24 22" width="${Math.round(tam * 0.68)}" height="${Math.round(tam * 0.62)}">${SVG[tipoIcono(placa)]}</svg></div>`;
    const mk = L.marker([p.lat, p.lng], { icon: L.divIcon({ className: 'mkCaja', html, iconSize: [tam, tam], iconAnchor: [tam / 2, tam / 2], popupAnchor: [0, -tam / 2] }),
      zIndexOffset: c ? 500 : est === 'hse' ? 400 : 0, riseOnHover: true }).bindPopup(popupHtml(placa, p, extra));
    if (etiqueta) mk.bindTooltip(placa, { permanent: true, direction: 'right', offset: [tam / 2, 0], className: 'etqPlaca' });
    return mk.addTo(S.capa);
  }
  const zonaDe = placa => { const c = S.cat.get(placa); return ((c ? c.x.f.zona : (S.vehs.get(placa) || {}).zona) || '').toUpperCase(); };
  const traza = (pts, color) => pts.length > 1 && L.polyline(pts.map(p => [p.lat, p.lng]), { color, weight: 3, opacity: 0.55 }).addTo(S.capa);

  function barraFoco(txt) {
    $('mapaBarra').innerHTML = `<div class="foco"><div class="txt">${txt}</div><button class="ico" id="mSalir" aria-label="Ver todos">✕</button></div>`
      + `<button class="chipM ${S.radio === 200 ? 'act' : ''}" data-r="200">Geocerca 200 m</button><button class="chipM ${S.radio === 500 ? 'act' : ''}" data-r="500">500 m</button>`;
    $('mSalir').onclick = () => { S.foco = null; S.ajustar = true; pintarMapa(); };
    $('mapaBarra').querySelectorAll('[data-r]').forEach(b => b.onclick = () => { S.radio = Number(b.dataset.r); S.ajustar = true; pintarMapa(); });
  }
  /** Vehículos de la flota (fuera de 'excluir') cuya última posición está dentro del radio. */
  function enGeocerca(centro, excluir) {
    const out = [];
    for (const [placa, p] of S.ult) if (!excluir.has(placa) && C.distancia(centro, p) <= S.radio) out.push({ placa, p, d: C.distancia(centro, p) });
    return out.sort((a, b) => a.d - b.d);
  }

  function pintarMapa() {
    if (!S.mapa || S.vista !== 'vMapa') return;
    S.capa.clearLayers();
    const ahora = S.res ? S.res.ahora : null, limites = [];
    const f = S.foco;
    if (f && f.tipo === 'trabajo') {
      // Volver a encontrar el trabajo tras recalcular (los objetos cambian en cada carga).
      const k = claveTrabajo(f.tr.info);
      const tr = (S.res && S.res.trabajos.find(t => claveTrabajo(t.info) === k)) || f.tr; f.tr = tr;
      const propias = new Set(tr.filas.map(x => x.pc.placa));
      let txt = `<b>${esc(tr.info.trabajo || 'Trabajo')}</b> · ${esc(tr.info.direccion || '')} · ${esc(tr.horario)}<br>`;
      const desde = (tr.turno.ini ?? new Date(`${S.dia}T05:00:00`).getTime()) - 60 * MIN;
      const enSitio = tr.filas.filter(x => x.h.estado === 'en_sitio').length;
      for (const x of tr.filas) {
        if (x.pc.sinGps) continue;
        const pts = x.pts.filter(p => p.t >= desde && (ahora == null || p.t <= ahora));
        const c = S.cat.get(x.pc.placa);
        traza(pts, COL[c ? c.estado : 'otro'] || '#555');
        const u = S.ult.get(x.pc.placa) || pts[pts.length - 1];
        if (u) { marcador(x.pc.placa, u, { etiqueta: true, grande: true }); limites.push([u.lat, u.lng]); }
      }
      txt += `${tr.filas.length} vehículos · ${enSitio} en sitio${tr.filas.some(x => x.pc.sinGps) ? ` · sin GPS: ${tr.filas.filter(x => x.pc.sinGps).map(x => esc(x.pc.placa)).join(', ')}` : ''}`;
      if (tr.sitio) {
        L.circle([tr.sitio.lat, tr.sitio.lng], { radius: S.radio, color: '#1f9e8c', weight: 2, fillOpacity: 0.08, dashArray: '6 5', interactive: false }).addTo(S.capa);
        L.marker([tr.sitio.lat, tr.sitio.lng], { icon: L.divIcon({ className: 'sitioIco', html: '📍', iconSize: [24, 24], iconAnchor: [12, 22] }) })
          .bindPopup(`<b>Sitio del trabajo</b> (${tr.sitio.origen})<div class="acc"><a href="https://waze.com/ul?ll=${tr.sitio.lat.toFixed(6)},${tr.sitio.lng.toFixed(6)}&navigate=yes" target="_blank" rel="noopener">Waze</a></div>`).addTo(S.capa);
        limites.push([tr.sitio.lat, tr.sitio.lng]);
        const otros = enGeocerca(tr.sitio, propias);
        for (const o of otros) marcador(o.placa, o.p, { etiqueta: true, extra: ` · a ${Math.round(o.d)} m del sitio` });
        const esHse = pl => S.hsePlacas && S.hsePlacas.has(pl);
        txt += `<br>Otros en la geocerca (${S.radio} m): ${otros.length ? otros.map(o => `${esHse(o.placa) ? '🦺' : ''}<b>${esc(o.placa)}</b>`).join(', ') : 'ninguno'}`;
        const vh = (tr.visHse || []).filter(v => !v.paso);
        txt += `<br>🦺 Visitas HSE hoy: ${vh.length ? vh.map(v => `<b>${esc(v.placa)}</b> ${hora(v.llega)}–${hora(v.sale)}`).join(', ') : tr.alertaHse ? '<span class="tarde">ninguna (presencial)</span>' : 'ninguna'}`;
      } else txt += '<br>Sitio aún sin deducir: se muestran solo los vehículos del trabajo.';
      barraFoco(txt);
    } else if (f && (f.tipo === 'turno' || f.tipo === 'placa')) {
      const placa = f.tipo === 'turno' ? f.x.pc.placa : f.placa;
      let pts, txt;
      if (f.tipo === 'turno') {
        const x = (S.res && S.res.turnos.find(y => y.pc.placa === placa && y.f.inicio === f.x.f.inicio)) || f.x; f.x = x;
        const t0 = (x.t.ini ?? 0) - 60 * MIN, t1 = Math.min(x.t.fin ?? Infinity, ahora ?? Infinity) + 30 * MIN;
        pts = (S.pts.get(placa) || []).filter(p => p.t >= t0 && p.t <= t1);
        txt = `<b>${esc(placa)}</b>${nombre(x.f) ? ' · ' + esc(nombre(x.f)) : ''} · Emergencias ${esc(x.f.inicio)}–${esc(x.f.fin)} · ${ETQ[x.h.estado] || ''}`;
      } else { pts = f.pts; txt = `<b>${esc(placa)}</b> · recorrido del ${esc(S.dia)}`; }
      traza(pts, '#2f7fd1');
      const u = S.ult.get(placa) || pts[pts.length - 1];
      if (u) {
        marcador(placa, u, { etiqueta: true, grande: true }); limites.push([u.lat, u.lng]);
        L.circle([u.lat, u.lng], { radius: S.radio, color: '#2f7fd1', weight: 2, fillOpacity: 0.06, dashArray: '6 5', interactive: false }).addTo(S.capa);
        const otros = enGeocerca(u, new Set([placa]));
        for (const o of otros) marcador(o.placa, o.p, { etiqueta: true, extra: ` · a ${Math.round(o.d)} m` });
        txt += `<br>Cerca (${S.radio} m): ${otros.length ? otros.map(o => `<b>${esc(o.placa)}</b>`).join(', ') : 'ninguno'}`;
      }
      for (const p of pts) limites.push([p.lat, p.lng]);
      barraFoco(txt);
    } else {
      // Toda la flota, por capas.
      const n = { prog: 0, ae: 0, hse: 0, otros: 0 };
      for (const [placa, p] of S.ult) {
        if (S.zona && zonaDe(placa) !== S.zona) continue;
        const c = S.cat.get(placa), capa = c ? c.tipo === 'prog' ? 'prog' : 'ae' : S.hsePlacas && S.hsePlacas.has(placa) ? 'hse' : 'otros';
        n[capa]++;
        if (S.capas[capa] === false) continue;
        marcador(placa, p); limites.push([p.lat, p.lng]);
      }
      $('mapaBarra').innerHTML = [['prog', 'Programados', COL.en_sitio], ['ae', 'Emergencias', COL.en_camino], ['hse', 'HSE', COL.hse], ['otros', 'Otros', COL.otro]]
        .map(([k, t, col]) => `<button class="chipM ${S.capas[k] !== false ? 'act' : ''}" data-c="${k}"><i style="background:${col}"></i>${t} ${n[k]}</button>`).join('')
        + '<span class="nota" style="width:100%;margin:2px 0 0">Verde: en sitio/salió · Azul: en camino · Ámbar: en base · Rojo: tarde · Gris: sin reporte</span>';
      $('mapaBarra').querySelectorAll('[data-c]').forEach(b => b.onclick = () => {
        S.capas[b.dataset.c] = S.capas[b.dataset.c] === false; ls.set('mapaCapas', S.capas); pintarMapa();
      });
    }
    altoMapa();
    if (S.ajustar && limites.length) {
      S.mapa.fitBounds(limites, { padding: [40, 40], maxZoom: f ? 16 : 13 });
      S.ajustar = false;
    }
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
        + (pts.length ? `<button class="secundario" id="hMapa">🗺️ Ver recorrido en el mapa</button>` : '')
        + ultimoHtml(pts[pts.length - 1]));
      if (pts.length) $('hMapa').onclick = () => verEnMapa({ tipo: 'placa', placa, pts });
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
    window.scrollTo(0, 0);
    if (id === 'vMapa') abrirMapa(); else pintar();
  }

  $('fLogin').onsubmit = async ev => {
    ev.preventDefault(); $('lError').textContent = '';
    try { await auth({ email: $('lEmail').value.trim(), password: $('lClave').value }, 'password'); $('lClave').value = ''; mostrarApp(); }
    catch (e) { $('lError').textContent = e.message; }
  };
  $('dia').value = S.dia; $('dia').max = hoyStr();
  $('dia').onchange = () => { S.dia = $('dia').value || hoyStr(); S.ajustar = true; cargar(true); };
  document.querySelectorAll('#zonas button').forEach(b => {
    b.classList.toggle('act', b.dataset.z === S.zona);
    b.onclick = () => { S.zona = b.dataset.z; ls.set('zona', S.zona); S.ajustar = true; document.querySelectorAll('#zonas button').forEach(x => x.classList.toggle('act', x === b)); pintar(); };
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
