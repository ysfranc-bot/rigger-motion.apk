/* Jembatan Android untuk Rigger Studio Motion.
   Di-inject otomatis oleh MainActivity ke index.html; file aplikasi asli tidak diubah.
   Tugasnya: membuat <a download> dengan Blob (semua ekspor GLB) tersimpan ke folder Download. */
(function () {
  'use strict';
  var N = window.RiggerNative;
  if (!N) return;

  var blobs = new Map();
  var origCreate = URL.createObjectURL;
  var origRevoke = URL.revokeObjectURL;
  URL.createObjectURL = function (o) {
    var u = origCreate.call(URL, o);
    if (o instanceof Blob) blobs.set(u, o);
    return u;
  };
  URL.revokeObjectURL = function (u) {
    blobs.delete(u);
    return origRevoke.call(URL, u);
  };

  var CHUNK = 3 * 256 * 1024; // kelipatan 3 byte agar potongan base64 tidak butuh padding

  function save(blob, name) {
    return new Promise(function (resolve, reject) {
      var id = N.begin(name || 'export.bin', blob.type || 'application/octet-stream');
      var off = 0;
      (function next() {
        if (off >= blob.size) { N.end(id); resolve(); return; }
        var fr = new FileReader();
        fr.onload = function () {
          var s = String(fr.result);
          N.chunk(id, s.slice(s.indexOf(',') + 1));
          off += CHUNK;
          next();
        };
        fr.onerror = function () { N.abort(id); reject(fr.error); };
        fr.readAsDataURL(blob.slice(off, off + CHUNK));
      })();
    });
  }

  function fail(e) { N.toast('Ekspor gagal: ' + (e && e.message ? e.message : e)); }

  function handle(a) {
    var href = a.href || '';
    var name = a.getAttribute('download') || 'export';
    if (href.indexOf('blob:') === 0) {
      var b = blobs.get(href);
      (b ? Promise.resolve(b) : fetch(href).then(function (r) { return r.blob(); }))
        .then(function (blob) { return save(blob, name); }).catch(fail);
      return true;
    }
    if (href.indexOf('data:') === 0) {
      fetch(href).then(function (r) { return r.blob(); })
        .then(function (blob) { return save(blob, name); }).catch(fail);
      return true;
    }
    return false;
  }

  var origClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.hasAttribute('download') && handle(this)) return;
    return origClick.apply(this, arguments);
  };
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[download]') : null;
    if (a && handle(a)) e.preventDefault();
  }, true);
})();
