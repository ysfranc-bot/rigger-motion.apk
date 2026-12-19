/* =====================================================================
 * secondary-physics.js  —  Modul fisika TERPADU: rambut + sekunder
 * Rigger Studio / GLB Studio  ·  three.js r128–r130 (global `THREE`)
 *
 * [TUGAS#SECONDARY-PHYSICS SELESAI]
 * [TUGAS#6 SELESAI] hair-physics.js DILEBURKAN ke file ini (satu mesin, satu
 * loop update, satu panel UI, satu dispose). hair-physics.js tidak dimuat lagi.
 *
 * Peta fitur hair-physics.js  ->  tempatnya sekarang:
 *   Mode 1 (rantai tulang, spring-damper, batas panjang + kerucut sudut)
 *        -> kategori "hair" pada _stepBones()  (preset default atau "klasik")
 *   Deteksi rambut (nama kuat, "tail" di bawah Head, bone non-wajah di bawah
 *        Head, ujung rantai "_end/nub" dilewati)  -> _autoCategory()/_pruneLeafEnds()
 *   Grup/rantai + checkbox per rantai  -> groups, setGroupEnabled(), panel "Rantai"
 *   Mode 2 (vertex shader sway; bobot bbox-Y atau UV-Y; kurva; balik; jumlah)
 *        -> kategori "shader" (patchShader/_stepShader), tanpa atribut geometri
 *   Auto-aktif shader bila tidak ada tulang & ada mesh bernama rambut
 *        -> _collectMeshes()
 *   setParams()/getParams() datar (stiffness, damping, gravity, windStrength,
 *        windSpeed, windDirection, angleLimit, shaderAmount, shaderCurve,
 *        shaderWeightMode, shaderInvert)  -> tetap ada (dipetakan ke hair+shader)
 *   Alias global GLBStudioHairPhysics  -> api.hairCompat
 *
 * Kategori otomatis : Hair · SoftBody · Cloth · Tail/Ear · Accessory
 * Manual            : daftar semua bone + pilih kategori + toggle per bone
 * Fisika            : spring-damper (semi-implisit, substep tetap), berbasis
 *                     world position & world quaternion parent
 * Anti-tembus       : collider bola tak terlihat (Head, Chest/Spine2, Hips)
 * Fallback          : vertex shader sway untuk mesh tanpa tulang
 *
 * TAMBAHAN untuk aplikasi (ekspor aman):
 *   clearOffsets()  buang offset fisika dari bone (pose pengguna utuh)
 *   resetState()    reset state dinamis (partikel, kecepatan, sway)
 *   beginExport()/endExport(token)  bekukan fisika + kembalikan pose bersih
 *                   selama ekspor; sesudahnya simulasi mulai ulang mulus
 *   bake(opts)      simulasi offline deterministik -> THREE.AnimationClip
 *                   (quaternion/position bone) untuk disertakan di GLB
 *
 * UI: panel mengambang (bawaan) ATAU tertanam: new Engine({uiHost: elemen}).
 * Impor: THREE dari global `window.THREE` (proyek offline). Proyek ES module:
 *        SecondaryPhysics.useThree(THREE)
 * API publik: window.SecondaryPhysics
 * ===================================================================== */
(function (root, factory) {
  'use strict';
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.SecondaryPhysics = api;
    if (!root.GLBStudioHairPhysics) root.GLBStudioHairPhysics = api.hairCompat;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function (G) {
  'use strict';

  var THREE_REF = (G && G.THREE) || null;
  var T = function () {
    if (!THREE_REF) throw new Error('secondary-physics: THREE tidak ditemukan. Panggil SecondaryPhysics.useThree(THREE).');
    return THREE_REF;
  };

  // ------------------------------------------------------------------ konstanta
  var VERSION = '2.0.0';
  var MAX_DT = 0.05, SUB_DT = 1 / 90, MAX_SUB = 6;
  var K_GAIN = 400, G_GAIN = 20, W_GAIN = 50;
  var STYLE_ID = 'sp-style';

  var CATS = ['hair', 'softbody', 'cloth', 'tail', 'accessory'];
  var CAT_LABEL = { hair: 'Hair (Rambut)', softbody: 'SoftBody / Jiggle', cloth: 'Cloth / Skirt', tail: 'Tail / Ear', accessory: 'Accessory' };
  var CAT_KEYS = {
    accessory: ['earring', 'pendant', 'chain', 'charm', 'pouch', 'scabbard', 'strap', 'bangle'],
    hair: ['hair', 'ponytail', 'pony', 'bangs', 'bang', 'twin', 'ahoge', 'braid', 'strand',
      'fringe', 'pigtail', 'sidelock', 'tress', 'kuncir', 'poni', 'rambut'],
    cloth: ['skirt', 'cape', 'cloak', 'scarf', 'tie', 'ribbon', 'sleeve', 'cloth'],
    tail: ['tail', 'ear', 'wing', 'antenna', 'horn'],
    softbody: ['breast', 'chest', 'bust', 'butt', 'hip', 'cheek', 'belly']
  };
  var CAT_ORDER = ['accessory', 'hair', 'cloth', 'tail', 'softbody']; // "earring" sebelum "ear"
  var CAT_DEFAULTS = {
    hair:      { stiffness: 0.30, damping: 0.25, gravity: 0.5, maxAngle: 45 },
    softbody:  { stiffness: 0.65, damping: 0.50, gravity: 0.2, maxAngle: 20 },
    cloth:     { stiffness: 0.15, damping: 0.35, gravity: 1.0, maxAngle: 60 },
    tail:      { stiffness: 0.25, damping: 0.20, gravity: 0.4, maxAngle: 50 },
    accessory: { stiffness: 0.08, damping: 0.12, gravity: 1.1, maxAngle: 75 }
  };
  var SHADER_DEFAULTS = { stiffness: 0.2, damping: 0.3, gravity: 0.3, windStrength: 0, windSpeed: 1, amount: 1, curve: 1.6, weightMode: 'bbox', invert: false };
  // Preset: "default" = bawaan secondary-physics; "klasik" = nilai awal hair-physics.js (tidak ada yang hilang)
  var PRESETS = {
    hair:      { 'default': { stiffness: 0.30, damping: 0.25, gravity: 0.5, windStrength: 0, windSpeed: 1, maxAngle: 45 },
                 klasik:    { stiffness: 0.40, damping: 0.35, gravity: 0.3, windStrength: 0, windSpeed: 1, maxAngle: 50 } },
    softbody:  { 'default': { stiffness: 0.65, damping: 0.50, gravity: 0.2, windStrength: 0, windSpeed: 1, maxAngle: 20 } },
    cloth:     { 'default': { stiffness: 0.15, damping: 0.35, gravity: 1.0, windStrength: 0, windSpeed: 1, maxAngle: 60 } },
    tail:      { 'default': { stiffness: 0.25, damping: 0.20, gravity: 0.4, windStrength: 0, windSpeed: 1, maxAngle: 50 } },
    accessory: { 'default': { stiffness: 0.08, damping: 0.12, gravity: 1.1, windStrength: 0, windSpeed: 1, maxAngle: 75 } },
    shader:    { 'default': { stiffness: 0.2, damping: 0.3, gravity: 0.3, windStrength: 0, windSpeed: 1, amount: 1, curve: 1.6, weightMode: 'bbox', invert: false },
                 klasik:    { stiffness: 0.4, damping: 0.35, gravity: 0.3, windStrength: 0, windSpeed: 1, amount: 1, curve: 1.6, weightMode: 'bbox', invert: false } }
  };
  var PRESET_LABEL = { 'default': 'Default', klasik: 'Klasik (ex hair-physics)' };
  var RANGES = {
    stiffness: [0.01, 1], damping: [0.01, 1], gravity: [-2, 2], windStrength: [0, 3], windSpeed: [0, 5], maxAngle: [1, 90],
    amount: [0, 3], curve: [0.5, 4]
  };
  var MAJOR_RE = /^(arm|forearm|hand|shoulder|clavicle|leg|upleg|thigh|calf|foot|toe|toebase|neck|head|thumb|index|middle|pinky|ring|spine\d*)[lr]?\d*$/;
  var SUBSTR_OK = ['hair', 'ponytail', 'pony', 'bangs', 'bang', 'braid', 'strand', 'twin', 'ahoge', 'fringe', 'pigtail', 'sidelock', 'tress', 'kuncir', 'poni', 'rambut',
    'skirt', 'cape', 'cloak', 'scarf', 'ribbon', 'sleeve', 'cloth',
    'breast', 'chest', 'cheek', 'belly', 'earring', 'pendant', 'charm', 'pouch', 'scabbard', 'strap', 'antenna', 'bangle'];
  var MESH_HINT_RE = /hair|bang|fringe|ponytail|braid|twin|ahoge|strand|skirt|cape|cloak|scarf|ribbon|cloth|tail|kuncir|rambut|rok/i;
  var MESH_HAIR_RE = /hair|bang|fringe|ponytail|braid|twin|ahoge|strand|tress|kuncir|poni|rambut/i;
  var FACE_TOKENS = ['eye', 'eyes', 'eyelid', 'lid', 'brow', 'eyebrow', 'jaw', 'tongue', 'teeth', 'tooth', 'lip', 'lips', 'nose', 'mouth', 'neck', 'ear', 'ears'];
  var LEAFEND_RE = /(^|[_\W])end($|[_\W])|headtop|nub|_tip$/i;

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function num(v, d) { v = +v; return isFinite(v) ? v : d; }
  function bname(b) { return String(b && b.name || ''); }
  function warn() { if (typeof console !== 'undefined') console.warn.apply(console, ['[secondary-physics]'].concat([].slice.call(arguments))); }
  function noise1(x) { var n = Math.sin(x) + Math.sin(x * 1.7 + 1.3) * 0.6 + Math.sin(x * 2.9 + 0.7) * 0.35; return clamp(0.5 + n / 3.9, 0, 1); }
  // fase angin deterministik dari nama bone (hasil bake selalu sama)
  function hashPhase(str) {
    var h = 2166136261, s = String(str);
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return ((h >>> 0) / 4294967296) * 100;
  }

  function tokens(name) {
    return String(name).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[^A-Za-z0-9]+/g, ' ').toLowerCase().trim().split(' ').filter(Boolean);
  }
  function tokenMatch(t, kw) {
    if (t === kw || t === kw + 's') return true;
    if (new RegExp('^' + kw + '[lr]?\\d*$').test(t)) return true;
    return kw.length >= 5 && t.indexOf(kw) === 0;
  }
  function classify(name) {
    var tk = tokens(name), low = String(name).toLowerCase();
    for (var ci = 0; ci < CAT_ORDER.length; ci++) {
      var cat = CAT_ORDER[ci], keys = CAT_KEYS[cat];
      for (var k = 0; k < keys.length; k++) {
        var kw = keys[k];
        for (var i = 0; i < tk.length; i++) if (tokenMatch(tk[i], kw)) return cat;
        if (SUBSTR_OK.indexOf(kw) !== -1 && low.indexOf(kw) !== -1) return cat;
      }
    }
    return null;
  }
  function isMajorBone(name) {
    var tk = tokens(name);
    for (var i = 0; i < tk.length; i++) if (MAJOR_RE.test(tk[i])) return true;
    return false;
  }
  function isFaceName(name) {
    var tk = tokens(name);
    for (var i = 0; i < tk.length; i++) if (FACE_TOKENS.indexOf(tk[i]) !== -1) return classify(name) !== 'hair';
    return false;
  }

  // ===================================================================== kelas
  function SecondaryPhysicsEngine(options) {
    this.opts = options || {};
    this.enabled = true;
    this.windDirection = 0;
    this.cats = {};
    CATS.forEach(function (c) {
      var d = CAT_DEFAULTS[c];
      this.cats[c] = { enabled: true, stiffness: d.stiffness, damping: d.damping, gravity: d.gravity, windStrength: 0, windSpeed: 1, maxAngle: d.maxAngle };
    }, this);
    this.shader = Object.assign({}, SHADER_DEFAULTS);
    this.colliderCfg = { enabled: true, scale: 1 };
    this.colliders = [];
    this.root = null; this.head = null;
    this.bones = [];
    this.bind = new Map();       // bone -> {q,p}  (pose saat attach)
    this.cfg = new Map();        // bone -> {cat, enabled, manual, group}
    this.groups = [];            // rantai terdeteksi {name, cat, root, enabled, bones[]}
    this._groupState = new Map();// bone akar rantai -> enabled (bertahan saat rebuild)
    this.nodes = [];
    this.touched = new Set();    // bone yang pernah disimulasikan (untuk resetPose)
    this.meshes = [];
    this.matState = new Map();
    this.time = 0; this.disposed = false;
    this.pickCtx = null; this._pick = null;
    this.ui = null;
    this._exporting = 0; this._baking = false;
    this._initShared();
  }
  var P = SecondaryPhysicsEngine.prototype;

  P._initShared = function () {
    try {
      var TH = T();
      this.sway = { pos: new TH.Vector3(), vel: new TH.Vector3() };
      this.headTrack = { last: new TH.Vector3(), vel: new TH.Vector3(), has: false };
      this.shared = { uTime: { value: 0 }, uWindMag: { value: 0 } };
      this._tmp = {
        v1: new TH.Vector3(), v2: new TH.Vector3(), v3: new TH.Vector3(), v4: new TH.Vector3(), v5: new TH.Vector3(), v6: new TH.Vector3(),
        q1: new TH.Quaternion(), q2: new TH.Quaternion(), q3: new TH.Quaternion(), s: new TH.Vector3(),
        wdir: new TH.Vector3(), swayW: new TH.Vector3(), cd: new TH.Vector3(), ca: new TH.Vector3()
      };
    } catch (e) { warn('inisialisasi gagal:', e); }
  };

  // ------------------------------------------------------------ attach / deteksi
  P.attachToCharacter = function (characterRoot) {
    try {
      T();
      this.detach();
      if (!characterRoot || !characterRoot.traverse) throw new Error('characterRoot tidak valid');
      this.root = characterRoot;
      characterRoot.updateMatrixWorld(true);
      var bones = [], meshes = [], self = this;
      characterRoot.traverse(function (o) {
        if (o.isBone) bones.push(o);
        if ((o.isMesh || o.isSkinnedMesh) && o.geometry && o.material) meshes.push(o);
      });
      this.bones = bones;
      bones.forEach(function (b) { self.bind.set(b, { q: b.quaternion.clone(), p: b.position.clone() }); });
      this.head = this._findHead(bones);
      this._autoDetect(bones);
      this._buildColliders(bones);
      this._syncNodes();
      this._collectMeshes(meshes);
      this.headTrack.has = false; this.headTrack.vel.set(0, 0, 0);
      if (this.ui) this._refreshUI();
      else if (this.opts.ui !== false) { if (this.opts.uiHost) this._buildUI(); else this.showUI(); }
      var cnt = this.countByCategory();
      return {
        bones: bones.length, springBones: this.nodes.length, categories: cnt, meshes: this.meshes.length, colliders: this.colliders.length,
        chains: this.groups.length, hairBones: cnt.hair, hasBoneHair: this.nodes.length > 0
      };
    } catch (e) {
      warn('attachToCharacter gagal:', e);
      try { this.detach(); } catch (_) {}
      return { bones: 0, springBones: 0, categories: {}, meshes: 0, colliders: 0, chains: 0, hairBones: 0, hasBoneHair: false, error: String(e && e.message || e) };
    }
  };

  P.countByCategory = function () {
    var o = {}; CATS.forEach(function (c) { o[c] = 0; });
    this.cfg.forEach(function (v) { if (v.cat) o[v.cat]++; });
    return o;
  };

  P._depth = function (o) { var d = 0; while (o.parent) { d++; o = o.parent; } return d; };
  P._findHead = function (bones) {
    var best = null, self = this;
    bones.forEach(function (b) {
      var tk = tokens(bname(b));
      if (tk.indexOf('head') !== -1 && !/top|end|tip/.test(bname(b).toLowerCase()) && !classify(bname(b))) {
        if (!best || self._depth(b) < self._depth(best)) best = b;
      }
    });
    return best;
  };
  P._isUnderHead = function (b) {
    if (!this.head) return false;
    for (var p = b.parent; p; p = p.parent) if (p === this.head) return true;
    return false;
  };
  P._isRootBone = function (b) { return !(b.parent && b.parent.isBone); };
  P._isStructural = function (b) {
    var found = false;
    (function walk(o) { for (var i = 0; i < o.children.length && !found; i++) { var c = o.children[i]; if (c.isBone) { if (isMajorBone(bname(c))) found = true; else walk(c); } } })(b);
    return found;
  };

  // kategori otomatis satu bone (gabungan aturan secondary-physics + hair-physics)
  P._autoCategory = function (b) {
    var name = bname(b), cat = classify(name);
    if (!cat) { var pe = this.cfg.get(b.parent); if (pe && pe.cat) cat = pe.cat; }
    // hair-physics: "tail" di bawah Head = rambut kuncir, bukan ekor
    if (cat === 'tail' && /tail/i.test(name) && !/ear|wing|antenna|horn/i.test(name) && this._isUnderHead(b)) cat = 'hair';
    // hair-physics: bone non-wajah di bawah Head = rambut
    if (!cat && this.head && b !== this.head && this._isUnderHead(b) && !isFaceName(name)) cat = 'hair';
    return cat;
  };

  P._autoDetect = function (bones) {
    var self = this;
    this.cfg.clear();
    var roots = bones.filter(function (b) { return !(b.parent && b.parent.isBone); });
    (function walk(b) {
      if (!self._isRootBone(b) && !self._isStructural(b)) {
        var cat = self._autoCategory(b);
        if (cat) self.cfg.set(b, { cat: cat, enabled: true, manual: false, group: null });
      }
      b.children.forEach(function (c) { if (c.isBone) walk(c); });
    })({ children: roots, isBone: false });
    this._pruneLeafEnds();
  };

  // hair-physics: rantai rambut berisi satu bone bernama ujung (_end/nub/headtop) tidak punya efek visual
  P._pruneLeafEnds = function () {
    var self = this, drop = [];
    this.cfg.forEach(function (e, b) {
      if (e.manual || e.cat !== 'hair') return;
      var pe = self.cfg.get(b.parent);
      if (pe && pe.cat === 'hair') return;
      var n = 0;
      (function w(o) { n++; o.children.forEach(function (c) { var ce = c.isBone && self.cfg.get(c); if (ce && ce.cat === 'hair') w(c); }); })(b);
      if (n === 1 && LEAFEND_RE.test(bname(b))) drop.push(b);
    });
    drop.forEach(function (b) { self.cfg.delete(b); });
  };

  // --------------------------------------------------------------- node (spring bone)
  P._childFor = function (b) {
    var first = null;
    for (var i = 0; i < b.children.length; i++) {
      var c = b.children[i]; if (!c.isBone) continue;
      var e = this.cfg.get(c); if (e && e.cat) return c;
      if (!first) first = c;
    }
    return first;
  };

  P._makeNode = function (b) {
    var TH = T(), bd = this.bind.get(b) || { q: b.quaternion.clone(), p: b.position.clone() };
    var child = this._childFor(b), axis = new TH.Vector3(), len;
    if (child) { axis.copy(child.position); len = axis.length(); }
    else { axis.copy(b.position).applyQuaternion(bd.q.clone().invert()); len = axis.length(); }
    if (!(len > 1e-6)) { axis.set(0, -1, 0); len = 0.05; }
    axis.normalize();
    var n = {
      bone: b, axis: axis, restLen: len, bindQ: bd.q, bindP: bd.p,
      lastFinalQ: b.quaternion.clone(), baseQ: b.quaternion.clone(), applied: false,
      tip: new TH.Vector3(), vel: new TH.Vector3(), lastHead: new TH.Vector3(), init: false,
      phase: hashPhase(bname(b)), effR: []
    };
    this._computeEffR(n);
    this.touched.add(b);
    return n;
  };

  // radius efektif tiap collider dipangkas agar posisi istirahat tidak dianggap menembus
  P._computeEffR = function (n) {
    var t = this._tmp, self = this;
    n.effR = this.colliders.map(function () { return 1; });
    if (!this.colliders.length) return;
    t.v1.copy(n.axis).multiplyScalar(n.restLen).applyMatrix4(n.bone.matrixWorld);
    this.colliders.forEach(function (c, i) {
      self._colliderWorld(c, t.v2);
      var r = self._colliderRadius(c);
      if (r > 1e-9) n.effR[i] = clamp(t.v1.distanceTo(t.v2) * 0.98 / r, 0.05, 1);
    });
  };

  P._syncNodes = function () {
    var self = this, want = [];
    this.cfg.forEach(function (v, b) { if (v.cat && b.parent) want.push(b); });
    var have = new Map(); this.nodes.forEach(function (n) { have.set(n.bone, n); });
    this.nodes.forEach(function (n) { var e = self.cfg.get(n.bone); if (!e || !e.cat) self._restoreNode(n); });
    var next = [];
    want.forEach(function (b) { next.push(have.get(b) || self._makeNode(b)); });
    next.sort(function (a, b) { return self._depth(a.bone) - self._depth(b.bone); });
    this.nodes = next;
    this._rebuildGroups();
  };

  // rantai = bone berkategori sama yang bersambung induk -> anak (hair-physics: "groups")
  P._rebuildGroups = function () {
    var self = this, prev = this._groupState, roots = [];
    this.groups = [];
    this.cfg.forEach(function (e) { e.group = null; });
    this.cfg.forEach(function (e, b) {
      if (!e.cat || !b.parent) return;
      var pe = self.cfg.get(b.parent);
      if (!(pe && pe.cat === e.cat)) roots.push(b);
    });
    roots.forEach(function (rb) {
      var e = self.cfg.get(rb);
      var g = { name: bname(rb) || 'Rantai', cat: e.cat, root: rb, enabled: prev.has(rb) ? prev.get(rb) : true, bones: [] };
      (function walk(b) {
        var ce = self.cfg.get(b);
        if (!ce || ce.cat !== g.cat) return;
        g.bones.push(b); ce.group = g;
        b.children.forEach(function (c) { if (c.isBone) walk(c); });
      })(rb);
      self.groups.push(g);
    });
    prev.clear();
    this.groups.forEach(function (g) { prev.set(g.root, g.enabled); });
  };

  P._restoreNode = function (n, toBind, keepState) {
    var b = n.bone;
    if (toBind) { b.quaternion.copy(n.bindQ); b.position.copy(n.bindP); n.baseQ.copy(n.bindQ); }
    else if (n.applied && b.quaternion.angleTo(n.lastFinalQ) < 1e-5) b.quaternion.copy(n.baseQ);
    n.lastFinalQ.copy(b.quaternion); n.applied = false;
    if (!keepState) { n.init = false; n.vel.set(0, 0, 0); }
  };

  // -------------------------------------------------------------------- collider
  P._buildColliders = function (bones) {
    var TH = T(), self = this, minY = Infinity, maxY = -Infinity, v = new TH.Vector3();
    this.colliders = [];
    bones.forEach(function (b) { v.setFromMatrixPosition(b.matrixWorld); if (v.y < minY) minY = v.y; if (v.y > maxY) maxY = v.y; });
    var h = maxY - minY; if (!(h > 1e-6)) h = 1;
    function findBy(re, excl) {
      var best = null;
      bones.forEach(function (b) {
        var n = bname(b); if (!re.test(n) || (excl && excl.test(n)) || (self.cfg.get(b) && self.cfg.get(b).cat)) return;
        if (!best || self._depth(b) < self._depth(best)) best = b;
      });
      return best;
    }
    var head = this.head;
    var chest = findBy(/upper_?chest/i) || findBy(/spine_?2/i) || findBy(/chest/i) || findBy(/spine_?1/i);
    var hips = findBy(/hips|pelvis/i);
    function add(key, bone, offLocal, r0) {
      if (!bone) return;
      self.colliders.push({ key: key, bone: bone, off: offLocal, r0: r0, on: true, mul: 1, center: new TH.Vector3(), r: 0, scaleAtAttach: bone.matrixWorld.getMaxScaleOnAxis() || 1 });
    }
    if (head) {
      var topChild = null;
      head.children.forEach(function (c) { if (c.isBone && /top|end|tip/i.test(bname(c))) topChild = c; });
      var sc = head.matrixWorld.getMaxScaleOnAxis() || 1;
      if (topChild && topChild.position.length() > 1e-6) add('head', head, topChild.position.clone().multiplyScalar(0.5), topChild.position.length() * 0.5 * sc * 1.1);
      else add('head', head, new TH.Vector3(0, h * 0.05 / sc, 0), h * 0.065);
    }
    add('chest', chest, new TH.Vector3(), h * 0.085);
    add('hips', hips, new TH.Vector3(), h * 0.09);
  };
  P._colliderWorld = function (c, out) { return out.copy(c.off).applyMatrix4(c.bone.matrixWorld); };
  P._colliderRadius = function (c) { return c.r0 * c.mul * this.colliderCfg.scale * (c.bone.matrixWorld.getMaxScaleOnAxis() || 1) / (c.scaleAtAttach || 1); };

  P.setColliders = function (o) {
    o = o || {};
    if ('enabled' in o) this.colliderCfg.enabled = !!o.enabled;
    if ('scale' in o) this.colliderCfg.scale = clamp(num(o.scale, 1), 0.2, 3);
    this.colliders.forEach(function (c) {
      var s = o[c.key]; if (!s) return;
      if ('on' in s) c.on = !!s.on;
      if ('mul' in s) c.mul = clamp(num(s.mul, 1), 0.2, 3);
    });
    return this.getColliders();
  };
  P.getColliders = function () {
    return { enabled: this.colliderCfg.enabled, scale: this.colliderCfg.scale, items: this.colliders.map(function (c) { return { key: c.key, bone: bname(c.bone), on: c.on, mul: c.mul }; }) };
  };

  // ------------------------------------------------------------------ parameter
  P.setCategoryParams = function (cat, p) {
    var tgt = cat === 'shader' ? this.shader : this.cats[cat];
    if (!tgt || !p) return null;
    for (var k in p) {
      if (!(k in tgt)) continue;
      var v = p[k];
      if (typeof tgt[k] === 'boolean') v = !!v;
      else if (k === 'weightMode') v = v === 'uv' ? 'uv' : 'bbox';
      else { v = num(v, tgt[k]); if (RANGES[k]) v = clamp(v, RANGES[k][0], RANGES[k][1]); }
      tgt[k] = v;
    }
    var self = this;
    if (cat !== 'shader' && 'enabled' in p) {
      if (!tgt.enabled) {
        this.nodes.forEach(function (n) { var e = self.cfg.get(n.bone); if (e && e.cat === cat) self._restoreNode(n); });
        if (this.root) this.root.updateMatrixWorld(true);
      } else {
        this.nodes.forEach(function (n) { var e = self.cfg.get(n.bone); if (e && e.cat === cat) n.init = false; });
      }
    }
    if (cat === 'shader') this._applyShaderUniforms();
    return Object.assign({}, tgt);
  };
  P.getCategoryParams = function (cat) { var t = cat === 'shader' ? this.shader : this.cats[cat]; return t ? Object.assign({}, t) : null; };
  P.setWindDirection = function (deg) { this.windDirection = ((num(deg, 0) % 360) + 360) % 360; };

  P.applyPreset = function (cat, name) {
    var set = PRESETS[cat]; if (!set) return null;
    var p = set[name || 'default']; if (!p) return null;
    return this.setCategoryParams(cat, p);
  };
  P.listPresets = function () {
    var o = {}; for (var c in PRESETS) o[c] = Object.keys(PRESETS[c]);
    return o;
  };

  // API datar bekas hair-physics (setParams/getParams): dipetakan ke kategori "hair" + "shader"
  P.setParams = function (p) {
    if (!p) return this.getParams();
    var h = {}, s = {}, shared = ['stiffness', 'damping', 'gravity', 'windStrength', 'windSpeed'];
    shared.forEach(function (k) { if (k in p) { h[k] = p[k]; s[k] = p[k]; } });
    if ('angleLimit' in p) h.maxAngle = clamp(num(p.angleLimit, this.cats.hair.maxAngle), 5, 90);
    if ('shaderAmount' in p) s.amount = p.shaderAmount;
    if ('shaderCurve' in p) s.curve = p.shaderCurve;
    if ('shaderWeightMode' in p) s.weightMode = p.shaderWeightMode;
    if ('shaderInvert' in p) s.invert = p.shaderInvert;
    if (Object.keys(h).length) this.setCategoryParams('hair', h);
    if (Object.keys(s).length) this.setCategoryParams('shader', s);
    if ('windDirection' in p) this.setWindDirection(clamp(num(p.windDirection, this.windDirection), 0, 360));
    if ('enabled' in p) this.setEnabled(p.enabled);
    return this.getParams();
  };
  P.getParams = function () {
    var H = this.cats.hair, S = this.shader;
    return {
      enabled: this.enabled, stiffness: H.stiffness, damping: H.damping, gravity: H.gravity, windStrength: H.windStrength, windSpeed: H.windSpeed,
      windDirection: this.windDirection, angleLimit: H.maxAngle, shaderAmount: S.amount, shaderCurve: S.curve, shaderWeightMode: S.weightMode, shaderInvert: S.invert
    };
  };

  P.setEnabled = function (on) {
    on = !!on; var was = this.enabled; this.enabled = on;
    var self = this;
    if (!on && was) {
      this.nodes.forEach(function (n) { self._restoreNode(n); });
      this.sway.pos.set(0, 0, 0); this.sway.vel.set(0, 0, 0);
      this.matState.forEach(function (st) { st.uSwayLocal.value.set(0, 0, 0); });
      this.shared.uWindMag.value = 0;
      if (this.root) this.root.updateMatrixWorld(true);
    }
    if (on && !was) { this.nodes.forEach(function (n) { n.init = false; }); this.headTrack.has = false; }
    if (this.ui && this.ui.ctrl.enabled) this.ui.ctrl.enabled.checked = on;
  };

  // ---------------------------------------------------------- bone manual / grup / daftar
  P._findBone = function (ref) {
    if (ref && ref.isBone) return ref;
    for (var i = 0; i < this.bones.length; i++) if (this.bones[i].name === ref || this.bones[i].uuid === ref) return this.bones[i];
    return null;
  };
  // category: 'hair'|'softbody'|'cloth'|'tail'|'accessory' atau null/'' untuk melepas bone dari simulasi
  P.setBone = function (ref, category) {
    var b = this._findBone(ref); if (!b) return false;
    if (category && CATS.indexOf(category) === -1) return false;
    var e = this.cfg.get(b);
    if (!category) { if (e) { e.cat = null; e.manual = true; } }
    else if (e) { e.cat = category; e.manual = true; e.enabled = true; }
    else this.cfg.set(b, { cat: category, enabled: true, manual: true, group: null });
    if (!b.parent) return false;
    this._syncNodes();
    return true;
  };
  P.setBoneEnabled = function (ref, on) {
    var b = this._findBone(ref), e = b && this.cfg.get(b); if (!e) return false;
    e.enabled = !!on;
    if (!e.enabled) { for (var i = 0; i < this.nodes.length; i++) if (this.nodes[i].bone === b) this._restoreNode(this.nodes[i]); if (this.root) this.root.updateMatrixWorld(true); }
    else for (var j = 0; j < this.nodes.length; j++) if (this.nodes[j].bone === b) this.nodes[j].init = false;
    return true;
  };
  // hair-physics: setGroupEnabled(namaAtauGrup, on)
  P.setGroupEnabled = function (ref, on) {
    var g = null, i;
    if (ref && ref.bones && ref.root) g = ref;
    else if (ref && ref.isBone) { for (i = 0; i < this.groups.length; i++) if (this.groups[i].root === ref) { g = this.groups[i]; break; } }
    else for (i = 0; i < this.groups.length; i++) if (this.groups[i].name === ref) { g = this.groups[i]; break; }
    if (!g) return false;
    g.enabled = !!on; this._groupState.set(g.root, g.enabled);
    var self = this;
    this.nodes.forEach(function (n) {
      var e = self.cfg.get(n.bone); if (!e || e.group !== g) return;
      if (!g.enabled) self._restoreNode(n); else n.init = false;
    });
    if (!g.enabled && this.root) this.root.updateMatrixWorld(true);
    return true;
  };
  P.listBones = function () {
    var self = this;
    return this.bones.map(function (b) { var e = self.cfg.get(b); return { name: bname(b), category: e && e.cat || null, enabled: !!(e && e.cat && e.enabled), manual: !!(e && e.manual) }; });
  };
  P.listDetected = function () {
    return {
      categories: this.countByCategory(),
      groups: this.groups.map(function (g) { return { name: g.name, category: g.cat, enabled: g.enabled, bones: g.bones.length }; }),
      bones: this.listBones().filter(function (b) { return b.category; }),
      meshes: this.meshes.map(function (m) { return { name: m.mesh.name || '(tanpa nama)', enabled: m.enabled, suggested: m.suggested }; }),
      colliders: this.getColliders().items
    };
  };

  // ---------------------------------------------------------------- pose / reset / ekspor / bake
  // Buang offset fisika dari bone (pose pengguna/animasi utuh). State dinamis (partikel) dipertahankan.
  P.clearOffsets = function () {
    var self = this;
    this.nodes.forEach(function (n) { self._restoreNode(n, false, true); });
    if (this.root) this.root.updateMatrixWorld(true);
  };
  // Reset state dinamis saja (partikel, kecepatan, sway). Bone tidak disentuh: panggil setelah pose diatur ulang pihak lain.
  P.resetState = function () {
    this.nodes.forEach(function (n) {
      n.init = false; n.vel.set(0, 0, 0); n.applied = false;
      n.baseQ.copy(n.bone.quaternion); n.lastFinalQ.copy(n.bone.quaternion);
    });
    if (this.sway) { this.sway.pos.set(0, 0, 0); this.sway.vel.set(0, 0, 0); }
    this.matState.forEach(function (st) { st.uSwayLocal.value.set(0, 0, 0); });
    if (this.shared) this.shared.uWindMag.value = 0;
    if (this.headTrack) { this.headTrack.has = false; this.headTrack.vel.set(0, 0, 0); }
  };
  // Kembalikan bone fisika ke pose bind saat attach + reset state dinamis
  P.resetPose = function () {
    try {
      var bind = this.bind;
      this.touched.forEach(function (b) { var d = bind.get(b); if (d) { b.quaternion.copy(d.q); b.position.copy(d.p); } });
      this.nodes.forEach(function (n) { n.baseQ.copy(n.bindQ); n.lastFinalQ.copy(n.bindQ); });
      this.resetState();
      if (this.root) this.root.updateMatrixWorld(true);
    } catch (e) { warn('resetPose gagal:', e); }
  };
  // Ekspor: bekukan simulasi + pose bersih. Pasangkan dengan endExport(token) (boleh bertingkat).
  P.beginExport = function () {
    this._exporting++;
    try { this.clearOffsets(); } catch (e) { warn('beginExport gagal membersihkan offset:', e); }
    return { engine: this, done: false };
  };
  P.endExport = function (token) {
    if (token) { if (token.done) return; token.done = true; }
    if (this._exporting > 0) this._exporting--;
    if (this._exporting === 0) {
      try { this.resetState(); if (this.root) this.root.updateMatrixWorld(true); } catch (e) { warn('endExport gagal:', e); }
    }
  };
  P.isExporting = function () { return this._exporting > 0; };

  // Simulasi offline deterministik -> THREE.AnimationClip. opts: {duration, fps, driver(t,dt,frame), name}
  // driver menggerakkan bone NON-fisika (mis. tes goyang) sebelum tiap langkah; bone hasil simulasi direkam.
  P.bake = function (o) {
    o = o || {};
    var TH = T();
    if (this.disposed || !this.root) return { clip: null, reason: 'tidak ada karakter terpasang' };
    if (!this.enabled) return { clip: null, reason: 'fisika sekunder nonaktif' };
    var fps = clamp(Math.round(num(o.fps, 30)), 5, 120), dur = clamp(num(o.duration, 3), 0.1, 120);
    var N = Math.max(1, Math.round(dur * fps)), dt = 1 / fps;
    var driver = typeof o.driver === 'function' ? o.driver : null;
    var bones = this.bones.slice(), warnings = [], seen = {}, usable = [];
    bones.forEach(function (b) {
      var nm = bname(b);
      if (!nm) { warnings.push('bone tanpa nama dilewati'); return; }
      if (seen[nm]) { warnings.push('nama bone ganda dilewati: ' + nm); return; }
      seen[nm] = 1; usable.push(b);
    });
    var swayMeshes = this.meshes.filter(function (m) { return m.enabled; }).length;
    if (swayMeshes) warnings.push(swayMeshes + ' mesh memakai shader sway: efek shader hanya tampilan, tidak ikut di-bake (pakai tulang untuk bake)');

    var self = this, savedTime = this.time;
    this._baking = true;
    var snap, qa, pa, frames = N + 1;
    try {
      this.clearOffsets();
      snap = usable.map(function (b) { return { q: b.quaternion.clone(), p: b.position.clone() }; });
      this.resetState(); this.time = 0;
      qa = usable.map(function () { return new Float32Array(frames * 4); });
      pa = usable.map(function () { return new Float32Array(frames * 3); });
      var bad = 0;
      for (var f = 0; f <= N; f++) {
        if (driver) driver(f * dt, f === 0 ? 0 : dt, f);
        if (f > 0) this._advance(dt); else this.root.updateMatrixWorld(true);
        for (var i = 0; i < usable.length; i++) {
          var b = usable[i], q = b.quaternion, p = b.position, ok = isFinite(q.x + q.y + q.z + q.w + p.x + p.y + p.z);
          if (!ok) { bad++; }
          var qs = ok ? q : (f > 0 ? { x: qa[i][(f - 1) * 4], y: qa[i][(f - 1) * 4 + 1], z: qa[i][(f - 1) * 4 + 2], w: qa[i][(f - 1) * 4 + 3] } : snap[i].q);
          var ps = ok ? p : (f > 0 ? { x: pa[i][(f - 1) * 3], y: pa[i][(f - 1) * 3 + 1], z: pa[i][(f - 1) * 3 + 2] } : snap[i].p);
          qa[i][f * 4] = qs.x; qa[i][f * 4 + 1] = qs.y; qa[i][f * 4 + 2] = qs.z; qa[i][f * 4 + 3] = qs.w;
          pa[i][f * 3] = ps.x; pa[i][f * 3 + 1] = ps.y; pa[i][f * 3 + 2] = ps.z;
        }
      }
      if (bad) warnings.push(bad + ' nilai tidak valid (NaN/Infinity) diganti dengan frame sebelumnya');
    } finally {
      // pulihkan pose bersih, lalu mulai ulang simulasi dari kondisi istirahat
      if (snap) usable.forEach(function (b, i) { b.quaternion.copy(snap[i].q); b.position.copy(snap[i].p); });
      this.resetState(); this.time = savedTime; this._baking = false;
      if (this.root) this.root.updateMatrixWorld(true);
    }

    var times = new Float32Array(frames), tracks = [], names = [];
    for (var k = 0; k < frames; k++) times[k] = k * dt;
    usable.forEach(function (b, i) {
      var q = qa[i], p = pa[i], dq = 0, dp = 0, c, e;
      // kontinuitas: pilih jalur terpendek agar interpolasi tidak berputar balik
      for (var fr = 1; fr < frames; fr++) {
        var d = q[fr * 4] * q[(fr - 1) * 4] + q[fr * 4 + 1] * q[(fr - 1) * 4 + 1] + q[fr * 4 + 2] * q[(fr - 1) * 4 + 2] + q[fr * 4 + 3] * q[(fr - 1) * 4 + 3];
        if (d < 0) for (c = 0; c < 4; c++) q[fr * 4 + c] = -q[fr * 4 + c];
      }
      for (e = 1; e < frames; e++) {
        for (c = 0; c < 4; c++) dq = Math.max(dq, Math.abs(q[e * 4 + c] - q[c]));
        for (c = 0; c < 3; c++) dp = Math.max(dp, Math.abs(p[e * 3 + c] - p[c]));
      }
      var nm = bname(b), added = false;
      if (dq > 1e-6) { tracks.push(new TH.QuaternionKeyframeTrack(nm + '.quaternion', times, q)); added = true; }
      if (dp > 1e-7) { tracks.push(new TH.VectorKeyframeTrack(nm + '.position', times, p)); added = true; }
      if (added) names.push(nm);
    });
    if (!tracks.length) return { clip: null, reason: 'tidak ada gerakan yang terekam (periksa gravitasi/angin/kekakuan atau tulang pegas)', frames: frames, fps: fps, warnings: warnings };
    var clip = new TH.AnimationClip(o.name || 'SecondaryPhysics', N * dt, tracks);
    return { clip: clip, frames: frames, fps: fps, duration: N * dt, tracks: tracks.length, bones: names, warnings: warnings };
  };

  P.detach = function () {
    this._stopPick();
    this._restoreAllMeshes();
    var self = this;
    this.touched.forEach(function (b) { var d = self.bind.get(b); if (d) { b.quaternion.copy(d.q); b.position.copy(d.p); } });
    if (this.root) { try { this.root.updateMatrixWorld(true); } catch (_) {} }
    this.nodes = []; this.groups = []; this.cfg.clear(); this.bind.clear(); this.touched.clear(); this.bones = []; this.meshes = []; this.colliders = [];
    this.head = null; this.root = null;
    this._exporting = 0; this._baking = false;
  };

  // ================================================================ update
  P.update = function (deltaTime) {
    if (this.disposed || !this.root || !this.enabled || this._exporting || this._baking) return;
    try {
      var dt = clamp(num(deltaTime, 0), 0, MAX_DT);
      if (!(dt > 0)) return;
      this._tick(dt);
    } catch (e) {
      if (!this._warned) { this._warned = true; warn('update gagal, fisika dimatikan sementara:', e); }
      this.enabled = false;
      try { var self = this; this.nodes.forEach(function (n) { self._restoreNode(n); }); } catch (_) {}
      if (this.ui && this.ui.ctrl.enabled) this.ui.ctrl.enabled.checked = false;
    }
  };
  P._tick = function (dt) {
    this.time += dt;
    this.root.updateMatrixWorld(true);
    this._trackHead(dt);
    this._updateColliders();
    if (this.nodes.length) this._stepBones(dt);
    if (this._anyMeshEnabled()) this._stepShader(dt);
  };
  // maju dt detik (dipecah menjadi langkah <= MAX_DT)
  P._advance = function (dt) {
    var rem = dt;
    while (rem > 1e-9) { var s = Math.min(rem, MAX_DT); this._tick(s); rem -= s; }
  };

  P._anyMeshEnabled = function () { for (var i = 0; i < this.meshes.length; i++) if (this.meshes[i].enabled) return true; return false; };

  P._trackHead = function (dt) {
    var ref = this.head || this.root, t = this._tmp, ht = this.headTrack;
    ref.getWorldPosition(t.v1);
    if (ht.has) {
      t.v2.copy(t.v1).sub(ht.last).divideScalar(dt);
      if (t.v2.length() > 60) t.v2.set(0, 0, 0);
      ht.vel.lerp(t.v2, 1 - Math.exp(-dt * 25));
    }
    ht.last.copy(t.v1); ht.has = true;
  };

  P._updateColliders = function () {
    for (var i = 0; i < this.colliders.length; i++) {
      var c = this.colliders[i];
      this._colliderWorld(c, c.center);
      c.r = this._colliderRadius(c);
    }
  };

  // ------------------------------------------------------------ Mode 1: tulang
  P._stepBones = function (dt) {
    var t = this._tmp, a = this.windDirection * Math.PI / 180;
    t.wdir.set(Math.cos(a), 0, Math.sin(a));
    var nSub = clamp(Math.ceil(dt / SUB_DT), 1, MAX_SUB), h = dt / nSub;
    var useCol = this.colliderCfg.enabled;

    for (var ni = 0; ni < this.nodes.length; ni++) {
      var n = this.nodes[ni], e = this.cfg.get(n.bone);
      if (!e || !e.cat || !e.enabled) continue;
      if (e.group && !e.group.enabled) continue;
      var cp = this.cats[e.cat]; if (!cp.enabled) continue;
      var b = n.bone; if (!b.parent) continue;

      // pose dasar (animasi/pengguna) tanpa offset fisika
      if (n.applied && b.quaternion.angleTo(n.lastFinalQ) < 1e-6) b.quaternion.copy(n.baseQ); else n.baseQ.copy(b.quaternion);
      b.parent.updateMatrixWorld(false); b.updateMatrixWorld(false);

      var head = t.v1.setFromMatrixPosition(b.matrixWorld);
      var rest = t.v2.copy(n.axis).multiplyScalar(n.restLen).applyMatrix4(b.matrixWorld);
      var L = rest.distanceTo(head);
      if (!(L > 1e-9)) { n.lastFinalQ.copy(b.quaternion); continue; }
      var restDir = t.v4.copy(rest).sub(head).divideScalar(L);
      if (!n.init || n.lastHead.distanceTo(head) > L * 8) { n.tip.copy(rest); n.vel.set(0, 0, 0); n.init = true; }
      n.lastHead.copy(head);

      var k = K_GAIN * cp.stiffness, c = 2 * cp.damping * Math.sqrt(k), limit = cp.maxAngle * Math.PI / 180;
      var gAcc = cp.gravity * G_GAIN * L;
      var wt = this.time * cp.windSpeed;
      var gust = cp.windStrength * (0.35 + 0.65 * noise1(wt * 1.3));
      var wScale = gust * W_GAIN * L * (0.6 + 0.4 * noise1(wt * 0.9 + n.phase)) * (0.5 + 0.5 * Math.sin(wt * 3.1 + n.phase * 1.7));
      var wx = t.wdir.x * wScale, wz = t.wdir.z * wScale;
      var tip = n.tip, vel = n.vel;

      for (var s = 0; s < nSub; s++) {
        vel.x += (k * (rest.x - tip.x) - c * vel.x + wx) * h;
        vel.y += (k * (rest.y - tip.y) - c * vel.y - gAcc) * h;
        vel.z += (k * (rest.z - tip.z) - c * vel.z + wz) * h;
        var px = tip.x, py = tip.y, pz = tip.z;
        tip.x += vel.x * h; tip.y += vel.y * h; tip.z += vel.z * h;
        if (useCol) this._collide(tip, n);
        this._constrain(tip, head, restDir, L, limit);
        vel.x = (tip.x - px) / h; vel.y = (tip.y - py) / h; vel.z = (tip.z - pz) / h;
      }
      if (!isFinite(tip.x + tip.y + tip.z)) { tip.copy(rest); vel.set(0, 0, 0); }

      // putar bone agar sumbunya mengarah ke partikel
      var nd = t.v5.copy(tip).sub(head), dl = nd.length();
      if (dl < 1e-9) { n.lastFinalQ.copy(b.quaternion); continue; }
      nd.divideScalar(dl);
      var dq = t.q1.setFromUnitVectors(restDir, nd);
      b.parent.matrixWorld.decompose(t.v6.set(0, 0, 0), t.q2, t.s);
      t.q3.copy(t.q2).invert().multiply(dq).multiply(t.q2).multiply(n.baseQ).normalize();
      if (isFinite(t.q3.x + t.q3.y + t.q3.z + t.q3.w)) { b.quaternion.copy(t.q3); n.lastFinalQ.copy(t.q3); n.applied = true; }
      b.updateMatrixWorld(false);
    }
  };

  P._collide = function (tip, n) {
    for (var i = 0; i < this.colliders.length; i++) {
      var c = this.colliders[i]; if (!c.on) continue;
      var r = c.r * (n.effR[i] === undefined ? 1 : n.effR[i]);
      var dx = tip.x - c.center.x, dy = tip.y - c.center.y, dz = tip.z - c.center.z;
      var d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < r * r) {
        var d = Math.sqrt(d2);
        if (d < 1e-9) { tip.y = c.center.y + r; continue; }
        var f = r / d; tip.x = c.center.x + dx * f; tip.y = c.center.y + dy * f; tip.z = c.center.z + dz * f;
      }
    }
  };

  // bola panjang tetap + kerucut sudut maksimal terhadap arah istirahat
  P._constrain = function (tip, head, restDir, L, limit) {
    var t = this._tmp, d = t.cd, ax = t.ca;
    d.copy(tip).sub(head);
    var len = d.length();
    if (len < 1e-9) { tip.copy(head).addScaledVector(restDir, L); return; }
    d.divideScalar(len);
    var ang = Math.acos(clamp(d.dot(restDir), -1, 1));
    if (ang > limit) {
      ax.crossVectors(restDir, d);
      if (ax.lengthSq() < 1e-12) ax.set(restDir.y, -restDir.x, 0.0001);
      ax.normalize(); d.copy(restDir).applyAxisAngle(ax, limit);
    }
    tip.copy(head).addScaledVector(d, L);
  };

  // ======================================================== Mode 2: vertex shader (tanpa atribut geometri)
  P._collectMeshes = function (meshes) {
    var self = this; this.meshes = [];
    meshes.forEach(function (m) {
      var mats = Array.isArray(m.material) ? m.material : [m.material];
      if (!mats.some(function (x) { return x && x.isMaterial && !x.isShaderMaterial && !x.isRawShaderMaterial; })) return;
      var nm = String(m.name || '') + ' ' + mats.map(function (x) { return x && x.name || ''; }).join(' ');
      self.meshes.push({ mesh: m, enabled: false, mats: mats, suggested: MESH_HINT_RE.test(nm), hairLike: MESH_HAIR_RE.test(nm), box: null, uvr: null });
    });
    // hair-physics: mode shader otomatis HANYA bila tidak ada tulang pegas sama sekali dan ada mesh bernama rambut
    if (!this.nodes.length) this.meshes.forEach(function (e) { if (e.hairLike) self.setMeshEnabled(e.mesh, true); });
  };

  P.setMeshEnabled = function (ref, on) {
    var e = null;
    for (var i = 0; i < this.meshes.length; i++) if (this.meshes[i].mesh === ref || this.meshes[i].mesh.name === ref) { e = this.meshes[i]; break; }
    if (!e) return false;
    on = !!on; if (on === e.enabled) return true;
    try { if (on) this._injectMesh(e); else this._restoreMesh(e); } catch (err) { warn('mesh gagal diatur:', err); e.enabled = false; return false; }
    e.enabled = on;
    if (this.ui) this._syncMeshUI();
    return true;
  };

  // kotak tinggi (Y) + rentang UV-Y mesh; bobot "uv" dihitung di shader dari atribut uv bawaan (geometri tidak diubah)
  P._measureMesh = function (e) {
    var geo = e.mesh.geometry;
    if (!geo || !geo.attributes || !geo.attributes.position) throw new Error('geometri tidak valid');
    if (!geo.boundingBox) geo.computeBoundingBox();
    var y0 = geo.boundingBox.min.y, y1 = geo.boundingBox.max.y;
    if (!isFinite(y0) || !isFinite(y1)) { y0 = 0; y1 = 1; }
    e.box = [y0, y1];
    var uv = geo.attributes.uv, vmin = Infinity, vmax = -Infinity, i;
    if (uv && uv.count) for (i = 0; i < uv.count; i++) { var v = uv.getY(i); if (v < vmin) vmin = v; if (v > vmax) vmax = v; }
    e.uvr = (uv && isFinite(vmin) && isFinite(vmax) && vmax - vmin > 1e-9) ? [vmin, vmax] : [0, 1e9]; // tanpa UV valid -> bobot 0
  };

  P._injectMesh = function (e) {
    var self = this, TH = T();
    this._measureMesh(e);
    e.mats.forEach(function (mat) {
      if (!mat || !mat.isMaterial || mat.isShaderMaterial || mat.isRawShaderMaterial) return;
      var st = self.matState.get(mat);
      if (st) {
        st.refs++; st.meshes.push(e);
        var u0 = st.uniforms;   // gabungkan kotak/rentang UV semua mesh yang berbagi material
        u0.uBox.value.set(Math.min(u0.uBox.value.x, e.box[0]), Math.max(u0.uBox.value.y, e.box[1]));
        if (e.uvr[1] < 1e8) u0.uUvR.value.set(u0.uUvR.value.y >= 1e8 ? e.uvr[0] : Math.min(u0.uUvR.value.x, e.uvr[0]), u0.uUvR.value.y >= 1e8 ? e.uvr[1] : Math.max(u0.uUvR.value.y, e.uvr[1]));
        return;
      }
      var S = self.shader;
      st = {
        refs: 1, meshes: [e], origBefore: mat.onBeforeCompile, origKey: mat.customProgramCacheKey,
        hadKeyOwn: Object.prototype.hasOwnProperty.call(mat, 'customProgramCacheKey'), hadBeforeOwn: Object.prototype.hasOwnProperty.call(mat, 'onBeforeCompile'),
        uSwayLocal: { value: new TH.Vector3() },
        uniforms: {
          uBox: { value: new TH.Vector2(e.box[0], e.box[1]) }, uUvR: { value: new TH.Vector2(e.uvr[0], e.uvr[1]) }, uCurve: { value: S.curve },
          uUseUV: { value: S.weightMode === 'uv' ? 1 : 0 }, uInvert: { value: S.invert ? 1 : 0 }
        }
      };
      st.refresh = function () {
        var m = st.meshes[0] && st.meshes[0].mesh; if (!m) return;
        var tt = self._tmp;
        m.matrixWorld.decompose(tt.v6, tt.q1, tt.s);
        tt.v6.copy(tt.swayW).applyQuaternion(tt.q1.invert());
        st.uSwayLocal.value.copy(tt.v6);
        var sc = m.matrixWorld.getMaxScaleOnAxis() || 1;
        self._refHairHeight = Math.max((st.uniforms.uBox.value.y - st.uniforms.uBox.value.x) * sc, 1e-6);
      };
      var before = st.origBefore, u = st.uniforms, sh = self.shared, sl = st.uSwayLocal, key = st.origKey;
      mat.onBeforeCompile = function (shader, renderer) {
        if (typeof before === 'function') before.call(mat, shader, renderer);
        SecondaryPhysicsEngine.patchShader(shader, u, sh, sl);
      };
      mat.customProgramCacheKey = function () { return (typeof key === 'function' ? key.call(mat) : '') + '|sp-sway'; };
      mat.needsUpdate = true;
      self.matState.set(mat, st);
    });
  };

  // menyuntikkan vertex shader (static agar bisa diuji)
  SecondaryPhysicsEngine.patchShader = function (shader, u, sh, swayLocal) {
    if (!shader || typeof shader.vertexShader !== 'string') return false;
    if (shader.vertexShader.indexOf('spBox') !== -1) return true;
    if (shader.vertexShader.indexOf('#include <begin_vertex>') === -1 || shader.vertexShader.indexOf('#include <common>') === -1) return false;
    shader.uniforms.spBox = u.uBox; shader.uniforms.spUvR = u.uUvR; shader.uniforms.spCurve = u.uCurve; shader.uniforms.spUseUV = u.uUseUV; shader.uniforms.spInvert = u.uInvert;
    shader.uniforms.spTime = sh.uTime; shader.uniforms.spWindMag = sh.uWindMag; shader.uniforms.spSway = swayLocal;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>',
        '#include <common>\n' +
        'uniform vec2 spBox; uniform vec2 spUvR; uniform float spCurve; uniform float spUseUV; uniform float spInvert;\n' +
        'uniform float spTime; uniform float spWindMag; uniform vec3 spSway;\n')
      .replace('#include <begin_vertex>',
        '#include <begin_vertex>\n' +
        '  { // --- secondary sway (secondary-physics.js) ---\n' +
        '    float hwY = clamp((spBox.y - position.y) / max(spBox.y - spBox.x, 1e-5), 0.0, 1.0);\n' +
        '    float hwV = clamp((uv.y - spUvR.x) / max(spUvR.y - spUvR.x, 1e-5), 0.0, 1.0);\n' +
        '    float hw = (spUseUV > 0.5) ? hwV : hwY;\n' +
        '    if (spInvert > 0.5) hw = 1.0 - hw;\n' +
        '    hw = pow(hw, spCurve);\n' +
        '    vec3 flut = vec3(sin(spTime * 4.0 + position.y * 9.0), 0.0, cos(spTime * 3.3 + position.y * 7.0)) * (0.01 * spWindMag);\n' +
        '    transformed += (spSway + flut) * ((spBox.y - spBox.x) * hw);\n' +
        '  }\n');
    return true;
  };

  P._applyShaderUniforms = function () {
    var S = this.shader;
    this.matState.forEach(function (st) {
      st.uniforms.uCurve.value = S.curve; st.uniforms.uUseUV.value = S.weightMode === 'uv' ? 1 : 0; st.uniforms.uInvert.value = S.invert ? 1 : 0;
    });
  };

  P._stepShader = function (dt) {
    var S = this.shader, ht = this.headTrack, sw = this.sway, t = this._tmp;
    var a = this.windDirection * Math.PI / 180, wt = this.time * S.windSpeed;
    var gust = S.windStrength * (0.35 + 0.65 * noise1(wt * 1.3));
    var hh = this._refHairHeight || 1;
    var tx = -ht.vel.x / hh * 0.15 + Math.cos(a) * gust * 0.12;
    var ty = -ht.vel.y / hh * 0.15 - S.gravity * 0.02;
    var tz = -ht.vel.z / hh * 0.15 + Math.sin(a) * gust * 0.12;
    var k = K_GAIN * S.stiffness * 0.5, c = 2 * S.damping * Math.sqrt(k);
    var nSub = clamp(Math.ceil(dt / SUB_DT), 1, MAX_SUB), h = dt / nSub;
    for (var s = 0; s < nSub; s++) {
      sw.vel.x += (k * (tx - sw.pos.x) - c * sw.vel.x) * h; sw.vel.y += (k * (ty - sw.pos.y) - c * sw.vel.y) * h; sw.vel.z += (k * (tz - sw.pos.z) - c * sw.vel.z) * h;
      sw.pos.x += sw.vel.x * h; sw.pos.y += sw.vel.y * h; sw.pos.z += sw.vel.z * h;
    }
    if (!isFinite(sw.pos.x + sw.pos.y + sw.pos.z)) { sw.pos.set(0, 0, 0); sw.vel.set(0, 0, 0); }
    t.swayW.copy(sw.pos).multiplyScalar(S.amount);
    this.shared.uTime.value = wt; this.shared.uWindMag.value = gust;
    this.matState.forEach(function (st) { st.refresh(); });
  };

  P._restoreMesh = function (e) {
    var self = this;
    e.mats.forEach(function (mat) {
      var st = self.matState.get(mat); if (!st) return;
      var i = st.meshes.indexOf(e); if (i >= 0) st.meshes.splice(i, 1);
      if (--st.refs > 0) return;
      self._restoreMat(mat, st); self.matState.delete(mat);
    });
  };
  P._restoreMat = function (mat, st) {
    if (st.hadBeforeOwn) mat.onBeforeCompile = st.origBefore; else delete mat.onBeforeCompile;
    if (st.hadKeyOwn) mat.customProgramCacheKey = st.origKey; else delete mat.customProgramCacheKey;
    mat.needsUpdate = true;
  };
  P._restoreAllMeshes = function () {
    var self = this;
    this.meshes.forEach(function (e) { if (e.enabled) { try { self._restoreMesh(e); } catch (err) { warn(err); } e.enabled = false; } });
    this.matState.forEach(function (st, mat) { try { self._restoreMat(mat, st); } catch (_) {} });
    this.matState.clear();
  };

  // ---- pilih mesh langsung di viewport (opsional)
  P.setPickContext = function (camera, domElement) { this.pickCtx = camera && domElement ? { camera: camera, dom: domElement } : null; if (this.ui) this._refreshUI(); };
  P.startMeshPick = function (onPick) {
    if (!this.pickCtx || !this.root) return false;
    this._stopPick();
    var self = this, TH = T(), ctx = this.pickCtx, ray = new TH.Raycaster(), ndc = new TH.Vector2();
    var click = function (ev) {
      ev.stopPropagation(); ev.preventDefault();
      var r = ctx.dom.getBoundingClientRect();
      ndc.set(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, ctx.camera);
      var hit = ray.intersectObjects(self.meshes.map(function (m) { return m.mesh; }), false)[0];
      self._stopPick();
      if (hit) { var cur = self.meshes.filter(function (m) { return m.mesh === hit.object; })[0]; self.setMeshEnabled(hit.object, !(cur && cur.enabled)); if (onPick) onPick(hit.object); }
    };
    var key = function (ev) { if (ev.key === 'Escape') self._stopPick(); };
    ctx.dom.addEventListener('click', click, true); document.addEventListener('keydown', key, true);
    this._pick = { click: click, key: key, dom: ctx.dom };
    if (this.ui && this.ui.ctrl.pickBtn) this.ui.ctrl.pickBtn.style.borderColor = 'var(--ac,#ffb454)';
    return true;
  };
  P._stopPick = function () {
    if (!this._pick) return;
    try { this._pick.dom.removeEventListener('click', this._pick.click, true); document.removeEventListener('keydown', this._pick.key, true); } catch (_) {}
    this._pick = null;
    if (this.ui && this.ui.ctrl.pickBtn) this.ui.ctrl.pickBtn.style.borderColor = '';
  };

  // ======================================================================== UI
  var ICON_MAIN = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="2"/><path d="M12 7c-4 3-4 7 0 10s4 3 0 5"/><path d="M12 7c4 3 4 7 0 10"/></svg>';
  var ICON_CLOSE = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  var ICON_FOLD = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"><path d="M5 12h14"/></svg>';

  P._injectStyle = function () {
    if (document.getElementById(STYLE_ID)) return;
    var s = document.createElement('style'); s.id = STYLE_ID;
    s.textContent =
      '.sp-panel{position:fixed;right:8px;top:8px;width:290px;max-width:calc(100vw - 16px);max-height:calc(100vh - 36px);z-index:61;display:flex;flex-direction:column;background:var(--pn,#1b1f23);color:var(--tx,#d9dee2);border:1px solid var(--ln,#2b3136);border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.55);font:11px/1.35 system-ui,Segoe UI,sans-serif;overflow:hidden}' +
      '.sp-h{display:flex;align-items:center;gap:4px;padding:4px 6px 4px 10px;border-bottom:1px solid var(--ln,#2b3136);cursor:grab;touch-action:none;user-select:none;-webkit-user-select:none}' +
      '.sp-h b{flex:1;font:700 11px ui-monospace,Consolas,monospace;letter-spacing:.12em;text-transform:uppercase;color:var(--ac,#ffb454)}' +
      '.sp-h button,.sp-launch{background:#262c31;border:1px solid var(--ln,#2b3136);border-radius:5px;width:22px;height:22px;padding:0;display:grid;place-items:center;cursor:pointer}' +
      '.sp-h button:hover,.sp-launch:hover{border-color:var(--ac,#ffb454)}' +
      '.sp-launch{position:fixed;right:8px;bottom:64px;width:32px;height:32px;z-index:61;border-radius:8px}' +
      '.sp-b{padding:8px 10px;overflow:auto;display:flex;flex-direction:column;gap:5px;min-height:0}.sp-b.fold{display:none}' +
      '.sp-b.sp-emb{padding:0;overflow:visible}' +
      '.sp-b label{display:flex;justify-content:space-between;align-items:center;gap:6px;color:var(--mu,#8a949c)}' +
      '.sp-b label.ck{justify-content:flex-start;color:var(--tx,#d9dee2);cursor:pointer}' +
      '.sp-b input[type=range]{width:100%;height:20px;margin:0;accent-color:var(--ac,#ffb454)}' +
      '.sp-b input[type=checkbox]{width:15px;height:15px;margin:0 4px 0 0;accent-color:var(--ac,#ffb454);flex:none}' +
      '.sp-b select,.sp-b input[type=text]{background:#101316;border:1px solid var(--ln,#2b3136);color:var(--tx,#d9dee2);border-radius:4px;padding:2px 4px;font:inherit;min-height:24px}' +
      '.sp-b input[type=text]{width:100%}' +
      '.sp-b button.sp-btn{background:#262c31;color:var(--tx,#d9dee2);border:1px solid var(--ln,#2b3136);border-radius:5px;padding:3px 8px;min-height:26px;font:inherit;cursor:pointer;flex:1}' +
      '.sp-b button.sp-btn:hover{border-color:var(--ac,#ffb454)}' +
      '.sp-row{display:flex;gap:4px}' +
      '.sp-b h4{margin:6px 0 0;font:600 10px ui-monospace,Consolas,monospace;letter-spacing:.1em;text-transform:uppercase;color:var(--mu,#8a949c)}' +
      '.sp-v{font:10px ui-monospace,Consolas,monospace;color:var(--tx,#d9dee2);min-width:34px;text-align:right}' +
      '.sp-list{display:flex;flex-direction:column;gap:2px;max-height:170px;overflow:auto;border:1px solid var(--ln,#2b3136);border-radius:4px;padding:3px 6px}' +
      '.sp-list .br{display:flex;align-items:center;gap:4px}.sp-list .br span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.sp-list .br select{width:78px;flex:none;min-height:20px;font-size:10px}' +
      '.sp-note{color:var(--mu,#8a949c);font-size:10px}';
    document.head.appendChild(s); this._styleEl = s;
  };

  P.showUI = function () {
    try {
      if (typeof document === 'undefined') return;
      if (!this.ui) this._buildUI();
      if (this.ui && !this.ui.embedded) { this.ui.panel.style.display = 'flex'; this.ui.launch.style.display = 'none'; }
      if (this.opts.onShowUI) this.opts.onShowUI();
    } catch (e) { warn('UI gagal dibuat:', e); }
  };
  P.hideUI = function () {
    if (this.ui && !this.ui.embedded) { this.ui.panel.style.display = 'none'; this.ui.launch.style.display = 'grid'; }
    if (this.opts.onHideUI) this.opts.onHideUI();
  };

  P._buildUI = function () {
    if (typeof document === 'undefined') return;
    var self = this, host = this.opts.uiHost || null;
    this._injectStyle();
    var listeners = [];
    var on = function (el, ev, fn, opt) { el.addEventListener(ev, fn, opt); listeners.push([el, ev, fn, opt]); };
    if (host) {
      var eb = document.createElement('div'); eb.className = 'sp-b sp-emb'; host.appendChild(eb);
      this.ui = { embedded: true, panel: eb, head: null, body: eb, launch: null, listeners: listeners, on: on, ctrl: {}, cat: 'hair', filter: '', onlyActive: false, bodyL: [] };
      this._refreshUI();
      return;
    }
    var panel = document.createElement('div'); panel.className = 'sp-panel';
    var head = document.createElement('div'); head.className = 'sp-h';
    var title = document.createElement('b'); title.textContent = 'Fisika Sekunder';
    var bFold = document.createElement('button'); bFold.innerHTML = ICON_FOLD; bFold.title = 'Ciutkan';
    var bClose = document.createElement('button'); bClose.innerHTML = ICON_CLOSE; bClose.title = 'Tutup';
    head.appendChild(title); head.appendChild(bFold); head.appendChild(bClose);
    var body = document.createElement('div'); body.className = 'sp-b';
    panel.appendChild(head); panel.appendChild(body);
    var launch = document.createElement('button'); launch.className = 'sp-launch'; launch.innerHTML = ICON_MAIN; launch.title = 'Fisika Sekunder'; launch.style.display = 'none';
    document.body.appendChild(panel); document.body.appendChild(launch);
    var drag = null;
    on(head, 'pointerdown', function (e) {
      if (e.target.closest && e.target.closest('button')) return;
      var r = panel.getBoundingClientRect(); drag = { dx: e.clientX - r.left, dy: e.clientY - r.top };
      head.setPointerCapture && head.setPointerCapture(e.pointerId);
    });
    on(head, 'pointermove', function (e) {
      if (!drag) return;
      panel.style.left = clamp(e.clientX - drag.dx, 0, window.innerWidth - 60) + 'px';
      panel.style.top = clamp(e.clientY - drag.dy, 0, window.innerHeight - 30) + 'px'; panel.style.right = 'auto';
    });
    on(head, 'pointerup', function () { drag = null; }); on(head, 'pointercancel', function () { drag = null; });
    on(bFold, 'click', function () { body.classList.toggle('fold'); });
    on(bClose, 'click', function () { self.hideUI(); });
    on(launch, 'click', function () { self.showUI(); });
    this.ui = { embedded: false, panel: panel, head: head, body: body, launch: launch, listeners: listeners, on: on, ctrl: {}, cat: 'hair', filter: '', onlyActive: false, bodyL: [] };
    this._refreshUI();
  };

  // listener milik isi body dicatat terpisah agar bisa dibuang saat render ulang
  P._ubind = function (el, ev, fn) { el.addEventListener(ev, fn); this.ui.bodyL.push([el, ev, fn]); };
  P._uclear = function (arr) { arr.forEach(function (l) { try { l[0].removeEventListener(l[1], l[2]); } catch (_) {} }); arr.length = 0; };

  P._refreshUI = function () {
    if (!this.ui) return;
    var self = this, ui = this.ui, body = ui.body;
    this._uclear(ui.bodyL); body.innerHTML = ''; ui.ctrl = {};
    var bind = function (el, ev, fn) { self._ubind(el, ev, fn); };
    function mk(tag, cls, txt) { var e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
    function ck(label, checked, set) {
      var l = mk('label', 'ck'), i = mk('input'); i.type = 'checkbox'; i.checked = !!checked; l.appendChild(i); l.appendChild(document.createTextNode(label));
      bind(i, 'change', function () { set(i.checked); }); return { l: l, i: i };
    }
    function h4(t) { var h = mk('h4', null, t); body.appendChild(h); return h; }

    // --- master
    var m = ck('Aktifkan fisika', this.enabled, function (v) { self.setEnabled(v); }); body.appendChild(m.l); ui.ctrl.enabled = m.i;
    var cnt = this.countByCategory();
    ui.ctrl.status = mk('div', 'sp-note', this.root
      ? ('Tulang pegas: ' + this.nodes.length + ' · rantai: ' + this.groups.length + ' · rambut: ' + cnt.hair + ' · mesh: ' + this.meshes.length)
      : 'Belum ada karakter terpasang.');
    body.appendChild(ui.ctrl.status);
    var row = mk('div', 'sp-row');
    var bReset = mk('button', 'sp-btn', 'Reset Pose'); bind(bReset, 'click', function () { self.resetPose(); }); row.appendChild(bReset);
    body.appendChild(row);
    this._slider(body, 'Wind direction (°)', function () { return self.windDirection; }, function (v) { self.setWindDirection(v); }, 0, 360, 1, 0);

    // --- kategori
    h4('Kategori & parameter');
    var sel = mk('select');
    CATS.concat(['shader']).forEach(function (c) { var o = mk('option', null, c === 'shader' ? 'Shader Sway (mesh)' : CAT_LABEL[c] + ' · ' + cnt[c]); o.value = c; sel.appendChild(o); });
    sel.value = ui.cat; body.appendChild(sel);
    var pbox = mk('div'); pbox.style.cssText = 'display:flex;flex-direction:column;gap:5px'; body.appendChild(pbox);
    var renderParams = function () {
      self._uclear(ui.bodyL.filter(function (l) { return pbox.contains(l[0]); })); // hapus listener lama pbox
      ui.bodyL = ui.bodyL.filter(function (l) { return !pbox.contains(l[0]); });
      pbox.innerHTML = '';
      var c = ui.cat;
      if (c !== 'shader') {
        var ce = ck('Kategori aktif', self.cats[c].enabled, function (v) { self.setCategoryParams(c, { enabled: v }); }); pbox.appendChild(ce.l);
      }
      var pl = mk('label'); pl.appendChild(mk('span', null, 'Preset'));
      var ps = mk('select'), po = mk('option', null, '— pilih —'); po.value = ''; ps.appendChild(po);
      Object.keys(PRESETS[c]).forEach(function (nm) { var o = mk('option', null, PRESET_LABEL[nm] || nm); o.value = nm; ps.appendChild(o); });
      pl.appendChild(ps); pbox.appendChild(pl);
      bind(ps, 'change', function () { if (!ps.value) return; self.applyPreset(c, ps.value); renderParams(); });
      var tgt = function () { return c === 'shader' ? self.shader : self.cats[c]; };
      [['Stiffness (kekakuan)', 'stiffness', 0.01, 1, 0.01], ['Damping (redaman)', 'damping', 0.01, 1, 0.01], ['Gravity (gravitasi)', 'gravity', -2, 2, 0.05],
       ['Wind strength', 'windStrength', 0, 3, 0.05], ['Wind speed', 'windSpeed', 0, 5, 0.05]].forEach(function (d) {
        self._slider(pbox, d[0], function () { return tgt()[d[1]]; }, function (v) { var o = {}; o[d[1]] = v; self.setCategoryParams(c, o); }, d[2], d[3], d[4]);
      });
      if (c !== 'shader') self._slider(pbox, 'Max angle / batas sudut (°)', function () { return tgt().maxAngle; }, function (v) { self.setCategoryParams(c, { maxAngle: v }); }, 1, 90, 1, 0);
      else {
        self._slider(pbox, 'Jumlah ayunan', function () { return self.shader.amount; }, function (v) { self.setCategoryParams('shader', { amount: v }); }, 0, 3, 0.05);
        self._slider(pbox, 'Kurva ke ujung', function () { return self.shader.curve; }, function (v) { self.setCategoryParams('shader', { curve: v }); }, 0.5, 4, 0.05);
        var wl = mk('label'); wl.appendChild(mk('span', null, 'Bobot ayunan'));
        var ws = mk('select'); [['bbox', 'Tinggi (Y bbox)'], ['uv', 'UV Y']].forEach(function (o) { var op = mk('option', null, o[1]); op.value = o[0]; ws.appendChild(op); });
        ws.value = self.shader.weightMode; wl.appendChild(ws); pbox.appendChild(wl);
        bind(ws, 'change', function () { self.setCategoryParams('shader', { weightMode: ws.value }); });
        var iv = ck('Balik arah bobot', self.shader.invert, function (v) { self.setCategoryParams('shader', { invert: v }); }); pbox.appendChild(iv.l);
      }
    };
    bind(sel, 'change', function () { ui.cat = sel.value; renderParams(); });
    renderParams();

    // --- rantai terdeteksi (hair-physics: "Tulang rambut terdeteksi")
    h4('Rantai terdeteksi (per helai)');
    if (this.groups.length) {
      var gl = mk('div', 'sp-list'); body.appendChild(gl); ui.ctrl.groupBoxes = [];
      this.groups.forEach(function (g) {
        var gc = ck(g.name + ' · ' + g.cat + ' (' + g.bones.length + ')', g.enabled, function (v) { self.setGroupEnabled(g, v); });
        gl.appendChild(gc.l); ui.ctrl.groupBoxes.push({ g: g, i: gc.i });
      });
    } else body.appendChild(mk('div', 'sp-note', 'Tidak ada tulang pegas terdeteksi. Pakai mode shader di bawah, atau tentukan bone manual.'));

    // --- collider
    h4('Collider anti-tembus');
    var ce2 = ck('Aktifkan collider bola', this.colliderCfg.enabled, function (v) { self.setColliders({ enabled: v }); }); body.appendChild(ce2.l);
    this._slider(body, 'Skala radius', function () { return self.colliderCfg.scale; }, function (v) { self.setColliders({ scale: v }); }, 0.2, 3, 0.05);
    if (!this.colliders.length) body.appendChild(mk('div', 'sp-note', 'Bone Head/Chest/Hips tidak ditemukan.'));
    this.colliders.forEach(function (c) {
      var cc = ck(c.key.charAt(0).toUpperCase() + c.key.slice(1) + ' (' + bname(c.bone) + ')', c.on, function (v) { var o = {}; o[c.key] = { on: v }; self.setColliders(o); }); body.appendChild(cc.l);
      self._slider(body, '  radius ×', function () { return c.mul; }, function (v) { var o = {}; o[c.key] = { mul: v }; self.setColliders(o); }, 0.2, 3, 0.05);
    });

    // --- daftar bone
    h4('Daftar bone (manual picker)');
    var fi = mk('input'); fi.type = 'text'; fi.placeholder = 'Cari bone…'; fi.value = ui.filter; body.appendChild(fi);
    var oa = ck('Hanya yang aktif', ui.onlyActive, function (v) { ui.onlyActive = v; renderBones(); }); body.appendChild(oa.l);
    var bl = mk('div', 'sp-list'); body.appendChild(bl);
    var renderBones = function () {
      self._uclear(ui.bodyL.filter(function (l) { return bl.contains(l[0]); }));
      ui.bodyL = ui.bodyL.filter(function (l) { return !bl.contains(l[0]); });
      bl.innerHTML = '';
      var f = ui.filter.toLowerCase(), shown = 0;
      self.bones.forEach(function (b) {
        var e = self.cfg.get(b), nm = bname(b) || '(tanpa nama)';
        if (f && nm.toLowerCase().indexOf(f) === -1) return;
        if (ui.onlyActive && !(e && e.cat)) return;
        if (++shown > 400) return;
        var r = mk('div', 'br'), cb = mk('input'); cb.type = 'checkbox'; cb.checked = !!(e && e.cat && e.enabled); cb.disabled = !(e && e.cat);
        var sp = mk('span', null, nm); sp.title = nm;
        var cs = mk('select'); var o0 = mk('option', null, '—'); o0.value = ''; cs.appendChild(o0);
        CATS.forEach(function (c) { var o = mk('option', null, c); o.value = c; cs.appendChild(o); });
        cs.value = e && e.cat || '';
        r.appendChild(cb); r.appendChild(sp); r.appendChild(cs); bl.appendChild(r);
        bind(cb, 'change', function () { self.setBoneEnabled(b, cb.checked); });
        bind(cs, 'change', function () { self.setBone(b, cs.value || null); cb.disabled = !cs.value; cb.checked = !!cs.value; self._syncStatusUI(); });
      });
      if (!shown) bl.appendChild(mk('div', 'sp-note', 'Tidak ada bone.'));
    };
    bind(fi, 'input', function () { ui.filter = fi.value; renderBones(); });
    renderBones();

    // --- mesh
    h4('Mesh tanpa tulang (shader sway)');
    if (this.pickCtx) {
      var pb = mk('button', 'sp-btn', 'Pilih mesh di viewport'); body.appendChild(pb); ui.ctrl.pickBtn = pb;
      bind(pb, 'click', function () { if (self._pick) self._stopPick(); else self.startMeshPick(); });
    }
    var ml = mk('div', 'sp-list'); body.appendChild(ml); ui.ctrl.meshBoxes = [];
    if (!this.meshes.length) ml.appendChild(mk('div', 'sp-note', 'Tidak ada mesh yang bisa disuntik shader.'));
    this.meshes.forEach(function (e) {
      var c = ck((e.mesh.name || '(tanpa nama)') + (e.suggested ? ' ★' : ''), e.enabled, function (v) { if (!self.setMeshEnabled(e.mesh, v)) c.i.checked = e.enabled; });
      ml.appendChild(c.l); ui.ctrl.meshBoxes.push({ e: e, i: c.i });
    });
    body.appendChild(mk('div', 'sp-note', '★ = nama mirip rambut/rok/kain. Bayangan tidak ikut bergoyang. Parameter di kategori “Shader Sway”.'));
  };

  P._syncMeshUI = function () {
    if (!this.ui || !this.ui.ctrl.meshBoxes) return;
    this.ui.ctrl.meshBoxes.forEach(function (x) { x.i.checked = x.e.enabled; });
  };
  P._syncStatusUI = function () {
    if (!this.ui || !this.ui.ctrl.status) return;
    var cnt = this.countByCategory();
    this.ui.ctrl.status.textContent = 'Tulang pegas: ' + this.nodes.length + ' · rantai: ' + this.groups.length + ' · rambut: ' + cnt.hair + ' · mesh: ' + this.meshes.length;
  };

  P._slider = function (parent, label, get, set, min, max, step, fmt) {
    var l = document.createElement('label'), s = document.createElement('span'), v = document.createElement('span');
    s.textContent = label; v.className = 'sp-v'; l.appendChild(s); l.appendChild(v); parent.appendChild(l);
    var r = document.createElement('input'); r.type = 'range'; r.min = min; r.max = max; r.step = step; r.value = get(); parent.appendChild(r);
    var show = function () { v.textContent = (+get()).toFixed(fmt === undefined ? 2 : fmt); }; show();
    this._ubind(r, 'input', function () { set(parseFloat(r.value)); show(); });
  };

  // ============================================================== dispose
  P.dispose = function () {
    if (this.disposed) return;
    try {
      this.detach();
      if (this.ui) {
        this._uclear(this.ui.bodyL);
        this.ui.listeners.forEach(function (l) { try { l[0].removeEventListener(l[1], l[2], l[3]); } catch (_) {} });
        if (this.ui.panel && this.ui.panel.parentNode) this.ui.panel.parentNode.removeChild(this.ui.panel);
        if (this.ui.launch && this.ui.launch.parentNode) this.ui.launch.parentNode.removeChild(this.ui.launch);
        this.ui = null;
      }
      if (this._styleEl && this._styleEl.parentNode) this._styleEl.parentNode.removeChild(this._styleEl);
      this._styleEl = null;
    } catch (e) { warn('dispose gagal:', e); }
    this.matState.clear(); this.pickCtx = null; this.shared = null; this._tmp = null; this.sway = null; this.headTrack = null;
    this._groupState.clear();
    this.disposed = true;
  };

  // ======================================================== API global
  var instance = null, defaultOpts = null;
  function ensure() { if (!instance || instance.disposed) instance = new SecondaryPhysicsEngine(defaultOpts || undefined); return instance; }
  var api = {
    version: VERSION,
    Engine: SecondaryPhysicsEngine,
    categories: CATS.slice(),
    defaults: JSON.parse(JSON.stringify(CAT_DEFAULTS)),
    presets: JSON.parse(JSON.stringify(PRESETS)),
    useThree: function (three) { THREE_REF = three; if (instance && !instance.disposed && !instance.shared) instance._initShared(); },
    // init({uiHost, onShowUI, onHideUI, ui:false}): (re)buat instans bawaan dengan opsi; instans lama dibuang bersih
    init: function (opts) { if (instance) { instance.dispose(); instance = null; } defaultOpts = opts || null; return ensure(); },
    get instance() { return instance; },
    attachToCharacter: function (r) { return ensure().attachToCharacter(r); },
    update: function (dt) { if (instance && !instance.disposed) instance.update(dt); },
    resetPose: function () { if (instance && !instance.disposed) instance.resetPose(); },
    resetState: function () { if (instance && !instance.disposed) instance.resetState(); },
    clearOffsets: function () { if (instance && !instance.disposed) instance.clearOffsets(); },
    beginExport: function () { return ensure().beginExport(); },
    endExport: function (tk) { if (instance && !instance.disposed) instance.endExport(tk); },
    bake: function (o) { return ensure().bake(o); },
    dispose: function () { if (instance) { instance.dispose(); instance = null; } },
    setEnabled: function (v) { ensure().setEnabled(v); },
    setCategoryParams: function (c, p) { return ensure().setCategoryParams(c, p); },
    getCategoryParams: function (c) { return ensure().getCategoryParams(c); },
    setParams: function (p) { return ensure().setParams(p); },
    getParams: function () { return ensure().getParams(); },
    applyPreset: function (c, n) { return ensure().applyPreset(c, n); },
    listPresets: function () { return ensure().listPresets(); },
    setWindDirection: function (d) { ensure().setWindDirection(d); },
    setBone: function (b, c) { return ensure().setBone(b, c); },
    setBoneEnabled: function (b, v) { return ensure().setBoneEnabled(b, v); },
    setGroupEnabled: function (g, v) { return ensure().setGroupEnabled(g, v); },
    setMeshEnabled: function (m, v) { return ensure().setMeshEnabled(m, v); },
    setColliders: function (o) { return ensure().setColliders(o); },
    getColliders: function () { return ensure().getColliders(); },
    listBones: function () { return ensure().listBones(); },
    listDetected: function () { return ensure().listDetected(); },
    setPickContext: function (cam, dom) { ensure().setPickContext(cam, dom); },
    startMeshPick: function (cb) { return ensure().startMeshPick(cb); },
    showUI: function () { ensure().showUI(); },
    hideUI: function () { if (instance) instance.hideUI(); }
  };
  // kompatibilitas: bentuk API lama GLBStudioHairPhysics (hair-physics.js) -> mesin terpadu
  api.hairCompat = {
    HairPhysics: SecondaryPhysicsEngine,
    useThree: api.useThree,
    get instance() { return instance; },
    attachToCharacter: api.attachToCharacter, update: api.update, resetPose: api.resetPose, dispose: api.dispose,
    setEnabled: api.setEnabled, setParams: api.setParams, getParams: api.getParams, setGroupEnabled: api.setGroupEnabled,
    setMeshEnabled: api.setMeshEnabled, listDetected: api.listDetected, showUI: api.showUI, hideUI: api.hideUI
  };
  return api;
});