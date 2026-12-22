package com.breeze.client;

import android.content.Context;
import android.content.res.AssetManager;
import android.util.Log;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.net.URLDecoder;
import java.security.MessageDigest;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 手机本地超分服务：调用 APK 内置的 ncnn-vulkan RealCUGAN 引擎（Vulkan 走手机 GPU）
 * 实时增强阅读中的漫画图片，不经过 NAS 的 /upscale 服务。
 *
 * 只监听 127.0.0.1，WebView 通过 http://127.0.0.1:&lt;port&gt;/upscale/image?url=... 取图；
 * 引擎或 Vulkan 不可用时自动回退原图，保证阅读不中断。
 */
public final class LocalUpscale {
    private static final String TAG = "BreezeUpscale";
    private static final String PREFIX = "/upscale";
    private static final int MAX_IMAGE_BYTES = 24 * 1024 * 1024;

    private static Context app;
    private static ServerSocket server;
    private static String baseUrl;
    private static File modelDir, cacheDir, workDir;
    private static final CountDownLatch MODELS_LATCH = new CountDownLatch(1);
    private static final Object ENGINE_LOCK = new Object();
    private static final ExecutorService POOL = Executors.newFixedThreadPool(3);
    private static volatile boolean engineOk = true;

    private LocalUpscale() {}

    /** 启动本地服务，返回前端可用的 base（如 http://127.0.0.1:38123/upscale）。 */
    public static synchronized String start(Context ctx) {
        if (baseUrl != null && server != null && !server.isClosed()) return baseUrl;
        app = ctx.getApplicationContext();
        modelDir = new File(app.getFilesDir(), "models-se");
        cacheDir = new File(app.getCacheDir(), "upscale");
        workDir = new File(app.getCacheDir(), "upscale-work");
        cacheDir.mkdirs();
        workDir.mkdirs();
        try {
            server = new ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"));
            baseUrl = "http://127.0.0.1:" + server.getLocalPort() + PREFIX;
        } catch (IOException e) {
            Log.e(TAG, "listen failed", e);
            return null;
        }
        Thread accept = new Thread(LocalUpscale::serve, "breeze-upscale-server");
        accept.setDaemon(true);
        accept.start();
        if (MODELS_LATCH.getCount() > 0) {
            Thread prep = new Thread(LocalUpscale::prepareModels, "breeze-upscale-models");
            prep.setDaemon(true);
            prep.start();
        }
        return baseUrl;
    }

    public static String baseUrl() { return baseUrl; }

    public static void stop() {
        try { if (server != null) server.close(); } catch (IOException ignored) {}
    }

    /** 把 assets/models-se 复制到私有目录（引擎要求真实文件路径，assets 不能直接当目录用）。 */
    private static void prepareModels() {
        try {
            AssetManager am = app.getAssets();
            String[] names = am.list("models-se");
            if (names == null || names.length == 0) throw new IOException("no models in assets");
            modelDir.mkdirs();
            for (String name : names) {
                File dst = new File(modelDir, name);
                try (InputStream in = am.open("models-se/" + name);
                     OutputStream out = new FileOutputStream(dst)) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                }
            }
            Log.i(TAG, "models ready: " + modelDir + " (" + names.length + " files)");
        } catch (Exception e) {
            Log.e(TAG, "prepare models failed", e);
            engineOk = false;
        } finally {
            MODELS_LATCH.countDown();
        }
    }

    private static void serve() {
        while (server != null && !server.isClosed()) {
            try {
                final Socket s = server.accept();
                s.setSoTimeout(20000);
                POOL.execute(() -> handle(s));
            } catch (IOException e) {
                if (server == null || server.isClosed()) break;
                Log.w(TAG, "accept: " + e.getMessage());
            }
        }
    }

    private static void handle(Socket s) {
        try {
            BufferedReader in = new BufferedReader(new InputStreamReader(s.getInputStream(), "UTF-8"));
            String line = in.readLine();
            if (line == null || !line.startsWith("GET ")) { respond(s, 400, "text/plain", "bad request".getBytes("UTF-8")); return; }
            String[] parts = line.split(" ");
            String target = parts.length > 1 ? parts[1] : "";
            String h;
            while ((h = in.readLine()) != null && !h.isEmpty()) { /* skip headers */ }
            if (target.startsWith(PREFIX + "/health")) {
                String body = "{\"ok\":true,\"engine\":" + engineOk + ",\"models\":" + (MODELS_LATCH.getCount() == 0)
                        + ",\"base\":" + quote(baseUrl) + "}";
                respond(s, 200, "application/json", body.getBytes("UTF-8"));
                return;
            }
            if (!target.startsWith(PREFIX + "/image")) {
                respond(s, 404, "text/plain", "not found".getBytes("UTF-8"));
                return;
            }
            String url = queryParam(target, "url");
            if (url == null || !(url.startsWith("http://") || url.startsWith("https://"))) {
                respond(s, 400, "text/plain", "invalid url".getBytes("UTF-8"));
                return;
            }
            serveImage(s, url, queryParam(target, "n"), queryParam(target, "s"), queryParam(target, "t"));
        } catch (Exception e) {
            Log.w(TAG, "handle: " + e.getMessage());
            try { respond(s, 500, "text/plain", "error".getBytes("UTF-8")); } catch (IOException ignored) {}
        } finally {
            try { s.close(); } catch (IOException ignored) {}
        }
    }

    private static void serveImage(Socket s, String url, String noise, String scale, String tile) throws Exception {
        String key = sha1(url);
        File cached = new File(cacheDir, key + ".webp");
        if (cached.isFile() && cached.length() > 0) {
            respond(s, 200, "image/webp", readAll(cached));
            return;
        }
        byte[] origin = download(url);
        if (origin == null || origin.length == 0) {
            respond(s, 502, "text/plain", "origin unavailable".getBytes("UTF-8"));
            return;
        }
        byte[] result = null;
        if (engineOk) {
            try {
                MODELS_LATCH.await();
                result = enhance(origin, key, noise, scale, tile);
            } catch (Exception e) {
                Log.w(TAG, "enhance failed, fallback to origin: " + e.getMessage());
            }
        }
        if (result != null && result.length > 0) {
            try (OutputStream out = new FileOutputStream(cached)) { out.write(result); }
            respond(s, 200, "image/webp", result);
        } else {
            respond(s, 200, sniffType(origin), origin);
        }
    }

    /** 调用手机 GPU 引擎，返回 webp 字节；失败返回 null。 */
    private static byte[] enhance(byte[] origin, String key, String noise, String scale, String tile) throws Exception {
        synchronized (ENGINE_LOCK) { // 手机 GPU 一次只跑一张，避免显存/驱动崩溃
            File in = new File(workDir, key + ".in");
            File out = new File(workDir, key + ".webp");
            try (OutputStream fo = new FileOutputStream(in)) { fo.write(origin); }
            if (out.exists()) out.delete();

            File nativeDir = new File(app.getApplicationInfo().nativeLibraryDir);
            File exe = new File(nativeDir, "librealcugan_ncnn.so");
            if (!exe.canExecute() && !exe.setExecutable(true)) {
                Log.w(TAG, "engine not executable: " + exe);
                return null;
            }
            String n = safeInt(noise, 1, -1, 3);
            String sc = safeInt(scale, 2, 1, 4);
            String t = safeInt(tile, 200, 0, 400);
            ProcessBuilder pb = new ProcessBuilder(
                    exe.getAbsolutePath(),
                    "-i", in.getAbsolutePath(),
                    "-o", out.getAbsolutePath(),
                    "-s", sc, "-n", n, "-t", t,
                    "-m", modelDir.getAbsolutePath(),
                    "-g", "0", "-j", "1:2:2", "-f", "webp");
            pb.environment().put("LD_LIBRARY_PATH", nativeDir.getAbsolutePath());
            pb.directory(workDir);
            pb.redirectErrorStream(true);
            Process p = pb.start();
            String log = readString(p.getInputStream());
            boolean done = p.waitFor(90, java.util.concurrent.TimeUnit.SECONDS);
            if (!done) { p.destroyForcibly(); Log.w(TAG, "engine timeout"); return null; }
            if (p.exitValue() != 0 || !out.isFile() || out.length() == 0) {
                Log.w(TAG, "engine exit=" + p.exitValue() + " " + log.substring(0, Math.min(300, log.length())));
                return null;
            }
            byte[] result = readAll(out);
            in.delete();
            out.delete();
            return result;
        }
    }

    private static byte[] download(String url) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(12000);
        c.setReadTimeout(20000);
        c.setInstanceFollowRedirects(true);
        c.setRequestProperty("User-Agent", "BreezeAndroid/1.0");
        try {
            int code = c.getResponseCode();
            if (code >= 400) return null;
            try (InputStream in = c.getInputStream(); ByteArrayOutputStream bo = new ByteArrayOutputStream()) {
                byte[] buf = new byte[32768];
                int n, total = 0;
                while ((n = in.read(buf)) > 0) {
                    total += n;
                    if (total > MAX_IMAGE_BYTES) return null;
                    bo.write(buf, 0, n);
                }
                return bo.toByteArray();
            }
        } finally { c.disconnect(); }
    }

    private static void respond(Socket s, int code, String type, byte[] body) throws IOException {
        String status = code == 200 ? "OK" : code == 400 ? "Bad Request" : code == 404 ? "Not Found"
                : code == 502 ? "Bad Gateway" : "Internal Server Error";
        OutputStream os = s.getOutputStream();
        os.write(("HTTP/1.1 " + code + " " + status + "\r\n"
                + "Content-Type: " + type + "\r\n"
                + "Content-Length: " + body.length + "\r\n"
                + "Cache-Control: public, max-age=86400\r\n"
                + "Access-Control-Allow-Origin: *\r\n"
                + "Connection: close\r\n\r\n").getBytes("UTF-8"));
        os.write(body);
        os.flush();
    }

    private static String queryParam(String target, String name) {
        int q = target.indexOf('?');
        if (q < 0) return null;
        for (String pair : target.substring(q + 1).split("&")) {
            int eq = pair.indexOf('=');
            if (eq < 0) continue;
            String k = pair.substring(0, eq);
            if (k.equals(name)) {
                try { return URLDecoder.decode(pair.substring(eq + 1), "UTF-8"); } catch (Exception e) { return null; }
            }
        }
        return null;
    }

    private static String safeInt(String raw, int def, int min, int max) {
        try {
            int v = Integer.parseInt(raw == null ? "" : raw.trim());
            if (v < min || v > max) return String.valueOf(def);
            return String.valueOf(v);
        } catch (Exception e) { return String.valueOf(def); }
    }

    private static String sniffType(byte[] b) {
        if (b.length > 12 && b[0] == 'R' && b[1] == 'I' && b[2] == 'F' && b[3] == 'F') return "image/webp";
        if (b.length > 3 && (b[0] & 0xff) == 0xff && (b[1] & 0xff) == 0xd8) return "image/jpeg";
        if (b.length > 8 && (b[0] & 0xff) == 0x89 && b[1] == 'P') return "image/png";
        return "image/jpeg";
    }

    private static String sha1(String s) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-1");
        byte[] d = md.digest(s.getBytes("UTF-8"));
        StringBuilder sb = new StringBuilder();
        for (byte x : d) sb.append(String.format("%02x", x));
        return sb.toString();
    }

    private static byte[] readAll(File f) throws IOException {
        try (InputStream in = new java.io.FileInputStream(f); ByteArrayOutputStream bo = new ByteArrayOutputStream()) {
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
            return bo.toByteArray();
        }
    }

    private static String readString(InputStream in) throws IOException {
        ByteArrayOutputStream bo = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
        return bo.toString("UTF-8");
    }

    private static String quote(String s) { return "\"" + (s == null ? "" : s.replace("\"", "\\\"")) + "\""; }
}
