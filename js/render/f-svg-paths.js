/**
 * f-svg-paths.js — Actualización de paths SVG con proyección gnomónica
 *
 * REGLAS:
 * - SIEMPRE verificar cam.z > 0.0001 antes de proyectar (Lección 7)
 * - Puntos fuera de pantalla → d="M -9999 -9999" (NO display:none — Lección 6)
 * - Solo se llama desde el rAF loop cuando la cámara está dirty
 * - Usa DOMCache.paths para O(1) lookup por lineId (NUNCA querySelectorAll)
 */

'use strict';

(function() {

  const SVG_NS = 'http://www.w3.org/2000/svg';

  // ─── CACHES DE RENDIMIENTO (60 FPS) ─────────────────────────────────
  // Refs DOM estáticas: getElementById cada frame es evitable.
  let _elUnion    = null;
  let _elShared   = null;
  let _elSharedCasing   = null;
  let _elDivisionShared = null;
  let _elUnshared = null;
  let _elUnsharedCasing = null;
  let _elHover    = null;
  let _elHandles  = null;
  let _hoveredLoteId = null;
  let _lastHoverD = '';
  const _lastPointerGs = [];
  let _hoverBound = false;
  let _hoverRaf = 0;
  let _hoverMx = 0;
  let _hoverMy = 0;
  const _hoverCam = { x: 0, y: 0, z: 0 };
  const _hoverScreen = []; // reuse [[x,y], ...]
  // Scratch para conteo de segmentos sin regex por frame.
  const _segScratch = { seg: 0 };
  // Últimos valores aplicados (evita re-escribir atributos idénticos).
  let _lastBorderStroke = '';
  let _lastBorderDash   = '';
  // Arrays reutilizados de partes de path (cero alocación por frame).
  const _unionParts     = [];
  const _sharedParts    = [];
  const _divisionSharedParts = [];
  const _unsharedParts  = [];
  // Vectores de cámara scratch (reused): getCamFastInto escribe aquí.
  // 2 scratches para bordes (necesita cam1+cam2 simultáneos).
  const _camA = { x: 0, y: 0, z: 0 };
  const _camB = { x: 0, y: 0, z: 0 };
  // Scratch extra para _buildFallbackStreetPolyD (evita colisionar con _camA/_camB
  // que están en uso durante updateSVGPaths).
  const _camC = { x: 0, y: 0, z: 0 };
  // Reuso permanentes para edit handles (Set + array de posiciones).
  const _handleSet = new Set();
  const _handlePos = [];
  // Proyección reutilizable para normalizar el sentido de todos los subpaths
  // del asfalto. Si dos polígonos llegan con sentidos opuestos, nonzero los
  // resta y aparecen calles transparentes dentro de los retornos.
  const _unionXs = [];
  const _unionYs = [];

  /**
   * Genera el atributo "d" de un path SVG a partir de puntos proyectados.
   * Si ningún punto es visible → retorna "M -9999 -9999".
   *
   * @param {Array} puntos  — [[pitch, yaw], ...]
   * @param {Object} proj   — resultado de getProjectionParams()
   * @param {boolean} close — cerrar el path (Z) para polígonos
   * @param {Object} [outSeg] — si se pasa, recibe { seg } = nº de comandos M/L
   *                            emitidos (evita regex .match() por frame)
   * @returns {string} valor del atributo d
   */
  function _buildPathD(puntos, proj, close, outSeg) {
    if (outSeg) outSeg.seg = 0;
    if (!puntos || puntos.length === 0) return 'M -9999 -9999';

    const FCam = window.FerrariCamera;

    // Fast path (polígonos cerrados): sin breaks posibles → string directo,
    // cero objetos intermedios (lotes + polígonos de calle = hot path 60fps).
    if (close) {
      let d = '';
      let count = 0;
      for (let i = 0; i < puntos.length; i++) {
        const pt = puntos[i];
        const cam = FCam.getCamFastInto(pt, _camA);
        if (cam.z <= 0.0001) continue;
        const pp = FCam.camToPixel(cam, proj);
        if (!pp.visible) continue;
        d += (count === 0 ? 'M ' : 'L ') + pp.px.toFixed(2) + ' ' + pp.py.toFixed(2) + ' ';
        count++;
      }
      if (count === 0) return 'M -9999 -9999';
      if (outSeg) outSeg.seg = count;
      return d + 'Z';
    }

    // Path abierto (ejes de calle): soporta breaks cuando un punto queda
    // detrás de cámara o fuera de margen — cada tramo inicia con M.
    let d = '';
    let hasVisible = false;
    let segCount = 0;
    let needMove = true;

    for (let i = 0; i < puntos.length; i++) {
      const pt = puntos[i];
      const cam = FCam.getCamFastInto(pt, _camA);

      if (cam.z <= 0.0001) { needMove = true; continue; }
      const pp = FCam.camToPixel(cam, proj);
      if (!pp.visible) { needMove = true; continue; }

      hasVisible = true;
      if (needMove) {
        d += 'M ' + pp.px.toFixed(2) + ' ' + pp.py.toFixed(2) + ' ';
        needMove = false;
      } else {
        d += 'L ' + pp.px.toFixed(2) + ' ' + pp.py.toFixed(2) + ' ';
      }
      segCount++;
    }

    if (!hasVisible) return 'M -9999 -9999';
    if (outSeg) outSeg.seg = segCount;
    return d.trim();
  }

  /** Construye un polígono vial con orientación de pantalla siempre positiva. */
  function _buildUnionPathD(puntos, proj, outSeg) {
    if (outSeg) outSeg.seg = 0;
    _unionXs.length = 0;
    _unionYs.length = 0;
    if (!puntos || puntos.length < 3) return 'M -9999 -9999';

    const FCam = window.FerrariCamera;
    for (let i = 0; i < puntos.length; i++) {
      const cam = FCam.getCamFastInto(puntos[i], _camA);
      if (cam.z <= 0.0001) continue;
      const pp = FCam.camToPixel(cam, proj);
      if (!pp.visible) continue;
      _unionXs.push(pp.px);
      _unionYs.push(pp.py);
    }

    const count = _unionXs.length;
    if (count < 3) return 'M -9999 -9999';

    let signedArea2 = 0;
    for (let i = 0, j = count - 1; i < count; j = i++) {
      signedArea2 += _unionXs[j] * _unionYs[i] - _unionXs[i] * _unionYs[j];
    }

    let d = '';
    for (let step = 0; step < count; step++) {
      const i = signedArea2 >= 0 ? step : count - 1 - step;
      d += (step === 0 ? 'M ' : 'L ') +
        _unionXs[i].toFixed(2) + ' ' + _unionYs[i].toFixed(2) + ' ';
    }
    if (outSeg) outSeg.seg = count;
    return d + 'Z';
  }

  /**
   * Actualiza la capa de puntos de edición.
   * POOL de <circle>: reutiliza nodos y solo muta cx/cy.
   * Antes usaba layer.innerHTML = ... cada frame → lag severo y GC thrash
   * al arrastrar vértices (destroy/create de decenas de nodos @ 60fps).
   */
  function _updateEditHandles(proj) {
    if (!_elHandles) _elHandles = document.getElementById('layer-edit-handles');
    const layer = _elHandles;
    if (!layer) return;

    if (window.currentTool !== 'edit') {
      // Vaciar pool solo al salir del modo edit (no cada frame)
      if (layer.childNodes.length) {
        while (layer.firstChild) layer.removeChild(layer.firstChild);
      }
      return;
    }

    const lines = window.allDrawnLines;
    const FCam = window.FerrariCamera;
    _handleSet.clear();
    _handlePos.length = 0;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.puntos === undefined) continue;
      if (line.tipo === 'calle-retorno') continue;
      if (line.tipo === 'division-curva') continue;

      for (let j = 0; j < line.puntos.length; j++) {
        const pt = line.puntos[j];
        const cam = FCam.getCamFastInto(pt, _camA);
        if (cam.z <= 0.0001) continue;

        const pp = FCam.camToPixel(cam, proj, 3);
        // Excluir handles que estén claramente fuera del viewport para evitar saturar el DOM con nodos <circle> invisibles
        if (pp.px < -20 || pp.px > proj.w + 20 || pp.py < -20 || pp.py > proj.h + 20) continue;

        // Dedupe a 1 decimal (vértices compartidos en el mismo pixel)
        const key = (pp.px * 10 | 0) + ',' + (pp.py * 10 | 0);
        if (_handleSet.has(key)) continue;
        _handleSet.add(key);

        _handlePos.push(pp.px, pp.py);
      }
    }

    const positions = _handlePos;
    const need = positions.length / 2;
    let nodes = layer.childNodes;

    // Mobile: stroke-width del handle escala con FOV (1px a 120°, 2px a zoom alto)
    const isMobileSW = window.innerWidth < 768;
    const baseF_sw = 0.5 * proj.w;
    const scaleFactorSw = proj.f / baseF_sw;
    const handleStroke = isMobileSW ? Math.max(1, Math.min(2, (scaleFactorSw - 0.577) * 0.317 + 1)).toFixed(1) : '2';

    // Crear círculos faltantes
    while (nodes.length < need) {
      const c = document.createElementNS(SVG_NS, 'circle');
      c.setAttribute('r', '6');
      c.setAttribute('fill', '#fff');
      c.setAttribute('stroke', '#ff0044');
      c.setAttribute('stroke-width', handleStroke);
      c.setAttribute('class', 'edit-handle');
      layer.appendChild(c);
      nodes = layer.childNodes;
    }

    // Actualizar posiciones de los activos
    for (let i = 0; i < need; i++) {
      const c = nodes[i];
      const px = positions[i * 2];
      const py = positions[i * 2 + 1];
      // setAttribute es más barato que recrear el nodo
      c.setAttribute('cx', px.toFixed(1));
      c.setAttribute('cy', py.toFixed(1));
      c.setAttribute('stroke-width', handleStroke);
      if (c.style.display === 'none') c.style.display = '';
    }

    // Ocultar sobrantes (no remove → evita churn de layout)
    for (let i = need; i < nodes.length; i++) {
      const c = nodes[i];
      if (c.style.display !== 'none') c.style.display = 'none';
    }
  }

  /**
   * Actualiza la capa de bordes globales (costuras compartidas y bordes libres).
   * Los bordes compartidos se dibujan punteados y los libres como neón sólido.
   */
  // ─── CACHE DE CLASIFICACIÓN DE ARISTAS (solo cambia con geometría, no con cámara) ──
  let _edgeCacheVersion = -1;
  let _edgeCacheArray   = [];  // [{ p1, p2, shared, divisionShared, dash, gap }]
  let _edgeCacheCount   = 0;
  let _chainedUnshared        = [];
  let _chainedShared          = [];
  let _chainedDivisionShared  = [];

  function _chainBorderEdges(edgeList, collinearOnly) {
    if (!edgeList.length) return [];
    const math = window.FerrariMathScale;
    const toG = (math && math.pitchYawToGround)
      ? function (pt) { return math.pitchYawToGround(pt[0], pt[1], 120); }
      : function (pt) { return { x: pt[1], z: pt[0] }; };
    const ptKey = function (pt) { return pt[0].toFixed(4) + ',' + pt[1].toFixed(4); };

    const dirVec = function (pA, pB) {
      const a = toG(pA), b = toG(pB);
      const dx = b.x - a.x, dz = b.z - a.z;
      const len = Math.hypot(dx, dz) || 1;
      return { ux: dx / len, uz: dz / len, len: len };
    };

    const items = [];
    const adj = new Map();
    const addAdj = function (k, entry) {
      if (!adj.has(k)) adj.set(k, []);
      adj.get(k).push(entry);
    };

    for (let i = 0; i < edgeList.length; i++) {
      const e = edgeList[i];
      const k1 = ptKey(e.p1);
      const k2 = ptKey(e.p2);
      if (k1 === k2) continue;
      const d = dirVec(e.p1, e.p2);
      items.push({ p1: e.p1, p2: e.p2, k1: k1, k2: k2, ux: d.ux, uz: d.uz, len: d.len, used: false });
      const idx = items.length - 1;
      addAdj(k1, { idx: idx, endKey: k2, endPt: e.p2, ux: d.ux, uz: d.uz });
      addAdj(k2, { idx: idx, endKey: k1, endPt: e.p1, ux: -d.ux, uz: -d.uz });
    }

    const order = items.map(function (_, i) { return i; }).sort(function (a, b) {
      return items[b].len - items[a].len;
    });

    const minCos = collinearOnly ? Math.cos(6 * Math.PI / 180) : -1.01;
    const chains = [];

    for (let oi = 0; oi < order.length; oi++) {
      const startIdx = order[oi];
      const e0 = items[startIdx];
      if (e0.used) continue;
      e0.used = true;

      const pts = [e0.p1, e0.p2];
      const keys = [e0.k1, e0.k2];
      let headDir = { ux: -e0.ux, uz: -e0.uz };
      let tailDir = { ux: e0.ux, uz: e0.uz };

      // Extend tail
      while (true) {
        const currKey = keys[keys.length - 1];
        const candidates = adj.get(currKey);
        if (!candidates) break;
        let best = null, bestDot = minCos;
        for (let ci = 0; ci < candidates.length; ci++) {
          const c = candidates[ci];
          if (items[c.idx].used) continue;
          const dot = tailDir.ux * c.ux + tailDir.uz * c.uz;
          if (dot > bestDot) {
            bestDot = dot;
            best = c;
          }
        }
        if (!best) break;
        items[best.idx].used = true;
        pts.push(best.endPt);
        keys.push(best.endKey);
        tailDir = { ux: best.ux, uz: best.uz };
        if (best.endKey === keys[0]) break;
      }

      // Extend head
      if (keys[keys.length - 1] !== keys[0]) {
        while (true) {
          const currKey = keys[0];
          const candidates = adj.get(currKey);
          if (!candidates) break;
          let best = null, bestDot = minCos;
          for (let ci = 0; ci < candidates.length; ci++) {
            const c = candidates[ci];
            if (items[c.idx].used) continue;
            const dot = headDir.ux * c.ux + headDir.uz * c.uz;
            if (dot > bestDot) {
              bestDot = dot;
              best = c;
            }
          }
          if (!best) break;
          items[best.idx].used = true;
          pts.unshift(best.endPt);
          keys.unshift(best.endKey);
          headDir = { ux: best.ux, uz: best.uz };
          if (best.endKey === keys[keys.length - 1]) break;
        }
      }

      const isClosed = !collinearOnly && pts.length >= 4 && keys[0] === keys[keys.length - 1];
      if (isClosed) pts.pop();
      chains.push({ pts: pts, closed: isClosed });
    }

    return chains;
  }

  function _rebuildEdgeCache() {
    const lines = window.allDrawnLines;
    const edgeCounts = {};
    const edgeOwners = {};
    const edgesArray = [];

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.puntos || line.puntos.length < 2) continue;
      const isLote = (line.tipo === 'lote-libre' || line.tipo === 'lote-organico' || line.tipo === 'franja-grupo');
      if (!isLote) continue;

      const n = line.puntos.length;
      for (let j = 0; j < n; j++) {
        const p1 = line.puntos[j];
        const p2 = line.puntos[(j + 1) % n];
        const k1 = p1[0].toFixed(4) + ',' + p1[1].toFixed(4);
        const k2 = p2[0].toFixed(4) + ',' + p2[1].toFixed(4);
        const edgeKey = k1 < k2 ? k1 + '|' + k2 : k2 + '|' + k1;
        if (!edgeCounts[edgeKey]) {
          edgeCounts[edgeKey] = 1;
          edgeOwners[edgeKey] = [{ lineId: line.id, parent: line.subdivididoDe || null, dash: line.divisionDashPx, gap: line.divisionGapPx }];
          edgesArray.push({ p1: p1, p2: p2, key: edgeKey });
        } else {
          edgeCounts[edgeKey]++;
          edgeOwners[edgeKey].push({ lineId: line.id, parent: line.subdivididoDe || null, dash: line.divisionDashPx, gap: line.divisionGapPx });
        }
      }
    }

    // Recuperación de medianeras antiguas: antes del cierre magnético era
    // posible dibujar dos curvas casi iguales sin que sus coordenadas fueran
    // idénticas. Las consolidamos en una sola costura punteada centrada.
    const math = window.FerrariMathScale;
    if (math && math.pitchYawToGround && math.groundToPitchYaw) {
      const toleranceM = 0.85;
      const matched = new Set();
      const ground = function (point) {
        return math.pitchYawToGround(point[0], point[1], 120);
      };
      const distance = function (a, b) {
        return Math.hypot(a.x - b.x, a.z - b.z);
      };
      for (let i = 0; i < edgesArray.length; i++) {
        const a = edgesArray[i];
        if (edgeCounts[a.key] > 1 || matched.has(i)) continue;
        const ownerA = edgeOwners[a.key] && edgeOwners[a.key][0];
        const a1 = ground(a.p1);
        const a2 = ground(a.p2);
        for (let j = i + 1; j < edgesArray.length; j++) {
          const b = edgesArray[j];
          if (edgeCounts[b.key] > 1 || matched.has(j)) continue;
          const ownerB = edgeOwners[b.key] && edgeOwners[b.key][0];
          if (!ownerA || !ownerB || ownerA.lineId === ownerB.lineId) continue;
          const b1 = ground(b.p1);
          const b2 = ground(b.p2);
          if (distance(a1, a2) < 2.0 || distance(b1, b2) < 2.0) continue;
          const direct = Math.max(distance(a1, b1), distance(a2, b2));
          const reverse = Math.max(distance(a1, b2), distance(a2, b1));
          const reversed = reverse < direct;
          if (Math.min(direct, reverse) > toleranceM) continue;

          const c1 = reversed ? b2 : b1;
          const c2 = reversed ? b1 : b2;
          const avg1 = math.groundToPitchYaw((a1.x + c1.x) / 2, (a1.z + c1.z) / 2, 120);
          const avg2 = math.groundToPitchYaw((a2.x + c2.x) / 2, (a2.z + c2.z) / 2, 120);
          a.p1 = [avg1.pitch, avg1.yaw];
          a.p2 = [avg2.pitch, avg2.yaw];
          a.approxShared = true;
          b.hiddenApproxDuplicate = true;
          matched.add(i);
          matched.add(j);
          break;
        }
      }

      // Una arista larga puede equivaler a varias aristas cortas de los lotes
      // vecinos, o dos aristas pueden compartir solo su tramo central porque
      // sus puntas terminan en lugares distintos. Clasificar por clave completa
      // no detecta esos casos: recortamos ambas aristas en el solape real.
      const coverageByEdge = new Map();
      const sharedDerivedByKey = new Map();
      const groundCache = new Map();
      const edgeGround = function (index) {
        if (groundCache.has(index)) return groundCache.get(index);
        const edge = edgesArray[index];
        const a = ground(edge.p1);
        const b = ground(edge.p2);
        const value = { a: a, b: b, dx: b.x - a.x, dz: b.z - a.z };
        value.len = Math.hypot(value.dx, value.dz);
        groundCache.set(index, value);
        return value;
      };
      const addCoverage = function (index, startM, endM, lengthM) {
        if (endM <= startM || lengthM <= 1e-6) return;
        if (!coverageByEdge.has(index)) coverageByEdge.set(index, []);
        coverageByEdge.get(index).push([
          Math.max(0, Math.min(1, startM / lengthM)),
          Math.max(0, Math.min(1, endM / lengthM))
        ]);
      };
      const COLLINEAR_TOLERANCE_M = 2.5;
      const MIN_PARALLEL_COS = Math.cos(12 * Math.PI / 180);
      const MIN_SHARED_OVERLAP_M = 0.75;
      const MIN_SHARED_OVERLAP_RATIO = 0.18;

      const sharedSegmentKey = function (a, b) {
        const precision = 20; // 5 cm: evita duplicados sin unir costuras vecinas.
        const pointKey = function (point) {
          return Math.round(point.x * precision) + ',' + Math.round(point.z * precision);
        };
        const ka = pointKey(a);
        const kb = pointKey(b);
        return ka < kb ? ka + '|' + kb : kb + '|' + ka;
      };

      for (let i = 0; i < edgesArray.length; i++) {
        if (edgesArray[i].hiddenApproxDuplicate || edgesArray[i].approxShared || edgeCounts[edgesArray[i].key] > 1) continue;
        const ownerI = edgeOwners[edgesArray[i].key] && edgeOwners[edgesArray[i].key][0];
        const gi = edgeGround(i);
        if (!ownerI || gi.len < 0.5) continue;

        for (let j = i + 1; j < edgesArray.length; j++) {
          if (edgesArray[j].hiddenApproxDuplicate || edgesArray[j].approxShared || edgeCounts[edgesArray[j].key] > 1) continue;
          const ownerJ = edgeOwners[edgesArray[j].key] && edgeOwners[edgesArray[j].key][0];
          const gj = edgeGround(j);
          if (!ownerJ || ownerI.lineId === ownerJ.lineId || gj.len < 0.5) continue;

          const cosine = Math.abs((gi.dx * gj.dx + gi.dz * gj.dz) / (gi.len * gj.len));
          if (cosine < MIN_PARALLEL_COS) continue;

          const longIndex = gi.len >= gj.len ? i : j;
          const shortIndex = longIndex === i ? j : i;
          const gl = longIndex === i ? gi : gj;
          const gs = shortIndex === i ? gi : gj;
          const ux = gl.dx / gl.len;
          const uz = gl.dz / gl.len;
          const perpendicular = function (point) {
            return Math.abs((point.x - gl.a.x) * uz - (point.z - gl.a.z) * ux);
          };
          if (Math.max(perpendicular(gs.a), perpendicular(gs.b)) > COLLINEAR_TOLERANCE_M) continue;

          const project = function (point) {
            return (point.x - gl.a.x) * ux + (point.z - gl.a.z) * uz;
          };
          const s0 = project(gs.a);
          const s1 = project(gs.b);
          const overlapStart = Math.max(0, Math.min(s0, s1));
          const overlapEnd = Math.min(gl.len, Math.max(s0, s1));
          const overlap = overlapEnd - overlapStart;
          if (overlap < MIN_SHARED_OVERLAP_M || overlap / gs.len < MIN_SHARED_OVERLAP_RATIO) continue;

          const longStart = {
            x: gl.a.x + ux * overlapStart,
            z: gl.a.z + uz * overlapStart
          };
          const longEnd = {
            x: gl.a.x + ux * overlapEnd,
            z: gl.a.z + uz * overlapEnd
          };
          const sux = gs.dx / gs.len;
          const suz = gs.dz / gs.len;
          const projectShort = function (point) {
            return (point.x - gs.a.x) * sux + (point.z - gs.a.z) * suz;
          };
          const shortM0 = projectShort(longStart);
          const shortM1 = projectShort(longEnd);
          const shortStart = Math.max(0, Math.min(shortM0, shortM1));
          const shortEnd = Math.min(gs.len, Math.max(shortM0, shortM1));
          if (shortEnd - shortStart < MIN_SHARED_OVERLAP_M) continue;

          const shortGroundStart = {
            x: gs.a.x + sux * shortStart,
            z: gs.a.z + suz * shortStart
          };
          const shortGroundEnd = {
            x: gs.a.x + sux * shortEnd,
            z: gs.a.z + suz * shortEnd
          };
          const sameDirection = ux * sux + uz * suz >= 0;
          const sharedStart = {
            x: (longStart.x + (sameDirection ? shortGroundStart.x : shortGroundEnd.x)) / 2,
            z: (longStart.z + (sameDirection ? shortGroundStart.z : shortGroundEnd.z)) / 2
          };
          const sharedEnd = {
            x: (longEnd.x + (sameDirection ? shortGroundEnd.x : shortGroundStart.x)) / 2,
            z: (longEnd.z + (sameDirection ? shortGroundEnd.z : shortGroundStart.z)) / 2
          };
          const sharedKey = sharedSegmentKey(sharedStart, sharedEnd);
          if (!sharedDerivedByKey.has(sharedKey)) {
            const sphereStart = math.groundToPitchYaw(sharedStart.x, sharedStart.z, 120);
            const sphereEnd = math.groundToPitchYaw(sharedEnd.x, sharedEnd.z, 120);
            sharedDerivedByKey.set(sharedKey, {
              p1: [sphereStart.pitch, sphereStart.yaw],
              p2: [sphereEnd.pitch, sphereEnd.yaw],
              key: 'solape#' + sharedKey,
              forceShared: true,
              derivedOwners: [ownerI, ownerJ]
            });
          }

          addCoverage(longIndex, overlapStart, overlapEnd, gl.len);
          addCoverage(shortIndex, shortStart, shortEnd, gs.len);
        }
      }

      const derivedEdges = [];
      coverageByEdge.forEach(function (intervals, index) {
        const edge = edgesArray[index];
        if (!edge || edge.hiddenApproxDuplicate || edge.approxShared || edgeCounts[edge.key] > 1) return;
        intervals.sort(function (a, b) { return a[0] - b[0]; });
        const merged = [];
        intervals.forEach(function (interval) {
          const last = merged[merged.length - 1];
          if (!last || interval[0] > last[1] + 0.002) merged.push(interval.slice());
          else last[1] = Math.max(last[1], interval[1]);
        });

        const sourceGround = edgeGround(index);
        const sphereAt = function (t) {
          const sphere = math.groundToPitchYaw(
            sourceGround.a.x + sourceGround.dx * t,
            sourceGround.a.z + sourceGround.dz * t,
            120
          );
          return [sphere.pitch, sphere.yaw];
        };
        let cursor = 0;
        let piece = 0;
        merged.forEach(function (interval) {
          if (interval[0] - cursor > 0.002) {
            derivedEdges.push({
              p1: sphereAt(cursor),
              p2: sphereAt(interval[0]),
              key: edge.key + '#libre-' + (piece++),
              derivedOwners: edgeOwners[edge.key]
            });
          }
          cursor = Math.max(cursor, interval[1]);
        });
        if (1 - cursor > 0.002) {
          derivedEdges.push({
            p1: sphereAt(cursor),
            p2: sphereAt(1),
            key: edge.key + '#libre-' + (piece++),
            derivedOwners: edgeOwners[edge.key]
          });
        }
        edge.hiddenApproxDuplicate = true;
      });
      Array.from(sharedDerivedByKey.values()).concat(derivedEdges).forEach(function (edge) {
        edgeCounts[edge.key] = 1;
        edgeOwners[edge.key] = edge.derivedOwners || [];
        edgesArray.push(edge);
      });
    }

    _edgeCacheArray = [];
    for (let i = 0; i < edgesArray.length; i++) {
      const e = edgesArray[i];
      if (e.hiddenApproxDuplicate) continue;
      const owners = edgeOwners[e.key] || [];
      const divisionShared = owners.length > 1 && owners[0].parent && owners.every(function (owner) {
        return owner.parent === owners[0].parent;
      });
      _edgeCacheArray.push({
        p1: e.p1,
        p2: e.p2,
        shared: edgeCounts[e.key] > 1 || !!e.approxShared || !!e.forceShared,
        divisionShared: !!divisionShared,
        dash: Number(owners[0] && owners[0].dash) || 9,
        gap: Number(owners[0] && owners[0].gap) || 22
      });
    }
    _edgeCacheCount = _edgeCacheArray.length;

    const unsharedList = [];
    const sharedList = [];
    const divisionList = [];
    for (let i = 0; i < _edgeCacheCount; i++) {
      const item = _edgeCacheArray[i];
      if (item.divisionShared) divisionList.push(item);
      else if (item.shared) sharedList.push(item);
      else unsharedList.push(item);
    }
    _chainedUnshared = _chainBorderEdges(unsharedList, false);
    _chainedShared = _chainBorderEdges(sharedList, true);
    _chainedDivisionShared = _chainBorderEdges(divisionList, true);

    _rebuildStreetCenterClips(lines);
    _edgeCacheVersion = window.DOMCache ? window.DOMCache.version : 0;
  }

  function _rebuildStreetCenterClips(lines) {
    const math = window.FerrariMathScale;
    const toG = (math && math.pitchYawToGround)
      ? function (p) { return math.pitchYawToGround(p[0], p[1], 120); }
      : null;
    const toS = (math && math.groundToPitchYaw)
      ? function (x, z) { const s = math.groundToPitchYaw(x, z, 120); return [s.pitch, s.yaw]; }
      : null;
    if (!toG || !toS || !Array.isArray(lines)) return;

    const retornos = [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (!l || l.tipo !== 'calle-retorno' || !Array.isArray(l.puntos) || l.puntos.length < 6) continue;
      let cx = 0, cz = 0;
      const g = [];
      for (let k = 0; k < l.puntos.length; k++) {
        const gp = toG(l.puntos[k]);
        g.push(gp);
        cx += gp.x;
        cz += gp.z;
      }
      cx /= g.length;
      cz /= g.length;
      let sumR = 0;
      for (let k = 0; k < g.length; k++) sumR += Math.hypot(g[k].x - cx, g[k].z - cz);
      const rClip = (sumR / g.length) * 0.94;
      if (rClip >= 1.2 && rClip <= 30) retornos.push({ cx: cx, cz: cz, r2: rClip * rClip });
    }

    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (!l || (l.tipo !== 'calle' && l.tipo !== 'calle-curva-arq2')) continue;
      if (!retornos.length || !Array.isArray(l.puntos) || l.puntos.length < 2) {
        l._clippedCenterRuns = null;
        continue;
      }

      const runs = [];
      let curRun = null;

      for (let s = 0; s < l.puntos.length - 1; s++) {
        const pA = l.puntos[s];
        const pB = l.puntos[s + 1];
        const gA = toG(pA);
        const gB = toG(pB);
        const dx = gB.x - gA.x;
        const dz = gB.z - gA.z;
        const a = dx * dx + dz * dz;
        if (a < 1e-9) continue;

        const inside = [];
        for (let ri = 0; ri < retornos.length; ri++) {
          const ret = retornos[ri];
          const fx = gA.x - ret.cx;
          const fz = gA.z - ret.cz;
          const b = 2 * (fx * dx + fz * dz);
          const c = fx * fx + fz * fz - ret.r2;
          const disc = b * b - 4 * a * c;
          if (disc <= 0) continue;
          const sq = Math.sqrt(disc);
          const t1 = Math.max(0, Math.min(1, (-b - sq) / (2 * a)));
          const t2 = Math.max(0, Math.min(1, (-b + sq) / (2 * a)));
          if (t2 - t1 > 0.002) inside.push([t1, t2]);
        }

        if (!inside.length) {
          if (!curRun) curRun = [pA];
          curRun.push(pB);
          continue;
        }

        inside.sort(function (u, v) { return u[0] - v[0]; });
        const merged = [];
        for (let k = 0; k < inside.length; k++) {
          const iv = inside[k];
          if (!merged.length || iv[0] > merged[merged.length - 1][1] + 0.002) {
            merged.push([iv[0], iv[1]]);
          } else {
            merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], iv[1]);
          }
        }

        let cursor = 0;
        for (let k = 0; k < merged.length; k++) {
          const iv = merged[k];
          if (iv[0] - cursor > 0.004) {
            const ptStart = cursor === 0 ? pA : toS(gA.x + dx * cursor, gA.z + dz * cursor);
            const ptEnd = toS(gA.x + dx * iv[0], gA.z + dz * iv[0]);
            if (cursor === 0 && curRun) {
              curRun.push(ptEnd);
            } else {
              if (curRun && curRun.length >= 2) runs.push(curRun);
              curRun = [ptStart, ptEnd];
            }
          }
          if (curRun && curRun.length >= 2) runs.push(curRun);
          curRun = null;
          cursor = Math.max(cursor, iv[1]);
        }

        if (1 - cursor > 0.004) {
          const ptTail = toS(gA.x + dx * cursor, gA.z + dz * cursor);
          curRun = [ptTail, pB];
        }
      }

      if (curRun && curRun.length >= 2) runs.push(curRun);
      l._clippedCenterRuns = runs;
    }
  }

  function _appendPolylineParts(chainList, proj, outParts) {
    const FCam = window.FerrariCamera;
    const Z_MIN = 0.001;
    const minX = -64, maxX = proj.w + 64, minY = -64, maxY = proj.h + 64;

    for (let ci = 0; ci < chainList.length; ci++) {
      const chain = chainList[ci];
      const pts = chain.pts;
      const n = pts.length;
      if (n < 2) continue;

      const segCount = chain.closed ? n : n - 1;
      let needMove = true;
      let startedAt0 = false;
      let continuous = true;

      for (let s = 0; s < segCount; s++) {
        const pA = pts[s];
        const pB = pts[(s + 1) % n];
        const cam1 = FCam.getCamFastInto(pA, _camA);
        const cam2 = FCam.getCamFastInto(pB, _camB);

        if (cam1.z <= Z_MIN && cam2.z <= Z_MIN) {
          needMove = true;
          continuous = false;
          continue;
        }
        if (cam1.z <= Z_MIN) {
          const t = (Z_MIN - cam1.z) / (cam2.z - cam1.z);
          cam1.x += (cam2.x - cam1.x) * t;
          cam1.y += (cam2.y - cam1.y) * t;
          cam1.z = Z_MIN;
          needMove = true;
          continuous = false;
        } else if (cam2.z <= Z_MIN) {
          const t = (Z_MIN - cam2.z) / (cam1.z - cam2.z);
          cam2.x += (cam1.x - cam2.x) * t;
          cam2.y += (cam1.y - cam2.y) * t;
          cam2.z = Z_MIN;
          continuous = false;
        }

        const pt1 = FCam.camToPixel(cam1, proj);
        const pt2 = FCam.camToPixel(cam2, proj);
        if (!pt1.visible || !pt2.visible) {
          needMove = true;
          continuous = false;
          continue;
        }
        if ((pt1.px < minX && pt2.px < minX) || (pt1.px > maxX && pt2.px > maxX) ||
            (pt1.py < minY && pt2.py < minY) || (pt1.py > maxY && pt2.py > maxY)) {
          needMove = true;
          continuous = false;
          continue;
        }

        if (needMove) {
          outParts.push('M ' + pt1.px.toFixed(2) + ' ' + pt1.py.toFixed(2) + ' L ' + pt2.px.toFixed(2) + ' ' + pt2.py.toFixed(2));
          needMove = false;
          if (s === 0) startedAt0 = true;
        } else {
          outParts.push('L ' + pt2.px.toFixed(2) + ' ' + pt2.py.toFixed(2));
        }

        if (cam2.z === Z_MIN) {
          needMove = true;
        }
      }

      if (chain.closed && continuous && startedAt0 && !needMove) {
        outParts.push('Z');
      }
    }
  }

  function _updateBorders(proj) {
    if (!_elShared || !_elUnshared) {
      _elShared         = document.getElementById('shared-edges-path');
      _elSharedCasing   = document.getElementById('shared-edges-casing');
      _elDivisionShared = document.getElementById('division-shared-edges-path');
      _elUnshared       = document.getElementById('unshared-edges-path');
      _elUnsharedCasing = document.getElementById('unshared-edges-casing');
      if (!_elShared || !_elDivisionShared || !_elUnshared) return;
    }
    if (!_elHover) _elHover = document.getElementById('hover-lote-edges-path');

    const currentVersion = window.DOMCache ? window.DOMCache.version : 0;
    if (currentVersion !== _edgeCacheVersion) {
      _rebuildEdgeCache();
    }

    _sharedParts.length = 0;
    _divisionSharedParts.length = 0;
    _unsharedParts.length = 0;

    _appendPolylineParts(_chainedShared, proj, _sharedParts);
    _appendPolylineParts(_chainedDivisionShared, proj, _divisionSharedParts);
    _appendPolylineParts(_chainedUnshared, proj, _unsharedParts);

    const dShared         = _sharedParts.length ? _sharedParts.join(' ') : 'M -9999 -9999';
    const dDivisionShared = _divisionSharedParts.length ? _divisionSharedParts.join(' ') : 'M -9999 -9999';
    const dUnshared       = _unsharedParts.length ? _unsharedParts.join(' ') : 'M -9999 -9999';
    if (_elShared.getAttribute('d') !== dShared) {
      _elShared.setAttribute('d', dShared);
      if (_elSharedCasing) _elSharedCasing.setAttribute('d', dShared);
    }
    if (_elDivisionShared.getAttribute('d') !== dDivisionShared) _elDivisionShared.setAttribute('d', dDivisionShared);
    if (_elUnshared.getAttribute('d') !== dUnshared) {
      _elUnshared.setAttribute('d', dUnshared);
      if (_elUnsharedCasing) _elUnsharedCasing.setAttribute('d', dUnshared);
    }

    const ls = window.FerrariLineStyle || {};
    const baseOuter = Number(ls.outerWidth) > 0 ? Number(ls.outerWidth) : 2.55;
    const baseInner = Number(ls.innerWidth) > 0 ? Number(ls.innerWidth) : 2.05;
    const showCasing = ls.casing !== false;
    const baseF = 0.5 * proj.w;
    const scaleFactor = proj.f / baseF;
    const zoomScale = Math.pow(Math.max(0.45, scaleFactor), 0.58);
    // Escala proporcional al ancho real del visor (celular o embed estrecho vs escritorio)
    const widthRatio = Math.max(0.27, Math.min(1.0, Math.pow(Math.max(240, proj.w) / 1120, 1.08)));
    const lineVpScale = Math.max(0.58, Math.min(1.0, Math.sqrt(Math.max(240, proj.w) / 960)));
    const unsharedW = Math.round(baseOuter * zoomScale * lineVpScale * 100) / 100;
    const sharedW   = Math.round(baseInner * zoomScale * lineVpScale * 100) / 100;
    const divW      = Math.round((baseInner * 1.07) * zoomScale * lineVpScale * 100) / 100;
    const sharedCasingPad = proj.w < 760 ? 0.65 : 1.4;
    const unsharedCasingPad = proj.w < 760 ? 0.85 : 1.8;
    const strokeKey = unsharedW + '|' + sharedW + '|' + sharedCasingPad + '|' + (showCasing ? 1 : 0);

    // Solo escribir atributos cuando el valor cambia (pan a fov fijo = constante)
    if (strokeKey !== _lastBorderStroke) {
      _lastBorderStroke = strokeKey;
      _elShared.style.strokeWidth = sharedW + 'px';
      _elDivisionShared.style.strokeWidth = Math.max(proj.w < 760 ? 0.85 : 1.2, divW) + 'px';
      _elUnshared.style.strokeWidth = unsharedW + 'px';
      if (_elSharedCasing) {
        _elSharedCasing.style.strokeWidth = (sharedW + sharedCasingPad).toFixed(2) + 'px';
        _elSharedCasing.style.display = showCasing ? '' : 'none';
      }
      if (_elUnsharedCasing) {
        _elUnsharedCasing.style.strokeWidth = (unsharedW + unsharedCasingPad).toFixed(2) + 'px';
        _elUnsharedCasing.style.display = showCasing ? '' : 'none';
      }
    }

    const dashScale = Math.max(0.26, Math.min(2.2, zoomScale * widthRatio));
    const dashBase = Math.max(2.8, Math.round(11 * dashScale * 10) / 10);
    const gapBase  = Math.max(2.0, Math.round(7  * dashScale * 10) / 10);
    const dashStr = dashBase + ' ' + gapBase;
    if (dashStr !== _lastBorderDash) {
      _lastBorderDash = dashStr;
      _elShared.setAttribute('stroke-dasharray', dashStr);
      if (_elSharedCasing) _elSharedCasing.setAttribute('stroke-dasharray', dashStr);
    }

    // Las subdivisiones curvas usan un patrón mucho más aireado para no
    // confundirse con un borde continuo. Toma los valores guardados en los lotes.
    let divisionDash = 9;
    let divisionGap = 22;
    for (let i = 0; i < _edgeCacheCount; i++) {
      if (_edgeCacheArray[i].divisionShared) {
        divisionDash = _edgeCacheArray[i].dash;
        divisionGap = _edgeCacheArray[i].gap;
        break;
      }
    }
    const divisionScale = Math.max(0.28, Math.min(2.2, zoomScale * widthRatio));
    _elDivisionShared.setAttribute('stroke-dasharray',
      Math.max(2.6, Math.round(divisionDash * divisionScale * 10) / 10) + ' ' +
      Math.max(3.6, Math.round(divisionGap * divisionScale * 10) / 10));

    _updateHoverEdges(proj, scaleFactor);
  }

  function _updateHoverEdges(proj, scaleFactor) {
    if (!_elHover) return;
    const FCam = window.FerrariCamera;
    let dHover = 'M -9999 -9999';

    if (_hoveredLoteId) {
      const hoverLines = _logicalLoteMembers(_hoveredLoteId);
      if (hoverLines.length) {
        const parts = [];
        for (let h = 0; h < hoverLines.length; h++) {
          const line = hoverLines[h];
          if (!line.puntos || line.puntos.length < 2) continue;
          const n = line.puntos.length;
          const closed = (
            line.tipo === 'lote-libre' ||
            line.tipo === 'lote-organico' ||
            line.tipo === 'franja-grupo' ||
            line.tipo === 'kprano-capsule'
          );
          const edgeCount = closed ? n : n - 1;
          for (let j = 0; j < edgeCount; j++) {
            const p1 = line.puntos[j];
            const p2 = line.puntos[(j + 1) % n];
            const cam1 = FCam.getCamFastInto(p1, _camA);
            const cam2 = FCam.getCamFastInto(p2, _camB);
            if (cam1.z <= 0.0001 || cam2.z <= 0.0001) continue;
            const pt1 = FCam.camToPixel(cam1, proj);
            const pt2 = FCam.camToPixel(cam2, proj);
            if (!pt1.visible || !pt2.visible) continue;
            if ((pt1.px < -64 && pt2.px < -64) || (pt1.px > proj.w + 64 && pt2.px > proj.w + 64) ||
                (pt1.py < -64 && pt2.py < -64) || (pt1.py > proj.h + 64 && pt2.py > proj.h + 64)) continue;
            parts.push('M ' + pt1.px.toFixed(2) + ' ' + pt1.py.toFixed(2) + ' L ' + pt2.px.toFixed(2) + ' ' + pt2.py.toFixed(2));
          }
        }
        if (parts.length) dHover = parts.join(' ');
      }
    }

    if (dHover !== _lastHoverD) {
      _lastHoverD = dHover;
      _elHover.setAttribute('d', dHover);
    }

    const hoverW = Math.max(1.2, (scaleFactor || 1) * 2.4);
    _elHover.style.strokeWidth = hoverW + 'px';
    _elHover.classList.toggle('is-active', !!_hoveredLoteId && dHover !== 'M -9999 -9999');
  }

  function setHoveredLote(id) {
    const next = id || null;
    if (_hoveredLoteId === next) {
      // Aun si es el mismo id, refrescar edges al mover cámara
      return;
    }
    _hoveredLoteId = next;

    // Clase visual en el <g> del lote
    while (_lastPointerGs.length) {
      const oldGroup = _lastPointerGs.pop();
      if (oldGroup) oldGroup.classList.remove('is-pointer');
    }
    if (next && window.DOMCache && window.DOMCache.paths) {
      const members = _logicalLoteMembers(next);
      members.forEach(function (line) {
        const entry = window.DOMCache.paths.get(line.id);
        if (!entry || !entry.gNode) return;
        entry.gNode.classList.add('is-pointer');
        _lastPointerGs.push(entry.gNode);
      });
    }

    try {
      if (!_elHover) _elHover = document.getElementById('hover-lote-edges-path');
      const FCam = window.FerrariCamera;
      if (FCam && FCam.getProjectionParams) {
        const proj = FCam.getProjectionParams();
        const baseF = 0.5 * proj.w;
        const scaleFactor = proj.f / baseF;
        _updateHoverEdges(proj, scaleFactor);
      }
    } catch (e) { /* ok */ }
  }

  function _normalizeLoteNumber(title) {
    return String(title || '')
      .trim()
      .toLocaleLowerCase('es-CL')
      .replace(/^lote\s*[-:#]?\s*/, '')
      .replace(/\s+/g, ' ');
  }

  function _logicalLoteMembers(id) {
    const lines = window.allDrawnLines || [];
    let source = null;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].id === id) { source = lines[i]; break; }
    }
    if (!source) return [];

    if (source.loteGrupoId) {
      return lines.filter(function (line) {
        return _isLoteHoverable(line) && line.loteGrupoId === source.loteGrupoId;
      });
    }

    // Sin anexo explícito, repetir el mismo Número/ID de lote también basta.
    const number = _normalizeLoteNumber(source.titulo);
    if (!number) return [source];
    const matches = lines.filter(function (line) {
      return _isLoteHoverable(line) && _normalizeLoteNumber(line.titulo) === number;
    });
    return matches.length > 1 ? matches : [source];
  }

  function _pointInPoly(x, y, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i][0], yi = pts[i][1];
      const xj = pts[j][0], yj = pts[j][1];
      const intersect = ((yi > y) !== (yj > y)) &&
        (x < (xj - xi) * (y - yi) / ((yj - yi) || 1e-9) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function _clientToSvg(clientX, clientY) {
    const svg = document.getElementById('loteo-svg');
    if (!svg) return null;
    try {
      const pt = svg.createSVGPoint();
      pt.x = clientX;
      pt.y = clientY;
      const ctm = svg.getScreenCTM();
      if (!ctm) return null;
      const local = pt.matrixTransform(ctm.inverse());
      return { x: local.x, y: local.y };
    } catch (e) {
      const rect = svg.getBoundingClientRect();
      const vb = svg.viewBox && svg.viewBox.baseVal;
      if (!vb || !rect.width || !rect.height) {
        return { x: clientX - rect.left, y: clientY - rect.top };
      }
      return {
        x: (clientX - rect.left) * (vb.width / rect.width),
        y: (clientY - rect.top) * (vb.height / rect.height)
      };
    }
  }

  function _isLoteHoverable(line) {
    if (!line || !line.puntos || line.puntos.length < 3) return false;
    const t = line.tipo;
    return t === 'lote-libre' || t === 'lote-organico' || t === 'franja-grupo' || t === 'kprano-capsule';
  }

  function _hitTestLoteAt(clientX, clientY) {
    if (document.body.classList.contains('edit-tool-active')) return null;
    const pan = document.getElementById('panorama-container');
    if (pan && pan.classList.contains('drawing-active')) return null;

    const local = _clientToSvg(clientX, clientY);
    if (!local) return null;

    const FCam = window.FerrariCamera;
    if (!FCam || !FCam.getProjectionParams) return null;
    const proj = FCam.getProjectionParams();
    const lines = window.allDrawnLines;
    if (!lines || !lines.length) return null;

    // Recorrer de atrás hacia adelante (último dibujado = encima)
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      if (!_isLoteHoverable(line)) continue;

      _hoverScreen.length = 0;
      let visible = 0;
      for (let k = 0; k < line.puntos.length; k++) {
        const cam = FCam.getCamFastInto(line.puntos[k], _hoverCam);
        if (cam.z <= 0.0001) continue;
        const pt = FCam.camToPixel(cam, proj);
        if (!pt.visible) continue;
        _hoverScreen.push([pt.px, pt.py]);
        visible++;
      }
      if (visible < 3) continue;
      if (_pointInPoly(local.x, local.y, _hoverScreen)) {
        return line.id;
      }
    }
    return null;
  }

  function _onHoverPointerMove(e) {
    _hoverMx = e.clientX;
    _hoverMy = e.clientY;
    if (_hoverRaf) return;
    _hoverRaf = requestAnimationFrame(() => {
      _hoverRaf = 0;
      const id = _hitTestLoteAt(_hoverMx, _hoverMy);
      setHoveredLote(id);
    });
  }

  function _onHoverPointerLeave() {
    setHoveredLote(null);
  }

  function bindHoverTracking() {
    if (_hoverBound) return;
    const host = document.getElementById('panorama-container');
    if (!host) return;
    _hoverBound = true;
    host.addEventListener('pointermove', _onHoverPointerMove, { passive: true });
    host.addEventListener('pointerleave', _onHoverPointerLeave, { passive: true });
  }

  // Auto-bind cuando el DOM esté listo
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindHoverTracking);
  } else {
    bindHoverTracking();
  }

  /**
   * updateSVGPaths — Recalcula y actualiza todos los paths del DOMCache.
   * Llamado solo cuando la cámara está dirty (desde f-raf-loop.js).
   */
  function updateSVGPaths() {
    const lines = window.allDrawnLines;
    const cache = window.DOMCache.paths;
    const FCam  = window.FerrariCamera;
    const proj  = FCam.getProjectionParams();

    // Asfalto unificado: un solo path con subpaths → un cuerpo sin huecos en cruces
    _unionParts.length = 0;

    if ((window.DOMCache ? window.DOMCache.version : 0) !== _edgeCacheVersion) {
      _rebuildEdgeCache();
    }

    const D_EMPTY = 'M -9999 -9999';

    for (const line of lines) {
      const entry = cache.get(line.id);
      if (!entry) continue;

      const path = entry.pathEls[0];
      if (!path) continue;

      const isClosed = (
        line.tipo === 'lote-libre'         ||
        line.tipo === 'lote-organico'      ||
        line.tipo === 'franja-grupo'       ||
        line.tipo === 'franja-curva-grupo' ||
        line.tipo === 'kprano-capsule'     ||
        (line.tipo === 'division-curva' && line.cerrada)
      );

      const isStreetAxis = (line.tipo === 'calle' || line.tipo === 'calle-curva-arq2');
      const isStreetSurface = line.tipo === 'calle-retorno';
      const isCalleType = isStreetAxis || isStreetSurface;
      const isLongLinear = isCalleType || line.tipo === 'division-curva';

      // ── Culling: si el centroide está muy lejos del viewport, saltar
      //    todo el cómputo pesado (trigonometría + string + DOM).
      //    Para lotes (closed) → culling normal por centroide.
      //    Para calles (open, largas) → quick-check cheap: si al menos 1
      //       punto del eje central está frente a la cámara, no skip.
      //       (El centroide de una calle larga puede estar fuera del
      //        viewport aunque tramos visibles crucen la pantalla.)
      let repPt = (line._pinCentroid && line._pinCentroid.length === 2)
        ? line._pinCentroid
        : null;
      if (!repPt && line.puntos && line.puntos.length > 0) {
        const geometric = isClosed && window.FerrariMathScale && window.FerrariMathScale.computeLoteCentroid
          ? window.FerrariMathScale.computeLoteCentroid(line.puntos, 120)
          : null;
        if (geometric) {
          repPt = [geometric.pitch, geometric.yaw];
        } else {
          let sx = 0, sy = 0, sz = 0;
          for (let i = 0; i < line.puntos.length; i++) {
            const pr = line.puntos[i][0] * Math.PI / 180;
            const yr = line.puntos[i][1] * Math.PI / 180;
            sx += Math.cos(pr) * Math.sin(yr);
            sy += Math.sin(pr);
            sz += Math.cos(pr) * Math.cos(yr);
          }
          const len = Math.sqrt(sx * sx + sy * sy + sz * sz) || 1;
          const centerPitch = Math.asin(Math.max(-1, Math.min(1, sy / len))) * 180 / Math.PI;
          const centerYaw   = Math.atan2(sx / len, sz / len) * 180 / Math.PI;
          repPt = [centerPitch, centerYaw];
        }
        line._pinCentroid = repPt;
      }
      let skipHeavy = false;
      if (repPt) {
        // repPt = line._pinCentroid ([pitch,yaw]) o array generado; getCamFastInto
        // cachea por array (seguro: _pinCentroid se invalida al cambiar geometría).
        const cc = FCam.getCamFastInto(repPt, _camA);
        if (cc.z <= 0.0001) {
          if (isLongLinear && line.puntos && line.puntos.length >= 2) {
            let anyFront = false;
            for (let k = 0; k < line.puntos.length; k += Math.max(1, Math.floor(line.puntos.length / 6))) {
              const tc = FCam.getCamFastInto(line.puntos[k], _camB);
              if (tc.z > 0.0001) {
                const tpx = proj.cx + (tc.x / tc.z) * proj.f;
                const tpy = proj.cy - (tc.y / tc.z) * proj.f;
                const tM = Math.max(proj.w, proj.h) * 2.5;
                if (tpx > -tM && tpx < proj.w + tM && tpy > -tM && tpy < proj.h + tM) { anyFront = true; break; }
              }
            }
            skipHeavy = !anyFront;
          } else skipHeavy = true;
        } else {
          const cpx = proj.cx + (cc.x / cc.z) * proj.f;
          const cpy = proj.cy - (cc.y / cc.z) * proj.f;
          // Escalamos el límite de culling con el nivel de zoom (scaleFactor) para que el descarte
          // se mantenga estable en espacio angular y los lotes no desaparezcan (pop out) al hacer zoom.
          const scaleFactor = proj.f / (0.5 * proj.w);
          const cullFactor = window.FerrariDevice && window.FerrariDevice.getTier() === 'low' ? 1.2 : 2;
          const cullM = Math.max(proj.w, proj.h) * cullFactor * Math.max(1, scaleFactor);
          if (cpx < -cullM || cpx > proj.w + cullM || cpy < -cullM || cpy > proj.h + cullM) {
            if (isLongLinear && line.puntos && line.puntos.length >= 2) {
              let anyNear = false;
              for (let k = 0; k < line.puntos.length; k += Math.max(1, Math.floor(line.puntos.length / 6))) {
                const tc = FCam.getCamFastInto(line.puntos[k], _camB);
                if (tc.z > 0.0001) {
                  const tpx = proj.cx + (tc.x / tc.z) * proj.f;
                  const tpy = proj.cy - (tc.y / tc.z) * proj.f;
                  const tMext = Math.max(proj.w, proj.h) * 2.5;
                  if (tpx > -tMext && tpx < proj.w + tMext && tpy > -tMext && tpy < proj.h + tMext) { anyNear = true; break; }
                }
              }
              skipHeavy = !anyNear;
            } else skipHeavy = true;
          }
        }
      }
      if (skipHeavy) {
        path.setAttribute('d', D_EMPTY);
        if (entry.pathEls[1]) entry.pathEls[1].setAttribute('d', D_EMPTY);
        if (entry.pathEls[2]) entry.pathEls[2].setAttribute('d', D_EMPTY);
        if (entry.pinGroup) entry.pinGroup.style.display = 'none';
        continue;
      }

      let d = '';

      if (isStreetSurface) {
        d = _buildUnionPathD(line.puntos, proj, _segScratch);
        const surfaceSegCnt = _segScratch.seg;

        // El cuerpo individual queda oculto: retorno y calles se pintan en el
        // mismo path para que el solape no acumule opacidad ni deje costuras.
        if (!entry._calleFlat) {
          entry._calleFlat = true;
          path.style.filter = 'none';
          path.style.fill = '';
          path.style.stroke = '';
          path.style.strokeWidth = '';
          path.setAttribute('d', D_EMPTY);
        }
        if (surfaceSegCnt >= 3) {
          _unionParts.push(d);
        }
      } else if (isStreetAxis) {
        const alpha = line.anchoAngular || 1.0;
        // Cache: no regenerar el polígono 3D si la geometría de la calle no cambió.
        // (Editar un lote no debe recalcular asfalto → evita lag en vértices traseros.)
        if (!line._streetPolygon || line._streetPolyDirty) {
          line._streetPolygon = _createStreetPolygon(line.puntos, alpha);
          line._streetPolyDirty = false;
          line._pinCentroid = null; // invalidar centroide al cambiar geometría
        }
        const polyPoints = line._streetPolygon;

        d = _buildUnionPathD(polyPoints, proj, _segScratch);
        const polySegCnt = _segScratch.seg;

        const strokePx = 2 * proj.f * Math.tan((alpha / 2) * Math.PI / 180);

        // Ocultar fill individual — todo el cuerpo vive en #calles-asfalto-union
        // unificado. Se aplica UNA vez por entrada (no cada frame).
        if (!entry._calleFlat) {
          entry._calleFlat = true;
          path.style.filter = 'none';
          path.style.fill = '';
          path.style.stroke = '';
          path.style.strokeWidth = '';
          path.setAttribute('d', D_EMPTY);
        }

        let dCenter = '';
        let cSegCnt = 0;
        const centerRuns = Array.isArray(line._clippedCenterRuns)
          ? line._clippedCenterRuns
          : [line.puntos];
        for (let ri = 0; ri < centerRuns.length; ri++) {
          const runD = _buildPathD(centerRuns[ri], proj, false, _segScratch);
          if (_segScratch.seg >= 2) {
            dCenter = dCenter ? (dCenter + ' ' + runD) : runD;
            cSegCnt += _segScratch.seg;
          }
        }

        if (polySegCnt >= 4) {
          // Polígono 3D completo → añadir al cuerpo unificado
          _unionParts.push(d);
        } else if (cSegCnt >= 2) {
          // Eje central visible pero polígono 3D colapsado → construir
          // polígono mínimo desde el eje y añadir al cuerpo unificado
          const fallbackPoly = _buildFallbackStreetPolyD(
            line.puntos, alpha, D_EMPTY, proj,
            FCam, window.FerrariSVGPaths
          );
          if (fallbackPoly) _unionParts.push(fallbackPoly);
        }

        const centerStroke = Math.max(1.3, strokePx * 0.085);
        const dash1        = strokePx * 0.8;
        const dash2        = strokePx * 0.5;

        if (entry.pathEls[1]) {
          if (cSegCnt >= 2) {
            entry.pathEls[1].setAttribute('d', dCenter);
            if (entry._lastCenterStroke !== centerStroke) {
              entry._lastCenterStroke = centerStroke;
              entry.pathEls[1].style.strokeWidth = centerStroke;
            }
            const dashStr = dash1 + ' ' + dash2;
            if (entry._lastCenterDash !== dashStr) {
              entry._lastCenterDash = dashStr;
              entry.pathEls[1].setAttribute('stroke-dasharray', dashStr);
            }
          } else {
            entry.pathEls[1].setAttribute('d', D_EMPTY);
          }
        }
      } else {
        d = _buildPathD(line.puntos, proj, isClosed);
        // Solo escribir d si cambió respecto del frame anterior (pan sutil = constante)
        if (entry._lastD !== d) {
          entry._lastD = d;
          path.setAttribute('d', d);
          if (entry.pathEls[1]) entry.pathEls[1].setAttribute('d', d);
          if (entry.pathEls[2]) entry.pathEls[2].setAttribute('d', d);
        }
        if (line.tipo === 'division-curva') {
          const width = Math.max(1, Math.min(8, Number(line.grosorPx) || 3));
          const dash = Math.max(5, Math.min(30, Number(line.dashPx) || 14));
          const gap = Math.max(8, Math.min(45, Number(line.gapPx) || 22));
          if (entry._lastDivisionWidth !== width) {
            entry._lastDivisionWidth = width;
            path.style.strokeWidth = width + 'px';
          }
          const dashValue = dash + ' ' + gap;
          if (entry._lastDivisionDash !== dashValue) {
            entry._lastDivisionDash = dashValue;
            path.setAttribute('stroke-dasharray', dashValue);
          }
        }
      }
      
      // Sincronizar clases de estado solo cuando cambian (no cada frame)
      if (entry.gNode) {
        const estado = line.hasSmartPin ? (line.estado || 'disponible') : null;
        if (entry._lastEstado !== estado) {
          entry._lastEstado = estado;
          const cl = entry.gNode.classList;
          // Quitar status-* previos
          for (let ci = cl.length - 1; ci >= 0; ci--) {
            const c = cl[ci];
            if (c.indexOf('status-') === 0) cl.remove(c);
          }
          if (estado) cl.add('status-' + estado);
        }
      }
      // Smart Pins → ahora en HTML overlay (f-smart-pins.js).
      // Sin código aquí: cero operaciones DOM SVG por pin por frame.
    }



    // Path único de asfalto (todas las calles = un cuerpo con intersecciones)
    if (!_elUnion) {
      _elUnion = document.getElementById('calles-asfalto-union');
      if (!_elUnion) {
        const layer = document.getElementById('layer-calles-asfalto');
        if (layer) {
          _elUnion = document.createElementNS(SVG_NS, 'path');
          _elUnion.id = 'calles-asfalto-union';
          _elUnion.setAttribute('class', 'path-calle-union');
          layer.insertBefore(_elUnion, layer.firstChild);
        }
      }
    }
    if (_elUnion) {
      const dUnion = _unionParts.length ? _unionParts.join(' ') : D_EMPTY;
      if (_elUnion.getAttribute('d') !== dUnion) {
        _elUnion.setAttribute('d', dUnion);
      }
    }

    _updateBorders(proj);
    _updateEditHandles(proj);
  }

  // ─── 3D POLYGON HELPER ──────────────────────────────────────────────

  /**
   * Construye un polígono de calle mínimo para fallback cuando el polígono
   * 3D completo está colapsado pero el eje central tiene ≥ 2 puntos visibles.
   * Proyecta segmentos visibles del eje central → genera left/right y devuelve
   * el string d para el unionD unificado.
   * @returns {string|null} d string o null si no hay nada que dibujar
   */
  function _buildFallbackStreetPolyD(puntos, alphaDeg, D_EMPTY, proj, FerrariCamera, FerrariSVGPaths) {
    if (!puntos || puntos.length < 2) return null;
    const radiusDeg = alphaDeg / 2;
    const radiusRad = radiusDeg * Math.PI / 180;
    let outD = '';
    let lastPx = 0, lastPy = 0;
    let hasPrev = false;

    for (let i = 0; i < puntos.length; i++) {
      const cam = FerrariCamera.getCamFastInto(puntos[i], _camC);
      if (cam.z <= 0.0001) { hasPrev = false; continue; }
      const pp = FerrariCamera.camToPixel(cam, proj);
      if (!pp.visible) { hasPrev = false; continue; }
      const strokePx = 2 * proj.f * Math.tan(radiusRad);
      const half = strokePx / 2;

      if (!hasPrev) {
        // El primer punto solo inicia el tramo. Dibujar aquí un polígono
        // aislado generaba una placa cuadrada visible en los empalmes T.
        lastPx = pp.px; lastPy = pp.py;
        hasPrev = true;
      } else {
        // Segmento: rectángulo entre lastPx,lastPy → pp.px,pp.py + ancho
        const dx = pp.px - lastPx, dy = pp.py - lastPy;
        const len = Math.sqrt(dx * dx + dy * dy) || 1;
        const ux = -dy / len, uy = dx / len;
        const ox = ux * half, oy = uy * half;
        outD += ' M ' + (lastPx - ox).toFixed(1) + ' ' + (lastPy - oy).toFixed(1);
        outD += ' L ' + (pp.px - ox).toFixed(1) + ' ' + (pp.py - oy).toFixed(1);
        outD += ' L ' + (pp.px + ox).toFixed(1) + ' ' + (pp.py + oy).toFixed(1);
        outD += ' L ' + (lastPx + ox).toFixed(1) + ' ' + (lastPy + oy).toFixed(1);
        outD += ' Z';
        lastPx = pp.px; lastPy = pp.py;
      }
    }
    return outD || null;
  }

  function _createStreetPolygon(puntos, alphaDeg) {
    if (puntos.length < 2) return [];

    const W = (alphaDeg * Math.PI / 180) / 2; // mitad del ancho en radianes
    const lefts = [];
    const rights = [];

    // Helper: pitch/yaw a Cartesiano
    function toCartesian(p, y) {
      const pr = p * Math.PI / 180;
      const yr = y * Math.PI / 180;
      return {
        x: Math.cos(pr) * Math.sin(yr),
        y: Math.sin(pr),
        z: Math.cos(pr) * Math.cos(yr)
      };
    }

    // Helper: Cartesiano a pitch/yaw
    function toSpherical(v) {
      const p = Math.asin(Math.max(-1, Math.min(1, v.y))) * 180 / Math.PI;
      const y = Math.atan2(v.x, v.z) * 180 / Math.PI;
      return [p, y];
    }

    // Helper: producto cruz
    function cross(a, b) {
      return {
        x: a.y * b.z - a.z * b.y,
        y: a.z * b.x - a.x * b.z,
        z: a.x * b.y - a.y * b.x
      };
    }

    // Helper: normalizar
    function normalize(v) {
      const len = Math.sqrt(v.x*v.x + v.y*v.y + v.z*v.z);
      if (len === 0) return {x:0, y:0, z:0};
      return { x: v.x/len, y: v.y/len, z: v.z/len };
    }

    const pts3D = puntos.map(pt => toCartesian(pt[0], pt[1]));

    for (let i = 0; i < pts3D.length; i++) {
      const A = pts3D[i];
      let Dir;

      if (i === 0) {
        Dir = { x: pts3D[1].x - A.x, y: pts3D[1].y - A.y, z: pts3D[1].z - A.z };
      } else if (i === pts3D.length - 1) {
        Dir = { x: A.x - pts3D[i-1].x, y: A.y - pts3D[i-1].y, z: A.z - pts3D[i-1].z };
      } else {
        const d1 = normalize({ x: A.x - pts3D[i-1].x, y: A.y - pts3D[i-1].y, z: A.z - pts3D[i-1].z });
        const d2 = normalize({ x: pts3D[i+1].x - A.x, y: pts3D[i+1].y - A.y, z: pts3D[i+1].z - A.z });
        Dir = { x: d1.x + d2.x, y: d1.y + d2.y, z: d1.z + d2.z };
      }

      Dir = normalize(Dir);
      const N = A; 
      const R = normalize(cross(Dir, N)); 

      const tanW = Math.tan(W);
      const right3D = normalize({ x: A.x + R.x * tanW, y: A.y + R.y * tanW, z: A.z + R.z * tanW });
      const left3D  = normalize({ x: A.x - R.x * tanW, y: A.y - R.y * tanW, z: A.z - R.z * tanW });

      rights.push(toSpherical(right3D));
      lefts.push(toSpherical(left3D));
    }

    const poly = [];
    for (let i = 0; i < lefts.length; i++) poly.push(lefts[i]);
    for (let i = rights.length - 1; i >= 0; i--) poly.push(rights[i]);
    
    return poly;
  }

  // ─── API PÚBLICA ────────────────────────────────────────────────────
  window.FerrariSVGPaths = { 
    updateSVGPaths,
    calculateStreetPolygon: _createStreetPolygon,
    setHoveredLote,
    getLogicalLoteMembers: _logicalLoteMembers,
    rebuildEdgeCache: _rebuildEdgeCache,
    getClassifiedEdges: function () { return _edgeCacheArray.slice(); },
    bindHoverTracking
  };

  console.log('[Ferrari/SVGPaths] ✓ Módulo inicializado');

})();
