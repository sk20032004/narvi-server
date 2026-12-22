package com.breeze.client;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

/** Breeze 安卓客户端：配置页 + WebView 承载 NAS 网页端。 */
public class MainActivity extends Activity {

    private static final String PREF = "breeze_client";
    private static final String K_URL = "nas_url";
    private static final String K_USER = "nas_user";
    private static final String K_PASS = "nas_pass";
    private static final String K_REMEMBER = "nas_remember";

    private static final int ACCENT = Color.parseColor("#10B981");      // 主题绿
    private static final int BG = Color.parseColor("#FFFFFF");
    private static final int BG2 = Color.parseColor("#F4F6F8");
    private static final int LINE = Color.parseColor("#E3E7EB");
    private static final int TEXT = Color.parseColor("#1F2430");
    private static final int TEXT3 = Color.parseColor("#8A909C");

    private SharedPreferences prefs;
    private WebView web;
    private String pendingUser = "";
    private String pendingPass = "";
    /** 自动登录只在本 WebView 首次加载时尝试一次：网页端退出登录会 location.reload()，
     *  若每次 onPageFinished 都注入凭据，用户点「退出」后会立刻被重新登进去。 */
    private boolean autoLoginTried = false;
    /** 网页内容来自 NAS，外网/断网时 WebView 会长时间白屏；用超时与错误回调切到本地提示页。 */
    private boolean offlineShown = false;
    private boolean pageLoaded = false;
    private String currentUrl = "";
    private final Handler uiHandler = new Handler(Looper.getMainLooper());
    private Runnable loadTimeout = null;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        prefs = getSharedPreferences(PREF, Context.MODE_PRIVATE);
        applyEdgeToEdge();
        LocalUpscale.start(this); // 手机 GPU 超分服务（本地 127.0.0.1），阅读时不调用 NAS 超分
        String url = prefs.getString(K_URL, "");
        if (url == null || url.trim().isEmpty()) {
            showConfig();
        } else {
            openWeb(normalizeUrl(url));
        }
    }

    /* ---------------- 配置页 ---------------- */
    private void showConfig() {
        offlineShown = false;
        cancelTimeout();
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(BG);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(BG);
        int pad = dp(24);
        root.setPadding(pad, dp(56), pad, dp(32));

        // Logo
        ImageView logo = new ImageView(this);
        logo.setImageResource(R.mipmap.ic_launcher);
        int logoSize = dp(72);
        LinearLayout.LayoutParams lpLogo = new LinearLayout.LayoutParams(logoSize, logoSize);
        lpLogo.gravity = Gravity.CENTER_HORIZONTAL;
        lpLogo.bottomMargin = dp(16);
        logo.setLayoutParams(lpLogo);
        root.addView(logo);

        TextView title = new TextView(this);
        title.setText("Breeze 漫画");
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 24);
        title.setTextColor(TEXT);
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        title.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams lpT = new LinearLayout.LayoutParams(MATCH, WRAP);
        lpT.bottomMargin = dp(6);
        title.setLayoutParams(lpT);
        root.addView(title);

        TextView sub = new TextView(this);
        sub.setText("连接到你的 NAS 服务，开始阅读");
        sub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        sub.setTextColor(TEXT3);
        sub.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams lpS = new LinearLayout.LayoutParams(MATCH, WRAP);
        lpS.bottomMargin = dp(30);
        sub.setLayoutParams(lpS);
        root.addView(sub);

        final EditText[] urlRef = new EditText[1];
        root.addView(field("NAS 地址", "例如 XXXX:XXXX（IP:端口）",
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI,
                prefs.getString(K_URL, ""), urlRef));
        final EditText[] userRef = new EditText[1];
        root.addView(field("账号", "登录账号",
                InputType.TYPE_CLASS_TEXT, prefs.getString(K_USER, "admin"), userRef));
        final EditText[] passRef = new EditText[1];
        root.addView(field("密码", "登录密码",
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD,
                prefs.getString(K_PASS, "admin"), passRef));

        final CheckBox remember = new CheckBox(this);
        remember.setText("记住地址与账号");
        remember.setTextColor(TEXT3);
        remember.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        remember.setChecked(prefs.getBoolean(K_REMEMBER, true));
        LinearLayout.LayoutParams lpR = new LinearLayout.LayoutParams(WRAP, WRAP);
        lpR.topMargin = dp(4);
        remember.setLayoutParams(lpR);
        root.addView(remember);

        Button connect = new Button(this);
        connect.setText("连 接");
        connect.setTextColor(Color.WHITE);
        connect.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        connect.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        connect.setBackground(rounded(ACCENT, dp(12)));
        LinearLayout.LayoutParams lpB = new LinearLayout.LayoutParams(MATCH, dp(50));
        lpB.topMargin = dp(22);
        connect.setLayoutParams(lpB);
        connect.setOnClickListener(v -> {
            String raw = urlRef[0].getText().toString().trim();
            String user = userRef[0].getText().toString().trim();
            String pass = passRef[0].getText().toString();
            if (raw.isEmpty()) { Toast.makeText(this, "请输入 NAS 地址", Toast.LENGTH_SHORT).show(); return; }
            String url = normalizeUrl(raw);
            pendingUser = user.isEmpty() ? "admin" : user;
            pendingPass = pass.isEmpty() ? "admin" : pass;
            if (remember.isChecked()) {
                prefs.edit().putString(K_URL, url).putString(K_USER, pendingUser)
                        .putString(K_PASS, remember.isChecked() ? pendingPass : "")
                        .putBoolean(K_REMEMBER, true).apply();
            }
            openWeb(url);
        });
        root.addView(connect);

        TextView tip = new TextView(this);
        tip.setText("首次使用请确保 NAS 上的 Breeze 服务已启动（默认端口 18083）。");
        tip.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f);
        tip.setTextColor(TEXT3);
        tip.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams lpTip = new LinearLayout.LayoutParams(MATCH, WRAP);
        lpTip.topMargin = dp(18);
        tip.setLayoutParams(lpTip);
        root.addView(tip);

        scroll.addView(root);
        setContentView(scroll);
    }

    /** 生成一个"标签 + 输入框"的垂直容器，并把输入框引用写入 out[0]。 */
    private LinearLayout field(String label, String hint, int inputType, String value, EditText[] out) {
        TextView tv = new TextView(this);
        tv.setText(label);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        tv.setTextColor(TEXT);
        tv.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(WRAP, WRAP);
        lp.topMargin = dp(14);
        lp.bottomMargin = dp(6);
        tv.setLayoutParams(lp);

        EditText et = new EditText(this);
        et.setHint(hint);
        et.setInputType(inputType);
        et.setText(value);
        et.setTextColor(TEXT);
        et.setHintTextColor(TEXT3);
        et.setBackground(roundedEditText());
        et.setPadding(dp(14), dp(12), dp(14), dp(12));
        et.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        out[0] = et;

        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.addView(tv);
        box.addView(et, new LinearLayout.LayoutParams(MATCH, dp(48)));
        return box;
    }

    /* ---------------- WebView ---------------- */
    private void openWeb(String url) {
        autoLoginTried = false; // 新建/重建 WebView 时允许自动登录一次
        offlineShown = false;
        pageLoaded = false;
        currentUrl = url;
        cancelTimeout();
        // 连不上 NAS 时 WebView 可能要等系统 TCP 超时才报错，这里 10 秒就给出可操作界面
        loadTimeout = () -> { if (!pageLoaded && !offlineShown && !isFinishing()) showOffline(); };
        uiHandler.postDelayed(loadTimeout, 10000);
        pendingUser = prefs.getString(K_USER, pendingUser.isEmpty() ? "admin" : pendingUser);
        pendingPass = prefs.getString(K_PASS, pendingPass);
        if (pendingPass == null || pendingPass.isEmpty()) pendingPass = "admin";

        FrameLayout frame = new FrameLayout(this);
        frame.setBackgroundColor(BG);
        web = new WebView(this);
        WebSettings ws = web.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setDatabaseEnabled(true);
        ws.setAllowFileAccess(true);
        // 严格按设备宽度布局：关掉宽视口/概览缩放，否则响应式页面会被撑宽、
        // 出现左右滑动、阅读器图片超出屏幕等问题（viewport meta 仍生效）
        ws.setLoadWithOverviewMode(false);
        ws.setUseWideViewPort(false);
        ws.setCacheMode(WebSettings.LOAD_DEFAULT);
        ws.setMediaPlaybackRequiresUserGesture(false);
        ws.setUserAgentString(ws.getUserAgentString() + " BreezeAndroid");
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            ws.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        }
        CookieManager.getInstance().setAcceptCookie(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);
        }

        final ProgressBar bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(100);
        bar.setIndeterminate(false);
        FrameLayout.LayoutParams lpBar = new FrameLayout.LayoutParams(MATCH, dp(3));
        lpBar.gravity = Gravity.TOP;
        bar.setLayoutParams(lpBar);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, String u) {
                if (u.startsWith("http://") || u.startsWith("https://")) {
                    v.loadUrl(u);
                    return true;
                }
                return false;
            }
            @Override
            public void onPageFinished(WebView v, String pageUrl) {
                if (offlineShown) return;
                pageLoaded = true;
                cancelTimeout();
                // 仅首次加载自动填充登录表单；之后（含用户退出登录触发的 reload）不再注入
                if (!autoLoginTried) { autoLoginTried = true; injectLogin(v); }
                injectAndroidNative(v); // 幂等：告诉网页端本机超分服务地址
            }
            @Override
            public void onReceivedError(WebView v, WebResourceRequest request, WebResourceError error) {
                // 只处理主框架失败；图片/接口等子资源失败不打断阅读
                if (request != null && request.isForMainFrame()) showOffline();
            }
            @Override
            public void onReceivedError(WebView v, int errorCode, String description, String failingUrl) {
                showOffline(); // 兼容旧系统：主框架加载失败
            }
            @Override
            public void onReceivedHttpError(WebView v, WebResourceRequest request,
                                            android.webkit.WebResourceResponse errorResponse) {
                if (request != null && request.isForMainFrame() && errorResponse != null
                        && errorResponse.getStatusCode() >= 400) showOffline();
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onProgressChanged(WebView v, int p) {
                bar.setVisibility(p >= 100 ? View.GONE : View.VISIBLE);
                bar.setProgress(p);
            }
        });

        frame.addView(web, new FrameLayout.LayoutParams(MATCH, MATCH));
        frame.addView(bar);
        setContentView(frame);
        web.loadUrl(url);
    }

    /** 注入安卓本地超分服务地址；upscale.js 收到后把阅读图片转到手机 GPU 处理。 */
    private void injectAndroidNative(WebView v) {
        String base = LocalUpscale.baseUrl();
        if (base == null) return;
        String js = "(function(){try{"
                + "window.BREEZE_ANDROID={native:true,upscaleBase:" + jsStr(base) + "};"
                + "if(window.BREEZE_UPSCALE&&window.BREEZE_UPSCALE.setAndroidNative)"
                + "window.BREEZE_UPSCALE.setAndroidNative(window.BREEZE_ANDROID);"
                + "}catch(e){}})()";
        v.evaluateJavascript(js, null);
    }

    /** 在登录页注入账号密码并自动提交；若已登录则无副作用。 */
    private void injectLogin(WebView v) {
        String user = jsStr(pendingUser);
        String pass = jsStr(pendingPass);
        String js = "(function(){"
                + "try{"
                + "var f=document.getElementById('loginForm');"
                + "if(!f)return;"
                + "var u=document.getElementById('loginUser'),p=document.getElementById('loginPass');"
                + "if(u)u.value=" + user + ";"
                + "if(p)p.value=" + pass + ";"
                + "var a=document.getElementById('loginAuto');if(a)a.checked=true;"
                + "f.dispatchEvent(new Event('submit',{cancelable:true,bubbles:true}));"
                + "}catch(e){}"
                + "})()";
        v.evaluateJavascript(js, null);
    }

    private static String jsStr(String s) {
        if (s == null) s = "";
        return "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"")
                .replace("\n", "\\n").replace("\r", "\\r") + "\"";
    }

    /* ---------------- 连接失败（本地页，不依赖 NAS） ---------------- */
    /** 界面内容来自 NAS 网页，离线时 WebView 会白屏；这里给出可操作的本地提示页。 */
    private void showOffline() {
        if (offlineShown || isFinishing()) return; // 防重复进入
        offlineShown = true;
        cancelTimeout();
        // 不要在 WebViewClient 回调里直接 destroy：等本轮消息处理完（视图已摘下）再销毁
        final WebView old = web;
        web = null;
        uiHandler.post(() -> {
            if (old == null) return;
            try { old.stopLoading(); } catch (Exception ignored) {}
            old.destroy();
        });
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(BG);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(BG);
        root.setPadding(dp(24), dp(64), dp(24), dp(32));

        ImageView logo = new ImageView(this);
        logo.setImageResource(R.mipmap.ic_launcher);
        LinearLayout.LayoutParams lpLogo = new LinearLayout.LayoutParams(dp(72), dp(72));
        lpLogo.gravity = Gravity.CENTER_HORIZONTAL;
        lpLogo.bottomMargin = dp(18);
        logo.setLayoutParams(lpLogo);
        root.addView(logo);

        TextView title = new TextView(this);
        title.setText("无法连接服务器");
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
        title.setTextColor(TEXT);
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        title.setGravity(Gravity.CENTER);
        root.addView(title);

        TextView sub = new TextView(this);
        sub.setText("当前网络访问不到 NAS 上的 Breeze 服务。\n请连接 NAS 所在网络（或回家的 VPN）后重试，也可检查服务器地址。");
        sub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        sub.setTextColor(TEXT3);
        sub.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams lpS = new LinearLayout.LayoutParams(MATCH, WRAP);
        lpS.topMargin = dp(12);
        lpS.bottomMargin = dp(6);
        sub.setLayoutParams(lpS);
        root.addView(sub);

        TextView addr = new TextView(this);
        addr.setText("当前服务器：" + maskHost(currentUrl) + "（已打码）");
        addr.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        addr.setTextColor(TEXT3);
        addr.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams lpA = new LinearLayout.LayoutParams(MATCH, WRAP);
        lpA.bottomMargin = dp(26);
        addr.setLayoutParams(lpA);
        root.addView(addr);

        Button retry = new Button(this);
        retry.setText("重 试 连 接");
        retry.setTextColor(Color.WHITE);
        retry.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        retry.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        retry.setBackground(rounded(ACCENT, dp(12)));
        LinearLayout.LayoutParams lpB = new LinearLayout.LayoutParams(MATCH, dp(50));
        retry.setLayoutParams(lpB);
        retry.setOnClickListener(v -> openWeb(currentUrl));
        root.addView(retry);

        Button change = new Button(this);
        change.setText("修改服务器地址");
        change.setTextColor(TEXT);
        change.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        change.setBackground(roundedEditText());
        LinearLayout.LayoutParams lpC = new LinearLayout.LayoutParams(MATCH, dp(50));
        lpC.topMargin = dp(12);
        change.setLayoutParams(lpC);
        change.setOnClickListener(v -> showConfig());
        root.addView(change);

        TextView tip = new TextView(this);
        tip.setText("Breeze 客户端只负责承载网页，界面与漫画数据都由 NAS 服务提供，离线时不会在本地缓存网页内容。");
        tip.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f);
        tip.setTextColor(TEXT3);
        tip.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams lpTip = new LinearLayout.LayoutParams(MATCH, WRAP);
        lpTip.topMargin = dp(22);
        tip.setLayoutParams(lpTip);
        root.addView(tip);

        scroll.addView(root);
        setContentView(scroll);
    }

    private void cancelTimeout() {
        if (loadTimeout != null) { uiHandler.removeCallbacks(loadTimeout); loadTimeout = null; }
    }

    private String maskHost(String url) {
        try {
            String s = url.replaceFirst("^https?://", "").replaceAll("/.*$", "");
            int colon = s.lastIndexOf(':');
            String host = colon > 0 ? s.substring(0, colon) : s;
            String port = colon > 0 ? s.substring(colon) : "";
            return (host.length() > 2 ? host.substring(0, 2) : "") + "XXXX" + port;
        } catch (Exception e) { return "XXXX:XXXX"; }
    }

    /* ---------------- 工具 ---------------- */
    private String normalizeUrl(String raw) {
        raw = raw.trim();
        if (!raw.startsWith("http://") && !raw.startsWith("https://")) raw = "http://" + raw;
        if (!raw.endsWith("/")) raw += "/";
        return raw;
    }

    private void applyEdgeToEdge() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            getWindow().setStatusBarColor(Color.WHITE);
            getWindow().setNavigationBarColor(Color.WHITE);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                View decor = getWindow().getDecorView();
                decor.setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
            }
        }
    }

    private long lastBackAt = 0;

    /** 系统侧滑/返回键：先让网页端关闭阅读器、弹窗或回退视图栈，最后才退出应用。 */
    @Override
    public void onBackPressed() {
        if (offlineShown) { showConfig(); return; } // 连接失败页返回到配置页，方便改地址
        if (web == null) { super.onBackPressed(); return; }
        String js = "(function(){try{"
                + "var r=document.querySelector('.reader');"
                + "if(r){"
                + "  if(window.BREEZE_VIEWS&&typeof window.BREEZE_VIEWS.closeReader==='function'){window.BREEZE_VIEWS.closeReader();}"
                + "  else {var b=r.querySelector('[data-v=\"reader-close\"]');if(b)b.click();else r.remove();}"
                + "  return 'reader';}"
                + "var m=document.querySelector('.modal-mask,.reader-sheet-mask,.reader-picker-mask');"
                + "if(m){m.remove();return 'modal';}"
                + "if(window.BREEZE&&window.BREEZE.state&&window.BREEZE.state.view!=='home'){window.BREEZE.back();return 'back';}"
                + "return '';}catch(e){return ''}})()";
        web.evaluateJavascript(js, value -> {
            boolean handled = value != null && value.length() > 2;
            if (handled) return;
            long now = System.currentTimeMillis();
            if (now - lastBackAt < 2000) { finish(); }
            else { lastBackAt = now; Toast.makeText(MainActivity.this, "再按一次退出 Breeze", Toast.LENGTH_SHORT).show(); }
        });
    }

    @Override
    protected void onDestroy() {
        cancelTimeout();
        if (web != null) { web.destroy(); web = null; }
        LocalUpscale.stop();
        super.onDestroy();
    }

    private static final int MATCH = ViewGroup.LayoutParams.MATCH_PARENT;
    private static final int WRAP = ViewGroup.LayoutParams.WRAP_CONTENT;

    private int dp(int v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v,
                getResources().getDisplayMetrics()));
    }

    private GradientDrawable rounded(int color, int radius) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(color);
        d.setCornerRadius(radius);
        return d;
    }

    private GradientDrawable roundedEditText() {
        GradientDrawable d = new GradientDrawable();
        d.setColor(BG2);
        d.setCornerRadius(dp(10));
        d.setStroke(1, LINE);
        return d;
    }
}
