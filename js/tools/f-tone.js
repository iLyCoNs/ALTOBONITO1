/**
 * f-tone.js — Estudio Solar y Armonía Cromática WebGL para panoramas 360°.
 *
 * Inyecta un pipeline lineal GPU directamente sobre el shader de Pannellum
 * sin modificar pannellum.js ni afectar trazos SVG o pines HTML:
 *  - Control direccional 3D del foco solar (yaw/pitch esférico real, sin cortes)
 *  - Eliminador de brillo especular y deslumbramiento (Anti-Glare + Highlight Roll-off)
 *  - Claridad / Polarizador anti-neblina + Recuperación de sombras
 *  - Armonía cromática selectiva para masterplan (Vibrance, Verdes, Cielo, Fílmico ACES)
 *  - Auto-calibración por histograma del equirectangular y comparador Antes/Después GPU
 */
'use strict';

(function () {
  var STORAGE_KEY = 'ferrari360_tone';
  var _active = false;
  var _bound = false;
  var _pickingSun = false;
  var _splitRatio = -1; // -1 = desactivado; 0..1 = posición cortina Antes | Después
  var _bypassOriginal = false;
  var _previewLocked = false;
  var _uniformVersion = 1;
  var _redrawQueued = false;
  var _lastAnalysis = null;
  var _cachedSample = { url: null, data: null, w: 0, h: 0 };

  var _glShaders = new WeakSet();
  var _glProgramShaders = new WeakMap();
  var _glTrackedPrograms = new WeakMap();
  var _activeProgramByGl = new WeakMap();
  var _hookInstalled = false;

  var DEFAULTS = {
    brightness: 1,
    contrast: 1,
    saturate: 1,
    warmth: 0,
    tint: 0,
    highlights: 0,
    shadows: 0,
    glareCut: 0,
    sunPower: 0,
    sunYaw: 0,
    sunPitch: 32,
    sunSpread: 42,
    dehaze: 0,
    vibrance: 0,
    foliage: 0,
    skyBoost: 0,
    filmic: 0,
    vignette: 0,
    preset: 'natural'
  };

  var PRESETS = {
    natural: Object.assign({}, DEFAULTS, { preset: 'natural' }),
    antisol: Object.assign({}, DEFAULTS, {
      brightness: 0.98,
      contrast: 1.04,
      saturate: 1.02,
      warmth: 2,
      tint: -2,
      highlights: 0.64,
      shadows: 0.34,
      glareCut: 0.74,
      sunPower: -0.68,
      sunSpread: 44,
      dehaze: 0.28,
      vibrance: 0.24,
      foliage: 0.18,
      skyBoost: 0.26,
      filmic: 0.36,
      vignette: 0.04,
      preset: 'antisol'
    }),
    polarizador: Object.assign({}, DEFAULTS, {
      brightness: 0.99,
      contrast: 1.06,
      saturate: 1.04,
      warmth: -2,
      tint: -1,
      highlights: 0.48,
      shadows: 0.24,
      glareCut: 0.58,
      sunPower: -0.44,
      sunSpread: 38,
      dehaze: 0.42,
      vibrance: 0.30,
      foliage: 0.22,
      skyBoost: 0.48,
      filmic: 0.30,
      vignette: 0.06,
      preset: 'polarizador'
    }),
    armonia: Object.assign({}, DEFAULTS, {
      brightness: 1.02,
      contrast: 1.05,
      saturate: 1.04,
      warmth: 4,
      tint: -4,
      highlights: 0.36,
      shadows: 0.38,
      glareCut: 0.40,
      sunPower: -0.26,
      sunSpread: 46,
      dehaze: 0.22,
      vibrance: 0.38,
      foliage: 0.42,
      skyBoost: 0.28,
      filmic: 0.28,
      vignette: 0.08,
      preset: 'armonia'
    }),
    dorado: Object.assign({}, DEFAULTS, {
      brightness: 1.03,
      contrast: 1.06,
      saturate: 1.05,
      warmth: 15,
      tint: 2,
      highlights: 0.44,
      shadows: 0.28,
      glareCut: 0.46,
      sunPower: 0.16,
      sunSpread: 48,
      dehaze: 0.18,
      vibrance: 0.28,
      foliage: 0.16,
      skyBoost: 0.12,
      filmic: 0.40,
      vignette: 0.10,
      preset: 'dorado'
    }),
    // Alias legacy por compatibilidad
    vivo: Object.assign({}, DEFAULTS, {
      brightness: 1.02, contrast: 1.07, saturate: 1.08, warmth: -2,
      highlights: 0.28, shadows: 0.22, glareCut: 0.32, dehaze: 0.24,
      vibrance: 0.36, foliage: 0.30, skyBoost: 0.30, filmic: 0.22, vignette: 0.08, preset: 'vivo'
    }),
    calido: Object.assign({}, DEFAULTS, {
      brightness: 1.02, contrast: 1.05, saturate: 1.04, warmth: 16,
      highlights: 0.36, shadows: 0.24, glareCut: 0.36, filmic: 0.34, vignette: 0.10, preset: 'calido'
    }),
    niebla: Object.assign({}, DEFAULTS, {
      brightness: 1.03, contrast: 0.96, saturate: 0.88, warmth: -6,
      highlights: 0.24, shadows: 0.30, vignette: 0.14, preset: 'niebla'
    }),
    reset: Object.assign({}, DEFAULTS, { preset: 'natural' })
  };

  var _state = Object.assign({}, DEFAULTS);

  function _clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function _finiteOr(v, fallback) {
    var n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }

  function _wrapYaw(deg) {
    var d = ((_finiteOr(deg, 0) + 180) % 360 + 360) % 360 - 180;
    return d;
  }

  function _sanitizeState(raw, preserveSun) {
    var base = Object.assign({}, DEFAULTS, raw || {});
    var sunYaw = preserveSun ? _state.sunYaw : base.sunYaw;
    var sunPitch = preserveSun ? _state.sunPitch : base.sunPitch;
    if (!preserveSun && raw && raw.sunYaw != null) sunYaw = raw.sunYaw;
    if (!preserveSun && raw && raw.sunPitch != null) sunPitch = raw.sunPitch;

    return {
      brightness: _clamp(_finiteOr(base.brightness, 1), 0.65, 1.45),
      contrast: _clamp(_finiteOr(base.contrast, 1), 0.7, 1.45),
      saturate: _clamp(_finiteOr(base.saturate, 1), 0.4, 1.65),
      warmth: _clamp(_finiteOr(base.warmth, 0), -30, 30),
      tint: _clamp(_finiteOr(base.tint, 0), -25, 25),
      highlights: _clamp(_finiteOr(base.highlights, 0), 0, 0.9),
      shadows: _clamp(_finiteOr(base.shadows, 0), 0, 0.8),
      glareCut: _clamp(_finiteOr(base.glareCut, 0), 0, 1),
      sunPower: _clamp(_finiteOr(base.sunPower, 0), -1, 0.6),
      sunYaw: _wrapYaw(sunYaw),
      sunPitch: _clamp(_finiteOr(sunPitch, 32), -20, 90),
      sunSpread: _clamp(_finiteOr(base.sunSpread, 42), 14, 85),
      dehaze: _clamp(_finiteOr(base.dehaze, 0), 0, 0.85),
      vibrance: _clamp(_finiteOr(base.vibrance, 0), -0.3, 0.85),
      foliage: _clamp(_finiteOr(base.foliage, 0), -0.3, 0.85),
      skyBoost: _clamp(_finiteOr(base.skyBoost, 0), -0.3, 0.85),
      filmic: _clamp(_finiteOr(base.filmic, 0), 0, 0.85),
      vignette: _clamp(_finiteOr(base.vignette, 0), 0, 0.5),
      preset: typeof base.preset === 'string' ? base.preset : 'custom'
    };
  }

  function _hasEffect(s) {
    return (
      Math.abs(s.brightness - 1) > 0.004 ||
      Math.abs(s.contrast - 1) > 0.004 ||
      Math.abs(s.saturate - 1) > 0.004 ||
      Math.abs(s.warmth) > 0.2 ||
      Math.abs(s.tint) > 0.2 ||
      s.highlights > 0.004 ||
      s.shadows > 0.004 ||
      s.glareCut > 0.004 ||
      Math.abs(s.sunPower) > 0.004 ||
      s.dehaze > 0.004 ||
      Math.abs(s.vibrance) > 0.004 ||
      Math.abs(s.foliage) > 0.004 ||
      Math.abs(s.skyBoost) > 0.004 ||
      s.filmic > 0.004 ||
      s.vignette > 0.004
    );
  }

  function _sunDirectionVec(yawDeg, pitchDeg) {
    var yr = _finiteOr(yawDeg, 0) * Math.PI / 180;
    var pr = _clamp(_finiteOr(pitchDeg, 32), -89, 89) * Math.PI / 180;
    var cp = Math.cos(pr);
    return [cp * Math.sin(yr), Math.sin(pr), cp * Math.cos(yr)];
  }

  // ═════════════════════════════════════════════════════════════════════════
  //  INYECCIÓN GPU WEBGL EN PANNELLUM
  // ═════════════════════════════════════════════════════════════════════════

  var GLSL_DECLS = [
    'uniform float u_kpkActive;',
    'uniform float u_kpkSplit;',
    'uniform vec4 u_kpkToneA;',    // (brightness, contrast, highlights, shadows)
    'uniform vec4 u_kpkToneB;',    // (glareCut, dehaze, filmic, vignette)
    'uniform vec4 u_kpkColor;',    // (vibrance, foliage, skyBoost, saturate)
    'uniform vec4 u_kpkBalance;',  // (warmthNorm, tintNorm, sunPower, sunSpreadRad)
    'uniform vec3 u_kpkSunDir;',
    'vec3 _kpkAces(vec3 x) {',
    '  vec3 m = x * 1.15;',
    '  return clamp((m * (2.51 * m + 0.03)) / (m * (2.43 * m + 0.59) + 0.14), 0.0, 1.0);',
    '}',
    'vec4 _kpkGradePixel(vec4 rawCol, float lambda, float phi, vec2 ndc) {',
    '  float screenX = clamp(ndc.x * 0.5 + 0.5, 0.0, 1.0);',
    '  if (u_kpkSplit >= 0.0 && abs(screenX - u_kpkSplit) < 0.0022) {',
    '    return vec4(0.95, 0.82, 0.42, 1.0);',
    '  }',
    '  if (u_kpkActive < 0.5 || (u_kpkSplit >= 0.0 && screenX < u_kpkSplit)) {',
    '    return rawCol;',
    '  }',
    '  vec3 lumaW = vec3(0.2126, 0.7152, 0.0722);',
    '  vec3 lin = pow(max(rawCol.rgb, vec3(0.0001)), vec3(2.2));',
    '',
    '  // 1. Control direccional 3D del Sol y supresión de velo solar',
    '  float sunPower = u_kpkBalance.z;',
    '  if (abs(sunPower) > 0.004) {',
    '    float cp = cos(phi);',
    '    vec3 pixDir = vec3(cp * sin(lambda), sin(phi), cp * cos(lambda));',
    '    float cosAng = clamp(dot(pixDir, normalize(u_kpkSunDir)), -1.0, 1.0);',
    '    float ang = acos(cosAng);',
    '    float spread = max(u_kpkBalance.w, 0.14);',
    '    float halo = exp(-(ang * ang) / (spread * spread));',
    '    float coreSp = max(spread * 0.28, 0.04);',
    '    float core = exp(-(ang * ang) / (coreSp * coreSp));',
    '    float l0 = dot(lin, lumaW);',
    '    if (sunPower < 0.0) {',
    '      float cut = -sunPower;',
    '      float bGate = smoothstep(0.28, 0.88, l0);',
    '      float mn0 = min(lin.r, min(lin.g, lin.b));',
    '      lin = max(lin - vec3(mn0 * cut * halo * 0.14 * bGate), vec3(0.0002));',
    '      float hiEx = max(0.0, dot(lin, lumaW) - 0.34);',
    '      float lCur = dot(lin, lumaW);',
    '      float lTame = lCur - hiEx + hiEx / (1.0 + cut * (halo * 0.85 + core * 1.55));',
    '      lin *= (lTame / max(lCur, 0.0002));',
    '      lin = mix(vec3(lTame), lin, 1.0 + cut * halo * 0.22 * bGate);',
    '    } else {',
    '      float boost = sunPower * halo;',
    '      lin *= mix(vec3(1.0), vec3(1.06, 1.02, 0.94), boost * 0.65);',
    '      lin *= (1.0 + boost * 0.50 * (1.0 - smoothstep(0.60, 1.0, l0)));',
    '    }',
    '  }',
    '',
    '  // 2. Balance de blancos perceptual (Temperatura / Matiz)',
    '  float wNorm = u_kpkBalance.x;',
    '  float tNorm = u_kpkBalance.y;',
    '  if (abs(wNorm) > 0.004 || abs(tNorm) > 0.004) {',
    '    float lPreWB = dot(lin, lumaW);',
    '    vec3 wbGain = vec3(',
    '      1.0 + wNorm * 0.18 + tNorm * 0.06,',
    '      1.0 - tNorm * 0.08,',
    '      1.0 - wNorm * 0.18 + tNorm * 0.06',
    '    );',
    '    lin *= max(wbGain, vec3(0.45));',
    '    float lPostWB = dot(lin, lumaW);',
    '    lin *= mix(1.0, lPreWB / max(lPostWB, 0.0002), 0.80);',
    '  }',
    '',
    '  // 3. Exposición lineal + Anti-Neblina (Polarizador)',
    '  lin *= pow(max(u_kpkToneA.x, 0.25), 1.45);',
    '  float dehaze = u_kpkToneB.y;',
    '  if (dehaze > 0.004) {',
    '    float lDz = dot(lin, lumaW);',
    '    float mnDz = min(lin.r, min(lin.g, lin.b));',
    '    float dzMask = smoothstep(0.02, 0.28, mnDz) * (1.0 - smoothstep(0.48, 0.88, lDz));',
    '    lin = max(lin - vec3(mnDz * dehaze * 0.24 * (0.30 + 0.70 * dzMask)), vec3(0.0002));',
    '    lin *= (1.0 + dehaze * 0.10);',
    '  }',
    '',
    '  // 4. Eliminador de brillo especular y compresión fílmica de altas luces (nubes blancas limpias)',
    '  float hiCut = u_kpkToneA.z;',
    '  float glCut = u_kpkToneB.x;',
    '  float L = dot(lin, lumaW);',
    '  if (hiCut > 0.004 || glCut > 0.004) {',
    '    float mx = max(lin.r, max(lin.g, lin.b));',
    '    float mn = min(lin.r, min(lin.g, lin.b));',
    '    float sat = (mx - mn) / max(mx, 0.0002);',
    '    float glWeight = smoothstep(0.38, 0.92, L) * mix(1.0, 1.0 - sat * 0.78, 0.85);',
    '    float knee = 0.42;',
    '    if (L > knee) {',
    '      float kHi = hiCut * 1.15 + glCut * 1.65 * glWeight;',
    '      float excess = L - knee;',
    '      float Lnew = knee + excess / (1.0 + kHi * excess);',
    '      lin *= (Lnew / max(L, 0.0002));',
    '      float chromaPreserve = 1.0 + (hiCut * 0.18 + glCut * 0.24) * smoothstep(0.38, 0.92, L);',
    '      lin = mix(vec3(Lnew), lin, chromaPreserve);',
    '    }',
    '  }',
    '',
    '  // 5. Recuperación de sombras en bosques y laderas',
    '  float shLift = u_kpkToneA.w;',
    '  if (shLift > 0.004) {',
    '    float Lw = dot(lin, lumaW);',
    '    float shMask = pow(clamp(1.0 - Lw / 0.30, 0.0, 1.0), 1.65);',
    '    lin *= (1.0 + shLift * 1.15 * shMask);',
    '  }',
    '',
    '  // 6. Armonía de color para masterplan (Verdes, Cielo y Vibrance sin teñir nubes)',
    '  float vibrance = u_kpkColor.x;',
    '  float foliage = u_kpkColor.y;',
    '  float skyBoost = u_kpkColor.z;',
    '  float gSat = u_kpkColor.w;',
    '  float Lc = dot(lin, lumaW);',
    '  float bMax0 = max(lin.r, max(lin.g, lin.b));',
    '  float bMin0 = min(lin.r, min(lin.g, lin.b));',
    '  float sat0 = (bMax0 - bMin0) / max(bMax0, 0.0002);',
    '  if (abs(foliage) > 0.004) {',
    '    float fMask = smoothstep(0.01, 0.14, lin.g - lin.b * 0.82) * smoothstep(-0.06, 0.14, lin.g - lin.r * 0.72) * (1.0 - smoothstep(0.45, 0.85, Lc));',
    '    lin.g += foliage * 0.095 * fMask * (0.14 + Lc);',
    '    lin.r -= foliage * 0.048 * fMask * (0.14 + Lc);',
    '    lin.b -= foliage * 0.022 * fMask * (0.14 + Lc);',
    '  }',
    '  if (abs(skyBoost) > 0.004) {',
    '    float sMask = smoothstep(0.08, 0.28, sat0) * smoothstep(0.015, 0.14, lin.b - lin.r * 0.90) * smoothstep(-0.03, 0.14, lin.b - lin.g * 0.78) * (1.0 - smoothstep(0.62, 0.92, Lc));',
    '    lin.b += skyBoost * 0.13 * sMask * (0.14 + Lc);',
    '    lin.r -= skyBoost * 0.055 * sMask * (0.14 + Lc);',
    '    lin.g += skyBoost * 0.018 * sMask * (0.14 + Lc);',
    '  }',
    '  Lc = dot(lin, lumaW);',
    '  float cMax = max(lin.r, max(lin.g, lin.b));',
    '  float cMin = min(lin.r, min(lin.g, lin.b));',
    '  float curSat = (cMax - cMin) / max(cMax, 0.0002);',
    '  float satMult = gSat * (1.0 + vibrance * (1.0 - curSat) * 0.80);',
    '  lin = mix(vec3(Lc), lin, clamp(satMult, 0.15, 2.05));',
    '',
    '  // 7. Curva Fílmica ACES preservando luminosidad aérea y contraste',
    '  float filmic = u_kpkToneB.z;',
    '  if (filmic > 0.004) {',
    '    vec3 acesCol = _kpkAces(lin * 1.18);',
    '    lin = mix(lin, acesCol, filmic * 0.58);',
    '  }',
    '  float contrast = u_kpkToneA.y;',
    '  if (abs(contrast - 1.0) > 0.004) {',
    '    vec3 pivot = vec3(0.18);',
    '    lin = pivot * pow(max(lin / pivot, vec3(0.0001)), vec3(contrast));',
    '  }',
    '',
    '  vec3 outRgb = pow(clamp(lin, 0.0001, 1.0), vec3(1.0 / 2.2));',
    '  float vig = u_kpkToneB.w;',
    '  if (vig > 0.004) {',
    '    float dist = clamp(length(ndc) * 0.74, 0.0, 1.25);',
    '    outRgb *= (1.0 - vig * 0.62 * pow(dist, 1.8));',
    '  }',
    '  return vec4(clamp(outRgb, 0.0, 1.0), rawCol.a);',
    '}'
  ].join('\n');

  function _patchFragmentShader(src) {
    if (typeof src !== 'string') return src;
    if (src.indexOf('u_psi') === -1 || src.indexOf('u_theta') === -1 || src.indexOf('gl_FragColor') === -1) {
      return src;
    }
    if (src.indexOf('u_kpkToneA') !== -1) return src;
    var mainIdx = src.indexOf('void main()');
    if (mainIdx === -1) return src;
    var lastBrace = src.lastIndexOf('}');
    if (lastBrace <= mainIdx) return src;

    var hasCoordBounds = src.indexOf('vec2 coord =') !== -1;
    var tailCall = hasCoordBounds
      ? '\nif (coord.x >= -u_h && coord.x <= u_h && coord.y >= -u_v + u_vo && coord.y <= u_v + u_vo) {\n  gl_FragColor = _kpkGradePixel(gl_FragColor, lambda, phi, v_texCoord);\n}\n}'
      : '\ngl_FragColor = _kpkGradePixel(gl_FragColor, lambda, phi, v_texCoord);\n}';

    return src.slice(0, mainIdx) + GLSL_DECLS + '\n' + src.slice(mainIdx, lastBrace) + tailCall;
  }

  function _syncUniformsToProgram(gl, prog) {
    var rec = _glTrackedPrograms.get(prog);
    if (!rec) return;
    if (!rec.locs) {
      rec.locs = {
        active: gl.getUniformLocation(prog, 'u_kpkActive'),
        split: gl.getUniformLocation(prog, 'u_kpkSplit'),
        toneA: gl.getUniformLocation(prog, 'u_kpkToneA'),
        toneB: gl.getUniformLocation(prog, 'u_kpkToneB'),
        color: gl.getUniformLocation(prog, 'u_kpkColor'),
        balance: gl.getUniformLocation(prog, 'u_kpkBalance'),
        sunDir: gl.getUniformLocation(prog, 'u_kpkSunDir')
      };
      if (!rec.locs.toneA) {
        _glTrackedPrograms.delete(prog);
        return;
      }
    }
    if (rec.version === _uniformVersion) return;

    var active = (!_bypassOriginal && _hasEffect(_state)) ? 1.0 : 0.0;
    var sunVec = _sunDirectionVec(_state.sunYaw, _state.sunPitch);
    var spreadRad = _state.sunSpread * Math.PI / 180;

    if (rec.locs.active) gl.uniform1f(rec.locs.active, active);
    if (rec.locs.split) gl.uniform1f(rec.locs.split, _splitRatio);
    if (rec.locs.toneA) gl.uniform4f(rec.locs.toneA, _state.brightness, _state.contrast, _state.highlights, _state.shadows);
    if (rec.locs.toneB) gl.uniform4f(rec.locs.toneB, _state.glareCut, _state.dehaze, _state.filmic, _state.vignette);
    if (rec.locs.color) gl.uniform4f(rec.locs.color, _state.vibrance, _state.foliage, _state.skyBoost, _state.saturate);
    if (rec.locs.balance) gl.uniform4f(rec.locs.balance, _state.warmth / 30, _state.tint / 25, _state.sunPower, spreadRad);
    if (rec.locs.sunDir) gl.uniform3f(rec.locs.sunDir, sunVec[0], sunVec[1], sunVec[2]);

    rec.version = _uniformVersion;
  }

  function _wrapGLProto(Proto) {
    if (!Proto || Proto.__kpkToneWrapped) return;
    Proto.__kpkToneWrapped = true;

    var origShaderSource = Proto.shaderSource;
    var origAttachShader = Proto.attachShader;
    var origLinkProgram = Proto.linkProgram;
    var origUseProgram = Proto.useProgram;
    var origDrawArrays = Proto.drawArrays;
    var origDrawElements = Proto.drawElements;

    Proto.shaderSource = function (shader, source) {
      var patched = _patchFragmentShader(source);
      if (patched !== source && shader) _glShaders.add(shader);
      return origShaderSource.call(this, shader, patched);
    };

    Proto.attachShader = function (program, shader) {
      if (program && shader && _glShaders.has(shader)) {
        _glProgramShaders.set(program, true);
      }
      return origAttachShader.call(this, program, shader);
    };

    Proto.linkProgram = function (program) {
      var res = origLinkProgram.call(this, program);
      if (program && _glProgramShaders.get(program)) {
        _glTrackedPrograms.set(program, { version: -1, locs: null });
      }
      return res;
    };

    Proto.useProgram = function (program) {
      _activeProgramByGl.set(this, program);
      var res = origUseProgram.call(this, program);
      if (program && _glTrackedPrograms.has(program)) {
        _syncUniformsToProgram(this, program);
      }
      return res;
    };

    Proto.drawArrays = function () {
      var prog = _activeProgramByGl.get(this);
      if (prog && _glTrackedPrograms.has(prog)) {
        _syncUniformsToProgram(this, prog);
      }
      return origDrawArrays.apply(this, arguments);
    };

    Proto.drawElements = function () {
      var prog = _activeProgramByGl.get(this);
      if (prog && _glTrackedPrograms.has(prog)) {
        _syncUniformsToProgram(this, prog);
      }
      return origDrawElements.apply(this, arguments);
    };
  }

  function _installWebGLHook() {
    if (_hookInstalled) return;
    _hookInstalled = true;
    if (typeof WebGLRenderingContext !== 'undefined') {
      _wrapGLProto(WebGLRenderingContext.prototype);
    }
    if (typeof WebGL2RenderingContext !== 'undefined') {
      _wrapGLProto(WebGL2RenderingContext.prototype);
    }
  }

  function _scheduleRedraw() {
    _uniformVersion++;
    if (_redrawQueued) return;
    _redrawQueued = true;
    var raf = window.requestAnimationFrame || function (cb) { return setTimeout(cb, 16); };
    raf(function () {
      _redrawQueued = false;
      try {
        var viewer = window.Ferrari && window.Ferrari.viewer;
        if (viewer && viewer.getNorthOffset && viewer.setNorthOffset) {
          viewer.setNorthOffset(viewer.getNorthOffset());
        }
      } catch (e) {}
    });
  }

  // ═════════════════════════════════════════════════════════════════════════
  //  ANÁLISIS HISTOGRAMA & DETECCIÓN SOLAR EQUIRECTANGULAR
  // ═════════════════════════════════════════════════════════════════════════

  function _resolvePanoramaUrl() {
    if (window.FerrariDevice && window.FerrariDevice.getPanoramaUrl) {
      return window.FerrariDevice.getPanoramaUrl();
    }
    return 'loteo360.jpg';
  }

  function _loadImageSample(url) {
    var srcUrl = url || _resolvePanoramaUrl();
    if (_cachedSample.data && _cachedSample.url === srcUrl) {
      return Promise.resolve(_cachedSample);
    }
    return new Promise(function (resolve, reject) {
      var img = new Image();
      if (/^https?:\/\//i.test(srcUrl) && srcUrl.indexOf(location.origin) !== 0) {
        img.crossOrigin = 'anonymous';
      }
      img.onload = function () {
        try {
          var W = 256, H = 128;
          var cv = document.createElement('canvas');
          cv.width = W;
          cv.height = H;
          var ctx = cv.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(img, 0, 0, W, H);
          var imgData = ctx.getImageData(0, 0, W, H).data;
          _cachedSample = { url: srcUrl, data: imgData, w: W, h: H };
          resolve(_cachedSample);
        } catch (err) {
          reject(err);
        }
      };
      img.onerror = function () {
        reject(new Error('No se pudo analizar ' + srcUrl));
      };
      img.src = srcUrl;
    });
  }

  function _analyzePixels(sample) {
    var d = sample.data, W = sample.w, H = sample.h;
    var n = W * H;
    var lumaGrid = new Float32Array(n);

    var blown = 0, glare = 0, shadow = 0;
    var sumL = 0, sumSat = 0, gSumR = 0, gSumB = 0, gCnt = 0;
    var greenPix = 0, skyPix = 0, hazeSum = 0, hazeCnt = 0;

    for (var y = 0; y < H; y++) {
      // Ponderar por cos(latitud) aproximada o mantener equirectangular lineal
      for (var x = 0; x < W; x++) {
        var idx = (y * W + x) * 4;
        var r = d[idx] / 255;
        var g = d[idx + 1] / 255;
        var b = d[idx + 2] / 255;
        var luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        var mx = Math.max(r, g, b), mn = Math.min(r, g, b);
        var sat = mx > 0.005 ? (mx - mn) / mx : 0;

        lumaGrid[y * W + x] = luma;
        sumL += luma;
        sumSat += sat;
        if (y >= H * 0.50) {
          gSumR += r;
          gSumB += b;
          gCnt++;
        }

        if (luma > 0.85) blown++;
        if (luma > 0.72 && sat < 0.22) glare++;
        if (luma < 0.20) shadow++;
        if (g > r * 1.02 && g > b * 1.05 && luma < 0.80) greenPix++;
        if (b > r * 1.06 && y < H * 0.56) skyPix++;
        if (y > H * 0.25 && y < H * 0.65 && luma > 0.35 && luma < 0.82) {
          hazeSum += mn;
          hazeCnt++;
        }
      }
    }

    // Buscar el centroide suavizado 7x5 de luminancia solar en la mitad superior (pitch > -14°)
    var maxRow = Math.min(H - 3, Math.floor(H * 0.58));
    var bestScore = -1, bestX = W >> 1, bestY = H >> 2;
    for (var sy = 2; sy < maxRow; sy++) {
      for (var sx = 0; sx < W; sx++) {
        var acc = 0;
        for (var dy = -2; dy <= 2; dy++) {
          var rowOff = (sy + dy) * W;
          for (var dx = -3; dx <= 3; dx++) {
            var xx = (sx + dx + W) % W;
            var lv = lumaGrid[rowOff + xx];
            acc += lv * lv;
          }
        }
        if (acc > bestScore) {
          bestScore = acc;
          bestX = sx;
          bestY = sy;
        }
      }
    }

    var peakNorm = bestScore / 35; // media cuadrática
    // Afinar centroide sub-píxel alrededor del pico (radio 6x5)
    var wSum = 0, xVec = 0, zVec = 0, ySum = 0;
    for (var dy2 = -4; dy2 <= 4; dy2++) {
      var ry = _clamp(bestY + dy2, 0, maxRow);
      for (var dx2 = -6; dx2 <= 6; dx2++) {
        var rx = (bestX + dx2 + W) % W;
        var lw = Math.max(0, lumaGrid[ry * W + rx] - 0.55);
        if (lw > 0) {
          var wt = lw * lw;
          var ang = (rx / W - 0.5) * Math.PI * 2;
          xVec += Math.sin(ang) * wt;
          zVec += Math.cos(ang) * wt;
          ySum += ry * wt;
          wSum += wt;
        }
      }
    }
    var sunYaw = wSum > 0.001
      ? Math.atan2(xVec, zVec) * 180 / Math.PI
      : ((bestX / W - 0.5) * 360);
    var sunPitch = wSum > 0.001
      ? (0.5 - (ySum / wSum) / H) * 180
      : ((0.5 - bestY / H) * 180);

    var blownPct = (blown / n) * 100;
    var glarePct = (glare / n) * 100;
    var shadowPct = (shadow / n) * 100;
    var meanLuma = sumL / n;
    var meanSat = sumSat / n;
    var hazeFloor = hazeCnt > 0 ? hazeSum / hazeCnt : 0.25;
    var warmCast = gCnt > 0 ? (gSumR - gSumB) / gCnt : 0;

    return {
      sunYaw: Math.round(_wrapYaw(sunYaw) * 10) / 10,
      sunPitch: Math.round(_clamp(sunPitch, -14, 88) * 10) / 10,
      sunStrength: Math.round(Math.sqrt(Math.max(0, peakNorm)) * 100),
      blownPct: Math.round(blownPct * 10) / 10,
      glarePct: Math.round(glarePct * 10) / 10,
      shadowPct: Math.round(shadowPct * 10) / 10,
      meanLuma: Math.round(meanLuma * 100),
      meanSat: Math.round(meanSat * 100),
      hazeIndex: Math.round(hazeFloor * 100),
      warmCast: Math.round(warmCast * 1000) / 1000,
      greenPct: Math.round((greenPix / n) * 1000) / 10,
      skyPct: Math.round((skyPix / n) * 1000) / 10
    };
  }

  function computeAutoCalibration(stats) {
    var blown = stats.blownPct || 0;
    var glare = stats.glarePct || 0;
    var sh = stats.shadowPct || 0;
    var meanL = (stats.meanLuma || 50) / 100;
    var meanS = (stats.meanSat || 25) / 100;
    var haze = (stats.hazeIndex || 25) / 100;
    var sunStr = (stats.sunStrength || 60) / 100;

    var highFactor = _clamp((blown * 1.4 + glare * 0.75 + Math.max(0, sunStr - 0.72) * 28) / 20, 0.25, 1.0);
    var overcast = sunStr < 0.78 && blown < 2.0 && meanL < 0.46;

    var glareCut = _clamp(0.32 + highFactor * 0.48, 0.30, 0.82);
    var highlights = _clamp(0.28 + highFactor * 0.40, 0.26, 0.72);
    var sunPower = overcast
      ? _clamp(0.14 + (0.46 - meanL) * 0.45, 0.10, 0.26)
      : -_clamp(0.34 + Math.max(0, sunStr - 0.62) * 1.15 + blown * 0.015, 0.34, 0.82);

    var shadows = _clamp(0.18 + (sh / 35) * 0.34, 0.18, 0.50);
    var dehaze = _clamp(0.16 + Math.max(0, haze - 0.18) * 0.70, 0.16, 0.42);
    var vibrance = _clamp(0.20 + Math.max(0, 0.48 - meanS) * 0.70, 0.18, 0.40);
    var foliage = _clamp(0.24 + (stats.greenPct > 6 ? 0.14 : 0.06), 0.20, 0.40);
    var skyBoost = _clamp(0.18 + (blown > 4 ? 0.14 : 0.06), 0.16, 0.34);
    var warmth = _clamp(Math.round(-(stats.warmCast || 0) * 18 + (overcast ? 4 : 2)), -4, 6);
    var brightness = _clamp(1.0 + (0.48 - meanL) * 0.18, 0.94, 1.06);

    return _sanitizeState({
      brightness: Math.round(brightness * 100) / 100,
      contrast: 1.04,
      saturate: 1.02,
      warmth: warmth,
      tint: -1,
      highlights: Math.round(highlights * 100) / 100,
      shadows: Math.round(shadows * 100) / 100,
      glareCut: Math.round(glareCut * 100) / 100,
      sunPower: Math.round(sunPower * 100) / 100,
      sunYaw: stats.sunYaw,
      sunPitch: stats.sunPitch,
      sunSpread: blown > 8 || sunStr > 0.9 ? 44 : 38,
      dehaze: Math.round(dehaze * 100) / 100,
      vibrance: Math.round(vibrance * 100) / 100,
      foliage: Math.round(foliage * 100) / 100,
      skyBoost: Math.round(skyBoost * 100) / 100,
      filmic: 0.26,
      vignette: 0.03,
      preset: 'auto'
    });
  }

  function analyzePanorama(url) {
    return _loadImageSample(url).then(function (sample) {
      var stats = _analyzePixels(sample);
      _lastAnalysis = stats;
      return stats;
    });
  }

  function autoCalibrate(url) {
    return analyzePanorama(url).then(function (stats) {
      var next = computeAutoCalibration(stats);
      apply(next);
      saveLocal();
      _notifyHostState();
      if (window.FerrariUI && window.FerrariUI.showToast) {
        window.FerrariUI.showToast(
          'Auto-Armonía lista · Sol detectado (' + stats.sunYaw + '°, ' + stats.sunPitch + '°), sobreexposición ' + stats.blownPct + '%',
          'success'
        );
      }
      return { state: getState(), analysis: stats };
    });
  }

  // ═════════════════════════════════════════════════════════════════════════
  //  ESTADO, APLICACIÓN Y UI LOCAL
  // ═════════════════════════════════════════════════════════════════════════

  function getState() {
    return Object.assign({}, _state);
  }

  function apply(nextState, opts) {
    if (nextState) {
      _state = _sanitizeState(nextState, !!(opts && opts.preserveSun));
    } else {
      _state = _sanitizeState(_state);
    }
    if (opts && opts.fromPreview) _previewLocked = true;

    // Limpiar posible CSS filter heredado para no duplicar procesamiento fuera de GPU
    var root = document.getElementById('pannellum-viewer');
    if (root) {
      root.style.setProperty('--kpk-tone-filter', 'none');
      root.classList.remove('kpk-tone-active');
    }
    var vig = document.getElementById('kpk-tone-vignette');
    if (vig) vig.style.display = 'none';

    _scheduleRedraw();
    _syncSliders();
    if (!(opts && opts.silentHost)) _notifyHostState();
  }

  function setSplit(ratio) {
    if (ratio == null || ratio < 0) _splitRatio = -1;
    else _splitRatio = _clamp(Number(ratio), 0, 1);
    _scheduleRedraw();
    _syncCompareUI();
  }

  function setBypassOriginal(on) {
    _bypassOriginal = !!on;
    _scheduleRedraw();
    _syncCompareUI();
  }

  function setSunPosition(yawDeg, pitchDeg) {
    _state.sunYaw = _wrapYaw(yawDeg);
    _state.sunPitch = _clamp(_finiteOr(pitchDeg, 32), -20, 90);
    if (Math.abs(_state.sunPower) < 0.05) {
      _state.sunPower = -0.58;
      if (_state.glareCut < 0.25) _state.glareCut = 0.62;
    }
    apply(_state);
    saveLocal();
    _notifyHostState();
  }

  function startSunPick(onDone) {
    var root = document.getElementById('pannellum-viewer');
    var viewer = window.Ferrari && window.Ferrari.viewer;
    if (!root || !viewer || !viewer.mouseEventToCoords) {
      if (window.FerrariUI && window.FerrariUI.showToast) {
        window.FerrariUI.showToast('Espera a que cargue la vista 360° para marcar el sol.', 'info');
      }
      return;
    }
    _pickingSun = true;
    root.style.cursor = 'crosshair';
    if (window.FerrariUI && window.FerrariUI.showToast) {
      window.FerrariUI.showToast('Haz clic sobre el sol o reflejo más fuerte en el 360°', 'info');
    }

    var handler = function (e) {
      if (!_pickingSun) return;
      e.preventDefault();
      e.stopPropagation();
      _pickingSun = false;
      root.style.cursor = '';
      root.removeEventListener('click', handler, true);

      try {
        var coords = viewer.mouseEventToCoords(e);
        if (coords && coords.length >= 2) {
          var pDeg = Math.round(coords[0] * 10) / 10;
          var yDeg = Math.round(_wrapYaw(coords[1]) * 10) / 10;
          setSunPosition(yDeg, pDeg);
          if (window.FerrariUI && window.FerrariUI.showToast) {
            window.FerrariUI.showToast('Sol fijado en Yaw ' + yDeg + '° · Pitch ' + pDeg + '°', 'success');
          }
          if (typeof onDone === 'function') onDone({ sunYaw: yDeg, sunPitch: pDeg });
        }
      } catch (err) {}
    };
    root.addEventListener('click', handler, true);
  }

  function saveLocal() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(_state));
    } catch (e) {}
  }

  function loadLocal() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function applySaved() {
    if (_previewLocked) return;
    var saved = loadLocal();
    if (!saved) {
      try {
        var pack = JSON.parse(localStorage.getItem('ferrari360_datos') || '{}');
        if (pack && pack.tone) saved = pack.tone;
      } catch (e) {}
    }
    apply(saved || DEFAULTS, { silentHost: true });
  }

  function toJSON() {
    return getState();
  }

  function fromJSON(obj, opts) {
    if (!obj || typeof obj !== 'object') return;
    if (_previewLocked && opts && opts.remote) return;
    apply(obj, { silentHost: true });
    saveLocal();
  }

  function applyPreset(id) {
    var preset = PRESETS[id] || PRESETS.natural;
    var preserveSun = id !== 'natural' && id !== 'reset' &&
      (Math.abs(_state.sunYaw) > 0.1 || Math.abs(_state.sunPitch - 32) > 0.1);
    apply(preset, { preserveSun: preserveSun });
    saveLocal();
    if (window.FerrariUI && window.FerrariUI.showToast && id !== 'natural' && id !== 'reset') {
      window.FerrariUI.showToast('Look "' + id + '" aplicado en GPU 60 FPS.', 'success');
    }
  }

  var SLIDER_MAP = [
    { id: 'tone-glare', key: 'glareCut', scale: 100, fmt: function (v) { return Math.round(v * 100) + '%'; } },
    { id: 'tone-sun-power', key: 'sunPower', scale: 100, fmt: function (v) { var n = Math.round(v * 100); return (n > 0 ? '+' : '') + n + '%'; } },
    { id: 'tone-sun-spread', key: 'sunSpread', scale: 1, fmt: function (v) { return Math.round(v) + '°'; } },
    { id: 'tone-highlights', key: 'highlights', scale: 100, fmt: function (v) { return Math.round(v * 100) + '%'; } },
    { id: 'tone-shadows', key: 'shadows', scale: 100, fmt: function (v) { return Math.round(v * 100) + '%'; } },
    { id: 'tone-dehaze', key: 'dehaze', scale: 100, fmt: function (v) { return Math.round(v * 100) + '%'; } },
    { id: 'tone-brightness', key: 'brightness', scale: 100, fmt: function (v) { return Math.round(v * 100) + '%'; } },
    { id: 'tone-contrast', key: 'contrast', scale: 100, fmt: function (v) { return Math.round(v * 100) + '%'; } },
    { id: 'tone-vibrance', key: 'vibrance', scale: 100, fmt: function (v) { var n = Math.round(v * 100); return (n > 0 ? '+' : '') + n + '%'; } },
    { id: 'tone-foliage', key: 'foliage', scale: 100, fmt: function (v) { var n = Math.round(v * 100); return (n > 0 ? '+' : '') + n + '%'; } },
    { id: 'tone-sky', key: 'skyBoost', scale: 100, fmt: function (v) { var n = Math.round(v * 100); return (n > 0 ? '+' : '') + n + '%'; } },
    { id: 'tone-saturate', key: 'saturate', scale: 100, fmt: function (v) { return Math.round(v * 100) + '%'; } },
    { id: 'tone-warmth', key: 'warmth', scale: 1, fmt: function (v) { var n = Math.round(v); return (n > 0 ? '+' : '') + n; } },
    { id: 'tone-tint', key: 'tint', scale: 1, fmt: function (v) { var n = Math.round(v); return (n > 0 ? '+' : '') + n; } },
    { id: 'tone-filmic', key: 'filmic', scale: 100, fmt: function (v) { return Math.round(v * 100) + '%'; } },
    { id: 'tone-vignette', key: 'vignette', scale: 100, fmt: function (v) { return Math.round(v * 100) + '%'; } }
  ];

  function _readSlidersIntoState() {
    var patch = { preset: 'custom' };
    SLIDER_MAP.forEach(function (row) {
      var el = document.getElementById(row.id);
      if (!el) return;
      patch[row.key] = parseFloat(el.value) / row.scale;
    });
    _state = _sanitizeState(Object.assign({}, _state, patch));
  }

  function _syncSliders() {
    SLIDER_MAP.forEach(function (row) {
      var el = document.getElementById(row.id);
      var lbl = document.getElementById(row.id + '-val');
      var val = _state[row.key];
      if (el && document.activeElement !== el) el.value = String(Math.round(val * row.scale));
      if (lbl) lbl.textContent = row.fmt(val);
    });
    document.querySelectorAll('[data-tone-preset]').forEach(function (btn) {
      btn.classList.toggle('is-on', btn.getAttribute('data-tone-preset') === _state.preset);
    });
    var sunLbl = document.getElementById('tone-sun-coords');
    if (sunLbl) {
      sunLbl.textContent = 'Sol: ' + _state.sunYaw.toFixed(0) + '° / ' + _state.sunPitch.toFixed(0) + '°';
    }
  }

  function _syncCompareUI() {
    var splitBtn = document.getElementById('tone-split-btn');
    var splitRange = document.getElementById('tone-split-range');
    var bypassBtn = document.getElementById('tone-bypass-btn');
    if (splitBtn) splitBtn.classList.toggle('is-on', _splitRatio >= 0);
    if (splitRange) {
      splitRange.style.display = _splitRatio >= 0 ? 'block' : 'none';
      if (_splitRatio >= 0 && document.activeElement !== splitRange) {
        splitRange.value = String(Math.round(_splitRatio * 100));
      }
    }
    if (bypassBtn) bypassBtn.classList.toggle('is-on', _bypassOriginal);
  }

  function _showPanel(show) {
    var panel = document.getElementById('tone-look-panel');
    if (!panel) return;
    panel.style.display = show ? 'block' : 'none';
    if (show) {
      setTimeout(function () {
        try { panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch (e) {}
      }, 40);
    }
  }

  function activate() {
    window.FerrariTools && window.FerrariTools.deactivateAllTools();
    _active = true;
    window.currentTool = 'tone';
    _showPanel(true);
    apply(_state);
    _syncCompareUI();
    window.FerrariHUD && window.FerrariHUD.showDraw('tone');
    window.FerrariUI && window.FerrariUI.showToast('Estudio Solar & Color 360° activo (WebGL GPU).', 'info');
  }

  function deactivate() {
    if (!_active) return;
    _active = false;
    _pickingSun = false;
    setBypassOriginal(false);
    _showPanel(false);
    window.FerrariHUD && window.FerrariHUD.hideDraw();
  }

  function isActive() { return _active; }

  function _notifyHostState() {
    if (window.parent && window.parent !== window) {
      try {
        window.parent.postMessage({
          type: 'kpk:tone-state',
          tone: getState(),
          analysis: _lastAnalysis,
          splitRatio: _splitRatio,
          bypassOriginal: _bypassOriginal
        }, '*');
      } catch (e) {}
    }
  }

  function _bindMessageBridge() {
    window.addEventListener('message', function (ev) {
      var msg = ev && ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'kpk:tone-apply' && msg.tone) {
        apply(msg.tone, { fromPreview: true, silentHost: true });
        if (msg.saveLocal) saveLocal();
      } else if (msg.type === 'kpk:tone-split') {
        setSplit(msg.ratio);
      } else if (msg.type === 'kpk:tone-bypass') {
        setBypassOriginal(!!msg.bypass);
      } else if (msg.type === 'kpk:tone-auto') {
        _previewLocked = true;
        autoCalibrate().catch(function () {});
      } else if (msg.type === 'kpk:tone-pick-sun') {
        startSunPick(function () {
          _notifyHostState();
        });
      } else if (msg.type === 'kpk:tone-query') {
        _notifyHostState();
      } else if (msg.type === 'kpk:tone-lookat-sun') {
        var v = window.Ferrari && window.Ferrari.viewer;
        if (v && v.lookAt) v.lookAt(_state.sunPitch, _state.sunYaw, Math.min(95, v.getHfov() || 90), 650);
      }
    });
  }

  function bindEvents() {
    if (_bound) return;
    _bound = true;

    SLIDER_MAP.forEach(function (row) {
      var el = document.getElementById(row.id);
      if (!el) return;
      el.addEventListener('input', function () {
        _readSlidersIntoState();
        apply(_state);
        saveLocal();
      });
    });

    document.querySelectorAll('[data-tone-preset]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        applyPreset(btn.getAttribute('data-tone-preset'));
      });
    });

    var autoBtn = document.getElementById('tone-auto-btn');
    if (autoBtn) {
      autoBtn.addEventListener('click', function () {
        autoBtn.disabled = true;
        autoCalibrate().finally(function () { autoBtn.disabled = false; });
      });
    }

    var pickBtn = document.getElementById('tone-pick-sun-btn');
    if (pickBtn) {
      pickBtn.addEventListener('click', function () { startSunPick(); });
    }

    var splitBtn = document.getElementById('tone-split-btn');
    if (splitBtn) {
      splitBtn.addEventListener('click', function () {
        setSplit(_splitRatio >= 0 ? -1 : 0.5);
      });
    }

    var splitRange = document.getElementById('tone-split-range');
    if (splitRange) {
      splitRange.addEventListener('input', function () {
        setSplit(parseFloat(splitRange.value) / 100);
      });
    }

    var bypassBtn = document.getElementById('tone-bypass-btn');
    if (bypassBtn) {
      bypassBtn.addEventListener('click', function () {
        setBypassOriginal(!_bypassOriginal);
      });
    }

    var resetBtn = document.getElementById('tone-reset-btn');
    if (resetBtn) {
      resetBtn.addEventListener('click', function () {
        setSplit(-1);
        setBypassOriginal(false);
        applyPreset('reset');
      });
    }
  }

  function _boot() {
    _installWebGLHook();
    _bindMessageBridge();
    if (window.location.search.indexOf('tonePreview=1') !== -1) {
      document.body.classList.add('kpk-tone-preview');
    }
    applySaved();
    _notifyHostState();
  }

  _installWebGLHook();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _boot, { once: true });
  } else {
    _boot();
  }

  window.FerrariTone = {
    STORAGE_KEY: STORAGE_KEY,
    DEFAULTS: DEFAULTS,
    PRESETS: PRESETS,
    activate: activate,
    deactivate: deactivate,
    isActive: isActive,
    bindEvents: bindEvents,
    apply: apply,
    applySaved: applySaved,
    applyPreset: applyPreset,
    autoCalibrate: autoCalibrate,
    analyzePanorama: analyzePanorama,
    computeAutoCalibration: computeAutoCalibration,
    setSunPosition: setSunPosition,
    startSunPick: startSunPick,
    setSplit: setSplit,
    setBypassOriginal: setBypassOriginal,
    getState: getState,
    getLastAnalysis: function () { return _lastAnalysis; },
    toJSON: toJSON,
    fromJSON: fromJSON,
    saveLocal: saveLocal,
    _patchFragmentShader: _patchFragmentShader
  };

  console.log('[Ferrari/Tone] ✓ Estudio Solar & Color WebGL v2 cargado');
})();
