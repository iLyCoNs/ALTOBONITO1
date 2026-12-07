/**
 * f-harmonize.js — Motor CAD de Armonización Geométrica y Snap Ortogonal
 *
 * Compartido entre el Panel Admin (admin.html), el Modo Dios (f-panel.js)
 * y las herramientas de dibujo/edición (f-draw-lote.js, f-draw-calle.js, f-edit.js).
 *
 * Expone: window.FerrariHarmonize
 */

'use strict';

(function () {
  const DEFAULT_ALT = 120;

  function toGround(p, alt) {
    const altitude = alt || DEFAULT_ALT;
    if (window.FerrariMathScale && window.FerrariMathScale.pitchYawToGround) {
      return window.FerrariMathScale.pitchYawToGround(p[0], p[1], altitude);
    }
    let pitch = p[0];
    const yaw = p[1];
    if (pitch >= -1) pitch = -1;
    const pr = pitch * Math.PI / 180;
    const yr = yaw * Math.PI / 180;
    const vx = Math.cos(pr) * Math.sin(yr);
    const vy = Math.sin(pr);
    const vz = Math.cos(pr) * Math.cos(yr);
    const t = -altitude / vy;
    return { x: vx * t, z: vz * t };
  }

  function toSphere(x, z, alt) {
    const altitude = alt || DEFAULT_ALT;
    if (window.FerrariMathScale && window.FerrariMathScale.groundToPitchYaw) {
      const s = window.FerrariMathScale.groundToPitchYaw(x, z, altitude);
      return [s.pitch, s.yaw];
    }
    const y = -altitude;
    const dist = Math.sqrt(x * x + y * y + z * z) || 1;
    const vx = x / dist;
    const vy = y / dist;
    const vz = z / dist;
    return [
      Math.asin(Math.max(-1, Math.min(1, vy))) * 180 / Math.PI,
      Math.atan2(vx, vz) * 180 / Math.PI
    ];
  }

  function _area2D(pts) {
    let a = 0;
    for (let i = 0; i < pts.length; i++) {
      const j = (i + 1) % pts.length;
      a += pts[i].x * pts[j].z - pts[j].x * pts[i].z;
    }
    return Math.abs(a) / 2;
  }

  function _computeCentroidSphere(puntos, altitude) {
    if (!puntos || puntos.length < 3) return null;
    if (window.FerrariMathScale && window.FerrariMathScale.computeLoteCentroid) {
      const c = window.FerrariMathScale.computeLoteCentroid(puntos, altitude);
      return c ? [c.pitch, c.yaw] : null;
    }
    const ground = puntos.map(function (p) { return toGround(p, altitude); });
    let area2 = 0, cx = 0, cz = 0;
    for (let i = 0; i < ground.length; i++) {
      const j = (i + 1) % ground.length;
      const cross = ground[i].x * ground[j].z - ground[j].x * ground[i].z;
      area2 += cross;
      cx += (ground[i].x + ground[j].x) * cross;
      cz += (ground[i].z + ground[j].z) * cross;
    }
    if (Math.abs(area2) > 1e-8) {
      return toSphere(cx / (3 * area2), cz / (3 * area2), altitude);
    }
    return null;
  }

  function _createStreetPolygon(puntos, alphaDeg) {
    if (window.FerrariSVGPaths && window.FerrariSVGPaths.calculateStreetPolygon) {
      return window.FerrariSVGPaths.calculateStreetPolygon(puntos, alphaDeg);
    }
    if (!puntos || puntos.length < 2) return [];
    const W = ((alphaDeg || 1.0) * Math.PI / 180) / 2;
    const lefts = [];
    const rights = [];
    const toCart = function (p, y) {
      const pr = p * Math.PI / 180;
      const yr = y * Math.PI / 180;
      return { x: Math.cos(pr) * Math.sin(yr), y: Math.sin(pr), z: Math.cos(pr) * Math.cos(yr) };
    };
    const toSph = function (v) {
      return [
        Math.asin(Math.max(-1, Math.min(1, v.y))) * 180 / Math.PI,
        Math.atan2(v.x, v.z) * 180 / Math.PI
      ];
    };
    const cross = function (a, b) {
      return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
    };
    const norm = function (v) {
      const l = Math.hypot(v.x, v.y, v.z);
      return l === 0 ? { x: 0, y: 0, z: 0 } : { x: v.x / l, y: v.y / l, z: v.z / l };
    };
    const pts3D = puntos.map(function (pt) { return toCart(pt[0], pt[1]); });
    for (let i = 0; i < pts3D.length; i++) {
      const A = pts3D[i];
      let Dir;
      if (i === 0) {
        Dir = { x: pts3D[1].x - A.x, y: pts3D[1].y - A.y, z: pts3D[1].z - A.z };
      } else if (i === pts3D.length - 1) {
        Dir = { x: A.x - pts3D[i - 1].x, y: A.y - pts3D[i - 1].y, z: A.z - pts3D[i - 1].z };
      } else {
        const d1 = norm({ x: A.x - pts3D[i - 1].x, y: A.y - pts3D[i - 1].y, z: A.z - pts3D[i - 1].z });
        const d2 = norm({ x: pts3D[i + 1].x - A.x, y: pts3D[i + 1].y - A.y, z: pts3D[i + 1].z - A.z });
        Dir = { x: d1.x + d2.x, y: d1.y + d2.y, z: d1.z + d2.z };
      }
      Dir = norm(Dir);
      const R = norm(cross(Dir, A));
      const tanW = Math.tan(W);
      rights.push(toSph(norm({ x: A.x + R.x * tanW, y: A.y + R.y * tanW, z: A.z + R.z * tanW })));
      lefts.push(toSph(norm({ x: A.x - R.x * tanW, y: A.y - R.y * tanW, z: A.z - R.z * tanW })));
    }
    return lefts.concat(rights.reverse());
  }

  function _ptKey(p) {
    return p.x.toFixed(3) + ',' + p.z.toFixed(3);
  }

  function _projSeg(p, a, b) {
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const l2 = dx * dx + dz * dz;
    if (l2 < 1e-9) return { dist: Infinity, t: 0, x: a.x, z: a.z };
    const t = ((p.x - a.x) * dx + (p.z - a.z) * dz) / l2;
    const qx = a.x + t * dx;
    const qz = a.z + t * dz;
    return { dist: Math.hypot(p.x - qx, p.z - qz), t: t, x: qx, z: qz };
  }

  function _cleanPolyDups(poly, minEdge) {
    let dups = 0;
    let spikes = 0;
    const cleaned = [];
    for (let i = 0; i < poly.pts.length; i++) {
      const p = poly.pts[i];
      const prev = cleaned[cleaned.length - 1];
      if (!prev || Math.hypot(p.x - prev.x, p.z - prev.z) >= minEdge) {
        cleaned.push({ x: p.x, z: p.z });
      } else {
        dups++;
      }
    }
    while (cleaned.length > 3 && Math.hypot(cleaned[0].x - cleaned[cleaned.length - 1].x, cleaned[0].z - cleaned[cleaned.length - 1].z) < minEdge) {
      cleaned.pop();
      dups++;
    }
    poly.pts = cleaned;

    let changed = true;
    while (changed && poly.pts.length > 3) {
      changed = false;
      const n = poly.pts.length;
      for (let i = 0; i < n; i++) {
        const a = poly.pts[(i - 1 + n) % n];
        const b = poly.pts[i];
        const c = poly.pts[(i + 1) % n];
        const d1 = Math.hypot(b.x - a.x, b.z - a.z);
        const d2 = Math.hypot(c.x - b.x, c.z - b.z);
        const dot = ((b.x - a.x) * (c.x - b.x) + (b.z - a.z) * (c.z - b.z)) / ((d1 * d2) || 1);
        if (dot < -0.96 && Math.min(d1, d2) < 0.6) {
          poly.pts.splice(i, 1);
          spikes++;
          changed = true;
          break;
        }
      }
    }
    return { dups: dups, spikes: spikes };
  }

  function _weldAll(polys, tol) {
    const refs = [];
    polys.forEach(function (poly, pi) {
      poly.pts.forEach(function (pt, vi) { refs.push({ pi: pi, vi: vi, pt: pt }); });
    });
    const parent = refs.map(function (_, i) { return i; });
    const find = function (x) { return parent[x] === x ? x : (parent[x] = find(parent[x])); };
    const union = function (a, b) {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    };

    for (let i = 0; i < refs.length; i++) {
      for (let j = i + 1; j < refs.length; j++) {
        if (refs[i].pi === refs[j].pi) continue;
        const d = Math.hypot(refs[i].pt.x - refs[j].pt.x, refs[i].pt.z - refs[j].pt.z);
        if (d < tol) union(i, j);
      }
    }

    const clusters = new Map();
    refs.forEach(function (r, idx) {
      const root = find(idx);
      if (!clusters.has(root)) clusters.set(root, []);
      clusters.get(root).push(r);
    });

    let weldedClusters = 0;
    clusters.forEach(function (group) {
      if (group.length < 2) return;
      const cx = group.reduce(function (s, r) { return s + r.pt.x; }, 0) / group.length;
      const cz = group.reduce(function (s, r) { return s + r.pt.z; }, 0) / group.length;
      const maxR = Math.max.apply(null, group.map(function (r) { return Math.hypot(r.pt.x - cx, r.pt.z - cz); }));
      if (maxR > tol * 1.25) return;
      if (maxR > 0.0005) weldedClusters++;
      group.forEach(function (r) { r.pt.x = cx; r.pt.z = cz; });
    });
    return weldedClusters;
  }

  function _findStraightChains(polys, maxDev, dryRun) {
    const nodes = new Map();
    const getNode = function (p) {
      const k = _ptKey(p);
      if (!nodes.has(k)) nodes.set(k, { key: k, x: p.x, z: p.z, refs: [], neighbors: new Set() });
      return nodes.get(k);
    };
    polys.forEach(function (poly, pi) {
      const n = poly.pts.length;
      for (let i = 0; i < n; i++) {
        const a = poly.pts[i];
        const b = poly.pts[(i + 1) % n];
        const na = getNode(a);
        const nb = getNode(b);
        na.refs.push({ pi: pi, vi: i });
        if (na.key !== nb.key) {
          na.neighbors.add(nb.key);
          nb.neighbors.add(na.key);
        }
      }
    });

    const edges = new Map();
    nodes.forEach(function (n) {
      n.neighbors.forEach(function (nk) {
        const ek = n.key < nk ? n.key + '|' + nk : nk + '|' + n.key;
        if (!edges.has(ek)) edges.set(ek, { a: n.key < nk ? n.key : nk, b: n.key < nk ? nk : n.key });
      });
    });

    const usedEdges = new Set();
    const chains = [];
    const dirBetween = function (k1, k2) {
      const a = nodes.get(k1);
      const b = nodes.get(k2);
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz) || 1;
      return { ux: dx / len, uz: dz / len, len: len };
    };
    const minCos = Math.cos(10 * Math.PI / 180);
    const bestNext = function (prevK, currK) {
      const curr = nodes.get(currK);
      const dIn = dirBetween(prevK, currK);
      let bestK = null;
      let bestCos = minCos;
      curr.neighbors.forEach(function (nk) {
        if (nk === prevK) return;
        const ek = currK < nk ? currK + '|' + nk : nk + '|' + currK;
        if (usedEdges.has(ek)) return;
        const dOut = dirBetween(currK, nk);
        if (dOut.len < 2.2 && dIn.len < 2.2) return;
        const cos = dIn.ux * dOut.ux + dIn.uz * dOut.uz;
        if (cos > bestCos) {
          bestCos = cos;
          bestK = nk;
        }
      });
      return bestK;
    };

    const edgeArr = Array.from(edges.entries()).map(function (entry) {
      return { ek: entry[0], a: entry[1].a, b: entry[1].b, len: dirBetween(entry[1].a, entry[1].b).len };
    }).sort(function (x, y) { return y.len - x.len; });

    for (let ei = 0; ei < edgeArr.length; ei++) {
      const e = edgeArr[ei];
      if (usedEdges.has(e.ek)) continue;
      usedEdges.add(e.ek);
      const chain = [e.a, e.b];
      while (true) {
        const nxt = bestNext(chain[chain.length - 2], chain[chain.length - 1]);
        if (!nxt || chain.indexOf(nxt) !== -1) break;
        const ek = chain[chain.length - 1] < nxt ? chain[chain.length - 1] + '|' + nxt : nxt + '|' + chain[chain.length - 1];
        usedEdges.add(ek);
        chain.push(nxt);
      }
      while (true) {
        const prv = bestNext(chain[1], chain[0]);
        if (!prv || chain.indexOf(prv) !== -1) break;
        const ek = chain[0] < prv ? chain[0] + '|' + prv : prv + '|' + chain[0];
        usedEdges.add(ek);
        chain.unshift(prv);
      }
      if (chain.length >= 3) chains.push(chain);
    }

    let count = 0;
    for (let ci = 0; ci < chains.length; ci++) {
      const chain = chains[ci];
      const pts = chain.map(function (k) { return nodes.get(k); });
      const a = pts[0];
      const b = pts[pts.length - 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const len = Math.hypot(dx, dz) || 1;
      const ux = dx / len;
      const uz = dz / len;
      const maxAbsDev = Math.max.apply(null, pts.map(function (p) {
        return Math.abs((p.x - a.x) * uz - (p.z - a.z) * ux);
      }));
      if (maxAbsDev > maxDev || maxAbsDev < 0.003) continue;
      let hasArc = false;
      for (let i = 0; i < pts.length - 1; i++) {
        if (Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z) < 2.0) {
          hasArc = true;
          break;
        }
      }
      if (hasArc && maxAbsDev > 0.25) continue;

      count++;
      if (!dryRun) {
        for (let i = 1; i < pts.length - 1; i++) {
          const p = pts[i];
          const t = (p.x - a.x) * ux + (p.z - a.z) * uz;
          const nx = a.x + ux * t;
          const nz = a.z + uz * t;
          p.refs.forEach(function (r) {
            polys[r.pi].pts[r.vi].x = nx;
            polys[r.pi].pts[r.vi].z = nz;
          });
        }
      }
    }
    return count;
  }

  function _snapAndSplitTJunctions(polys, tol, dryRun) {
    let snaps = 0;
    let splits = 0;
    for (let pa = 0; pa < polys.length; pa++) {
      for (let va = 0; va < polys[pa].pts.length; va++) {
        const p = polys[pa].pts[va];
        let best = null;
        for (let pb = 0; pb < polys.length; pb++) {
          if (pa === pb) continue;
          const gb = polys[pb].pts;
          for (let eb = 0; eb < gb.length; eb++) {
            const a = gb[eb];
            const b = gb[(eb + 1) % gb.length];
            if (Math.hypot(b.x - a.x, b.z - a.z) < 2.0) continue;
            const res = _projSeg(p, a, b);
            if (res.dist < tol && res.t > 0.01 && res.t < 0.99) {
              if (!best || res.dist < best.dist) best = res;
            }
          }
        }
        if (best && best.dist > 0.002) {
          snaps++;
          if (!dryRun) {
            const oldX = p.x;
            const oldZ = p.z;
            for (let pi = 0; pi < polys.length; pi++) {
              for (let vi = 0; vi < polys[pi].pts.length; vi++) {
                const q = polys[pi].pts[vi];
                if (Math.hypot(q.x - oldX, q.z - oldZ) < 0.001) {
                  q.x = best.x;
                  q.z = best.z;
                }
              }
            }
          }
        }
      }
    }

    if (!dryRun) {
      for (let pb = 0; pb < polys.length; pb++) {
        const gb = polys[pb].pts;
        const newPts = [];
        for (let eb = 0; eb < gb.length; eb++) {
          const a = gb[eb];
          const b = gb[(eb + 1) % gb.length];
          newPts.push(a);
          if (Math.hypot(b.x - a.x, b.z - a.z) < 2.0) continue;
          const hits = [];
          for (let pa = 0; pa < polys.length; pa++) {
            if (pa === pb) continue;
            for (let va = 0; va < polys[pa].pts.length; va++) {
              const p = polys[pa].pts[va];
              const res = _projSeg(p, a, b);
              if (res.dist < 0.02 && res.t > 0.01 && res.t < 0.99) {
                if (!hits.some(function (h) { return Math.hypot(h.x - res.x, h.z - res.z) < 0.05; })) {
                  hits.push({ t: res.t, x: res.x, z: res.z });
                }
              }
            }
          }
          hits.sort(function (u, v) { return u.t - v.t; });
          hits.forEach(function (h) { newPts.push({ x: h.x, z: h.z }); splits++; });
        }
        polys[pb].pts = newPts;
      }
    }
    return { snaps: snaps, splits: splits };
  }

  function _catmullRomSegment(p0, p1, p2, p3, samples) {
    const alpha = 0.5;
    const tj = function (ti, pa, pb) {
      return ti + Math.pow(Math.max(Math.hypot(pb.x - pa.x, pb.z - pa.z), 1e-4), alpha);
    };
    const t0 = 0;
    const t1 = tj(t0, p0, p1);
    const t2 = tj(t1, p1, p2);
    const t3 = tj(t2, p2, p3);
    const out = [];
    for (let s = 0; s < samples; s++) {
      const t = t1 + (t2 - t1) * (s / samples);
      const lerp = function (a, b, ta, tb) {
        const den = tb - ta || 1;
        return {
          x: ((tb - t) * a.x + (t - ta) * b.x) / den,
          z: ((tb - t) * a.z + (t - ta) * b.z) / den
        };
      };
      const A1 = lerp(p0, p1, t0, t1);
      const A2 = lerp(p1, p2, t1, t2);
      const A3 = lerp(p2, p3, t2, t3);
      const B1 = lerp(A1, A2, t0, t2);
      const B2 = lerp(A2, A3, t1, t3);
      out.push(lerp(B1, B2, t1, t2));
    }
    return out;
  }

  /**
   * Suaviza una polilínea de calle curva manteniendo los puntos de control originales.
   * @param {Array<[number,number]>} rawPuntos
   * @param {number} [altitudeM=120]
   * @returns {Array<[number,number]>}
   */
  function smoothStreetPoints(rawPuntos, altitudeM) {
    const alt = altitudeM || DEFAULT_ALT;
    if (!Array.isArray(rawPuntos) || rawPuntos.length <= 2) return rawPuntos;
    const g = rawPuntos.map(function (p) { return toGround(p, alt); });

    if (g.length === 3) {
      const a = g[0], b = g[2];
      const dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz || 1;
      const t = ((g[1].x - a.x) * dx + (g[1].z - a.z) * dz) / l2;
      const qx = a.x + t * dx, qz = a.z + t * dz;
      if (Math.hypot(g[1].x - qx, g[1].z - qz) < 0.25) {
        return [rawPuntos[0].slice(), toSphere(qx, qz, alt), rawPuntos[2].slice()];
      }
      return rawPuntos;
    }

    // Evitar sobre-subdividir calles ya densamente suavizadas (> 40 pts con pasos < 3m)
    let avgStep = 0;
    for (let i = 0; i < g.length - 1; i++) {
      avgStep += Math.hypot(g[i + 1].x - g[i].x, g[i + 1].z - g[i].z);
    }
    avgStep /= Math.max(1, g.length - 1);
    if (g.length > 26 && avgStep < 4.5) return rawPuntos;

    const res = [];
    for (let i = 0; i < g.length - 1; i++) {
      const p1 = g[i];
      const p2 = g[i + 1];
      const p0 = i > 0 ? g[i - 1] : { x: 2 * p1.x - p2.x, z: 2 * p1.z - p2.z };
      const p3 = i + 2 < g.length ? g[i + 2] : { x: 2 * p2.x - p1.x, z: 2 * p2.z - p1.z };
      const len = Math.hypot(p2.x - p1.x, p2.z - p1.z);
      const sub = len > 2.0 ? 3 : 1;
      const seg = _catmullRomSegment(p0, p1, p2, p3, sub);
      for (let k = 0; k < seg.length; k++) {
        res.push(toSphere(seg[k].x, seg[k].z, alt));
      }
    }
    res.push(rawPuntos[rawPuntos.length - 1].slice());
    return res;
  }

  /**
   * Analiza el estado geométrico actual sin mutar los datos.
   */
  function analyze(lines, options) {
    const opts = Object.assign({
      minEdgeM: 0.18,
      weldTolM: 0.35,
      chainMaxDevM: 0.45,
      tTolM: 0.45,
      altitudeM: DEFAULT_ALT
    }, options || {});

    const arr = Array.isArray(lines) ? lines : [];
    const libres = arr.filter(function (l) { return l && l.tipo === 'lote-libre' && Array.isArray(l.puntos) && l.puntos.length >= 3; });
    const calles = arr.filter(function (l) { return l && (l.tipo === 'calle' || l.tipo === 'calle-curva-arq2') && Array.isArray(l.puntos) && l.puntos.length >= 2; });

    const polys = libres.map(function (l) {
      return {
        id: l.id,
        titulo: l.titulo,
        pts: l.puntos.map(function (p) { return toGround(p, opts.altitudeM); })
      };
    });

    let duplicateCount = 0;
    let spikeCount = 0;
    polys.forEach(function (poly) {
      const clone = { pts: poly.pts.map(function (p) { return { x: p.x, z: p.z }; }) };
      const r = _cleanPolyDups(clone, opts.minEdgeM);
      duplicateCount += r.dups;
      spikeCount += r.spikes;
    });

    let unweldedCount = 0;
    for (let i = 0; i < polys.length; i++) {
      for (let vi = 0; vi < polys[i].pts.length; vi++) {
        const p1 = polys[i].pts[vi];
        let close = false;
        for (let j = i + 1; j < polys.length && !close; j++) {
          for (let vj = 0; vj < polys[j].pts.length; vj++) {
            const p2 = polys[j].pts[vj];
            const d = Math.hypot(p1.x - p2.x, p1.z - p2.z);
            if (d > 0.002 && d < opts.weldTolM) {
              close = true;
              break;
            }
          }
        }
        if (close) unweldedCount++;
      }
    }

    const tStats = _snapAndSplitTJunctions(polys, opts.tTolM, true);
    const straightChains = _findStraightChains(polys, opts.chainMaxDevM, true);

    let curvedStreets = 0;
    calles.forEach(function (c) {
      if (c.puntos.length >= 3 && c.puntos.length <= 26) curvedStreets++;
    });

    return {
      totalLotes: libres.length,
      totalCalles: calles.length,
      duplicateCount: duplicateCount,
      spikeCount: spikeCount,
      unweldedCount: unweldedCount,
      tJunctionCount: tStats.snaps,
      straightChainCount: straightChains,
      curvedStreets: curvedStreets
    };
  }

  /**
   * Armoniza polígonos de lotes y trazados de calles sin perder sus anclas de inicio/fin.
   * No muta el arreglo original; devuelve una copia limpia y métricas.
   */
  function harmonize(lines, options) {
    const opts = Object.assign({
      cleanDuplicates: true,
      weldCorners: true,
      straightenRows: true,
      snapTJunctions: true,
      smoothStreets: true,
      minEdgeM: 0.18,
      weldTolM: 0.35,
      chainMaxDevM: 0.45,
      tTolM: 0.45,
      altitudeM: DEFAULT_ALT
    }, options || {});

    const cloned = JSON.parse(JSON.stringify(Array.isArray(lines) ? lines : []));
    const libres = cloned.filter(function (l) { return l && l.tipo === 'lote-libre' && Array.isArray(l.puntos) && l.puntos.length >= 3; });

    const beforeGround = [];
    const polys = libres.map(function (l) {
      const g = l.puntos.map(function (p) { return toGround(p, opts.altitudeM); });
      beforeGround.push({ id: l.id, titulo: l.titulo, pts: g.map(function (p) { return { x: p.x, z: p.z }; }) });
      return {
        ref: l,
        id: l.id,
        titulo: l.titulo,
        origPts: g.map(function (p) { return { x: p.x, z: p.z }; }),
        pts: g
      };
    });

    let removedDups = 0;
    let removedSpikes = 0;
    if (opts.cleanDuplicates) {
      polys.forEach(function (p) {
        const r = _cleanPolyDups(p, opts.minEdgeM);
        removedDups += r.dups;
        removedSpikes += r.spikes;
      });
    }

    let weldedClusters = 0;
    if (opts.weldCorners) {
      weldedClusters += _weldAll(polys, opts.weldTolM);
    }

    let chainsStraightened = 0;
    if (opts.straightenRows) {
      chainsStraightened += _findStraightChains(polys, opts.chainMaxDevM, false);
    }

    let tSnaps = 0;
    let tSplits = 0;
    if (opts.snapTJunctions) {
      const t1 = _snapAndSplitTJunctions(polys, opts.tTolM, false);
      tSnaps += t1.snaps;
      tSplits += t1.splits;
      if (opts.weldCorners) _weldAll(polys, 0.05);
      if (opts.straightenRows) chainsStraightened += _findStraightChains(polys, opts.chainMaxDevM, false);
      const t2 = _snapAndSplitTJunctions(polys, Math.min(0.25, opts.tTolM), false);
      tSnaps += t2.snaps;
      tSplits += t2.splits;
    }

    if (opts.cleanDuplicates) {
      polys.forEach(function (p) { _cleanPolyDups(p, 0.05); });
    }

    let maxShiftM = 0;
    let maxAreaPct = 0;
    const afterGround = [];
    for (let pi = 0; pi < polys.length; pi++) {
      const poly = polys[pi];
      const a0 = _area2D(poly.origPts);
      const a1 = _area2D(poly.pts);
      maxAreaPct = Math.max(maxAreaPct, Math.abs(a1 - a0) / (a0 || 1) * 100);
      for (let vi = 0; vi < poly.pts.length; vi++) {
        const np = poly.pts[vi];
        let minD = Infinity;
        for (let oi = 0; oi < poly.origPts.length; oi++) {
          const a = poly.origPts[oi];
          const b = poly.origPts[(oi + 1) % poly.origPts.length];
          const dx = b.x - a.x;
          const dz = b.z - a.z;
          const l2 = dx * dx + dz * dz;
          const t = l2 < 1e-9 ? 0 : Math.max(0, Math.min(1, ((np.x - a.x) * dx + (np.z - a.z) * dz) / l2));
          minD = Math.min(minD, Math.hypot(np.x - (a.x + t * dx), np.z - (a.z + t * dz)));
        }
        if (minD > maxShiftM) maxShiftM = minD;
      }

      poly.ref.puntos = poly.pts.map(function (pt) { return toSphere(pt.x, pt.z, opts.altitudeM); });
      const c = _computeCentroidSphere(poly.ref.puntos, opts.altitudeM);
      if (c) poly.ref._pinCentroid = c;
      afterGround.push({ id: poly.id, titulo: poly.titulo, pts: poly.pts.map(function (p) { return { x: p.x, z: p.z }; }) });
    }

    let streetsSmoothed = 0;
    if (opts.smoothStreets) {
      for (let i = 0; i < cloned.length; i++) {
        const item = cloned[i];
        if (!item || (item.tipo !== 'calle' && item.tipo !== 'calle-curva-arq2')) continue;
        if (!Array.isArray(item.puntos) || item.puntos.length < 3) continue;
        const prevLen = item.puntos.length;
        const nextPts = smoothStreetPoints(item.puntos, opts.altitudeM);
        if (nextPts !== item.puntos && (nextPts.length !== prevLen || item.puntos.length === 3)) {
          item.puntos = nextPts;
          item._streetPolygon = _createStreetPolygon(item.puntos, item.anchoAngular || 1.0);
          item._streetPolyDirty = false;
          const sc = _computeCentroidSphere(item.puntos, opts.altitudeM);
          if (sc) item._pinCentroid = sc;
          streetsSmoothed++;
        }
      }
    }

    return {
      lines: cloned,
      beforeGround: beforeGround,
      afterGround: afterGround,
      stats: {
        totalLotes: polys.length,
        removedDups: removedDups,
        removedSpikes: removedSpikes,
        weldedClusters: weldedClusters,
        chainsStraightened: chainsStraightened,
        tSnaps: tSnaps,
        tSplits: tSplits,
        streetsSmoothed: streetsSmoothed,
        maxShiftM: Math.round(maxShiftM * 1000) / 1000,
        maxAreaPct: Math.round(maxAreaPct * 100) / 100
      }
    };
  }

  /**
   * Snap ortogonal / colineal en plano suelo (para Shift en dibujo/edición).
   * @param {Array<[number,number]>} refChain — últimos 2+ puntos ya fijados [pPrev2, pPrev1]
   * @param {[number,number]} rawSphere — [pitch, yaw] actual del cursor
   * @param {number} [altitudeM=120]
   * @returns {[number,number]}
   */
  function snapOrthoFromSegment(refChain, rawSphere, altitudeM) {
    const alt = altitudeM || DEFAULT_ALT;
    if (!Array.isArray(refChain) || refChain.length < 2) return rawSphere;
    const a = toGround(refChain[refChain.length - 2], alt);
    const b = toGround(refChain[refChain.length - 1], alt);
    const c = toGround(rawSphere, alt);
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.05) return rawSphere;

    const ux = dx / len;
    const uz = dz / len;
    const vx = -uz;
    const vz = ux;
    const rx = c.x - b.x;
    const rz = c.z - b.z;
    const projAlong = rx * ux + rz * uz;
    const projPerp = rx * vx + rz * vz;

    if (Math.abs(projAlong) >= Math.abs(projPerp)) {
      return toSphere(b.x + ux * projAlong, b.z + uz * projAlong, alt);
    }
    return toSphere(b.x + vx * projPerp, b.z + vz * projPerp, alt);
  }

  /**
   * Snap suave hacia la recta entre prev y next cuando un vértice editado pasa cerca.
   */
  function snapCollinearBetween(prevSphere, nextSphere, rawSphere, tolM, altitudeM) {
    const alt = altitudeM || DEFAULT_ALT;
    const maxDist = tolM || 0.45;
    const a = toGround(prevSphere, alt);
    const b = toGround(nextSphere, alt);
    const p = toGround(rawSphere, alt);
    const res = _projSeg(p, a, b);
    if (res.dist < maxDist && res.t > 0.02 && res.t < 0.98) {
      return { snapped: true, pt: toSphere(res.x, res.z, alt), distM: res.dist };
    }
    return { snapped: false, pt: rawSphere, distM: res.dist };
  }

  /**
   * Elimina clics/vértices consecutivos duplicados dentro de un radio en metros,
   * conservando siempre al menos 3 vértices para polígonos válidos.
   */
  function dedupePolygonPoints(pts, minDistM, altitudeM) {
    if (!Array.isArray(pts) || pts.length <= 3) return Array.isArray(pts) ? pts.slice() : [];
    const alt = altitudeM || DEFAULT_ALT;
    const minD = minDistM != null ? minDistM : 0.15;
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const prev = out[out.length - 1];
      if (prev && (out.length + (pts.length - i)) > 3) {
        const gA = toGround(prev, alt);
        const gB = toGround(pts[i], alt);
        if (Math.hypot(gA.x - gB.x, gA.z - gB.z) < minD) continue;
      }
      out.push(pts[i]);
    }
    if (out.length > 3) {
      const gFirst = toGround(out[0], alt);
      const gLast = toGround(out[out.length - 1], alt);
      if (Math.hypot(gFirst.x - gLast.x, gFirst.z - gLast.z) < minD) out.pop();
    }
    return out.length >= 3 ? out : pts.slice();
  }

  window.FerrariHarmonize = {
    toGround: toGround,
    toSphere: toSphere,
    analyze: analyze,
    harmonize: harmonize,
    smoothStreetPoints: smoothStreetPoints,
    snapOrthoFromSegment: snapOrthoFromSegment,
    snapCollinearBetween: snapCollinearBetween,
    dedupePolygonPoints: dedupePolygonPoints
  };

  console.log('[Ferrari/Harmonize] ✓ Motor CAD cargado');
})();
