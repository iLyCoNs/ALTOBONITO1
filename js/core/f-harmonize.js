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

  function _extractRoundabouts(lines, alt) {
    const out = [];
    for (let i = 0; i < (lines || []).length; i++) {
      const item = lines[i];
      if (!item || item.tipo !== 'calle-retorno' || !Array.isArray(item.puntos) || item.puntos.length < 6) continue;
      const g = item.puntos.map(function (p) { return toGround(p, alt); });
      let cx = 0, cz = 0;
      for (let k = 0; k < g.length; k++) { cx += g[k].x; cz += g[k].z; }
      cx /= g.length;
      cz /= g.length;
      let sumR = 0;
      for (let k = 0; k < g.length; k++) sumR += Math.hypot(g[k].x - cx, g[k].z - cz);
      const R = sumR / g.length;
      if (R >= 1.5 && R <= 30) {
        out.push({ ref: item, id: item.id, cx: cx, cz: cz, R: R });
      }
    }
    return out;
  }

  function _isNearRoundabout(x, z, retornos, padM) {
    const p = padM != null ? padM : 0.9;
    for (let i = 0; i < retornos.length; i++) {
      const r = retornos[i];
      if (Math.hypot(x - r.cx, z - r.cz) <= r.R + p) return r;
    }
    return null;
  }

  function _weldAll(polys, tol, retornos) {
    const retList = retornos || [];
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
        const d = Math.hypot(refs[i].pt.x - refs[j].pt.x, refs[i].pt.z - refs[j].pt.z);
        if (refs[i].pi === refs[j].pi) {
          // Colapsar micro-escalones propios (< 0.50m) fuera de curvas de rotonda
          if (d < Math.min(tol, 0.52) && !_isNearRoundabout(refs[i].pt.x, refs[i].pt.z, retList, 0.85)) {
            union(i, j);
          }
          continue;
        }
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
      if (maxR > tol * 1.35) return;
      if (maxR > 0.0005) weldedClusters++;
      group.forEach(function (r) { r.pt.x = cx; r.pt.z = cz; });
    });
    return weldedClusters;
  }

  function _findStraightChains(polys, maxDev, dryRun, retornos, curvedCurbs) {
    const retList = retornos || [];
    const curbList = curvedCurbs || [];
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
        if (_isNearRoundabout(pts[i].x, pts[i].z, retList, 0.85) ||
            _isNearRoundabout(pts[i + 1].x, pts[i + 1].z, retList, 0.85)) {
          hasArc = true;
          break;
        }
        if (Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z) < 2.0) {
          hasArc = true;
          break;
        }
      }
      if (hasArc && maxAbsDev > 0.25) continue;

      if (curbList.length) {
        let curbEdgeHits = 0;
        for (let ci = 0; ci < curbList.length; ci++) {
          const cb = curbList[ci];
          let runHits = 0;
          for (let i = 0; i < pts.length; i++) {
            const pr = _projCurveGround(pts[i], cb.pts, cb.cum);
            if (pr.d <= 0.18 && !pr.pastEnd) {
              runHits++;
              if (runHits >= 2) break;
            } else {
              runHits = 0;
            }
          }
          if (runHits >= 2) {
            curbEdgeHits++;
            break;
          }
        }
        if (curbEdgeHits > 0) continue;
      }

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
            const dA = Math.hypot(p.x - a.x, p.z - a.z);
            const dB = Math.hypot(p.x - b.x, p.z - b.z);
            if (res.dist < tol && dA >= 0.65 && dB >= 0.65 && res.t > 0.01 && res.t < 0.99) {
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
              const dA = Math.hypot(p.x - a.x, p.z - a.z);
              const dB = Math.hypot(p.x - b.x, p.z - b.z);
              if (res.dist < 0.02 && dA >= 0.65 && dB >= 0.65 && res.t > 0.01 && res.t < 0.99) {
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

  function _cleanStreetStubs(rawPuntos, alt) {
    if (!Array.isArray(rawPuntos) || rawPuntos.length < 4) return rawPuntos;
    const pts = rawPuntos.map(function (p) { return p.slice(); });
    if (pts.length >= 4) {
      const gN = pts.slice(-3).map(function (p) { return toGround(p, alt); });
      const tailLen = Math.hypot(gN[2].x - gN[1].x, gN[2].z - gN[1].z);
      const dx1 = gN[1].x - gN[0].x, dz1 = gN[1].z - gN[0].z;
      const dx2 = gN[2].x - gN[1].x, dz2 = gN[2].z - gN[1].z;
      const angTail = Math.abs(Math.atan2(dx1 * dz2 - dz1 * dx2, dx1 * dx2 + dz1 * dz2) * 180 / Math.PI);
      if (tailLen < 2.8 && angTail > 18) pts.splice(pts.length - 2, 1);
    }
    if (pts.length >= 4) {
      const g0 = pts.slice(0, 3).map(function (p) { return toGround(p, alt); });
      const headLen = Math.hypot(g0[1].x - g0[0].x, g0[1].z - g0[0].z);
      const hx1 = g0[1].x - g0[0].x, hz1 = g0[1].z - g0[0].z;
      const hx2 = g0[2].x - g0[1].x, hz2 = g0[2].z - g0[1].z;
      const angHead = Math.abs(Math.atan2(hx1 * hz2 - hz1 * hx2, hx1 * hx2 + hz1 * hz2) * 180 / Math.PI);
      if (headLen < 2.8 && angHead > 18) pts.splice(1, 1);
    }
    return pts;
  }

  function _resampleStreetGround(g, stepM, keepCornersDeg) {
    if (!Array.isArray(g) || g.length <= 2) return (g || []).map(function (p) { return { x: p.x, z: p.z }; });
    const cornerDeg = keepCornersDeg != null ? keepCornersDeg : 46;
    const corners = [0];
    for (let i = 1; i < g.length - 1; i++) {
      const dx1 = g[i].x - g[i - 1].x, dz1 = g[i].z - g[i - 1].z;
      const dx2 = g[i + 1].x - g[i].x, dz2 = g[i + 1].z - g[i].z;
      const l1 = Math.hypot(dx1, dz1), l2 = Math.hypot(dx2, dz2);
      const cos = Math.max(-1, Math.min(1, (dx1 * dx2 + dz1 * dz2) / (l1 * l2 || 1)));
      if (Math.acos(cos) * 180 / Math.PI > cornerDeg) corners.push(i);
    }
    corners.push(g.length - 1);

    const out = [];
    for (let ci = 0; ci < corners.length - 1; ci++) {
      const sub = g.slice(corners[ci], corners[ci + 1] + 1);
      const cum = [0];
      for (let i = 0; i < sub.length - 1; i++) {
        cum.push(cum[i] + Math.hypot(sub[i + 1].x - sub[i].x, sub[i + 1].z - sub[i].z));
      }
      const total = cum[cum.length - 1];
      const segs = Math.max(1, Math.round(total / (stepM || 3.0)));
      if (ci === 0) out.push({ x: sub[0].x, z: sub[0].z, corner: false });
      for (let s = 1; s < segs; s++) {
        const target = (total * s) / segs;
        let k = 0;
        while (k < cum.length - 2 && cum[k + 1] < target) k++;
        const span = (cum[k + 1] - cum[k]) || 1;
        const t = (target - cum[k]) / span;
        out.push({
          x: sub[k].x + (sub[k + 1].x - sub[k].x) * t,
          z: sub[k].z + (sub[k + 1].z - sub[k].z) * t,
          corner: false
        });
      }
      out.push({
        x: sub[sub.length - 1].x,
        z: sub[sub.length - 1].z,
        corner: ci < corners.length - 2
      });
    }
    return out;
  }

  /**
   * Armoniza una calle curva mediante spline cúbico Catmull-Rom + filtro de Taubin sin contracción (G2)
   * + remuestreo por longitud de arco, manteniendo extremos y empalmes anclados.
   *
   * @param {Array<[number,number]>} rawPuntos
   * @param {Object|number} [optionsOrAlt]
   * @returns {Array<[number,number]>}
   */
  function fairCurvedStreet(rawPuntos, optionsOrAlt) {
    const opts = typeof optionsOrAlt === 'number'
      ? { altitudeM: optionsOrAlt }
      : Object.assign({}, optionsOrAlt || {});
    const alt = opts.altitudeM || DEFAULT_ALT;
    const maxDevM = opts.maxDevM != null ? Math.max(0.15, Number(opts.maxDevM)) : 0.85;
    const stepM = opts.stepM != null ? Math.max(1.5, Number(opts.stepM)) : 3.0;
    const cycles = opts.cycles != null ? opts.cycles : 20;
    const lockAnchors = Array.isArray(opts.lockAnchors) ? opts.lockAnchors : [];

    if (!Array.isArray(rawPuntos) || rawPuntos.length <= 2) return rawPuntos;
    const cleanedPuntos = _cleanStreetStubs(rawPuntos, alt);
    if (cleanedPuntos.length <= 2) return cleanedPuntos;
    const rawG = cleanedPuntos.map(function (p) { return toGround(p, alt); });

    const a0 = rawG[0], b0 = rawG[rawG.length - 1];
    const adx = b0.x - a0.x, adz = b0.z - a0.z, alen = Math.hypot(adx, adz) || 1;
    let maxStraightDev = 0;
    for (let i = 1; i < rawG.length - 1; i++) {
      maxStraightDev = Math.max(maxStraightDev, Math.abs((rawG[i].x - a0.x) * adz - (rawG[i].z - a0.z) * adx) / alen);
    }
    if (maxStraightDev < 0.25 && !lockAnchors.length) {
      return [cleanedPuntos[0].slice(), cleanedPuntos[cleanedPuntos.length - 1].slice()];
    }
    if (rawG.length === 3 && maxStraightDev < 0.25) {
      const dx = b0.x - a0.x, dz = b0.z - a0.z, l2 = dx * dx + dz * dz || 1;
      const t = ((rawG[1].x - a0.x) * dx + (rawG[1].z - a0.z) * dz) / l2;
      return [cleanedPuntos[0].slice(), toSphere(a0.x + t * dx, a0.z + t * dz, alt), cleanedPuntos[2].slice()];
    }

    let work = _resampleStreetGround(rawG, Math.min(2.5, stepM), 46);

    const clampToOrig = function (pt, cap) {
      let bestX = pt.x, bestZ = pt.z, bestD = Infinity;
      for (let i = 0; i < rawG.length - 1; i++) {
        const res = _projSeg(pt, rawG[i], rawG[i + 1]);
        const tc = Math.max(0, Math.min(1, res.t));
        const qx = rawG[i].x + tc * (rawG[i + 1].x - rawG[i].x);
        const qz = rawG[i].z + tc * (rawG[i + 1].z - rawG[i].z);
        const d = Math.hypot(pt.x - qx, pt.z - qz);
        if (d < bestD) { bestD = d; bestX = qx; bestZ = qz; }
      }
      if (bestD > cap) {
        const k = cap / bestD;
        return { x: bestX + (pt.x - bestX) * k, z: bestZ + (pt.z - bestZ) * k, corner: pt.corner };
      }
      return pt;
    };

    const taubinPass = function (arr, w) {
      const out = arr.map(function (p) { return { x: p.x, z: p.z, corner: p.corner }; });
      for (let i = 1; i < arr.length - 1; i++) {
        if (arr[i].corner) continue;
        const cap = maxDevM;
        const midX = 0.5 * (arr[i - 1].x + arr[i + 1].x);
        const midZ = 0.5 * (arr[i - 1].z + arr[i + 1].z);
        const nx = arr[i].x + w * (midX - arr[i].x);
        const nz = arr[i].z + w * (midZ - arr[i].z);
        const clamped = clampToOrig({ x: nx, z: nz, corner: arr[i].corner }, cap);
        out[i].x = clamped.x;
        out[i].z = clamped.z;
      }
      return out;
    };

    for (let c = 0; c < cycles; c++) {
      work = taubinPass(work, 0.52);
      work = taubinPass(work, -0.50);
    }

    work = _resampleStreetGround(work, stepM, 46);
    return work.map(function (p) { return toSphere(p.x, p.z, alt); });
  }

  /**
   * Suaviza una polilínea de calle curva manteniendo extremos y fidelidad al trazado.
   * @param {Array<[number,number]>} rawPuntos
   * @param {number|Object} [optionsOrAlt=120]
   * @returns {Array<[number,number]>}
   */
  function smoothStreetPoints(rawPuntos, optionsOrAlt) {
    return fairCurvedStreet(rawPuntos, optionsOrAlt);
  }

  function _harmonizeRoundabouts(polys, retornos, dryRun, alt) {
    if (!retornos.length) return { arcsFixed: 0, connectedLots: [], wobblyArcs: 0 };
    const connectedSet = new Set();
    let wobblyArcs = 0;
    let arcsFixed = 0;

    for (let ri = 0; ri < retornos.length; ri++) {
      const ret = retornos[ri];
      if (!dryRun && ret.ref) {
        const circlePts = [];
        for (let k = 0; k < 48; k++) {
          const ang = (k / 48) * Math.PI * 2;
          circlePts.push(toSphere(ret.cx + ret.R * Math.cos(ang), ret.cz + ret.R * Math.sin(ang), alt));
        }
        ret.ref.puntos = circlePts;
      }

      const cornerSync = new Map();
      const pendingArcs = [];

      for (let pi = 0; pi < polys.length; pi++) {
        const poly = polys[pi];
        const n = poly.pts.length;
        if (n < 4) continue;
        const onArc = poly.pts.map(function (pt) {
          const d = Math.hypot(pt.x - ret.cx, pt.z - ret.cz);
          return d >= ret.R - 0.90 && d <= ret.R + 0.95;
        });

        let offset = -1;
        for (let i = 0; i < n; i++) {
          if (!onArc[i]) { offset = i; break; }
        }
        if (offset === -1) continue;

        let cur = [];
        for (let s = 1; s <= n; s++) {
          const idx = (offset + s) % n;
          if (onArc[idx]) {
            cur.push(idx);
          } else {
            if (cur.length >= 3) {
              connectedSet.add(poly.titulo || poly.id);
              let maxRadErr = 0;
              let maxChord = 0;
              for (let k = 0; k < cur.length; k++) {
                const pt = poly.pts[cur[k]];
                maxRadErr = Math.max(maxRadErr, Math.abs(Math.hypot(pt.x - ret.cx, pt.z - ret.cz) - ret.R));
                if (k > 0) {
                  const prevPt = poly.pts[cur[k - 1]];
                  maxChord = Math.max(maxChord, Math.hypot(pt.x - prevPt.x, pt.z - prevPt.z));
                }
              }
              if (maxRadErr > 0.04 || maxChord > 0.85) wobblyArcs++;

              const pStart = poly.pts[cur[0]];
              const pEnd = poly.pts[cur[cur.length - 1]];
              [pStart, pEnd].forEach(function (ep) {
                const kEp = _ptKey(ep);
                if (!cornerSync.has(kEp)) {
                  const ang = Math.atan2(ep.z - ret.cz, ep.x - ret.cx);
                  cornerSync.set(kEp, {
                    oldX: ep.x,
                    oldZ: ep.z,
                    nx: ret.cx + ret.R * Math.cos(ang),
                    nz: ret.cz + ret.R * Math.sin(ang)
                  });
                }
              });

              pendingArcs.push({ pi: pi, run: cur.slice(), offset: offset });
            }
            cur = [];
          }
        }
      }

      if (!dryRun && pendingArcs.length) {
        cornerSync.forEach(function (entry) {
          for (let pi = 0; pi < polys.length; pi++) {
            for (let vi = 0; vi < polys[pi].pts.length; vi++) {
              const pt = polys[pi].pts[vi];
              if (Math.hypot(pt.x - entry.oldX, pt.z - entry.oldZ) < 0.015) {
                pt.x = entry.nx;
                pt.z = entry.nz;
              }
            }
          }
        });

        for (let ai = 0; ai < pendingArcs.length; ai++) {
          const item = pendingArcs[ai];
          const poly = polys[item.pi];
          const run = item.run;
          const p0 = poly.pts[run[0]];
          const pMid = poly.pts[run[Math.floor(run.length / 2)]];
          const p1 = poly.pts[run[run.length - 1]];
          const a0 = Math.atan2(p0.z - ret.cz, p0.x - ret.cx);
          const aMid = Math.atan2(pMid.z - ret.cz, pMid.x - ret.cx);
          const a1 = Math.atan2(p1.z - ret.cz, p1.x - ret.cx);
          const TAU = Math.PI * 2;
          const dCCW = (((a1 - a0) % TAU) + TAU) % TAU;
          const dMid = (((aMid - a0) % TAU) + TAU) % TAU;
          const sweep = (dMid <= dCCW + 0.02) ? dCCW : (dCCW - TAU);
          if (Math.abs(sweep) < 0.05 || Math.abs(sweep) > 1.95 * Math.PI) continue;

          const steps = Math.max(run.length - 1, Math.min(24, Math.ceil((Math.abs(sweep) * ret.R) / 0.50)));
          const arcPts = [{ x: p0.x, z: p0.z }];
          for (let s = 1; s < steps; s++) {
            const ang = a0 + sweep * (s / steps);
            arcPts.push({ x: ret.cx + ret.R * Math.cos(ang), z: ret.cz + ret.R * Math.sin(ang) });
          }
          arcPts.push({ x: p1.x, z: p1.z });

          const runSet = new Set(run);
          const rebuilt = [];
          const n = poly.pts.length;
          let inserted = false;
          for (let k = 0; k < n; k++) {
            const idx = (item.offset + k) % n;
            if (runSet.has(idx)) {
              if (!inserted) {
                for (let j = 0; j < arcPts.length; j++) rebuilt.push(arcPts[j]);
                inserted = true;
              }
            } else {
              rebuilt.push(poly.pts[idx]);
            }
          }
          if (rebuilt.length >= 3) {
            poly.pts = rebuilt;
            arcsFixed++;
          }
        }
      }
    }

    return {
      arcsFixed: arcsFixed,
      connectedLots: Array.from(connectedSet).sort(),
      wobblyArcs: wobblyArcs
    };
  }

  function _analyzeStreetTopology(calles, retornos, alt) {
    let intersections = 0;
    let kinks = 0;
    let crossedRetornos = 0;
    const grounds = calles.map(function (c) {
      return { ref: c, pts: (c.puntos || []).map(function (p) { return toGround(p, alt); }) };
    });

    for (let i = 0; i < grounds.length; i++) {
      const g = grounds[i].pts;
      if (g.length >= 3) {
        const signedTurns = [];
        for (let v = 1; v < g.length - 1; v++) {
          const dx1 = g[v].x - g[v - 1].x, dz1 = g[v].z - g[v - 1].z;
          const dx2 = g[v + 1].x - g[v].x, dz2 = g[v + 1].z - g[v].z;
          const l1 = Math.hypot(dx1, dz1), l2 = Math.hypot(dx2, dz2);
          if (Math.max(l1, l2) < 9.5) {
            const cross = dx1 * dz2 - dz1 * dx2;
            const dot = dx1 * dx2 + dz1 * dz2;
            signedTurns.push(Math.atan2(cross, dot) * 180 / Math.PI);
          } else {
            signedTurns.push(null);
          }
        }
        for (let v = 1; v < signedTurns.length - 1; v++) {
          if (signedTurns[v] == null || signedTurns[v - 1] == null || signedTurns[v + 1] == null) continue;
          const expected = 0.5 * (signedTurns[v - 1] + signedTurns[v + 1]);
          const tolTurn = Math.max(1.25, 0.30 * Math.abs(signedTurns[v]));
          const dDiff = Math.abs(signedTurns[v] - expected);
          const zig = signedTurns[v] * signedTurns[v - 1] < -0.5 && signedTurns[v] * signedTurns[v + 1] < -0.5 && dDiff > 2.0;
          if (dDiff > tolTurn || zig) kinks++;
        }
        if (g.length >= 4) {
          for (let ei = 0; ei < g.length - 1; ei += (g.length - 2)) {
            const el = Math.hypot(g[ei + 1].x - g[ei].x, g[ei + 1].z - g[ei].z);
            const tEdge = ei === 0 ? signedTurns[0] : signedTurns[signedTurns.length - 1];
            if (el < 2.6 && tEdge != null && Math.abs(tEdge) > 18) kinks++;
          }
        }
      }

      for (let j = i + 1; j < grounds.length; j++) {
        const h = grounds[j].pts;
        let linked = false;
        for (let a = 0; a < g.length - 1 && !linked; a++) {
          for (let b = 0; b < h.length - 1 && !linked; b++) {
            const p1 = g[a], p2 = g[a + 1], q1 = h[b], q2 = h[b + 1];
            const r = _projSeg(p1, q1, q2);
            const r2 = _projSeg(q1, p1, p2);
            const r3 = _projSeg(p2, q1, q2);
            const r4 = _projSeg(q2, p1, p2);
            if ((r.t >= 0 && r.t <= 1 && r.dist < 1.2) || (r2.t >= 0 && r2.t <= 1 && r2.dist < 1.2) ||
                (r3.t >= 0 && r3.t <= 1 && r3.dist < 1.2) || (r4.t >= 0 && r4.t <= 1 && r4.dist < 1.2)) {
              linked = true;
            } else {
              const d1x = p2.x - p1.x, d1z = p2.z - p1.z;
              const d2x = q2.x - q1.x, d2z = q2.z - q1.z;
              const den = d1x * d2z - d1z * d2x;
              if (Math.abs(den) > 1e-8) {
                const t = ((q1.x - p1.x) * d2z - (q1.z - p1.z) * d2x) / den;
                const u = ((q1.x - p1.x) * d1z - (q1.z - p1.z) * d1x) / den;
                if (t >= 0 && t <= 1 && u >= 0 && u <= 1) linked = true;
              }
            }
          }
        }
        if (linked) intersections++;
      }
    }

    for (let ri = 0; ri < retornos.length; ri++) {
      const ret = retornos[ri];
      for (let i = 0; i < grounds.length; i++) {
        const g = grounds[i].pts;
        for (let s = 0; s < g.length - 1; s++) {
          const res = _projSeg({ x: ret.cx, z: ret.cz }, g[s], g[s + 1]);
          const tc = Math.max(0, Math.min(1, res.t));
          const qx = g[s].x + tc * (g[s + 1].x - g[s].x);
          const qz = g[s].z + tc * (g[s + 1].z - g[s].z);
          if (Math.hypot(ret.cx - qx, ret.cz - qz) < ret.R * 0.92) {
            crossedRetornos++;
            break;
          }
        }
      }
    }

    return { intersections: intersections, kinks: kinks, crossedRetornos: crossedRetornos };
  }

  function _isStreetAlreadyFair(gPts) {
    if (!gPts || gPts.length < 4) return false;
    const a0 = gPts[0], b0 = gPts[gPts.length - 1];
    const dAB = Math.hypot(b0.x - a0.x, b0.z - a0.z) || 1;
    let maxStraight = 0;
    for (let i = 0; i < gPts.length; i++) {
      maxStraight = Math.max(maxStraight, Math.abs((gPts[i].x - a0.x) * (b0.z - a0.z) - (gPts[i].z - a0.z) * (b0.x - a0.x)) / dAB);
    }
    if (maxStraight < 0.25) return true;
    const turns = [];
    for (let i = 0; i < gPts.length - 1; i++) {
      const len = Math.hypot(gPts[i + 1].x - gPts[i].x, gPts[i + 1].z - gPts[i].z);
      if (len > 3.65 || len < 1.2) return false;
      if (i >= 1) {
        const dx1 = gPts[i].x - gPts[i - 1].x, dz1 = gPts[i].z - gPts[i - 1].z;
        const dx2 = gPts[i + 1].x - gPts[i].x, dz2 = gPts[i + 1].z - gPts[i].z;
        turns.push(Math.atan2(dx1 * dz2 - dz1 * dx2, dx1 * dx2 + dz1 * dz2) * 180 / Math.PI);
      }
    }
    for (let v = 1; v < turns.length - 1; v++) {
      const exp = 0.5 * (turns[v - 1] + turns[v + 1]);
      const tol = Math.max(1.25, 0.30 * Math.abs(turns[v]));
      const dDiff = Math.abs(turns[v] - exp);
      const zig = turns[v] * turns[v - 1] < -0.5 && turns[v] * turns[v + 1] < -0.5 && dDiff > 2.0;
      if (dDiff > tol || zig) return false;
    }
    return true;
  }

  function _harmonizeStreetsArray(cloned, opts) {
    const alt = opts.altitudeM || DEFAULT_ALT;
    const maxDevM = opts.streetMaxDevM != null ? opts.streetMaxDevM : 0.85;
    const stepM = opts.streetStepM != null ? opts.streetStepM : 3.0;
    const calles = (cloned || []).filter(function (l) {
      return l && (l.tipo === 'calle' || l.tipo === 'calle-curva-arq2') && Array.isArray(l.puntos) && l.puntos.length >= 2;
    });
    if (!calles.length) return { streetsSmoothed: 0, maxDriftM: 0 };

    const gMap = new Map();
    calles.forEach(function (c) {
      gMap.set(c.id, c.puntos.map(function (p) { return toGround(p, alt); }));
    });

    // Detectar extremos de otras calles acoplados en T para resincronizarlos después
    const links = [];
    for (let i = 0; i < calles.length; i++) {
      const cA = calles[i];
      const gA = gMap.get(cA.id);
      const endIdxs = [0, gA.length - 1];
      for (let ei = 0; ei < endIdxs.length; ei++) {
        const idx = endIdxs[ei];
        const pt = gA[idx];
        let bestParent = null;
        let bestParentD = 1.35;
        for (let j = 0; j < calles.length; j++) {
          if (i === j) continue;
          const cB = calles[j];
          const gB = gMap.get(cB.id);
          for (let s = 0; s < gB.length - 1; s++) {
            const res = _projSeg(pt, gB[s], gB[s + 1]);
            const tc = Math.max(0, Math.min(1, res.t));
            const qx = gB[s].x + tc * (gB[s + 1].x - gB[s].x);
            const qz = gB[s].z + tc * (gB[s + 1].z - gB[s].z);
            const dSeg = Math.hypot(pt.x - qx, pt.z - qz);
            if (res.t >= -0.05 && res.t <= 1.05 && dSeg < bestParentD) {
              bestParentD = dSeg;
              bestParent = cB;
            }
          }
        }
        if (bestParent) links.push({ child: cA, isStart: idx === 0, parent: bestParent });
      }
    }

    let streetsSmoothed = 0;
    let maxDriftM = 0;
    for (let i = 0; i < calles.length; i++) {
      const item = calles[i];
      if (!item.puntos || item.puntos.length < 3) continue;
      const gOrig = gMap.get(item.id);
      if (!opts.forceStreetPass && _isStreetAlreadyFair(gOrig)) continue;
      const lockAnchors = [];
      for (let li = 0; li < links.length; li++) {
        if (links[li].parent.id === item.id) {
          const cg = gMap.get(links[li].child.id);
          if (cg && cg.length) lockAnchors.push(cg[links[li].isStart ? 0 : (cg.length - 1)]);
        }
      }

      const nextPts = fairCurvedStreet(item.puntos, {
        maxDevM: maxDevM,
        stepM: stepM,
        cycles: 30,
        lockAnchors: lockAnchors,
        altitudeM: alt
      });
      const gNext = nextPts.map(function (p) { return toGround(p, alt); });
      let drift = 0;
      for (let vi = 0; vi < gNext.length; vi++) {
        let minD = Infinity;
        for (let oi = 0; oi < gOrig.length - 1; oi++) {
          const res = _projSeg(gNext[vi], gOrig[oi], gOrig[oi + 1]);
          const tc = Math.max(0, Math.min(1, res.t));
          const qx = gOrig[oi].x + tc * (gOrig[oi + 1].x - gOrig[oi].x);
          const qz = gOrig[oi].z + tc * (gOrig[oi + 1].z - gOrig[oi].z);
          minD = Math.min(minD, Math.hypot(gNext[vi].x - qx, gNext[vi].z - qz));
        }
        drift = Math.max(drift, minD);
      }
      maxDriftM = Math.max(maxDriftM, drift);

      const moved = drift > 0.004 || nextPts.length !== item.puntos.length;
      if (moved) {
        item.puntos = nextPts;
        item._streetPolygon = _createStreetPolygon(item.puntos, item.anchoAngular || 1.0);
        item._streetPolyDirty = false;
        const sc = _computeCentroidSphere(item.puntos, alt);
        if (sc) item._pinCentroid = sc;
        gMap.set(item.id, gNext);
        streetsSmoothed++;
      }
    }

    // Re-acoplar extremos de calles en T sobre el eje ya suavizado con transición suave en cola
    for (let li = 0; li < links.length; li++) {
      const lk = links[li];
      const gParent = gMap.get(lk.parent.id);
      const gChild = lk.child.puntos.map(function (p) { return toGround(p, alt); });
      if (gChild.length < 2) continue;
      const epIdx = lk.isStart ? 0 : (gChild.length - 1);
      const ep = gChild[epIdx];
      let best = null;
      for (let s = 0; s < gParent.length - 1; s++) {
        const res = _projSeg(ep, gParent[s], gParent[s + 1]);
        const tc = Math.max(0, Math.min(1, res.t));
        const qx = gParent[s].x + tc * (gParent[s + 1].x - gParent[s].x);
        const qz = gParent[s].z + tc * (gParent[s + 1].z - gParent[s].z);
        const d = Math.hypot(ep.x - qx, ep.z - qz);
        if (d < 1.85 && (!best || d < best.d)) best = { x: qx, z: qz, d: d };
      }
      if (best && best.d > 0.008) {
        const dx = best.x - ep.x, dz = best.z - ep.z;
        const dir = lk.isStart ? 1 : -1;
        const kMax = gChild.length >= 5 ? Math.min(6, Math.floor((gChild.length - 2) / 2)) : (gChild.length === 4 ? 1 : 0);
        for (let step = 0; step <= kMax; step++) {
          const vi = epIdx + dir * step;
          const u = 1 - step / (kMax + 1);
          const w = 0.5 - 0.5 * Math.cos(Math.PI * u);
          gChild[vi] = { x: gChild[vi].x + dx * w, z: gChild[vi].z + dz * w };
          lk.child.puntos[vi] = toSphere(gChild[vi].x, gChild[vi].z, alt);
        }
        gMap.set(lk.child.id, gChild);
        lk.child._streetPolygon = _createStreetPolygon(lk.child.puntos, lk.child.anchoAngular || 1.0);
        lk.child._streetPolyDirty = false;
        const scChild = _computeCentroidSphere(lk.child.puntos, alt);
        if (scChild) lk.child._pinCentroid = scChild;
      }
    }

    return { streetsSmoothed: streetsSmoothed, maxDriftM: Math.round(maxDriftM * 1000) / 1000 };
  }

  function _intersectLines2D(p1, p2, q1, q2) {
    const d1x = p2.x - p1.x, d1z = p2.z - p1.z;
    const d2x = q2.x - q1.x, d2z = q2.z - q1.z;
    const den = d1x * d2z - d1z * d2x;
    if (Math.abs(den) < 1e-8) return null;
    const t = ((q1.x - p1.x) * d2z - (q1.z - p1.z) * d2x) / den;
    return { x: p1.x + t * d1x, z: p1.z + t * d1z };
  }

  /**
   * Centra avenidas/calles rectas entre manzanas flanqueantes cuando están descentradas
   * o invaden bordes de lotes vecinos, alineando ambas aceras por sus medianeras.
   */
  function _harmonizeStraightCorridors(polys, calles, retornos, dryRun, opts) {
    if (!polys.length || !calles.length) return { corridorsCentered: 0, corridorLotsAdjusted: 0 };
    const alt = (opts && opts.altitudeM) || DEFAULT_ALT;
    const retList = retornos || [];
    const workPolys = dryRun
      ? polys.map(function (p) {
          return {
            id: p.id,
            titulo: p.titulo,
            origPts: p.pts.map(function (q) { return { x: q.x, z: q.z }; }),
            pts: p.pts.map(function (q) { return { x: q.x, z: q.z }; })
          };
        })
      : polys;

    let corridorsCentered = 0;
    const adjustedSet = new Set();

    const otherCurbMap = new Map();
    for (let ci = 0; ci < calles.length; ci++) {
      const s = _streetSidesGround(calles[ci].puntos, calles[ci].anchoAngular || 1.0, alt);
      otherCurbMap.set(calles[ci].id, [s.left, s.right]);
    }

    for (let ci = 0; ci < calles.length; ci++) {
      const item = calles[ci];
      if (!item.puntos || item.puntos.length < 2) continue;
      const gC = item.puntos.map(function (p) { return toGround(p, alt); });
      const a0 = gC[0], b0 = gC[gC.length - 1];
      const dAB = Math.hypot(b0.x - a0.x, b0.z - a0.z);
      if (dAB < 12) continue;
      if (_isNearRoundabout(a0.x, a0.z, retList, 1.5) || _isNearRoundabout(b0.x, b0.z, retList, 1.5)) continue;

      let maxDev = 0;
      for (let k = 0; k < gC.length; k++) {
        maxDev = Math.max(maxDev, Math.abs((gC[k].x - a0.x) * (b0.z - a0.z) - (gC[k].z - a0.z) * (b0.x - a0.x)) / dAB);
      }
      if (maxDev > 0.35) continue;

      const sidesInit = _streetSidesGround(item.puntos, item.anchoAngular || 1.0, alt);
      if (!sidesInit.left.length || !sidesInit.right.length) continue;
      const nS = sidesInit.left.length;
      const w0 = 0.5 * Math.hypot(sidesInit.left[0].x - sidesInit.right[0].x, sidesInit.left[0].z - sidesInit.right[0].z);
      const wMid = 0.5 * Math.hypot(
        sidesInit.left[Math.floor(nS / 2)].x - sidesInit.right[Math.floor(nS / 2)].x,
        sidesInit.left[Math.floor(nS / 2)].z - sidesInit.right[Math.floor(nS / 2)].z
      );
      const w1 = 0.5 * Math.hypot(sidesInit.left[nS - 1].x - sidesInit.right[nS - 1].x, sidesInit.left[nS - 1].z - sidesInit.right[nS - 1].z);
      const halfW = Math.min(wMid, 0.5 * (w0 + w1));
      if (halfW < 0.3) continue;

      const ux = (b0.x - a0.x) / dAB, uz = (b0.z - a0.z) / dAB;
      const nx = -uz, nz = ux;
      const leftPts = [], rightPts = [];
      for (let pi = 0; pi < workPolys.length; pi++) {
        const g = workPolys[pi].pts;
        for (let vi = 0; vi < g.length; vi++) {
          const p = g[vi];
          if (_isNearRoundabout(p.x, p.z, retList, 4.2)) continue;
          const s = (p.x - a0.x) * ux + (p.z - a0.z) * uz;
          const perp = (p.x - a0.x) * nx + (p.z - a0.z) * nz;
          if (s >= -2.0 && s <= dAB + 2.0 && Math.abs(perp) <= halfW + 0.38) {
            if (perp >= -0.25) leftPts.push({ s: s, perp: perp });
            else rightPts.push({ s: s, perp: perp });
          }
        }
      }
      if (leftPts.length < 2 || rightPts.length < 2) continue;
      const spanL = Math.max.apply(null, leftPts.map(function (x) { return x.s; })) - Math.min.apply(null, leftPts.map(function (x) { return x.s; }));
      const spanR = Math.max.apply(null, rightPts.map(function (x) { return x.s; })) - Math.min.apply(null, rightPts.map(function (x) { return x.s; }));
      if (spanL < dAB * 0.55 || spanR < dAB * 0.55) continue;

      let avgL = 0, avgR = 0;
      leftPts.forEach(function (x) { avgL += x.perp; });
      rightPts.forEach(function (x) { avgR += Math.abs(x.perp); });
      avgL /= leftPts.length;
      avgR /= rightPts.length;

      // Solo intervenir si una acera invade realmente la calzada (<0.95m) o el pasillo completo es estrecho
      const invadesOrCrooked = Math.min(avgL, avgR) < 0.95 || (avgL + avgR) < Math.min(2.2, halfW * 1.85);
      if (!invadesOrCrooked) continue;

      const fitLine = function (arr) {
        let ms = 0, mp = 0;
        arr.forEach(function (x) { ms += x.s; mp += x.perp; });
        ms /= arr.length; mp /= arr.length;
        let num = 0, den = 0;
        arr.forEach(function (x) { num += (x.s - ms) * (x.perp - mp); den += (x.s - ms) * (x.s - ms); });
        const sl = den > 1e-4 ? num / den : 0;
        return { intercept: mp - sl * ms, slope: sl };
      };
      const fL = fitLine(leftPts), fR = fitLine(rightPts);
      const midInt = 0.5 * (fL.intercept + fR.intercept);
      const midSlope = 0.5 * (fL.slope + fR.slope);

      const findParent = function (pt) {
        for (let oi = 0; oi < calles.length; oi++) {
          if (calles[oi].id === item.id) continue;
          const go = calles[oi].puntos.map(function (p) { return toGround(p, alt); });
          for (let s = 0; s < go.length - 1; s++) {
            const r = _projSeg(pt, go[s], go[s + 1]);
            if (r.t >= -0.02 && r.t <= 1.02 && r.dist < 1.5) return go;
          }
        }
        return null;
      };
      const p0Parent = findParent(a0);
      const p1Parent = findParent(b0);
      const allS = leftPts.concat(rightPts).map(function (x) { return x.s; });
      const sMin = Math.min.apply(null, allS);
      const sMax = Math.max.apply(null, allS);

      let np0 = {
        x: a0.x + ux * (p0Parent ? 0 : sMin) + nx * (midInt + midSlope * (p0Parent ? 0 : sMin)),
        z: a0.z + uz * (p0Parent ? 0 : sMin) + nz * (midInt + midSlope * (p0Parent ? 0 : sMin))
      };
      let np1 = {
        x: a0.x + ux * (p1Parent ? dAB : sMax) + nx * (midInt + midSlope * (p1Parent ? dAB : sMax)),
        z: a0.z + uz * (p1Parent ? dAB : sMax) + nz * (midInt + midSlope * (p1Parent ? dAB : sMax))
      };
      const snapToParent = function (fixedEnd, freeEnd, parentPts) {
        const ext = { x: fixedEnd.x + (freeEnd.x - fixedEnd.x) * 1.2, z: fixedEnd.z + (freeEnd.z - fixedEnd.z) * 1.2 };
        for (let s = 0; s < parentPts.length - 1; s++) {
          const ix = _intersectLines2D(fixedEnd, ext, parentPts[s], parentPts[s + 1]);
          if (ix && Math.hypot(ix.x - freeEnd.x, ix.z - freeEnd.z) < 3.0) {
            const dx = parentPts[s + 1].x - parentPts[s].x, dz = parentPts[s + 1].z - parentPts[s].z;
            const len2 = dx * dx + dz * dz || 1;
            const dot = (ix.x - parentPts[s].x) * dx + (ix.z - parentPts[s].z) * dz;
            if (dot >= -0.05 * len2 && dot <= 1.05 * len2) return ix;
          }
        }
        return freeEnd;
      };
      if (p0Parent) np0 = snapToParent(np1, np0, p0Parent);
      if (p1Parent) np1 = snapToParent(np0, np1, p1Parent);

      const streetDrift = Math.max(Math.hypot(np0.x - a0.x, np0.z - a0.z), Math.hypot(np1.x - b0.x, np1.z - b0.z));
      const newPuntos = [toSphere(np0.x, np0.z, alt), toSphere(np1.x, np1.z, alt)];
      const newSides = _streetSidesGround(newPuntos, item.anchoAngular || 1.0, alt);
      const curDx = np1.x - np0.x, curDz = np1.z - np0.z, curLen = Math.hypot(curDx, curDz) || 1;
      const cux = curDx / curLen, cuz = curDz / curLen, cnx = -cuz, cnz = cux;

      // Verificar si alguna esquina del corredor difiere > 3cm respecto a la nueva acera
      const pendingSync = new Map();
      for (let pi = 0; pi < workPolys.length; pi++) {
        const g = workPolys[pi].pts;
        const n = g.length;
        for (let vi = 0; vi < n; vi++) {
          const p = g[vi];
          if (_isNearRoundabout(p.x, p.z, retList, 4.2)) continue;
          const s = (p.x - np0.x) * cux + (p.z - np0.z) * cuz;
          const perp = (p.x - np0.x) * cnx + (p.z - np0.z) * cnz;
          if (s < -1.2 || s > curLen + 1.2 || Math.abs(perp) > 1.8) continue;
          const targetSide = perp >= 0 ? newSides.left : newSides.right;

          let target = null;
          for (let oi = 0; oi < calles.length; oi++) {
            if (calles[oi].id === item.id) continue;
            const curbs = otherCurbMap.get(calles[oi].id) || [];
            for (let ci2 = 0; ci2 < curbs.length; ci2++) {
              const ocb = curbs[ci2];
              for (let seg = 0; seg < ocb.length - 1; seg++) {
                const pr = _projSeg(p, ocb[seg], ocb[seg + 1]);
                const tc = Math.max(0, Math.min(1, pr.t));
                const d = Math.hypot(p.x - (ocb[seg].x + tc * (ocb[seg + 1].x - ocb[seg].x)), p.z - (ocb[seg].z + tc * (ocb[seg + 1].z - ocb[seg].z)));
                if (d < 1.2) {
                  const ix = _intersectLines2D(targetSide[0], targetSide[1], ocb[seg], ocb[seg + 1]);
                  if (ix && Math.hypot(ix.x - p.x, ix.z - p.z) < 1.5) { target = ix; break; }
                }
              }
              if (target) break;
            }
            if (target) break;
          }
          if (!target) {
            const prev = g[(vi - 1 + n) % n];
            const next = g[(vi + 1) % n];
            const prevPerp = (prev.x - np0.x) * cnx + (prev.z - np0.z) * cnz;
            const nextPerp = (next.x - np0.x) * cnx + (next.z - np0.z) * cnz;
            const dpPrev = Math.abs(prevPerp - perp), dpNext = Math.abs(nextPerp - perp);
            const divOther = dpPrev > dpNext ? prev : next;
            if (Math.max(dpPrev, dpNext) > 2.0 && Math.hypot(divOther.x - p.x, divOther.z - p.z) > 1.0) {
              const ix = _intersectLines2D(divOther, p, targetSide[0], targetSide[1]);
              if (ix && Math.hypot(ix.x - p.x, ix.z - p.z) < 1.35) target = ix;
            }
          }
          if (!target) {
            const pr2 = _projSeg(p, targetSide[0], targetSide[1]);
            const fallback = { x: pr2.x, z: pr2.z };
            if (Math.hypot(fallback.x - p.x, fallback.z - p.z) < 1.35) target = fallback;
          }
          if (target && Math.hypot(target.x - p.x, target.z - p.z) > 0.03) {
            pendingSync.set(_ptKey(p), target);
          }
        }
      }

      if (streetDrift > 0.05 || pendingSync.size > 0) {
        corridorsCentered++;
        if (!dryRun) {
          if (streetDrift > 0.01) {
            item.puntos = newPuntos;
            item._streetPolygon = _createStreetPolygon(item.puntos, item.anchoAngular || 1.0);
            item._streetPolyDirty = false;
            const sc = _computeCentroidSphere(item.puntos, alt);
            if (sc) item._pinCentroid = sc;
            otherCurbMap.set(item.id, [newSides.left, newSides.right]);
          }
          workPolys.forEach(function (poly, pi) {
            poly.pts.forEach(function (p, idx) {
              const t = pendingSync.get(_ptKey(p));
              if (t) {
                poly.pts[idx] = { x: t.x, z: t.z };
                adjustedSet.add(pi);
              }
            });
          });
        }
      }
    }

    return { corridorsCentered: corridorsCentered, corridorLotsAdjusted: adjustedSet.size };
  }

  function _streetSidesGround(puntos, alphaDeg, alt) {
    const poly = _createStreetPolygon(puntos, alphaDeg || 1.0);
    const n = (puntos || []).length;
    if (!n || poly.length < n * 2) return { left: [], right: [] };
    const leftSph = poly.slice(0, n);
    const rightSph = poly.slice(n).reverse();
    return {
      left: leftSph.map(function (p) { return toGround(p, alt); }),
      right: rightSph.map(function (p) { return toGround(p, alt); })
    };
  }

  function _buildCumLengths(pts) {
    const cum = [0];
    for (let i = 0; i < pts.length - 1; i++) {
      cum.push(cum[i] + Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].z - pts[i].z));
    }
    return cum;
  }

  function _projCurveGround(pt, pts, cum) {
    const totalLen = cum[cum.length - 1] || 0;
    let best = { d: Infinity, s: 0, x: pt.x, z: pt.z, pastEnd: false, totalLen: totalLen };
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const dx = b.x - a.x, dz = b.z - a.z;
      const l2 = dx * dx + dz * dz;
      if (l2 < 1e-9) continue;
      const len = Math.sqrt(l2);
      const tRaw = ((pt.x - a.x) * dx + (pt.z - a.z) * dz) / l2;
      const t = Math.max(0, Math.min(1, tRaw));
      const qx = a.x + t * dx, qz = a.z + t * dz;
      const d = Math.hypot(pt.x - qx, pt.z - qz);
      if (d < best.d) {
        const pastEnd = (i === 0 && tRaw < -0.02) || (i === pts.length - 2 && tRaw > 1.02);
        best = { d: d, s: cum[i] + t * len, x: qx, z: qz, pastEnd: pastEnd, totalLen: totalLen };
      }
    }
    return best;
  }

  function _evalCurveAtS(pts, cum, s) {
    const total = cum[cum.length - 1] || 0;
    const clamped = Math.max(0, Math.min(total, s));
    for (let i = 0; i < pts.length - 1; i++) {
      if (clamped <= cum[i + 1] + 1e-6 || i === pts.length - 2) {
        const span = cum[i + 1] - cum[i];
        const u = span < 1e-9 ? 0 : Math.max(0, Math.min(1, (clamped - cum[i]) / span));
        return {
          x: pts[i].x + u * (pts[i + 1].x - pts[i].x),
          z: pts[i].z + u * (pts[i + 1].z - pts[i].z)
        };
      }
    }
    const last = pts[pts.length - 1];
    return { x: last.x, z: last.z };
  }

  function _curveSubDev(pts, cum, s0, s1) {
    const a = _evalCurveAtS(pts, cum, s0);
    const b = _evalCurveAtS(pts, cum, s1);
    const dx = b.x - a.x, dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) return 0;
    let maxDev = 0;
    for (let k = 1; k < 8; k++) {
      const p = _evalCurveAtS(pts, cum, s0 + (s1 - s0) * (k / 8));
      const dev = Math.abs((p.x - a.x) * dz - (p.z - a.z) * dx) / len;
      if (dev > maxDev) maxDev = dev;
    }
    return maxDev;
  }

  function _closestCurveIntersection(cA, cB, pt, maxRadius) {
    let best = null;
    for (let i = 0; i < cA.length - 1; i++) {
      const p1 = cA[i], p2 = cA[i + 1];
      if (Math.hypot(p1.x - pt.x, p1.z - pt.z) > 12 && Math.hypot(p2.x - pt.x, p2.z - pt.z) > 12) continue;
      for (let j = 0; j < cB.length - 1; j++) {
        const q1 = cB[j], q2 = cB[j + 1];
        const d1x = p2.x - p1.x, d1z = p2.z - p1.z;
        const d2x = q2.x - q1.x, d2z = q2.z - q1.z;
        const den = d1x * d2z - d1z * d2x;
        if (Math.abs(den) < 1e-8) continue;
        const t = ((q1.x - p1.x) * d2z - (q1.z - p1.z) * d2x) / den;
        const u = ((q1.x - p1.x) * d1z - (q1.z - p1.z) * d1x) / den;
        if (t >= -0.02 && t <= 1.02 && u >= -0.02 && u <= 1.02) {
          const ix = p1.x + t * d1x, iz = p1.z + t * d1z;
          const d = Math.hypot(ix - pt.x, iz - pt.z);
          if (d <= maxRadius && (!best || d < best.d)) best = { x: ix, z: iz, d: d };
        }
      }
    }
    return best;
  }

  /**
   * Ajusta bordes y vértices de lotes contiguos a calles curvas para que sigan
   * con precisión la solera suavizada, preservando rotondas, cruces y medianeras.
   */
  function _harmonizeCurvedFrontages(polys, calles, retornos, dryRun, opts) {
    if (!polys.length || !calles.length) {
      return { runsUpdated: 0, lotsAdjusted: 0, crossroadsSnapped: 0 };
    }
    const alt = (opts && opts.altitudeM) || DEFAULT_ALT;
    const stepM = (opts && opts.curvedStepM) || 2.0;
    const baseMaxCornerDistM = opts && opts.curvedMaxCornerDistM;
    const maxIntDistM = (opts && opts.curvedMaxIntDistM) || 0.85;
    const retList = retornos || [];
    const cornerMaxAt = function (pt) {
      if (baseMaxCornerDistM != null) return baseMaxCornerDistM;
      return retList.length ? 0.34 : 0.56;
    };

    const allStreetCurbs = [];
    const curvedCurbs = [];
    for (let i = 0; i < calles.length; i++) {
      const c = calles[i];
      if (!c.puntos || c.puntos.length < 2) continue;
      const g = c.puntos.map(function (p) { return toGround(p, alt); });
      const a0 = g[0], b0 = g[g.length - 1];
      const dAB = Math.hypot(b0.x - a0.x, b0.z - a0.z) || 1;
      let maxDev = 0;
      for (let k = 0; k < g.length; k++) {
        const dev = Math.abs((g[k].x - a0.x) * (b0.z - a0.z) - (g[k].z - a0.z) * (b0.x - a0.x)) / dAB;
        if (dev > maxDev) maxDev = dev;
      }
      const sides = _streetSidesGround(c.puntos, c.anchoAngular || 1.0, alt);
      const isCurved = g.length >= 4 && maxDev >= 0.80;
      if (sides.left.length >= 2) {
        const lObj = { streetId: c.id, side: 'left', pts: sides.left, cum: _buildCumLengths(sides.left), isCurved: isCurved };
        allStreetCurbs.push(lObj);
        if (isCurved) curvedCurbs.push(lObj);
      }
      if (sides.right.length >= 2) {
        const rObj = { streetId: c.id, side: 'right', pts: sides.right, cum: _buildCumLengths(sides.right), isCurved: isCurved };
        allStreetCurbs.push(rObj);
        if (isCurved) curvedCurbs.push(rObj);
      }
    }

    if (!curvedCurbs.length) {
      return { runsUpdated: 0, lotsAdjusted: 0, crossroadsSnapped: 0 };
    }

    const workPolys = dryRun
      ? polys.map(function (p) {
          return {
            id: p.id,
            titulo: p.titulo,
            origPts: p.pts.map(function (q) { return { x: q.x, z: q.z }; }),
            pts: p.pts.map(function (q) { return { x: q.x, z: q.z }; })
          };
        })
      : polys;

    const crossroadsMoves = new Map();
    const crossroadsAnchors = new Set();
    for (let pi = 0; pi < workPolys.length; pi++) {
      const pts = workPolys[pi].pts;
      for (let vi = 0; vi < pts.length; vi++) {
        const p = pts[vi];
        if (_isNearRoundabout(p.x, p.z, retList, 0.48)) continue;
        const k = _ptKey(p);
        if (crossroadsMoves.has(k) || crossroadsAnchors.has(k)) continue;
        const hits = [];
        for (let ci = 0; ci < allStreetCurbs.length; ci++) {
          const cb = allStreetCurbs[ci];
          const pr = _projCurveGround(p, cb.pts, cb.cum);
          if (pr.d <= 0.45 && !pr.pastEnd) hits.push({ cb: cb, d: pr.d });
        }
        const streetIds = new Set(hits.map(function (h) { return h.cb.streetId; }));
        if (streetIds.size >= 2) {
          let bestIx = null;
          for (let a = 0; a < hits.length; a++) {
            for (let b = a + 1; b < hits.length; b++) {
              if (hits[a].cb.streetId === hits[b].cb.streetId) continue;
              const ix = _closestCurveIntersection(hits[a].cb.pts, hits[b].cb.pts, p, 0.42);
              if (ix && (!bestIx || ix.d < bestIx.d)) bestIx = ix;
            }
          }
          if (bestIx) {
            if (bestIx.d > 0.015) crossroadsMoves.set(k, { x: bestIx.x, z: bestIx.z });
            crossroadsAnchors.add(_ptKey({ x: bestIx.x, z: bestIx.z }));
          }
        }
      }
    }

    let crossroadsSnapped = 0;
    const adjustedSet = new Set();
    workPolys.forEach(function (poly, pi) {
      poly.pts.forEach(function (p, idx) {
        const k = _ptKey(p);
        if (crossroadsMoves.has(k)) {
          const t = crossroadsMoves.get(k);
          poly.pts[idx] = { x: t.x, z: t.z };
          adjustedSet.add(pi);
          crossroadsSnapped++;
        }
      });
    });

    let sharedVerts = new Map();
    let edgeOwners = new Map();
    function rebuildShared() {
      sharedVerts = new Map();
      edgeOwners = new Map();
      workPolys.forEach(function (poly, pi) {
        const len = poly.pts.length;
        for (let i = 0; i < len; i++) {
          const p = poly.pts[i], q = poly.pts[(i + 1) % len];
          const kp = _ptKey(p), kq = _ptKey(q);
          if (!sharedVerts.has(kp)) sharedVerts.set(kp, new Set());
          sharedVerts.get(kp).add(pi);
          const ek = kp < kq ? kp + '|' + kq : kq + '|' + kp;
          if (!edgeOwners.has(ek)) edgeOwners.set(ek, new Set());
          edgeOwners.get(ek).add(pi);
        }
      });
    }
    const isSharedVert = function (k) { return sharedVerts.has(k) && sharedVerts.get(k).size >= 2; };
    const isSharedEdge = function (ek) { return edgeOwners.has(ek) && edgeOwners.get(ek).size >= 2; };
    rebuildShared();

    const cornerSync = new Map();
    let runsUpdated = 0;

    for (let cbi = 0; cbi < curvedCurbs.length; cbi++) {
      const cb = curvedCurbs[cbi];
      for (let pi = 0; pi < workPolys.length; pi++) {
        const poly = workPolys[pi];
        const n = poly.pts.length;
        const edgeGood = new Array(n).fill(false);
        const projs = poly.pts.map(function (p) { return _projCurveGround(p, cb.pts, cb.cum); });
        const isRound = poly.pts.map(function (p) { return !!_isNearRoundabout(p.x, p.z, retList, 0.48); });

        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n;
          if (isRound[i] || isRound[j]) continue;
          if (projs[i].pastEnd || projs[j].pastEnd) continue;
          const kp = _ptKey(poly.pts[i]), kq = _ptKey(poly.pts[j]);
          const ek = kp < kq ? kp + '|' + kq : kq + '|' + kp;
          if (isSharedEdge(ek)) continue;
          if (Math.abs(projs[i].s - projs[j].s) < 0.8) continue;

          const shI = isSharedVert(kp) || crossroadsAnchors.has(kp);
          const shJ = isSharedVert(kq) || crossroadsAnchors.has(kq);
          const maxDI = shI ? cornerMaxAt(poly.pts[i]) : maxIntDistM;
          const maxDJ = shJ ? cornerMaxAt(poly.pts[j]) : maxIntDistM;
          if (projs[i].d > maxDI || projs[j].d > maxDJ) continue;

          const mid = { x: 0.5 * (poly.pts[i].x + poly.pts[j].x), z: 0.5 * (poly.pts[i].z + poly.pts[j].z) };
          if (_projCurveGround(mid, cb.pts, cb.cum).d > 0.85) continue;
          edgeGood[i] = true;
        }

        if (!edgeGood.some(Boolean)) continue;

        let offset = edgeGood.indexOf(false);
        offset = offset === -1 ? 0 : (offset + 1) % n;

        const runs = [];
        let curRun = null;
        for (let step = 0; step < n; step++) {
          const ei = (offset + step) % n;
          const vi = ei;
          const vj = (ei + 1) % n;
          if (edgeGood[ei]) {
            if (!curRun) curRun = [vi, vj];
            else curRun.push(vj);
            const kEnd = _ptKey(poly.pts[vj]);
            if (isSharedVert(kEnd) || crossroadsAnchors.has(kEnd)) {
              runs.push(curRun);
              curRun = null;
            }
          } else if (curRun) {
            runs.push(curRun);
            curRun = null;
          }
        }
        if (curRun) runs.push(curRun);

        const replaceSegments = [];
        for (let ri = 0; ri < runs.length; ri++) {
          const run = runs[ri];
          const vStart = run[0];
          const vEnd = run[run.length - 1];
          const pStart = poly.pts[vStart];
          const pEnd = poly.pts[vEnd];
          const prStart = projs[vStart];
          const prEnd = projs[vEnd];
          const span = Math.abs(prEnd.s - prStart.s);
          if (span < 1.2) continue;

          const kS = _ptKey(pStart), kE = _ptKey(pEnd);
          const nearRetS = !!_isNearRoundabout(pStart.x, pStart.z, retList, 4.2);
          const nearRetE = !!_isNearRoundabout(pEnd.x, pEnd.z, retList, 4.2);
          if (prStart.d > cornerMaxAt(pStart) && !crossroadsAnchors.has(kS)) continue;
          if (prEnd.d > cornerMaxAt(pEnd) && !crossroadsAnchors.has(kE)) continue;

          const isCrossS = crossroadsAnchors.has(kS) || nearRetS;
          const isCrossE = crossroadsAnchors.has(kE) || nearRetE;

          const bend = _curveSubDev(cb.pts, cb.cum, Math.min(prStart.s, prEnd.s), Math.max(prStart.s, prEnd.s));
          let maxEffectiveD = 0;
          let maxSegLen = 0;
          for (let m = 0; m < run.length; m++) {
            const dVal = (m === 0 && isCrossS) || (m === run.length - 1 && isCrossE) ? 0 : projs[run[m]].d;
            maxEffectiveD = Math.max(maxEffectiveD, dVal);
            if (m > 0) {
              const a = poly.pts[run[m - 1]], b = poly.pts[run[m]];
              maxSegLen = Math.max(maxSegLen, Math.hypot(b.x - a.x, b.z - a.z));
            }
          }

          if (bend < 0.032 && run.length <= 2) continue;
          if (maxEffectiveD < 0.025 && maxSegLen <= stepM * 1.48) continue;

          const newStart = isCrossS ? { x: pStart.x, z: pStart.z } : { x: prStart.x, z: prStart.z };
          const newEnd = isCrossE ? { x: pEnd.x, z: pEnd.z } : { x: prEnd.x, z: prEnd.z };

          const numSub = Math.max(1, Math.round(span / stepM));
          const newPts = [newStart];
          for (let sIdx = 1; sIdx < numSub; sIdx++) {
            const sVal = prStart.s + (prEnd.s - prStart.s) * (sIdx / numSub);
            newPts.push(_evalCurveAtS(cb.pts, cb.cum, sVal));
          }
          newPts.push(newEnd);
          replaceSegments.push({
            run: run,
            newPts: newPts,
            kS: kS,
            kE: kE,
            newStart: newStart,
            newEnd: newEnd,
            isCrossS: isCrossS,
            isCrossE: isCrossE,
            dS: prStart.d,
            dE: prEnd.d
          });
        }

        if (replaceSegments.length) {
          const startMap = new Map();
          const skipSet = new Set();
          for (let si = 0; si < replaceSegments.length; si++) {
            const seg = replaceSegments[si];
            startMap.set(seg.run[0], seg.newPts);
            for (let m = 1; m < seg.run.length; m++) skipSet.add(seg.run[m]);
          }
          const rebuilt = [];
          for (let k = 0; k < n; k++) {
            const idx = (offset + k) % n;
            if (startMap.has(idx)) {
              const ptsArr = startMap.get(idx);
              for (let q = 0; q < ptsArr.length; q++) {
                const np = ptsArr[q];
                const last = rebuilt[rebuilt.length - 1];
                if (!last || Math.hypot(np.x - last.x, np.z - last.z) > 0.01) rebuilt.push(np);
              }
            } else if (!skipSet.has(idx)) {
              rebuilt.push(poly.pts[idx]);
            }
          }
          if (rebuilt.length >= 3) {
            const first = rebuilt[0], last = rebuilt[rebuilt.length - 1];
            if (Math.hypot(first.x - last.x, first.z - last.z) < 0.01) rebuilt.pop();
          }
          if (rebuilt.length >= 3) {
            const curPts = poly.pts;
            const basePts = poly.origPts || poly.pts;
            const aCur = _area2D(curPts), aOld = _area2D(basePts), aNew = _area2D(rebuilt);
            const deltaPct = Math.abs(aNew - aCur) / (aCur || 1) * 100;
            const totalPct = Math.abs(aNew - aOld) / (aOld || 1) * 100;
            const neighborOverLimit = function (vKey, newPt) {
              const owners = sharedVerts.get(vKey);
              if (!owners || owners.size <= 1) return false;
              let bad = false;
              owners.forEach(function (opi) {
                if (opi === pi || bad) return;
                const op = workPolys[opi];
                const oa0 = _area2D(op.pts);
                const moved = op.pts.map(function (pt) { return _ptKey(pt) === vKey ? newPt : pt; });
                const oa1 = _area2D(moved);
                if (Math.abs(oa1 - oa0) / (oa0 || 1) * 100 > 3.0) bad = true;
              });
              return bad;
            };
            let okNeigh = true;
            for (let si = 0; si < replaceSegments.length && okNeigh; si++) {
              const seg = replaceSegments[si];
              if (!seg.isCrossS && seg.dS > 0.002 && neighborOverLimit(seg.kS, seg.newStart)) okNeigh = false;
              if (!seg.isCrossE && seg.dE > 0.002 && neighborOverLimit(seg.kE, seg.newEnd)) okNeigh = false;
            }
            if (deltaPct <= 3.0 && totalPct <= 5.5 && okNeigh) {
              for (let si = 0; si < replaceSegments.length; si++) {
                const seg = replaceSegments[si];
                if (!seg.isCrossS && seg.dS > 0.002) cornerSync.set(seg.kS, seg.newStart);
                if (!seg.isCrossE && seg.dE > 0.002) cornerSync.set(seg.kE, seg.newEnd);
              }
              poly.pts = rebuilt;
              adjustedSet.add(pi);
              runsUpdated += replaceSegments.length;
            }
          }
        }
      }

      workPolys.forEach(function (poly, pi) {
        poly.pts.forEach(function (p, idx) {
          const k = _ptKey(p);
          if (cornerSync.has(k)) {
            const target = cornerSync.get(k);
            if (Math.hypot(target.x - p.x, target.z - p.z) > 0.002) {
              poly.pts[idx] = { x: target.x, z: target.z };
              adjustedSet.add(pi);
            }
          }
        });
      });
      rebuildShared();
    }

    return {
      runsUpdated: runsUpdated,
      lotsAdjusted: adjustedSet.size,
      crossroadsSnapped: crossroadsSnapped
    };
  }

  /**
   * Armoniza exclusivamente las calles curvas (suavizado G2) preservando empalmes e intersecciones
   * y ciñendo opcionalmente los bordes de lotes contiguos a las soleras curvas.
   */
  function harmonizeStreetsOnly(lines, options) {
    const opts = Object.assign({
      streetMaxDevM: 0.85,
      streetStepM: 3.0,
      fitCurvedFrontages: true,
      altitudeM: DEFAULT_ALT
    }, options || {});
    const origArr = Array.isArray(lines) ? lines : [];
    const diagBefore = analyze(origArr, opts);
    const cloned = JSON.parse(JSON.stringify(origArr));
    const res = _harmonizeStreetsArray(cloned, opts);

    let curvedFrontagesFixed = 0;
    let curvedLotsAdjusted = 0;
    let maxShiftM = 0;
    let maxAreaPct = 0;
    if (opts.fitCurvedFrontages !== false) {
      const libres = cloned.filter(function (l) { return l && l.tipo === 'lote-libre' && Array.isArray(l.puntos) && l.puntos.length >= 3; });
      const calles = cloned.filter(function (l) { return l && (l.tipo === 'calle' || l.tipo === 'calle-curva-arq2') && Array.isArray(l.puntos) && l.puntos.length >= 2; });
      const retornos = _extractRoundabouts(cloned, opts.altitudeM);
      const polys = libres.map(function (l) {
        const g = l.puntos.map(function (p) { return toGround(p, opts.altitudeM); });
        return {
          ref: l,
          id: l.id,
          titulo: l.titulo,
          origPts: g.map(function (p) { return { x: p.x, z: p.z }; }),
          pts: g
        };
      });
      const scRes = _harmonizeStraightCorridors(polys, calles, retornos, false, opts);
      const cf = _harmonizeCurvedFrontages(polys, calles, retornos, false, opts);
      curvedFrontagesFixed = cf.runsUpdated;
      curvedLotsAdjusted = cf.lotsAdjusted + (scRes.corridorLotsAdjusted || 0);
      if (cf.runsUpdated > 0 || cf.crossroadsSnapped > 0 || scRes.corridorLotsAdjusted > 0) {
        _weldAll(polys, 0.04, retornos);
        for (let pi = 0; pi < polys.length; pi++) {
          const poly = polys[pi];
          const a0 = _area2D(poly.origPts);
          const a1 = _area2D(poly.pts);
          maxAreaPct = Math.max(maxAreaPct, Math.abs(a1 - a0) / (a0 || 1) * 100);
          for (let vi = 0; vi < poly.pts.length; vi++) {
            const np = poly.pts[vi];
            let minD = Infinity;
            for (let oi = 0; oi < poly.origPts.length; oi++) {
              const a = poly.origPts[oi], b = poly.origPts[(oi + 1) % poly.origPts.length];
              const dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz;
              const t = l2 < 1e-9 ? 0 : Math.max(0, Math.min(1, ((np.x - a.x) * dx + (np.z - a.z) * dz) / l2));
              minD = Math.min(minD, Math.hypot(np.x - (a.x + t * dx), np.z - (a.z + t * dz)));
            }
            if (minD > maxShiftM) maxShiftM = minD;
          }
          poly.ref.puntos = poly.pts.map(function (pt) { return toSphere(pt.x, pt.z, opts.altitudeM); });
          const sc = _computeCentroidSphere(poly.ref.puntos, opts.altitudeM);
          if (sc) poly.ref._pinCentroid = sc;
        }
      }
    }

    const diagAfter = analyze(cloned, opts);

    return {
      lines: cloned,
      stats: {
        totalStreets: diagBefore.totalCalles,
        streetsSmoothed: res.streetsSmoothed,
        maxDriftM: res.maxDriftM,
        kinksBefore: diagBefore.streetKinks,
        kinksAfter: diagAfter.streetKinks,
        curvedFrontagesFixed: curvedFrontagesFixed,
        curvedLotsAdjusted: curvedLotsAdjusted,
        maxShiftM: Math.round(maxShiftM * 1000) / 1000,
        maxAreaPct: Math.round(maxAreaPct * 100) / 100
      }
    };
  }

  /**
   * Calcula tolerancias adaptativas según la escala mediana de los lotes del proyecto.
   * Garantiza consistencia en parcelas amplias (~70m+) y lotes urbanos estrechos (~12m)
   * manteniendo compatibilidad con overrides explícitos.
   */
  function _computeAdaptiveTolerances(polys, rawOptions) {
    const raw = rawOptions || {};
    const sizes = [];
    for (let i = 0; i < polys.length; i++) {
      const a = _area2D(polys[i].pts);
      if (a > 4) sizes.push(Math.sqrt(a));
    }
    if (!sizes.length) return { scale: 1, weldTolM: 0.55, tTolM: 0.65, chainMaxDevM: 0.70 };
    sizes.sort(function (a, b) { return a - b; });
    const med = sizes[Math.floor(sizes.length / 2)];
    const scale = Math.max(0.72, Math.min(1.85, med / 32));
    const useAdapt = raw.adaptive !== false;
    return {
      scale: Math.round(scale * 100) / 100,
      weldTolM: raw.weldTolM != null ? raw.weldTolM : (useAdapt ? Math.round(Math.max(0.40, Math.min(1.15, 0.55 * scale)) * 100) / 100 : 0.55),
      tTolM: raw.tTolM != null ? raw.tTolM : (useAdapt ? Math.round(Math.max(0.45, Math.min(1.35, 0.65 * scale)) * 100) / 100 : 0.65),
      chainMaxDevM: raw.chainMaxDevM != null ? raw.chainMaxDevM : (useAdapt ? Math.round(Math.max(0.48, Math.min(1.35, 0.70 * scale)) * 100) / 100 : 0.70)
    };
  }

  /**
   * Devuelve la lista de vértices de lotes que quedaron cerca de otro vértice o borde
   * sin compartir coordenadas exactas (útil para diagnóstico visual en Modo Editar).
   */
  function findUnweldedVertices(lines, options) {
    const raw = options || {};
    const alt = raw.altitudeM || DEFAULT_ALT;
    const arr = Array.isArray(lines) ? lines : [];
    const libres = arr.filter(function (l) { return l && l.tipo === 'lote-libre' && Array.isArray(l.puntos) && l.puntos.length >= 3; });
    const retornos = _extractRoundabouts(arr, alt);
    const polys = libres.map(function (l) {
      return {
        id: l.id,
        titulo: l.titulo,
        ref: l,
        pts: l.puntos.map(function (p) { return toGround(p, alt); })
      };
    });
    const adapt = _computeAdaptiveTolerances(polys, raw);
    const weldTol = Math.max(adapt.weldTolM, 0.65);
    const tTol = Math.max(adapt.tTolM, 0.75);
    const found = [];
    const seenKeys = new Set();

    for (let i = 0; i < polys.length; i++) {
      const gi = polys[i].pts;
      for (let vi = 0; vi < gi.length; vi++) {
        const p1 = gi[vi];
        const r1 = _isNearRoundabout(p1.x, p1.z, retornos, 0.85);
        const onArcExact = r1 && Math.abs(Math.hypot(p1.x - r1.cx, p1.z - r1.cz) - r1.R) < 0.04;
        let bestDist = Infinity;
        let bestKind = null;

        for (let j = 0; j < polys.length; j++) {
          if (i === j) continue;
          const gj = polys[j].pts;
          for (let vj = 0; vj < gj.length; vj++) {
            const p2 = gj[vj];
            const d = Math.hypot(p1.x - p2.x, p1.z - p2.z);
            if (d > 0.006 && d < weldTol && d < bestDist) {
              if (onArcExact && Math.abs(Math.hypot(p2.x - r1.cx, p2.z - r1.cz) - r1.R) < 0.04) continue;
              bestDist = d;
              bestKind = 'corner';
            }
          }
          for (let e = 0; e < gj.length; e++) {
            const a = gj[e], b = gj[(e + 1) % gj.length];
            const res = _projSeg(p1, a, b);
            if (res.t > 0.02 && res.t < 0.98 && res.dist > 0.01 && res.dist < tTol && res.dist < bestDist) {
              if (Math.hypot(res.x - a.x, res.z - a.z) > 0.15 && Math.hypot(res.x - b.x, res.z - b.z) > 0.15) {
                bestDist = res.dist;
                bestKind = 'tjunc';
              }
            }
          }
        }

        if (bestKind) {
          const sp = libres[i].puntos[vi];
          const key = sp[0].toFixed(4) + ',' + sp[1].toFixed(4);
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            found.push({
              id: polys[i].id,
              titulo: polys[i].titulo,
              idx: vi,
              pitch: sp[0],
              yaw: sp[1],
              distM: Math.round(bestDist * 1000) / 1000,
              kind: bestKind
            });
          }
        }
      }
    }
    return found;
  }

  /**
   * Analiza el estado geométrico actual sin mutar los datos e identifica riesgos de topología vial/rotondas.
   */
  function analyze(lines, options) {
    const rawOpts = options || {};
    const alt = rawOpts.altitudeM || DEFAULT_ALT;
    const arr = Array.isArray(lines) ? lines : [];
    const libres = arr.filter(function (l) { return l && l.tipo === 'lote-libre' && Array.isArray(l.puntos) && l.puntos.length >= 3; });
    const calles = arr.filter(function (l) { return l && (l.tipo === 'calle' || l.tipo === 'calle-curva-arq2') && Array.isArray(l.puntos) && l.puntos.length >= 2; });
    const retornos = _extractRoundabouts(arr, alt);

    const polys = libres.map(function (l) {
      return {
        id: l.id,
        titulo: l.titulo,
        pts: l.puntos.map(function (p) { return toGround(p, alt); })
      };
    });

    const adapt = _computeAdaptiveTolerances(polys, rawOpts);
    const opts = Object.assign({
      minEdgeM: 0.18,
      weldTolM: adapt.weldTolM,
      chainMaxDevM: adapt.chainMaxDevM,
      tTolM: adapt.tTolM,
      altitudeM: alt
    }, rawOpts);
    if (rawOpts.weldTolM == null) opts.weldTolM = adapt.weldTolM;
    if (rawOpts.chainMaxDevM == null) opts.chainMaxDevM = adapt.chainMaxDevM;
    if (rawOpts.tTolM == null) opts.tTolM = adapt.tTolM;

    let duplicateCount = 0;
    let spikeCount = 0;
    polys.forEach(function (poly) {
      const clone = { pts: poly.pts.map(function (p) { return { x: p.x, z: p.z }; }) };
      const r = _cleanPolyDups(clone, opts.minEdgeM);
      duplicateCount += r.dups;
      spikeCount += r.spikes;
    });

    let unweldedCount = 0;
    let shortSteps = 0;
    for (let i = 0; i < polys.length; i++) {
      const gi = polys[i].pts;
      for (let vi = 0; vi < gi.length; vi++) {
        const p1 = gi[vi];
        const pNext = gi[(vi + 1) % gi.length];
        const edgeLen = Math.hypot(pNext.x - p1.x, pNext.z - p1.z);
        if (edgeLen > 0.02 && edgeLen < 0.55 && !_isNearRoundabout(p1.x, p1.z, retornos, 0.85)) {
          shortSteps++;
        }
        let close = false;
        const r1 = _isNearRoundabout(p1.x, p1.z, retornos, 0.85);
        const onArc1Exact = r1 && Math.abs(Math.hypot(p1.x - r1.cx, p1.z - r1.cz) - r1.R) < 0.04;
        for (let j = i + 1; j < polys.length && !close; j++) {
          for (let vj = 0; vj < polys[j].pts.length; vj++) {
            const p2 = polys[j].pts[vj];
            const d = Math.hypot(p1.x - p2.x, p1.z - p2.z);
            if (d > 0.002 && d < opts.weldTolM) {
              // Ignorar pasos contiguos exactos sobre el arco de una rotonda ya armonizada
              if (onArc1Exact && Math.abs(Math.hypot(p2.x - r1.cx, p2.z - r1.cz) - r1.R) < 0.04) {
                continue;
              }
              close = true;
              break;
            }
          }
        }
        if (close) unweldedCount++;
      }
    }

    const curvedCurbsForAnalyze = [];
    calles.forEach(function (c) {
      if (!c.puntos || c.puntos.length < 4) return;
      const g = c.puntos.map(function (p) { return toGround(p, opts.altitudeM); });
      const a0 = g[0], b0 = g[g.length - 1], dAB = Math.hypot(b0.x - a0.x, b0.z - a0.z) || 1;
      let md = 0;
      for (let k = 0; k < g.length; k++) md = Math.max(md, Math.abs((g[k].x - a0.x) * (b0.z - a0.z) - (g[k].z - a0.z) * (b0.x - a0.x)) / dAB);
      if (md >= 0.80) {
        const sides = _streetSidesGround(c.puntos, c.anchoAngular || 1.0, opts.altitudeM);
        if (sides.left.length >= 2) curvedCurbsForAnalyze.push({ pts: sides.left, cum: _buildCumLengths(sides.left) });
        if (sides.right.length >= 2) curvedCurbsForAnalyze.push({ pts: sides.right, cum: _buildCumLengths(sides.right) });
      }
    });

    const tStats = _snapAndSplitTJunctions(polys, opts.tTolM, true);
    const straightChains = _findStraightChains(polys, opts.chainMaxDevM, true, retornos, curvedCurbsForAnalyze);
    const roundStats = _harmonizeRoundabouts(polys, retornos, true, opts.altitudeM);
    const streetTopo = _analyzeStreetTopology(calles, retornos, opts.altitudeM);
    const corridorStats = _harmonizeStraightCorridors(polys, calles, retornos, true, opts);
    const curvedStats = _harmonizeCurvedFrontages(polys, calles, retornos, true, opts);

    let curvedStreets = 0;
    calles.forEach(function (c) {
      if (c.puntos.length >= 3 && c.puntos.length <= 26) curvedStreets++;
    });

    const warnings = [];
    if (streetTopo.intersections > 0) {
      warnings.push({
        level: 'warn',
        code: 'street-intersections',
        message: 'Red vial interconectada: ' + calles.length + ' calles con ' + streetTopo.intersections + ' cruces/empalmes en T. Al armonizar se preservan los enlaces viales y anclas de extremo.'
      });
    }
    if (retornos.length > 0) {
      warnings.push({
        level: 'warn',
        code: 'roundabouts',
        message: retornos.length + ' mini-rotonda(s) conectadas a ' + roundStats.connectedLots.length + ' lote(s) (' + roundStats.connectedLots.slice(0, 8).join(', ') + (roundStats.connectedLots.length > 8 ? '…' : '') + '). Los arcos se ajustan al radio exacto sin desconectar bordes compartidos y se recorta el punteado central dentro del círculo.'
      });
    }
    if (shortSteps > 0 || straightChains > 0 || curvedStats.runsUpdated > 0 || corridorStats.corridorsCentered > 0) {
      warnings.push({
        level: 'info',
        code: 'frontage-steps',
        message: (shortSteps + straightChains) + ' tramo(s) rectos, ' + curvedStats.runsUpdated + ' borde(s) curvos y ' + corridorStats.corridorsCentered + ' corredor(es) viales listos para armonizarse.'
      });
    }

    return {
      totalLotes: libres.length,
      totalCalles: calles.length,
      duplicateCount: duplicateCount,
      spikeCount: spikeCount,
      unweldedCount: unweldedCount,
      tJunctionCount: tStats.snaps,
      straightChainCount: straightChains,
      curvedStreets: curvedStreets,
      curvedFrontagesPending: curvedStats.runsUpdated,
      curvedLotsPending: curvedStats.lotsAdjusted,
      corridorsPending: corridorStats.corridorsCentered,
      frontageSteps: shortSteps + straightChains,
      roundaboutCount: retornos.length,
      roundaboutWobblyArcs: roundStats.wobblyArcs,
      roundaboutConnectedLots: roundStats.connectedLots,
      roundaboutCrossedStreets: streetTopo.crossedRetornos,
      streetIntersections: streetTopo.intersections,
      streetKinks: streetTopo.kinks,
      adaptiveScale: adapt.scale,
      recommendedOpts: {
        weldTolM: adapt.weldTolM,
        tTolM: adapt.tTolM,
        chainMaxDevM: adapt.chainMaxDevM
      },
      warnings: warnings
    };
  }

  /**
   * Armoniza polígonos de lotes, rotondas/arcos y trazados de calles sin perder sus anclas de inicio/fin.
   * No muta el arreglo original; devuelve una copia limpia y métricas.
   */
  function harmonize(lines, options) {
    const rawOpts = options || {};
    const alt = rawOpts.altitudeM || DEFAULT_ALT;
    const cloned = JSON.parse(JSON.stringify(Array.isArray(lines) ? lines : []));
    const libres = cloned.filter(function (l) { return l && l.tipo === 'lote-libre' && Array.isArray(l.puntos) && l.puntos.length >= 3; });
    const retornos = _extractRoundabouts(cloned, alt);

    const beforeGround = [];
    const polys = libres.map(function (l) {
      const g = l.puntos.map(function (p) { return toGround(p, alt); });
      beforeGround.push({ id: l.id, titulo: l.titulo, pts: g.map(function (p) { return { x: p.x, z: p.z }; }) });
      return {
        ref: l,
        id: l.id,
        titulo: l.titulo,
        origPts: g.map(function (p) { return { x: p.x, z: p.z }; }),
        pts: g
      };
    });

    const adapt = _computeAdaptiveTolerances(polys, rawOpts);
    const opts = Object.assign({
      cleanDuplicates: true,
      weldCorners: true,
      straightenRows: true,
      alignFrontages: true,
      fitCurvedFrontages: true,
      snapTJunctions: true,
      harmonizeRoundabouts: true,
      smoothStreets: true,
      minEdgeM: 0.18,
      weldTolM: adapt.weldTolM,
      chainMaxDevM: adapt.chainMaxDevM,
      tTolM: adapt.tTolM,
      altitudeM: alt
    }, rawOpts);
    if (rawOpts.weldTolM == null) opts.weldTolM = adapt.weldTolM;
    if (rawOpts.chainMaxDevM == null) opts.chainMaxDevM = adapt.chainMaxDevM;
    if (rawOpts.tTolM == null) opts.tTolM = adapt.tTolM;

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
      weldedClusters += _weldAll(polys, opts.weldTolM, retornos);
    }

    const curvedCurbsInit = [];
    cloned.forEach(function (c) {
      if (!c || (c.tipo !== 'calle' && c.tipo !== 'calle-curva-arq2') || !Array.isArray(c.puntos) || c.puntos.length < 4) return;
      const g = c.puntos.map(function (p) { return toGround(p, opts.altitudeM); });
      const a0 = g[0], b0 = g[g.length - 1], dAB = Math.hypot(b0.x - a0.x, b0.z - a0.z) || 1;
      let md = 0;
      for (let k = 0; k < g.length; k++) md = Math.max(md, Math.abs((g[k].x - a0.x) * (b0.z - a0.z) - (g[k].z - a0.z) * (b0.x - a0.x)) / dAB);
      if (md >= 0.80) {
        const sides = _streetSidesGround(c.puntos, c.anchoAngular || 1.0, opts.altitudeM);
        if (sides.left.length >= 2) curvedCurbsInit.push({ pts: sides.left, cum: _buildCumLengths(sides.left) });
        if (sides.right.length >= 2) curvedCurbsInit.push({ pts: sides.right, cum: _buildCumLengths(sides.right) });
      }
    });

    let chainsStraightened = 0;
    if (opts.straightenRows || opts.alignFrontages) {
      chainsStraightened += _findStraightChains(polys, opts.chainMaxDevM, false, retornos, curvedCurbsInit);
    }

    let tSnaps = 0;
    let tSplits = 0;
    if (opts.snapTJunctions) {
      const t1 = _snapAndSplitTJunctions(polys, opts.tTolM, false);
      tSnaps += t1.snaps;
      tSplits += t1.splits;
      if (opts.weldCorners) _weldAll(polys, 0.52, retornos);
      if (opts.straightenRows || opts.alignFrontages) {
        chainsStraightened += _findStraightChains(polys, opts.chainMaxDevM, false, retornos, curvedCurbsInit);
      }
      const t2 = _snapAndSplitTJunctions(polys, Math.min(0.25, opts.tTolM), false);
      tSnaps += t2.snaps;
      tSplits += t2.splits;
    }

    if (opts.cleanDuplicates) {
      polys.forEach(function (p) { _cleanPolyDups(p, 0.08); });
    }

    let roundaboutArcsFixed = 0;
    if (opts.harmonizeRoundabouts && retornos.length) {
      const rRes = _harmonizeRoundabouts(polys, retornos, false, opts.altitudeM);
      roundaboutArcsFixed = rRes.arcsFixed;
      if (opts.weldCorners) _weldAll(polys, 0.04, retornos);
    }

    if (opts.straightenRows || opts.alignFrontages) {
      chainsStraightened += _findStraightChains(polys, opts.chainMaxDevM, false, retornos, curvedCurbsInit);
    }

    let streetsSmoothed = 0;
    let maxStreetDriftM = 0;
    if (opts.smoothStreets) {
      const sRes = _harmonizeStreetsArray(cloned, opts);
      streetsSmoothed = sRes.streetsSmoothed;
      maxStreetDriftM = sRes.maxDriftM;
    }

    let curvedFrontagesFixed = 0;
    let curvedLotsAdjusted = 0;
    let corridorsCentered = 0;
    if (opts.fitCurvedFrontages !== false && (opts.alignFrontages || opts.smoothStreets)) {
      const callesPost = cloned.filter(function (l) {
        return l && (l.tipo === 'calle' || l.tipo === 'calle-curva-arq2') && Array.isArray(l.puntos) && l.puntos.length >= 2;
      });
      const sc = _harmonizeStraightCorridors(polys, callesPost, retornos, false, opts);
      corridorsCentered = sc.corridorsCentered;
      const cf = _harmonizeCurvedFrontages(polys, callesPost, retornos, false, opts);
      curvedFrontagesFixed = cf.runsUpdated;
      curvedLotsAdjusted = cf.lotsAdjusted + (sc.corridorLotsAdjusted || 0);
      if (opts.weldCorners && (cf.runsUpdated > 0 || cf.crossroadsSnapped > 0 || sc.corridorLotsAdjusted > 0)) {
        _weldAll(polys, 0.04, retornos);
      }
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
        roundaboutArcsFixed: roundaboutArcsFixed,
        curvedFrontagesFixed: curvedFrontagesFixed,
        curvedLotsAdjusted: curvedLotsAdjusted,
        streetsSmoothed: streetsSmoothed,
        maxStreetDriftM: maxStreetDriftM,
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
    harmonizeStreetsOnly: harmonizeStreetsOnly,
    findUnweldedVertices: findUnweldedVertices,
    fairCurvedStreet: fairCurvedStreet,
    smoothStreetPoints: smoothStreetPoints,
    snapOrthoFromSegment: snapOrthoFromSegment,
    snapCollinearBetween: snapCollinearBetween,
    dedupePolygonPoints: dedupePolygonPoints
  };

  console.log('[Ferrari/Harmonize] ✓ Motor CAD cargado');
})();
