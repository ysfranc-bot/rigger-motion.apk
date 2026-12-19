package id.riggerstudio.motion;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

/**
 * Pembungkus WebView offline untuk Rigger Studio Motion.
 * - Aset dilayani dari APK lewat https://appassets.androidplatform.net (tanpa izin INTERNET).
 * - Import: file chooser native (SAF), mendukung pilih banyak file (.gltf + .bin + tekstur).
 * - Export: Blob dari <a download> disimpan ke Download/RiggerStudio.
 */
public class MainActivity extends Activity {

    private static final String HOST = "appassets.androidplatform.net";
    private static final int REQ_FILE = 11;
    private static final int REQ_STORAGE = 12;

    private WebView web;
    private ValueCallback<Uri[]> filePathCallback;
    private long lastBack = 0;

    private final Map<Integer, Export> exports = new HashMap<>();
    private int nextId = 1;
    private Export waitingPermission;

    private static final class Export {
        String name;
        String mime;
        File temp;
        OutputStream out;
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(Color.parseColor("#14171A"));
        getWindow().setNavigationBarColor(Color.parseColor("#14171A"));

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#14171A"));
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setTextZoom(100);
        s.setMediaPlaybackRequiresUserGesture(false);

        web.addJavascriptInterface(new Bridge(), "RiggerNative");
        web.setWebViewClient(new AppClient());
        web.setWebChromeClient(new AppChrome());

        if (savedInstanceState != null) {
            web.restoreState(savedInstanceState);
        } else {
            web.loadUrl("https://" + HOST + "/index.html");
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        web.saveState(outState);
    }

    @Override
    protected void onPause() {
        super.onPause();
        web.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override
    protected void onDestroy() {
        for (Export e : exports.values()) closeQuietly(e);
        exports.clear();
        web.destroy();
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        long now = System.currentTimeMillis();
        if (now - lastBack < 2000) {
            super.onBackPressed();
        } else {
            lastBack = now;
            Toast.makeText(this, "Tekan sekali lagi untuk keluar", Toast.LENGTH_SHORT).show();
        }
    }

    // ---------------------------------------------------------------- import

    private final class AppChrome extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                         FileChooserParams params) {
            if (filePathCallback != null) filePathCallback.onReceiveValue(null);
            filePathCallback = callback;
            Intent i = new Intent("android.intent.action.GET_CONTENT");
            i.addCategory("android.intent.category.OPENABLE");
            // .glb/.gltf tidak punya MIME standar di Android, jadi semua tipe dibuka.
            i.setType("*/*");
            i.putExtra("android.intent.extra.ALLOW_MULTIPLE",
                    params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
            try {
                startActivityForResult(Intent.createChooser(i, "Pilih file"), REQ_FILE);
            } catch (Exception e) {
                filePathCallback = null;
                callback.onReceiveValue(null);
                return false;
            }
            return true;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE) {
            if (filePathCallback != null) {
                Uri[] result = null;
                if (resultCode == RESULT_OK && data != null) {
                    result = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
                }
                filePathCallback.onReceiveValue(result);
                filePathCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    // ------------------------------------------------------ aset offline

    private final class AppClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
            Uri u = req.getUrl();
            String scheme = u.getScheme();
            if (!"https".equals(scheme) && !"http".equals(scheme)) return null;
            if (!HOST.equals(u.getHost())) return reply(403, "text/plain", new byte[0]);

            String path = u.getPath();
            if (path == null || path.equals("/") || path.isEmpty()) path = "/index.html";
            path = path.substring(1);
            if (path.contains("..")) return reply(403, "text/plain", new byte[0]);

            try {
                InputStream in = getAssets().open(path);
                if (path.equals("index.html")) {
                    byte[] html = readAll(in);
                    in.close();
                    String text = new String(html, StandardCharsets.UTF_8);
                    String tag = "<script src=\"android-bridge.js\"></script>";
                    int at = text.indexOf("<meta charset=\"utf-8\">");
                    if (at >= 0) {
                        int end = at + "<meta charset=\"utf-8\">".length();
                        text = text.substring(0, end) + tag + text.substring(end);
                    } else {
                        text = tag + text;
                    }
                    return reply(200, "text/html", text.getBytes(StandardCharsets.UTF_8));
                }
                return new WebResourceResponse(mimeOf(path), "utf-8", 200, "OK",
                        noCache(), in);
            } catch (IOException e) {
                return reply(404, "text/plain", new byte[0]);
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
            // Tidak ada navigasi keluar; semuanya tetap di dalam aplikasi.
            return !HOST.equals(req.getUrl().getHost());
        }
    }

    private static Map<String, String> noCache() {
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-cache");
        return h;
    }

    private static WebResourceResponse reply(int code, String mime, byte[] body) {
        return new WebResourceResponse(mime, "utf-8", code, code == 200 ? "OK" : "Error",
                noCache(), new ByteArrayInputStream(body));
    }

    private static String mimeOf(String p) {
        String s = p.toLowerCase();
        if (s.endsWith(".html")) return "text/html";
        if (s.endsWith(".js")) return "application/javascript";
        if (s.endsWith(".css")) return "text/css";
        if (s.endsWith(".json")) return "application/json";
        if (s.endsWith(".glb")) return "model/gltf-binary";
        if (s.endsWith(".gltf")) return "model/gltf+json";
        if (s.endsWith(".png")) return "image/png";
        if (s.endsWith(".jpg") || s.endsWith(".jpeg")) return "image/jpeg";
        if (s.endsWith(".svg")) return "image/svg+xml";
        return "application/octet-stream";
    }

    private static byte[] readAll(InputStream in) throws IOException {
        ByteArrayOutputStream bo = new ByteArrayOutputStream(1 << 20);
        byte[] buf = new byte[65536];
        int n;
        while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
        return bo.toByteArray();
    }

    // ---------------------------------------------------------------- export

    private final class Bridge {
        @JavascriptInterface
        public synchronized int begin(String name, String mime) {
            try {
                Export e = new Export();
                e.name = safeName(name);
                e.mime = (mime == null || mime.isEmpty()) ? "application/octet-stream" : mime;
                e.temp = File.createTempFile("export", ".tmp", getCacheDir());
                e.out = new FileOutputStream(e.temp);
                int id = nextId++;
                exports.put(id, e);
                return id;
            } catch (IOException ex) {
                toast("Ekspor gagal: " + ex.getMessage());
                return -1;
            }
        }

        @JavascriptInterface
        public synchronized void chunk(int id, String base64) {
            Export e = exports.get(id);
            if (e == null) return;
            try {
                e.out.write(Base64.decode(base64, Base64.DEFAULT));
            } catch (IOException ex) {
                exports.remove(id);
                closeQuietly(e);
                toast("Ekspor gagal: " + ex.getMessage());
            }
        }

        @JavascriptInterface
        public synchronized void end(int id) {
            Export e = exports.remove(id);
            if (e == null) return;
            try {
                e.out.close();
            } catch (IOException ex) {
                closeQuietly(e);
                toast("Ekspor gagal: " + ex.getMessage());
                return;
            }
            finishExport(e);
        }

        @JavascriptInterface
        public synchronized void abort(int id) {
            Export e = exports.remove(id);
            if (e != null) closeQuietly(e);
        }

        @JavascriptInterface
        public void toast(String msg) {
            MainActivity.this.toast(msg);
        }
    }

    private void finishExport(Export e) {
        if (Build.VERSION.SDK_INT >= 29) {
            saveWithMediaStore(e);
        } else if (checkSelfPermission("android.permission.WRITE_EXTERNAL_STORAGE")
                == PackageManager.PERMISSION_GRANTED) {
            saveLegacy(e);
        } else {
            waitingPermission = e;
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    requestPermissions(new String[]{"android.permission.WRITE_EXTERNAL_STORAGE"},
                            REQ_STORAGE);
                }
            });
        }
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        if (code == REQ_STORAGE) {
            final Export e = waitingPermission;
            waitingPermission = null;
            if (e == null) return;
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) {
                new Thread(new Runnable() {
                    @Override
                    public void run() {
                        saveLegacy(e);
                    }
                }).start();
            } else {
                e.temp.delete();
                toast("Izin penyimpanan ditolak, file tidak disimpan");
            }
            return;
        }
        super.onRequestPermissionsResult(code, perms, results);
    }

    private void saveWithMediaStore(Export e) {
        ContentResolver cr = getContentResolver();
        ContentValues v = new ContentValues();
        v.put("_display_name", e.name);
        v.put("mime_type", e.mime);
        v.put("relative_path", "Download/RiggerStudio");
        v.put("is_pending", 1);
        Uri uri = cr.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
        if (uri == null) {
            e.temp.delete();
            toast("Ekspor gagal: tidak bisa membuat file");
            return;
        }
        try {
            OutputStream os = cr.openOutputStream(uri);
            copy(e.temp, os);
            ContentValues done = new ContentValues();
            done.put("is_pending", 0);
            cr.update(uri, done, null, null);
            toast("Tersimpan: Download/RiggerStudio/" + e.name);
        } catch (Exception ex) {
            cr.delete(uri, null, null);
            toast("Ekspor gagal: " + ex.getMessage());
        } finally {
            e.temp.delete();
        }
    }

    private void saveLegacy(Export e) {
        try {
            File dir = new File(Environment.getExternalStoragePublicDirectory(
                    Environment.DIRECTORY_DOWNLOADS), "RiggerStudio");
            if (!dir.exists() && !dir.mkdirs()) throw new IOException("folder tidak bisa dibuat");
            File dest = new File(dir, e.name);
            int n = 1;
            String base = e.name;
            String ext = "";
            int dot = base.lastIndexOf('.');
            if (dot > 0) {
                ext = base.substring(dot);
                base = base.substring(0, dot);
            }
            while (dest.exists()) dest = new File(dir, base + " (" + (n++) + ")" + ext);
            copy(e.temp, new FileOutputStream(dest));
            toast("Tersimpan: Download/RiggerStudio/" + dest.getName());
        } catch (Exception ex) {
            toast("Ekspor gagal: " + ex.getMessage());
        } finally {
            e.temp.delete();
        }
    }

    private static void copy(File src, OutputStream os) throws IOException {
        InputStream in = new FileInputStream(src);
        try {
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
            os.flush();
        } finally {
            in.close();
            os.close();
        }
    }

    private static void closeQuietly(Export e) {
        try {
            e.out.close();
        } catch (Exception ignored) {
        }
        e.temp.delete();
    }

    private static String safeName(String n) {
        if (n == null || n.trim().isEmpty()) return "export.bin";
        String s = n.replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        return s.isEmpty() ? "export.bin" : s;
    }

    private void toast(final String msg) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Toast.makeText(MainActivity.this, msg, Toast.LENGTH_LONG).show();
            }
        });
    }
}
