import SwiftUI

/// 主题色（与网页端默认绿色一致）
private let ACCENT = Color(red: 0x10/255, green: 0xB9/255, blue: 0x81/255)
private let BG = Color.white
private let BG2 = Color(red: 0xF4/255, green: 0xF6/255, blue: 0xF8/255)
private let LINE = Color(red: 0xE3/255, green: 0xE7/255, blue: 0xEB/255)
private let TEXT = Color(red: 0x1F/255, green: 0x24/255, blue: 0x30/255)
private let TEXT3 = Color(red: 0x8A/255, green: 0x90/255, blue: 0x9C/255)

struct ContentView: View {
    @ObservedObject private var state = AppState.shared
    @State private var showConfig = false
    @State private var isOffline = false
    @State private var progress: Double = 0
    @StateObject private var backBridge = BackBridge()
    /// 换服务器时递增，强制重建 WebView
    @State private var webKey = 0

    private var serverURL: String { state.normalizeURL(state.serverURL) }

    var body: some View {
        Group {
            if showConfig || !state.isConfigured {
                ConfigView(onConnect: connect)
            } else if isOffline {
                OfflineView(url: serverURL,
                            onRetry: { isOffline = false; webKey += 1 },
                            onChangeServer: { showConfig = true; isOffline = false })
            } else if let url = URL(string: serverURL) {
                ZStack(alignment: .top) {
                    WebView(url: url,
                            username: state.username,
                            password: state.password,
                            isOffline: $isOffline,
                            progress: $progress,
                            bridge: backBridge)
                        .id(webKey)
                        .ignoresSafeArea()

                    // 顶部加载进度条
                    if progress < 1.0 {
                        GeometryReader { geo in
                            ACCENT
                                .frame(width: geo.size.width * CGFloat(progress), height: 3)
                                .animation(.easeOut(duration: 0.15), value: progress)
                        }
                        .frame(height: 3)
                    }

                    // 右上角悬浮工具：返回 + 设置（安全区适配）
                    HStack {
                        Spacer()
                        VStack(spacing: 10) {
                            Button(action: { backBridge.back() }) {
                                Image(systemName: "chevron.left")
                                    .font(.system(size: 18, weight: .semibold))
                            }
                            Button(action: { showConfig = true }) {
                                Image(systemName: "gearshape")
                                    .font(.system(size: 17, weight: .medium))
                            }
                        }
                        .padding(10)
                        .background(Color.white.opacity(0.9))
                        .clipShape(RoundedRectangle(cornerRadius: 12))
                        .shadow(color: Color.black.opacity(0.1), radius: 6, x: 0, y: 2)
                        .padding(.top, safeTop + 44)
                        .padding(.trailing, 12)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .animation(.default, value: showConfig)
    }

    private var safeTop: CGFloat {
        (UIApplication.shared.connectedScenes.first as? UIWindowScene)?
            .windows.first?.safeAreaInsets.top ?? 0
    }

    private func connect() {
        showConfig = false
        isOffline = false
        progress = 0
        webKey += 1
    }
}

// MARK: - 配置页
private struct ConfigView: View {
    let onConnect: () -> Void
    @ObservedObject private var state = AppState.shared
    @State private var url: String
    @State private var user: String
    @State private var pass: String
    @State private var remember: Bool

    init(onConnect: @escaping () -> Void) {
        self.onConnect = onConnect
        _url = State(initialValue: AppState.shared.serverURL)
        _user = State(initialValue: AppState.shared.username)
        _pass = State(initialValue: AppState.shared.password)
        _remember = State(initialValue: AppState.shared.remember)
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                Image("Logo")
                    .resizable()
                    .scaledToFit()
                    .frame(width: 84, height: 84)
                    .clipShape(RoundedRectangle(cornerRadius: 18))
                    .padding(.top, 40)

                Text("Breeze 漫画").font(.system(size: 26, weight: .bold)).foregroundColor(TEXT)
                Text("连接到你的 NAS 服务，开始阅读")
                    .font(.system(size: 13)).foregroundColor(TEXT3)
                    .padding(.bottom, 16)

                field(label: "NAS 地址", placeholder: "例如 192.168.1.100:18083",
                      text: $url, keyboard: .URL)
                field(label: "账号", placeholder: "登录账号", text: $user, keyboard: .default)
                field(label: "密码", placeholder: "登录密码", text: $pass, keyboard: .default, secure: true)

                Toggle("记住地址与账号", isOn: $remember)
                    .font(.system(size: 13)).foregroundColor(TEXT3)
                    .padding(.top, 4)

                Button(action: {
                    state.save(url: url, user: user, pass: pass, remember: remember)
                    onConnect()
                }) {
                    Text("连 接")
                        .font(.system(size: 16, weight: .bold))
                        .foregroundColor(.white)
                        .frame(maxWidth: .infinity, minHeight: 50)
                        .background(ACCENT)
                        .cornerRadius(12)
                }
                .padding(.top, 10)

                Text("首次使用请确保 NAS 上的 Breeze 服务已启动（默认端口 18083）。")
                    .font(.system(size: 11.5)).foregroundColor(TEXT3)
                    .multilineTextAlignment(.center)
                    .padding(.top, 12)
                    .padding(.bottom, 30)
            }
            .padding(.horizontal, 28)
        }
        .background(BG.ignoresSafeArea())
    }

    private func field(label: String, placeholder: String, text: Binding<String>,
                       keyboard: UIKeyboardType, secure: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(.system(size: 13, weight: .semibold)).foregroundColor(TEXT)
            Group {
                if secure {
                    SecureField(placeholder, text: text)
                } else {
                    TextField(placeholder, text: text)
                }
            }
            .keyboardType(keyboard)
            .autocapitalization(.none)
            .disableAutocorrection(true)
            .font(.system(size: 14))
            .padding(14)
            .background(BG2)
            .cornerRadius(10)
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(LINE, lineWidth: 1))
        }
    }
}

// MARK: - 离线提示页
private struct OfflineView: View {
    let url: String
    let onRetry: () -> Void
    let onChangeServer: () -> Void

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                Image("Logo")
                    .resizable().scaledToFit()
                    .frame(width: 72, height: 72)
                    .clipShape(RoundedRectangle(cornerRadius: 16))
                    .padding(.top, 60)

                Text("无法连接服务器")
                    .font(.system(size: 22, weight: .bold)).foregroundColor(TEXT)
                Text("当前网络访问不到 NAS 上的 Breeze 服务。\n请连接 NAS 所在网络（或回家的 VPN）后重试，也可检查服务器地址。")
                    .font(.system(size: 13)).foregroundColor(TEXT3)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 16)
                Text("当前服务器：\(AppState.maskHost(url))（已打码）")
                    .font(.system(size: 12)).foregroundColor(TEXT3)

                Button(action: onRetry) {
                    Text("重 试 连 接")
                        .font(.system(size: 16, weight: .bold)).foregroundColor(.white)
                        .frame(maxWidth: .infinity, minHeight: 50).background(ACCENT).cornerRadius(12)
                }
                .padding(.top, 16)

                Button(action: onChangeServer) {
                    Text("修改服务器地址")
                        .font(.system(size: 15)).foregroundColor(TEXT)
                        .frame(maxWidth: .infinity, minHeight: 50).background(BG2).cornerRadius(12)
                        .overlay(RoundedRectangle(cornerRadius: 12).stroke(LINE, lineWidth: 1))
                }

                Text("Breeze 客户端只负责承载网页，界面与漫画数据都由 NAS 服务提供，离线时不会在本地缓存网页内容。")
                    .font(.system(size: 11.5)).foregroundColor(TEXT3)
                    .multilineTextAlignment(.center)
                    .padding(.top, 20)
                    .padding(.bottom, 30)
            }
            .padding(.horizontal, 28)
        }
        .background(BG.ignoresSafeArea())
    }
}
