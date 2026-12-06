package com.reelcutter.app;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.FileOutputStream;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.util.HashMap;
import java.util.Map;

public class MainActivity extends Activity {
    private static final String ORIGIN = "https://app.local/";
    private static final int PICK = 77;
    private WebView web;
    private ValueCallback<Uri[]> pending;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        WebView.setWebContentsDebuggingEnabled(true);
        getExternalFilesDir(null); // creates Android/data/<pkg>/files (used by automated tests)
        web = new WebView(this);
        setContentView(web);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        web.addJavascriptInterface(new Bridge(), "AndroidHost");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest req) {
                String url = req.getUrl().toString();
                if (!url.startsWith(ORIGIN)) return null;
                String path = req.getUrl().getPath();
                if (path == null || path.equals("/") || path.isEmpty()) path = "/index.html";
                try {
                    InputStream in = getAssets().open("web" + Uri.decode(path));
                    WebResourceResponse r = new WebResourceResponse(mime(path), mime(path).startsWith("text") ? "utf-8" : null, in);
                    Map<String, String> h = new HashMap<>();
                    h.put("Access-Control-Allow-Origin", "*");
                    h.put("Cache-Control", "no-cache");
                    h.put("Cross-Origin-Opener-Policy", "same-origin");
                    h.put("Cross-Origin-Embedder-Policy", "credentialless");
                    r.setResponseHeaders(h);
                    return r;
                } catch (Exception e) {
                    WebResourceResponse r = new WebResourceResponse("text/plain", "utf-8", null);
                    r.setStatusCodeAndReasonPhrase(404, "Not Found");
                    return r;
                }
            }
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) {
                return !req.getUrl().toString().startsWith(ORIGIN);
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (pending != null) pending.onReceiveValue(null);
                pending = cb;
                String type = "*/*";
                String[] acc = p.getAcceptTypes();
                if (acc != null) for (String a : acc) { if (a.startsWith("image")) { type = "image/*"; break; } if (a.startsWith("video")) { type = "video/*"; break; } }
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType(type);
                try { startActivityForResult(i, PICK); } catch (Exception e) { pending.onReceiveValue(null); pending = null; return false; }
                return true;
            }
        });
        web.loadUrl(ORIGIN + "index.html");
    }

    private static String mime(String p) {
        p = p.toLowerCase();
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "text/javascript";
        if (p.endsWith(".wasm")) return "application/wasm";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".woff2")) return "font/woff2";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".svg")) return "image/svg+xml";
        return "application/octet-stream";
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req != PICK || pending == null) return;
        Uri[] r = null;
        if (res == RESULT_OK && data != null && data.getData() != null) r = new Uri[]{data.getData()};
        pending.onReceiveValue(r);
        pending = null;
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("(function(){var m=document.getElementById('modal');if(m&&!m.hidden){document.getElementById('modalClose').click();return 1}if(window.RC&&RC.S.reelId){document.getElementById('btnEpisode').click();return 1}return 0})()",
                v -> { if ("0".equals(v)) MainActivity.super.onBackPressed(); });
    }

    private static class Out {
        Uri uri; ParcelFileDescriptor pfd; FileOutputStream fos; FileChannel ch; String name;
    }

    private class Bridge {
        private final Map<String, Out> outs = new HashMap<>();
        private int next = 1;

        @JavascriptInterface
        public synchronized String open(String name) {
            try {
                ContentResolver cr = getContentResolver();
                ContentValues cv = new ContentValues();
                cv.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
                cv.put(MediaStore.MediaColumns.MIME_TYPE, "video/mp4");
                cv.put(MediaStore.MediaColumns.RELATIVE_PATH, "Movies/ReelCutter");
                cv.put(MediaStore.MediaColumns.IS_PENDING, 1);
                Out o = new Out();
                o.uri = cr.insert(MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), cv);
                if (o.uri == null) return "ERR insert failed";
                o.pfd = cr.openFileDescriptor(o.uri, "rw");
                o.fos = new FileOutputStream(o.pfd.getFileDescriptor());
                o.ch = o.fos.getChannel();
                o.name = name;
                String id = String.valueOf(next++);
                outs.put(id, o);
                return id;
            } catch (Exception e) {
                return "ERR " + e.getMessage();
            }
        }

        @JavascriptInterface
        public synchronized String write(String id, double pos, String b64) {
            Out o = outs.get(id);
            if (o == null) return "ERR no file";
            try {
                ByteBuffer buf = ByteBuffer.wrap(Base64.decode(b64, Base64.DEFAULT));
                long p = (long) pos;
                while (buf.hasRemaining()) p += o.ch.write(buf, p);
                return "ok";
            } catch (Exception e) {
                return "ERR " + e.getMessage();
            }
        }

        @JavascriptInterface
        public synchronized String close(String id) {
            Out o = outs.remove(id);
            if (o == null) return "";
            try { o.ch.force(true); o.fos.close(); o.pfd.close(); } catch (Exception ignored) { }
            ContentValues cv = new ContentValues();
            cv.put(MediaStore.MediaColumns.IS_PENDING, 0);
            getContentResolver().update(o.uri, cv, null, null);
            return "Movies/ReelCutter/" + o.name;
        }

        @JavascriptInterface
        public void keepAwake(final boolean on) {
            runOnUiThread(() -> {
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }
    }
}
