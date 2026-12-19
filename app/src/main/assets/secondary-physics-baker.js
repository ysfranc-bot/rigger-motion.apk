/*!
 * secondary-physics-baker.js  v1.0.0   [TUGAS#9 SELESAI]
 * Addon terisolasi untuk window.SecondaryPhysics (secondary-physics.js).
 * Kompatibel Three.js r128-r130 (tanpa colorSpace / API r150+). Offline penuh, tanpa CDN.
 *
 * Fitur:
 *   1. bakeToAnimationClip(options)  simulasi deterministik (fixedDelta = 1/fps) -> THREE.AnimationClip
 *      - sumber gerak dasar: klip aktif (AnimationMixer/AnimationAction/clip/clipName) ATAU durasi kustom (+ driver opsional)
 *      - pre-roll 0.5 dtk sebelum frame 0 + blend akhir -> loop mulus
 *      - track <bone.name>.quaternion untuk tiap Spring Bone aktif, digabung dengan track asli (tanpa duplikat)
 *   2. sanitizeClip(clip)            buang NaN/Infinity, normalisasi kuaternion, perbaiki waktu; hasil disimpan ke root.animations
 *   3. exportBakedGLB(filename)      THREE.GLTFExporter {binary:true, animations}, pose bersih, unduh otomatis
 *   4. Panel "Bake & Export GLB" otomatis muncul di panel UI SecondaryPhysics (durasi, FPS, progres, preview, ekspor)
 *   5. try/catch + pesan jelas (mis. GLTFExporter belum dimuat) dan dispose() untuk membersihkan buffer sementara
 *
 * Tidak mengubah secondary-physics.js, index.html (selain 1 tag <script>), maupun sistem animasi yang berjalan.
 * Hanya memakai API publik SecondaryPhysics: instance, update, beginExport/endExport, resetPose, resetState, setEnabled, listBones.
 *
 * CONTOH PEMASANGAN
 *   <script src="secondary-physics.js"></script>
 *   <script src="secondary-physics-baker.js"></script>      // dimuat SETELAH secondary-physics.js
 *   // 1) karakter + fisika sudah terpasang (hook RS_HOOKS memanggil SecondaryPhysics.attachToCharacter(root))
 *   // 2) (opsional) hubungkan mixer studio:  SecondaryPhysicsBaker.setMixer(mixer);
 *   // 3) bake dari klip aktif Walk, 60 FPS:
 *   //      const r = await SecondaryPhysics.baker.bakeToAnimationClip({ clipName: 'Walk', fps: 60 });
 *   //      // r.clip = 'Walk_BakedPhysics'  (sudah masuk characterRoot.animations)
 *   // 4) uji tanpa fisika real-time:   SecondaryPhysicsBaker.previewBakedClip();  ...  SecondaryPhysicsBaker.stopPreview();
 *   // 5) ekspor:                       await SecondaryPhysicsBaker.exportBakedGLB('karakter_baked.glb');
 */
(function (root, factory) {
  'use strict';
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && typeof root === 'object') {
    root.SecondaryPhysicsBaker = api;
    try { api.install(); } catch (e) { if (typeof console !== 'undefined') console.warn('[secondary-physics-baker] install gagal:', e); }
  }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function (root) {
  'use strict';

  var VERSION = '1.0.0';
  var SUFFIX = '_BakedPhysics';
  var DEFAULT_WARMUP = 0.5;      // detik pre-roll
  var DEFAULT_BLEND = 0.25;      // detik blend akhir untuk loop mulus
  var RESERVED_RE = /[\[\]\.:\/]/;   // karakter terlarang pada nama node track (PropertyBinding)

  var state = {
    clips: [],            // klip hasil bake (sudah disanitasi)
    clipRoot: null,       // root karakter pemilik klip
    last: null,           // laporan bake terakhir
    busy: false,
    cancel: false,
    mixer: null,          // mixer studio (opsional, lewat setMixer)
    preview: null,        // sesi preview aktif
    tmp: null,            // buffer sementara bake (dibersihkan di finally / dispose)
    unlock: null,         // fungsi pelepas kunci loop real-time
    ui: { settings: { duration: 3, fps: 30, source: '', loop: true, filename: '' }, msg: '', msgErr: false, el: null, progress: -1 },
    wrapped: null,        // {proto, orig, fn} pembungkus Engine.prototype._refreshUI
    watcher: null,
    installed: false
  };

  // ------------------------------------------------------------------ util
  function warn() { if (typeof console !== 'undefined') console.warn.apply(console, ['[secondary-physics-baker]'].concat([].slice.call(arguments))); }
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function num(v, d) { v = +v; return isFinite(v) ? v : d; }
  function mod(a, b) { return ((a % b) + b) % b; }
  function smooth(x) { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); }
  function T() {
    var TH = root && root.THREE;
    if (!TH) throw new Error('THREE belum dimuat (window.THREE tidak ditemukan). Muat three.js r130 lokal sebelum modul ini dipakai.');
    return TH;
  }
  function getSP() { return (root && root.SecondaryPhysics) || null; }
  function nextTick() { return new Promise(function (r) { setTimeout(r, 0); }); }
  function now() { return (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(); }
  function bname(b) { return String(b && b.name || ''); }

  function getEngine(options) {
    var SP = getSP();
    var e = (options && options.engine) || (SP && SP.instance) || null;
    if (!e || e.disposed) throw new Error('SecondaryPhysics belum aktif. Jalankan SecondaryPhysics.attachToCharacter(characterRoot) terlebih dahulu.');
    if (!e.root) throw new Error('Belum ada karakter terpasang pada SecondaryPhysics (attachToCharacter belum dipanggil / karakter terlepas).');
    return e;
  }

  // snapshot / pulihkan seluruh transform di bawah root (bone, grup, mesh)
  function snapshot(rootObj) {
    var list = [];
    rootObj.traverse(function (o) { list.push({ o: o, p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.clone() }); });
    return list;
  }
  function restore(list) {
    if (!list) return;
    for (var i = 0; i < list.length; i++) { var e = list[i]; e.o.position.copy(e.p); e.o.quaternion.copy(e.q); e.o.scale.copy(e.s); }
  }

  // Spring bone aktif = bone yang punya kategori fisika + aktif (listBones() sejajar dengan engine.bones)
  function resolveActiveBones(engine, warnings) {
    var list = engine.listBones ? engine.listBones() : [];
    var bones = Array.isArray(engine.bones) ? engine.bones : [];
    var out = [], seen = {}, i, b, nm, nameCount = {};
    if (bones.length && list.length === bones.length) {
      bones.forEach(function (x) { nameCount[bname(x)] = (nameCount[bname(x)] || 0) + 1; });
      for (i = 0; i < list.length; i++) {
        if (!(list[i].category && list[i].enabled)) continue;
        b = bones[i]; nm = bname(b);
        if (!nm) { warnings.push('Spring bone tanpa nama dilewati'); continue; }
        if (RESERVED_RE.test(nm)) { warnings.push('Nama bone mengandung karakter terlarang ([ ] . : /) dan dilewati: ' + nm); continue; }
        if (nameCount[nm] > 1 || seen[nm]) { warnings.push('Nama bone ganda dilewati (track tidak bisa unik): ' + nm); continue; }
        seen[nm] = 1; out.push(b);
      }
    } else if (engine.nodes) {
      engine.nodes.forEach(function (n) {
        var bb = n.bone, nn = bname(bb);
        if (!nn || RESERVED_RE.test(nn) || seen[nn]) return;
        seen[nn] = 1; out.push(bb);
      });
    }
    return out;
  }

  function findActiveAction(mixer) {
    try {
      var acts = mixer && mixer._actions;
      if (!acts) return null;
      for (var i = 0; i < acts.length; i++) if (acts[i].isRunning && acts[i].isRunning()) return acts[i];
      for (var j = 0; j < acts.length; j++) if (acts[j].enabled && !acts[j].paused) return acts[j];
    } catch (e) { warn('gagal membaca aksi aktif mixer:', e); }
    return null;
  }

  function isClip(c) { return !!c && Array.isArray(c.tracks) && typeof c.duration === 'number'; }

  function resolveBaseClip(options, rootObj) {
    var TH = T(), c = null;
    if (isClip(options.clip)) return options.clip;
    if (options.action && typeof options.action.getClip === 'function') return options.action.getClip();
    if (options.clipName) {
      var pools = [options.clips, rootObj && rootObj.animations];
      for (var i = 0; i < pools.length && !c; i++) if (Array.isArray(pools[i])) c = TH.AnimationClip.findByName(pools[i], options.clipName);
      if (!c) throw new Error('Klip dasar "' + options.clipName + '" tidak ditemukan di options.clips / characterRoot.animations.');
      return c;
    }
    var mx = options.mixer || state.mixer;
    if (mx && options.useActiveClip !== false && !options.driver) {
      var a = findActiveAction(mx);
      if (a) return a.getClip();
    }
    return null;
  }

  function trackNode(name) { var TH = T(); try { return TH.PropertyBinding.parseTrackName(name); } catch (e) { return null; } }

  // ------------------------------------------------------------------ sanitasi
  function isCubic(tr) { return !!(tr.createInterpolant && tr.createInterpolant.isInterpolantFactoryMethodGLTFCubicSpline); }

  function cloneTrack(tr) { return tr.clone ? tr.clone() : tr; }

  // kembalikan track bersih (atau null bila tidak bisa diselamatkan); rep mencatat perbaikan
  function sanitizeTrack(tr, rep) {
    var TH = T(), name = tr.name, times = tr.times, values = tr.values;
    if (!times || !values || !times.length) { rep.dropped.push(name + ' (kosong)'); return null; }
    if (isCubic(tr)) {   // spline glTF: struktur khusus, hanya cek angka hingga
      for (var c = 0; c < values.length; c++) if (!isFinite(values[c])) { rep.dropped.push(name + ' (NaN pada cubic-spline)'); return null; }
      return cloneTrack(tr);
    }
    if (tr.ValueBufferType !== Float32Array && tr.ValueBufferType !== Float64Array) return cloneTrack(tr);   // boolean/string: lewati
    var n = times.length, size = values.length / n;
    if (size !== Math.floor(size) || size < 1) { rep.dropped.push(name + ' (panjang values tidak cocok dengan times)'); return null; }
    var isQ = tr instanceof TH.QuaternionKeyframeTrack || /\.quaternion$/.test(name);
    var fallback = /\.scale$/.test(name) ? 1 : 0;
    var keepT = [], keepV = [], last = -Infinity, k, j, prev = null;
    var q = new TH.Quaternion();
    for (k = 0; k < n; k++) {
      var t = times[k];
      if (!isFinite(t)) { rep.droppedKeys++; continue; }
      if (t <= last) { rep.droppedKeys++; continue; }      // waktu harus naik ketat
      var row = [];
      for (j = 0; j < size; j++) row.push(values[k * size + j]);
      var bad = false;
      for (j = 0; j < size; j++) if (!isFinite(row[j])) bad = true;
      if (bad) {
        rep.nanFixed++;
        row = prev ? prev.slice() : (isQ ? [0, 0, 0, 1] : row.map(function () { return fallback; }));
      }
      if (isQ && size === 4) {
        q.set(row[0], row[1], row[2], row[3]);
        var len = q.length();
        if (Math.abs(len - 1) > 1e-6) rep.normalized++;
        q.normalize();
        if (prev && (q.x * prev[0] + q.y * prev[1] + q.z * prev[2] + q.w * prev[3]) < 0) { q.x = -q.x; q.y = -q.y; q.z = -q.z; q.w = -q.w; }   // jalur terpendek
        row = [q.x, q.y, q.z, q.w];
      }
      keepT.push(t); keepV.push(row); prev = row; last = t;
    }
    if (!keepT.length) { rep.dropped.push(name + ' (tidak ada keyframe valid)'); return null; }
    var nt = new Float32Array(keepT.length), nv = new Float32Array(keepT.length * size);
    for (k = 0; k < keepT.length; k++) { nt[k] = keepT[k]; for (j = 0; j < size; j++) nv[k * size + j] = keepV[k][j]; }
    var out = new tr.constructor(name, nt, nv);
    var interp = tr.getInterpolation ? tr.getInterpolation() : undefined;
    if (interp !== undefined && out.setInterpolation) out.setInterpolation(interp);
    return out;
  }

  // sanitizeClip(clip) -> { clip, report }  (clip asli tidak diubah)
  function sanitizeClip(clip) {
    var TH = T();
    if (!isClip(clip)) throw new Error('sanitizeClip: argumen bukan THREE.AnimationClip.');
    var rep = { nanFixed: 0, normalized: 0, droppedKeys: 0, dropped: [], tracks: 0 };
    var tracks = [];
    clip.tracks.forEach(function (tr) { var t = sanitizeTrack(tr, rep); if (t) tracks.push(t); });
    rep.tracks = tracks.length;
    var out = new TH.AnimationClip(clip.name, -1, tracks);   // -1 -> durasi dihitung dari track
    if (tracks.length && !(out.duration > 0) && clip.duration > 0) out.duration = clip.duration;
    return { clip: out, report: rep };
  }

  // validasi track terhadap node yang akan diekspor; GLTFExporter membuang SELURUH klip jika satu track tidak ketemu
  function pruneForExport(clip, exportRoot, warnings) {
    var TH = T(), keep = [], PATHS = { position: 1, quaternion: 1, scale: 1, morphTargetInfluences: 1 };
    clip.tracks.forEach(function (tr) {
      var b = trackNode(tr.name), node = null;
      if (b) { try { node = TH.PropertyBinding.findNode(exportRoot, b.nodeName); } catch (e) { node = null; } }
      if (!b || !node || !PATHS[b.propertyName]) { warnings.push('Track dibuang saat ekspor (node tidak ada di model): ' + tr.name); return; }
      keep.push(tr);
    });
    return new TH.AnimationClip(clip.name, clip.duration, keep);
  }

  // ------------------------------------------------------------------ resample track dasar (durasi kustom)
  function resampleTrack(tr, srcDur, dstDur, fps, warnings) {
    if (isCubic(tr) || (tr.ValueBufferType !== Float32Array && tr.ValueBufferType !== Float64Array)) {
      warnings.push('Track "' + tr.name + '" tidak bisa disesuaikan ke durasi baru, dipakai apa adanya');
      return cloneTrack(tr);
    }
    var n = Math.max(1, Math.round(dstDur * fps)), size = tr.getValueSize(), times = new Float32Array(n + 1), values = new Float32Array((n + 1) * size);
    var it = tr.createInterpolant();
    for (var k = 0; k <= n; k++) {
      var t = k / fps, tt = srcDur > 1e-6 ? mod(t, srcDur) : 0;
      var res = it.evaluate(tt);
      times[k] = t;
      for (var j = 0; j < size; j++) values[k * size + j] = res[j];
    }
    var out = new tr.constructor(tr.name, times, values);
    var interp = tr.getInterpolation ? tr.getInterpolation() : undefined;
    if (interp !== undefined && out.setInterpolation) out.setInterpolation(interp);
    return out;
  }

  // ------------------------------------------------------------------ penyimpanan klip
  function storeClip(clip, rootObj) {
    if (state.clipRoot !== rootObj) { state.clips = []; state.clipRoot = rootObj; }
    var i;
    for (i = state.clips.length - 1; i >= 0; i--) if (state.clips[i].name === clip.name) state.clips.splice(i, 1);
    state.clips.push(clip);
    if (rootObj) {
      if (!Array.isArray(rootObj.animations)) rootObj.animations = [];
      for (i = rootObj.animations.length - 1; i >= 0; i--) if (rootObj.animations[i].name === clip.name) rootObj.animations.splice(i, 1);
      rootObj.animations.push(clip);   // terbaca langsung oleh GLTFExporter & pemutar studio
    }
  }
  function getBakedClips() { return state.clips.slice(); }
  function clearBakedClips() {
    var r = state.clipRoot, names = state.clips.map(function (c) { return c.name; });
    if (r && Array.isArray(r.animations)) r.animations = r.animations.filter(function (c) { return names.indexOf(c.name) < 0; });
    state.clips = []; state.last = null; uiRefresh();
  }

  // kunci loop real-time (tickRig -> SecondaryPhysics.update) selama bake; engine dipanggil langsung oleh baker
  function lockLive() {
    var SP = getSP();
    if (!SP || typeof SP.update !== 'function') return function () {};
    var orig = SP.update, guard = function () {};
    guard.__spbLock = true;
    SP.update = guard;
    return function () { if (SP.update === guard) SP.update = orig; };
  }

  // ------------------------------------------------------------------ BAKE
  async function bakeToAnimationClip(options) {
    options = options || {};
    if (state.busy) throw new Error('Proses bake lain masih berjalan.');
    var TH = T(), engine = getEngine(options), rootObj = options.root || engine.root;
    if (!engine.enabled) throw new Error('Fisika sekunder sedang nonaktif. Aktifkan "Aktifkan fisika" lalu ulangi bake.');
    if (state.preview) stopPreview();

    var warnings = [];
    var baseClip = resolveBaseClip(options, rootObj);
    var fps = clamp(Math.round(num(options.fps, 30)), 5, 120);
    var duration = num(options.duration, 0);
    if (!(duration > 0)) duration = baseClip && baseClip.duration > 0 ? baseClip.duration : 3;
    duration = clamp(duration, 0.1, 120);
    var dt = 1 / fps, N = Math.max(1, Math.round(duration * fps)), D = N * dt;
    var warmFrames = Math.max(0, Math.round(clamp(num(options.warmup, DEFAULT_WARMUP), 0, 5) * fps));
    var wantLoop = options.loop !== false;
    var blendReq = options.loopBlend !== undefined ? num(options.loopBlend, DEFAULT_BLEND) : (options.driver ? 0 : DEFAULT_BLEND);
    var m = wantLoop ? Math.min(warmFrames, Math.round(Math.max(0, blendReq) * fps), Math.floor(N / 2)) : 0;
    var driver = typeof options.driver === 'function' ? options.driver : null;

    var springs = resolveActiveBones(engine, warnings);
    if (!springs.length) throw new Error('Tidak ada Spring Bone aktif untuk di-bake. Aktifkan kategori/bone fisika (mis. Hair, Cloth) di panel SecondaryPhysics.');

    var clipDur = baseClip ? baseClip.duration : 0;
    var staticBase = !!baseClip && !(clipDur > 1e-4);
    if (baseClip && !staticBase && wantLoop && Math.abs(D - Math.round(D / clipDur) * clipDur) > Math.max(dt, 0.02))
      warnings.push('Durasi bake (' + D.toFixed(2) + ' dtk) bukan kelipatan durasi klip dasar (' + clipDur.toFixed(2) + ' dtk): gerak dasar tidak akan loop mulus.');

    var SPapi = getSP(), savedTime = engine.time, token = null, mixer = null, action = null, snap = null;
    var frames = N + 1;
    var tmp = state.tmp = { qa: null, pre: null };
    state.busy = true; state.cancel = false;
    state.unlock = lockLive();
    var total = warmFrames + frames, lastYield = now();
    var onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
    uiProgress(0);
    try {
      // 1) kondisi bersih: buang offset fisika dari pose sebelum direkam
      token = engine.beginExport();
      engine.endExport(token); token = null;
      rootObj.updateMatrixWorld(true);
      snap = snapshot(rootObj);

      if (baseClip && baseClip.tracks.length) {
        mixer = new TH.AnimationMixer(rootObj);
        action = mixer.clipAction(baseClip);
        action.setLoop(TH.LoopRepeat, Infinity);
        action.clampWhenFinished = false; action.enabled = true; action.setEffectiveWeight(1); action.setEffectiveTimeScale(1);
        action.play();
      }

      tmp.qa = springs.map(function () { return new Float32Array(frames * 4); });
      if (m > 0) tmp.pre = springs.map(function () { return new Float32Array((m + 1) * 4); });
      engine.resetState();
      if (typeof engine.time === 'number') engine.time = -warmFrames * dt;

      var bad = 0, step, k, i, off, q;
      for (step = 0; step < total; step++) {
        k = step - warmFrames;
        var tk = k * dt;
        // gerak dasar: mixer (klip) dimajukan deterministik; di frame pertama langsung diposisikan di (-warm) lalu dimajukan tiap dt
        if (mixer) {
          if (staticBase) { action.time = 0; mixer.update(0); }
          else if (step === 0) { action.time = mod(tk, clipDur); mixer.update(0); }
          else { mixer.update(dt); }
        }
        if (driver) driver(tk, dt, k);
        // langkah fisika (dibagi bila fixedDelta melebihi batas engine 0.05 dtk)
        var rem = dt;
        while (rem > 1e-9) { var s = Math.min(rem, 0.04); engine.update(s); rem -= s; }

        if (k >= 0 || (m > 0 && -k <= m)) {
          var arr = k >= 0 ? null : -k;
          for (i = 0; i < springs.length; i++) {
            q = springs[i].quaternion;
            if (!isFinite(q.x + q.y + q.z + q.w)) { bad++; continue; }
            if (arr === null) { off = k * 4; var qa = tmp.qa[i]; qa[off] = q.x; qa[off + 1] = q.y; qa[off + 2] = q.z; qa[off + 3] = q.w; }
            else { off = arr * 4; var pr = tmp.pre[i]; pr[off] = q.x; pr[off + 1] = q.y; pr[off + 2] = q.z; pr[off + 3] = q.w; }
          }
          if (k >= 0) { /* bad frame: nilai awal 0 diperbaiki oleh sanitizeClip */ }
        }
        // time-slicing: UI tetap responsif + progres
        if (now() - lastYield > 12 || step === total - 1) {
          var p = (step + 1) / total;
          if (onProgress) { try { onProgress(p, { frame: k, total: N }); } catch (e) { warn('onProgress galat:', e); } }
          uiProgress(p);
          lastYield = now();
          if (step < total - 1) await nextTick();
          if (state.cancel) { var ce = new Error('Bake dibatalkan pengguna.'); ce.name = 'BakeCancelled'; throw ce; }
          if (engine.disposed || engine.root !== rootObj) throw new Error('Karakter berubah/terlepas saat bake; proses dibatalkan.');
        }
      }
      if (bad) warnings.push(bad + ' nilai kuaternion tidak valid (NaN/Infinity) saat perekaman, diperbaiki oleh sanitasi');

      // 2) pre-roll sebagai frame 'sebelum 0' untuk blend loop: pre[0] = frame 0
      var sq1 = new TH.Quaternion(), sq2 = new TH.Quaternion();
      if (m > 0) {
        for (i = 0; i < springs.length; i++) {
          var qa2 = tmp.qa[i], pre2 = tmp.pre[i];
          pre2[0] = qa2[0]; pre2[1] = qa2[1]; pre2[2] = qa2[2]; pre2[3] = qa2[3];
          for (k = N - m; k <= N; k++) {
            var w = smooth((k - (N - m)) / m), pj = (N - k) * 4;
            sq1.set(qa2[k * 4], qa2[k * 4 + 1], qa2[k * 4 + 2], qa2[k * 4 + 3]);
            sq2.set(pre2[pj], pre2[pj + 1], pre2[pj + 2], pre2[pj + 3]);
            sq1.slerp(sq2, w);
            qa2[k * 4] = sq1.x; qa2[k * 4 + 1] = sq1.y; qa2[k * 4 + 2] = sq1.z; qa2[k * 4 + 3] = sq1.w;
          }
        }
      }

      // 3) track kuaternion hasil fisika (nama: <bone.name>.quaternion)
      var times = new Float32Array(frames);
      for (k = 0; k < frames; k++) times[k] = k * dt;
      var origNames = {};
      if (baseClip) baseClip.tracks.forEach(function (tr) { var b = trackNode(tr.name); if (b && b.propertyName === 'quaternion') origNames[b.nodeName] = true; });
      var bakedTracks = [], bakedBones = [], skippedStatic = 0;
      springs.forEach(function (b, idx) {
        var a = tmp.qa[idx], dev = 0, c;
        for (var f = 1; f < frames; f++) for (c = 0; c < 4; c++) dev = Math.max(dev, Math.abs(a[f * 4 + c] - a[c]));
        if (dev < 1e-6 && !origNames[b.name]) { skippedStatic++; return; }
        bakedTracks.push(new TH.QuaternionKeyframeTrack(b.name + '.quaternion', times, new Float32Array(a)));
        bakedBones.push(b.name);
      });
      if (!bakedTracks.length) throw new Error('Tidak ada gerakan yang terekam (periksa gravitasi/angin/kekakuan atau gunakan klip dasar/driver yang menggerakkan karakter).');
      if (skippedStatic) warnings.push(skippedStatic + ' spring bone diam (tanpa gerak) tidak dibuatkan track');

      // 4) gabungkan dengan track asli klip dasar tanpa duplikat pada bone yang sama
      var bakedSet = {};
      bakedBones.forEach(function (n) { bakedSet[n] = true; });
      var merged = [];
      if (baseClip) {
        var fit = Math.abs(clipDur - D) <= 0.5 * dt + 1e-6;
        baseClip.tracks.forEach(function (tr) {
          var b = trackNode(tr.name);
          if (b && b.propertyName === 'quaternion' && bakedSet[b.nodeName]) return;    // digantikan track hasil bake
          merged.push(fit ? cloneTrack(tr) : resampleTrack(tr, clipDur, D, fps, warnings));
        });
      }
      Array.prototype.push.apply(merged, bakedTracks);

      var outName = options.name || ((baseClip && baseClip.name ? baseClip.name : 'SecondaryPhysics') + SUFFIX);
      var raw = new TH.AnimationClip(outName, D, merged);
      var san = sanitizeClip(raw);                 // bebas NaN/Infinity + kuaternion ternormalisasi
      san.clip.name = outName;
      san.clip.duration = D;
      if (san.report.dropped.length) warnings.push('Track dibuang saat sanitasi: ' + san.report.dropped.join(', '));
      if (san.report.nanFixed) warnings.push(san.report.nanFixed + ' nilai NaN/Infinity diperbaiki');

      storeClip(san.clip, rootObj);
      var result = {
        clip: san.clip, name: outName, frames: frames, fps: fps, duration: D, warmup: warmFrames * dt, loopBlend: m * dt,
        tracks: san.clip.tracks.length, bakedTracks: bakedBones.length, bones: bakedBones, baseClip: baseClip ? baseClip.name : null,
        sanitize: san.report, warnings: warnings
      };
      state.last = result;
      uiMsg('Klip "' + outName + '" siap: ' + frames + ' frame @' + fps + ' FPS, ' + bakedBones.length + ' tulang fisika, ' + result.tracks + ' track total.', false);
      return result;
    } catch (e) {
      if (e && e.name !== 'BakeCancelled') warn('bake gagal:', e);
      uiMsg(e && e.name === 'BakeCancelled' ? 'Bake dibatalkan.' : ('Bake gagal: ' + (e && e.message || e)), true);
      throw e;
    } finally {
      // pulihkan pose bersih & mulai ulang fisika dari kondisi istirahat; bebaskan buffer sementara
      try { if (mixer) { mixer.stopAllAction(); mixer.uncacheRoot(rootObj); if (baseClip) mixer.uncacheClip(baseClip); } } catch (e2) { warn('pembersihan mixer:', e2); }
      try { if (snap) restore(snap); } catch (e3) { warn('pemulihan pose:', e3); }
      try { engine.resetState(); if (typeof savedTime === 'number') engine.time = savedTime; rootObj.updateMatrixWorld(true); } catch (e4) { warn('reset state:', e4); }
      if (token) { try { engine.endExport(token); } catch (_) {} }
      if (state.unlock) { state.unlock(); state.unlock = null; }
      releaseTmp();
      state.busy = false; state.cancel = false;
      uiProgress(-1);
    }
  }

  function releaseTmp() {
    if (state.tmp) { state.tmp.qa = null; state.tmp.pre = null; }
    state.tmp = null;
  }
  function cancelBake() { if (state.busy) state.cancel = true; }

  // ------------------------------------------------------------------ PREVIEW (tanpa fisika real-time)
  function previewBakedClip(clip, options) {
    var TH = T();
    if (state.busy) throw new Error('Tunggu proses bake selesai sebelum preview.');
    var engine = getEngine(options), rootObj = engine.root;
    clip = clip || (state.last && state.last.clip) || state.clips[state.clips.length - 1];
    if (!isClip(clip)) throw new Error('Belum ada klip hasil bake. Jalankan "Bake Physics to Clip" terlebih dahulu.');
    if (state.preview) stopPreview();
    var wasEnabled = !!engine.enabled, snap = snapshot(rootObj);
    if (wasEnabled) engine.setEnabled(false);          // fisika real-time mati: yang tampil murni hasil bake
    var mixer = new TH.AnimationMixer(rootObj), action = mixer.clipAction(clip);
    action.setLoop(TH.LoopRepeat, Infinity); action.play();
    var s = { engine: engine, root: rootObj, mixer: mixer, clip: clip, snap: snap, wasEnabled: wasEnabled, raf: 0, timer: 0, last: now(), stopped: false };
    var tick = function () {
      if (s.stopped) return;
      if (engine.disposed || engine.root !== rootObj) { stopPreview(); return; }
      var t = now(), d = clamp((t - s.last) / 1000, 0, 0.1); s.last = t;
      try { mixer.update(d); } catch (e) { warn('preview galat:', e); stopPreview(); return; }
      schedule();
    };
    var schedule = function () {
      if (typeof requestAnimationFrame === 'function') s.raf = requestAnimationFrame(tick); else s.timer = setTimeout(tick, 16);
    };
    state.preview = s; schedule(); uiRefresh();
    return { stop: stopPreview, clip: clip };
  }
  function stopPreview() {
    var s = state.preview;
    if (!s) return false;
    state.preview = null; s.stopped = true;
    try { if (s.raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(s.raf); if (s.timer) clearTimeout(s.timer); } catch (_) {}
    try { s.mixer.stopAllAction(); s.mixer.uncacheRoot(s.root); s.mixer.uncacheClip(s.clip); } catch (e) { warn('pembersihan preview:', e); }
    try { restore(s.snap); } catch (e2) { warn('pemulihan pose preview:', e2); }
    try { if (s.wasEnabled && !s.engine.disposed) s.engine.setEnabled(true); if (!s.engine.disposed) s.engine.resetState(); s.root.updateMatrixWorld(true); } catch (e3) { warn('pengaktifan fisika:', e3); }
    uiRefresh();
    return true;
  }

  // ------------------------------------------------------------------ EKSPOR GLB
  function inspectGLB(buf) {
    if (!(buf instanceof ArrayBuffer) || buf.byteLength < 20) throw new Error('Hasil ekspor bukan GLB biner yang valid.');
    var dv = new DataView(buf);
    if (dv.getUint32(0, true) !== 0x46546C67) throw new Error('Header GLB tidak valid (magic "glTF" tidak ditemukan).');
    var jsonLen = dv.getUint32(12, true);
    var txt = new TextDecoder('utf-8').decode(new Uint8Array(buf, 20, jsonLen)).replace(/\u0000+$/, '').trim();
    var json = JSON.parse(txt);
    return {
      version: dv.getUint32(4, true), bytes: buf.byteLength, nodes: (json.nodes || []).length, skins: (json.skins || []).length,
      animations: (json.animations || []).map(function (a) { return { name: a.name, channels: (a.channels || []).length }; })
    };
  }

  function safeFileName(name) {
    var n = String(name || '').replace(/[\\/:*?"<>|]+/g, '_').trim();
    if (!n) n = 'character_baked.glb';
    if (!/\.glb$/i.test(n)) n = n.replace(/\.(gltf|glb)$/i, '') + '.glb';
    return n;
  }
  function download(buf, filename) {
    if (typeof document === 'undefined') return false;
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([buf], { type: 'model/gltf-binary' }));
    a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { try { URL.revokeObjectURL(a.href); } catch (_) {} }, 8000);
    return true;
  }

  async function exportBakedGLB(filename, options) {
    options = options || {};
    var TH = T();
    if (typeof TH.GLTFExporter !== 'function') {
      var msg = 'THREE.GLTFExporter belum dimuat. Pastikan GLTFExporter (r130) sudah tersedia sebagai THREE.GLTFExporter sebelum mengekspor.';
      uiMsg(msg, true); throw new Error(msg);
    }
    if (state.busy) throw new Error('Tunggu proses bake selesai sebelum ekspor.');
    var engine = getEngine(options), rootObj = engine.root;
    if (state.preview) stopPreview();
    var clips = (options.clips && options.clips.length ? options.clips : state.clips).filter(isClip);
    if (!clips.length) { var m2 = 'Belum ada klip hasil bake. Jalankan "Bake Physics to Clip" terlebih dahulu.'; uiMsg(m2, true); throw new Error(m2); }
    var exportRoot = options.exportRoot || rootObj;
    var name = safeFileName(filename || state.ui.settings.filename);
    var warnings = [], token = null, snap = null, wasEnabled = !!engine.enabled, visBefore = exportRoot.visible;
    try {
      uiMsg('Mengekspor GLB…', false);
      // pose bersih: fisika dimatikan sementara + resetPose agar tidak ada transformasi ganda
      token = engine.beginExport();
      snap = snapshot(rootObj);
      if (wasEnabled) engine.setEnabled(false);
      engine.resetPose();
      exportRoot.visible = true;
      exportRoot.updateMatrixWorld(true);
      exportRoot.traverse(function (o) { if (o.isSkinnedMesh && o.skeleton) o.skeleton.update(); });

      var prepared = clips.map(function (c) {
        var s = sanitizeClip(c);
        var p = pruneForExport(s.clip, exportRoot, warnings);
        if (!p.tracks.length) throw new Error('Klip "' + c.name + '" tidak memiliki track yang cocok dengan node model yang diekspor.');
        return p;
      });
      var input = options.exportInput || [exportRoot];
      var exporter = new TH.GLTFExporter();
      var opts = { binary: true, animations: prepared, onlyVisible: false, truncateDrawRange: false };
      var buf = await new Promise(function (resolve, reject) {
        try {
          if (exporter.parse.length >= 4) exporter.parse(input, resolve, reject, opts);     // API baru (r150+)
          else exporter.parse(input, resolve, opts);                                        // API r128-r130
        } catch (e) { reject(e); }
      });
      var info = inspectGLB(buf);
      if (!info.animations.length) throw new Error('GLB berhasil dibuat tetapi tidak berisi animasi (GLTFExporter menolak klip). Periksa nama bone/track.');
      var downloaded = options.download === false ? false : download(buf, name);
      var res = { buffer: buf, filename: name, bytes: buf.byteLength, info: info, clips: prepared.map(function (c) { return c.name; }), warnings: warnings, downloaded: downloaded };
      uiMsg('Diekspor: ' + name + ' (' + (buf.byteLength / 1024).toFixed(0) + ' KB · ' + info.animations.length + ' animasi · ' + info.animations.reduce(function (a, b) { return a + b.channels; }, 0) + ' channel).', false);
      return res;
    } catch (e) {
      warn('ekspor gagal:', e);
      uiMsg('Ekspor gagal: ' + (e && e.message || e), true);
      throw e;
    } finally {
      try { exportRoot.visible = visBefore; if (snap) restore(snap); } catch (e1) { warn('pemulihan pose:', e1); }
      try { if (wasEnabled && !engine.disposed) engine.setEnabled(true); } catch (e2) { warn('pengaktifan ulang fisika:', e2); }
      try { if (token) engine.endExport(token); } catch (e3) { warn('endExport:', e3); }
      try { rootObj.updateMatrixWorld(true); } catch (_) {}
    }
  }

  // ------------------------------------------------------------------ UI
  function uiMsg(text, isErr) {
    state.ui.msg = text; state.ui.msgErr = !!isErr;
    var el = state.ui.el;
    if (el && el.msg) { el.msg.textContent = text; el.msg.style.color = isErr ? '#ff8a80' : ''; }
  }
  function uiProgress(p) {
    state.ui.progress = p;
    var el = state.ui.el;
    if (!el) return;
    var on = p >= 0;
    el.barWrap.style.display = on ? '' : 'none'; el.cancel.style.display = on ? '' : 'none';
    el.bar.style.width = (on ? Math.round(p * 100) : 0) + '%';
    el.pct.textContent = on ? ('Merekam… ' + Math.round(p * 100) + '%') : '';
    [el.bake, el.prev, el.exp, el.dur, el.fps, el.src, el.loop, el.name].forEach(function (c) { if (c) c.disabled = on; });
    if (!on) uiRefresh();
  }
  function uiRefresh() {
    var el = state.ui.el;
    if (!el || state.busy) return;
    var has = state.clips.length > 0;
    el.prev.disabled = !has; el.exp.disabled = !has;
    el.prev.textContent = state.preview ? 'Stop Preview' : 'Preview Baked Clip';
  }

  function injectStyle() {
    if (typeof document === 'undefined' || document.getElementById('spb-style')) return;
    var st = document.createElement('style'); st.id = 'spb-style';
    st.textContent =
      '.spb{display:flex;flex-direction:column;gap:5px;border:1px solid var(--ln,#2b3136);border-radius:6px;padding:6px 8px;margin:4px 0}' +
      '.spb h4{margin:0 0 2px}' +
      '.spb .spb-r{display:flex;align-items:center;gap:6px}' +
      '.spb input[type=number]{width:64px;background:#101316;border:1px solid var(--ln,#2b3136);color:var(--tx,#d9dee2);border-radius:4px;padding:2px 4px;font:inherit;min-height:24px}' +
      '.spb button.sp-btn[disabled],.spb select[disabled],.spb input[disabled]{opacity:.45;cursor:not-allowed}' +
      '.spb-bar{height:6px;background:#101316;border:1px solid var(--ln,#2b3136);border-radius:3px;overflow:hidden}' +
      '.spb-bar i{display:block;height:100%;width:0;background:var(--ac,#ffb454)}' +
      '.spb .spb-msg{color:var(--mu,#8a949c);font-size:10px;word-break:break-word}';
    document.head.appendChild(st);
  }

  function sourceOptions(rootObj) {
    var list = [['', '(tanpa klip dasar · fisika saja)']];
    if (state.mixer && findActiveAction(state.mixer)) list.push(['__active', '(klip aktif di mixer)']);
    if (rootObj && Array.isArray(rootObj.animations)) rootObj.animations.forEach(function (c) { if (c && c.name && !new RegExp(SUFFIX + '$').test(c.name)) list.push([c.name, c.name]); });
    return list;
  }

  function mountUI(engine) {
    if (typeof document === 'undefined') return;
    var ui = engine && engine.ui;
    if (!ui || !ui.body || !ui.body.appendChild) return;
    if (ui.body.querySelector && ui.body.querySelector('[data-spb]')) return;
    injectStyle();
    var S = state.ui.settings, el = {};
    function mk(tag, cls, txt) { var e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
    var sec = mk('div', 'spb'); sec.setAttribute('data-spb', '1');
    sec.appendChild(mk('h4', null, 'Bake & Export GLB'));

    var r0 = mk('label', null, 'Klip dasar'); el.src = mk('select');
    sourceOptions(engine.root).forEach(function (o) { var op = mk('option', null, o[1]); op.value = o[0]; el.src.appendChild(op); });
    el.src.value = S.source; if (el.src.value !== S.source) el.src.value = '';
    r0.appendChild(el.src); sec.appendChild(r0);

    var r1 = mk('div', 'spb-r');
    var l1 = mk('label', null, 'Durasi (detik)'); el.dur = mk('input'); el.dur.type = 'number'; el.dur.min = '0.5'; el.dur.max = '60'; el.dur.step = '0.5'; el.dur.value = S.duration; l1.appendChild(el.dur);
    var l2 = mk('label', null, 'FPS'); el.fps = mk('select');
    [30, 60].forEach(function (f) { var op = mk('option', null, f + ' FPS'); op.value = f; el.fps.appendChild(op); });
    el.fps.value = S.fps; l2.appendChild(el.fps);
    r1.appendChild(l1); r1.appendChild(l2); sec.appendChild(r1);

    var l3 = mk('label', 'ck'); el.loop = mk('input'); el.loop.type = 'checkbox'; el.loop.checked = !!S.loop;
    l3.appendChild(el.loop); l3.appendChild(document.createTextNode('Loop mulus (pre-roll 0.5 dtk + blend akhir)')); sec.appendChild(l3);

    var r2 = mk('div', 'spb-r'); el.bake = mk('button', 'sp-btn', 'Bake Physics to Clip'); el.cancel = mk('button', 'sp-btn', 'Batal'); el.cancel.style.display = 'none'; el.cancel.style.flex = '0 0 auto';
    r2.appendChild(el.bake); r2.appendChild(el.cancel); sec.appendChild(r2);
    el.barWrap = mk('div', 'spb-bar'); el.bar = mk('i'); el.barWrap.appendChild(el.bar); el.barWrap.style.display = 'none'; sec.appendChild(el.barWrap);
    el.pct = mk('div', 'spb-msg'); sec.appendChild(el.pct);

    el.prev = mk('button', 'sp-btn', 'Preview Baked Clip'); sec.appendChild(el.prev);
    el.name = mk('input'); el.name.type = 'text'; el.name.placeholder = 'nama_file.glb';
    if (!S.filename) { var on = document.getElementById('oname'), base = (on && on.value || 'model-rig').replace(/\.(glb|gltf|fbx|obj|zip)$/i, ''); S.filename = (base || 'model-rig') + '_baked.glb'; }
    el.name.value = S.filename; sec.appendChild(el.name);
    el.exp = mk('button', 'sp-btn', 'Export .GLB (With Baked Physics)'); sec.appendChild(el.exp);
    el.msg = mk('div', 'spb-msg', state.ui.msg || 'Pilih durasi/FPS lalu tekan Bake. Matikan mode "goyang" uji sebelum bake.'); if (state.ui.msgErr) el.msg.style.color = '#ff8a80'; sec.appendChild(el.msg);

    el.src.addEventListener('change', function () {
      S.source = el.src.value;
      var c = S.source && S.source !== '__active' ? T().AnimationClip.findByName(engine.root.animations || [], S.source) : (S.source === '__active' && state.mixer && findActiveAction(state.mixer) ? findActiveAction(state.mixer).getClip() : null);
      if (c && c.duration > 0) { S.duration = Math.round(c.duration * 100) / 100; el.dur.value = S.duration; }
    });
    el.dur.addEventListener('change', function () { S.duration = clamp(num(el.dur.value, 3), 0.5, 60); el.dur.value = S.duration; });
    el.fps.addEventListener('change', function () { S.fps = el.fps.value === '60' ? 60 : 30; });
    el.loop.addEventListener('change', function () { S.loop = el.loop.checked; });
    el.name.addEventListener('change', function () { S.filename = el.name.value; });
    el.bake.addEventListener('click', function () {
      var o = { engine: engine, duration: S.duration, fps: S.fps, loop: S.loop };
      if (S.source === '__active') o.mixer = state.mixer; else if (S.source) o.clipName = S.source;
      bakeToAnimationClip(o).then(function () { mountUIRefresh(engine); }, function () { /* pesan sudah ditampilkan */ });
    });
    el.cancel.addEventListener('click', cancelBake);
    el.prev.addEventListener('click', function () {
      try { if (state.preview) stopPreview(); else previewBakedClip(null, { engine: engine }); }
      catch (e) { uiMsg('Preview gagal: ' + (e && e.message || e), true); warn(e); }
    });
    el.exp.addEventListener('click', function () {
      S.filename = el.name.value;
      exportBakedGLB(S.filename, { engine: engine }).catch(function () { /* pesan sudah ditampilkan */ });
    });

    var firstH4 = ui.body.querySelector ? ui.body.querySelector('h4') : null;
    if (firstH4) ui.body.insertBefore(sec, firstH4); else ui.body.appendChild(sec);
    state.ui.el = el;
    uiProgress(state.busy ? Math.max(0, state.ui.progress) : -1);
    uiRefresh();
  }
  function mountUIRefresh() { uiRefresh(); }

  // ------------------------------------------------------------------ pemasangan / pelepasan
  function install() {
    if (state.installed) return;
    var SP = getSP();
    state.installed = true;
    if (!SP) return;                               // SecondaryPhysics dimuat belakangan: panggil SecondaryPhysicsBaker.install() lagi
    try {
      if (!SP.baker) SP.baker = api;
      if (!SP.bakeToAnimationClip) SP.bakeToAnimationClip = bakeToAnimationClip;
      if (!SP.exportBakedGLB) SP.exportBakedGLB = exportBakedGLB;
    } catch (e) { warn('gagal mendaftarkan addon ke SecondaryPhysics:', e); }
    var proto = SP.Engine && SP.Engine.prototype;
    if (proto && typeof proto._refreshUI === 'function' && !proto._refreshUI.__spb) {
      var orig = proto._refreshUI;
      var fn = function () { var r = orig.apply(this, arguments); try { mountUI(this); } catch (e) { warn('UI baker gagal:', e); } return r; };
      fn.__spb = true;
      proto._refreshUI = fn; state.wrapped = { proto: proto, orig: orig, fn: fn };
    } else if (typeof setInterval === 'function' && typeof document !== 'undefined') {
      state.watcher = setInterval(function () { try { var s = getSP(); if (s && s.instance && !s.instance.disposed) mountUI(s.instance); } catch (_) {} }, 600);
    }
    try { if (SP.instance && !SP.instance.disposed) mountUI(SP.instance); } catch (e2) { warn('UI baker gagal:', e2); }
  }
  function setMixer(mixer) { state.mixer = mixer || null; }

  // bersihkan semuanya (buffer sementara, preview, UI, pembungkus). Aman dipanggil berulang.
  function dispose() {
    try { cancelBake(); } catch (_) {}
    try { stopPreview(); } catch (_) {}
    if (state.unlock) { try { state.unlock(); } catch (_) {} state.unlock = null; }
    releaseTmp();
    if (state.watcher) { clearInterval(state.watcher); state.watcher = null; }
    if (state.wrapped) { if (state.wrapped.proto._refreshUI === state.wrapped.fn) state.wrapped.proto._refreshUI = state.wrapped.orig; state.wrapped = null; }
    try { if (typeof document !== 'undefined') { var secs = document.querySelectorAll('[data-spb]'); for (var i = 0; i < secs.length; i++) if (secs[i].parentNode) secs[i].parentNode.removeChild(secs[i]); var st = document.getElementById('spb-style'); if (st && st.parentNode) st.parentNode.removeChild(st); } } catch (_) {}
    var SP = getSP();
    try { if (SP && SP.baker === api) delete SP.baker; if (SP && SP.bakeToAnimationClip === bakeToAnimationClip) delete SP.bakeToAnimationClip; if (SP && SP.exportBakedGLB === exportBakedGLB) delete SP.exportBakedGLB; } catch (_) {}
    state.clips = []; state.clipRoot = null; state.last = null; state.mixer = null; state.ui.el = null; state.ui.msg = '';
    state.busy = false; state.cancel = false; state.installed = false;
  }

  var api = {
    version: VERSION,
    install: install, dispose: dispose, mountUI: mountUI,
    setMixer: setMixer,
    bakeToAnimationClip: bakeToAnimationClip, cancelBake: cancelBake,
    sanitizeClip: sanitizeClip,
    previewBakedClip: previewBakedClip, stopPreview: stopPreview,
    exportBakedGLB: exportBakedGLB,
    getBakedClips: getBakedClips, clearBakedClips: clearBakedClips,
    getLastReport: function () { return state.last; },
    isBusy: function () { return state.busy; },
    isPreviewing: function () { return !!state.preview; }
  };
  return api;
});