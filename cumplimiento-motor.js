/* Cálculos de cumplimiento: programación vs GPS.
 * Sin dependencias de la página: recibe puntos y devuelve hitos, para poder probarlo aparte.
 */
(function (g) {
  'use strict';
  const D = (a, b) => {
    const R = 6371000, r = Math.PI / 180;
    const h = Math.sin((b.lat - a.lat) * r / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin((b.lng - a.lng) * r / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
  };
  const MIN = 60000;
  const R_SITIO = 200;          // radio del sitio de trabajo
  const EXCURSION_MIN = 3;      // salidas del sitio más cortas no cuentan (saltos del GPS, parqueo)

  // ------------------------------------------------------------------ placas
  function dl(a, b) {               // Damerau-Levenshtein (transposición = 1)
    const m = a.length, n = b.length, d = [];
    for (let i = 0; i <= m; i++) { d[i] = [i]; }
    for (let j = 0; j <= n; j++) d[0][j] = j;
    for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) {
      const c = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
    return d[m][n];
  }
  /** Devuelve {placa, original?, distancia?, sinGps?, sugerencia?} usando las placas del KML.
   *  - alias confirmado por el usuario: se usa siempre
   *  - 1 carácter de diferencia (o dos letras invertidas): se corrige sola
   *  - 2 caracteres: solo se sugiere; el usuario la confirma */
  function corregirPlaca(raw, conocidas, alias = {}) {
    const p = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (alias[p] && conocidas.has(alias[p])) return { placa: alias[p], original: p, confirmada: true };
    if (conocidas.has(p)) return { placa: p };
    let mejor = null, empate = false;
    for (const c of conocidas) {
      if (Math.abs(c.length - p.length) > 1) continue;
      const k = dl(p, c);
      if (!mejor || k < mejor.k) { mejor = { c, k }; empate = false; } else if (k === mejor.k) empate = true;
    }
    if (mejor && mejor.k === 1 && !empate) return { placa: mejor.c, original: p, distancia: 1 };
    if (mejor && mejor.k === 2 && !empate) return { placa: p, sinGps: true, sugerencia: mejor.c };
    return { placa: p, sinGps: true };
  }

  // ------------------------------------------------------------------ tiempos
  function hm(dia, txt) {          // '07:30' -> ms del día; null si no es hora (PDTE)
    const m = String(txt || '').match(/^(\d{1,2}):(\d{2})/);
    if (!m) return null;
    return new Date(`${dia}T${m[1].padStart(2, '0')}:${m[2]}:00`).getTime();
  }
  function turno(dia, ini, fin) {   // fin <= inicio => termina al día siguiente
    const a = hm(dia, ini); let b = hm(dia, fin);
    if (a != null && b != null && b <= a) b += 24 * 60 * MIN;
    return { ini: a, fin: b };
  }

  function baseDe(p, bases) {
    for (const b of bases) if (D(p, b) <= (b.radio_m || 150)) return b.nombre;
    return null;
  }

  // ------------------------------------------------------------------ sitio
  /** Paradas ≥ minMin fuera de base: [{t0,t1,min,lat,lng}] */
  function paradas(pts, bases, minMin = 10, r = 120) {
    const out = [];
    for (let i = 0; i < pts.length;) {
      let j = i;
      while (j + 1 < pts.length && D(pts[i], pts[j + 1]) <= r) j++;
      const min = (pts[j].t - pts[i].t) / MIN;
      if (min >= minMin && !baseDe(pts[i], bases)) {
        const seg = pts.slice(i, j + 1);
        out.push({ t0: pts[i].t, t1: pts[j].t, min,
          lat: seg.reduce((s, p) => s + p.lat, 0) / seg.length, lng: seg.reduce((s, p) => s + p.lng, 0) / seg.length });
      }
      i = j + 1;
    }
    return out;
  }
  /** Sitio del trabajo = parada donde coinciden más vehículos del grupo (y más tiempo). */
  function deducirSitio(grupo, bases, t0, t1) {
    const todas = [];
    for (const { placa, pts } of grupo) {
      for (const s of paradas(pts.filter(p => p.t >= t0 && p.t <= t1), bases)) todas.push({ placa, ...s });
    }
    let mejor = null;
    for (const a of todas) {
      const cerca = todas.filter(x => D(a, x) <= R_SITIO);
      const score = [new Set(cerca.map(x => x.placa)).size, cerca.reduce((s, x) => s + x.min, 0)];
      if (!mejor || score[0] > mejor.score[0] || (score[0] === mejor.score[0] && score[1] > mejor.score[1])) {
        const lat = cerca.reduce((s, x) => s + x.lat * x.min, 0) / score[1];
        const lng = cerca.reduce((s, x) => s + x.lng * x.min, 0) / score[1];
        mejor = { score, lat, lng, vehiculos: score[0] };
      }
    }
    return mejor ? { lat: mejor.lat, lng: mejor.lng, vehiculos: mejor.vehiculos, origen: 'deducido' } : null;
  }

  // ------------------------------------------------------------------ programados
  /**
   * Hitos de un vehículo programado.
   * @returns {estado, sale, llegaSitio, saleSitio, llegaBodega, visitas:[{t0,t1}], ultimo, base}
   */
  function hitosProgramado(pts, bases, sitio, tr, ahora) {
    const r = { estado: 'sin_gps', visitas: [], eventos: [] };
    if (!pts.length) return r;
    const desde = (tr.ini ?? pts[0].t) - 3 * 60 * MIN;
    const hasta = (tr.fin ?? pts[pts.length - 1].t) + 4 * 60 * MIN;
    const w = pts.filter(p => p.t >= desde && p.t <= hasta);
    const ult = pts.filter(p => p.t <= (ahora ?? Infinity)).pop() || pts[pts.length - 1];
    r.ultimo = ult;
    if (!w.length) { r.estado = baseDe(ult, bases) ? 'en_base' : 'fuera'; return r; }

    // Salida de base: última transición base -> fuera antes de llegar al sitio (o la primera del día).
    const enB = w.map(p => baseDe(p, bases));
    const salidas = [];
    for (let i = 1; i < w.length; i++) if (enB[i - 1] && !enB[i]) salidas.push({ t: w[i - 1].t, base: enB[i - 1], i });
    r.amanecioFuera = !enB[0];

    // Visitas al sitio.
    if (sitio) {
      const dentro = w.map(p => D(p, sitio) <= R_SITIO);
      let i = 0;
      while (i < w.length) {
        if (!dentro[i]) { i++; continue; }
        let j = i;
        for (;;) {
          let k = j + 1;
          while (k < w.length && !dentro[k]) k++;
          if (k < w.length && k === j + 1) { j = k; continue; }
          if (k < w.length && (w[k].t - w[j].t) / MIN < EXCURSION_MIN) { j = k; continue; }
          break;
        }
        r.visitas.push({ t0: w[i].t, t1: w[j].t, i0: i, i1: j });
        i = j + 1;
      }
    }
    const primeraVisita = r.visitas[0];
    const salidaUtil = primeraVisita ? salidas.filter(s => s.t <= primeraVisita.t0).pop() : salidas[0];
    r.sale = salidaUtil ? salidaUtil.t : null;
    r.baseSale = salidaUtil ? salidaUtil.base : null;
    r.llegaSitio = primeraVisita ? primeraVisita.t0 : null;
    const ultimaVisita = r.visitas[r.visitas.length - 1];
    const ultIdx = w.length - 1;
    const sigueEnSitio = ultimaVisita && ultimaVisita.i1 === ultIdx && (ahora == null || ahora - w[ultIdx].t < 30 * MIN);
    r.saleSitio = ultimaVisita && !sigueEnSitio ? ultimaVisita.t1 : null;
    r.excursiones = r.visitas.slice(1).map((v, k) => ({ sale: r.visitas[k].t1, vuelve: v.t0 }));
    const ref = r.saleSitio ?? r.sale;
    if (ref != null) {
      const k = w.findIndex(p => p.t > ref && baseDe(p, bases));
      if (k >= 0 && (!sigueEnSitio)) { r.llegaBodega = w[k].t; r.baseLlega = enB[k]; }
    }

    // Estado actual (o al final del día).
    const bUlt = baseDe(ult, bases);
    if (ahora != null && ahora - ult.t > 30 * MIN) r.estado = 'sin_reporte';
    else if (sigueEnSitio) r.estado = 'en_sitio';
    else if (r.llegaBodega) r.estado = 'en_bodega';
    else if (bUlt) r.estado = 'en_base';
    else if (r.saleSitio) r.estado = 'fuera_sitio';
    else if (r.sale != null || r.amanecioFuera) r.estado = 'en_camino';
    else r.estado = 'en_base';
    if (r.estado === 'sin_reporte') r.enBaseUltimo = !!bUlt;
    return r;
  }

  // ------------------------------------------------------------------ emergencias
  /** Turno AE: ¿salió de base? */
  function hitosTurno(pts, bases, tr, ahora) {
    const r = { estado: 'sin_gps' };
    if (!pts.length) return r;
    const ult = pts.filter(p => p.t <= (ahora ?? Infinity)).pop() || pts[pts.length - 1];
    r.ultimo = ult;
    if (tr.ini == null) { r.estado = baseDe(ult, bases) ? 'en_base' : 'fuera'; return r; }
    const antes = pts.filter(p => p.t <= tr.ini).pop();               // dónde estaba al iniciar el turno
    const w = pts.filter(p => p.t >= tr.ini - 60 * MIN && p.t <= (tr.fin ?? tr.ini) + 60 * MIN);
    for (let i = 1; i < w.length; i++) {
      if (baseDe(w[i - 1], bases) && !baseDe(w[i], bases)) { r.sale = w[i - 1].t; break; }
    }
    if (r.sale != null) {
      const k = w.findIndex(p => p.t > r.sale && baseDe(p, bases) && p.t >= (tr.fin ?? Infinity) - 90 * MIN);
      if (k >= 0) r.regresa = w[k].t;
    }
    r.alIniciar = antes && (ahora == null || ahora >= tr.ini) ? (baseDe(antes, bases) ? 'base' : 'calle') : null;
    const fuera = w.filter(p => p.t >= tr.ini && !baseDe(p, bases));
    r.minFuera = 0;
    for (let i = 1; i < w.length; i++) if (w[i].t >= tr.ini && !baseDe(w[i - 1], bases) && !baseDe(w[i], bases)) r.minFuera += (w[i].t - w[i - 1].t) / MIN;
    r.km = 0;
    for (let i = 1; i < w.length; i++) if (w[i].t >= tr.ini) r.km += D(w[i - 1], w[i]) / 1000;
    const t = ahora ?? Infinity;
    if (t < tr.ini) r.estado = 'antes';
    else if (ahora != null && ahora - ult.t > 30 * MIN) r.estado = 'sin_reporte';
    else if (tr.fin != null && t > tr.fin) r.estado = 'terminado';
    else if (baseDe(ult, bases)) r.estado = r.sale != null ? 'volvio_base' : 'no_ha_salido';
    else r.estado = r.sale != null ? 'salio' : (r.alIniciar === 'calle' || fuera.length ? 'en_calle' : 'salio');
    return r;
  }

  /** Visitas de vehículos HSE al sitio: tramos dentro del radio (uniendo salidas breves ≤ 15 min).
   *  hse: Map placa -> puntos. Devuelve [{placa, llega, sale, min, paso}] (paso = solo pasó, < 5 min). */
  function visitasHse(sitio, hse, t0, t1, radio = 200) {
    const out = [];
    if (!sitio) return out;
    for (const [placa, pts] of hse) {
      // Un hueco de reportes dentro del sitio no corta la visita; solo la corta estar FUERA más de 15 min.
      let a = null, b = null, fuera = null;
      const cerrar = () => { if (a != null) out.push({ placa, llega: a, sale: b, min: (b - a) / 60000, paso: (b - a) < 5 * 60000 }); a = null; fuera = null; };
      for (const p of pts) {
        if (p.t < t0 || p.t > t1) continue;
        if (D(p, sitio) <= radio) {
          if (a != null && fuera != null && p.t - fuera > 15 * 60000) cerrar();
          if (a == null) a = p.t;
          b = p.t; fuera = null;
        } else if (a != null) {
          if (fuera == null) fuera = p.t;
          else if (p.t - fuera > 15 * 60000) cerrar();
        }
      }
      cerrar();
    }
    return out.sort((x, y) => x.llega - y.llega);
  }

  g.Cumple = { corregirPlaca, visitasHse, turno, hm, deducirSitio, hitosProgramado, hitosTurno, paradas, baseDe, R_SITIO, distancia: D };
  if (typeof module !== 'undefined') module.exports = g.Cumple;
})(typeof window !== 'undefined' ? window : globalThis);
