import Foundation
import Combine

/// 客户端本地配置（服务器地址 / 账号 / 记住开关），存 UserDefaults。
final class AppState: ObservableObject {
    static let shared = AppState()

    private let kURL = "breeze.nas_url"
    private let kUser = "breeze.nas_user"
    private let kPass = "breeze.nas_pass"
    private let kRemember = "breeze.nas_remember"
    private let defaults = UserDefaults.standard

    @Published var serverURL: String {
        didSet { defaults.set(serverURL, forKey: kURL) }
    }
    @Published var username: String {
        didSet { defaults.set(username, forKey: kUser) }
    }
    @Published var password: String {
        didSet { defaults.set(password, forKey: kPass) }
    }
    @Published var remember: Bool {
        didSet { defaults.set(remember, forKey: kRemember) }
    }

    /// 是否已配置服务器地址（决定进配置页还是直接进 WebView）
    var isConfigured: Bool { !normalizeURL(serverURL).isEmpty }

    private init() {
        self.serverURL = defaults.string(forKey: kURL) ?? ""
        self.username = defaults.string(forKey: kUser) ?? "admin"
        self.password = defaults.string(forKey: kPass) ?? "admin"
        self.remember = defaults.object(forKey: kRemember) as? Bool ?? true
    }

    func save(url: String, user: String, pass: String, remember: Bool) {
        let normalized = Self.normalize(url)
        self.serverURL = normalized
        self.username = user.isEmpty ? "admin" : user
        self.password = pass.isEmpty ? "admin" : pass
        self.remember = remember
    }

    func clearCredentials() {
        defaults.removeObject(forKey: kURL)
        defaults.removeObject(forKey: kUser)
        defaults.removeObject(forKey: kPass)
        serverURL = ""
        username = "admin"
        password = "admin"
    }

    func normalizeURL(_ raw: String) -> String { Self.normalize(raw) }

    static func normalize(_ raw: String) -> String {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { return "" }
        if !s.hasPrefix("http://") && !s.hasPrefix("https://") { s = "http://" + s }
        if !s.hasSuffix("/") { s += "/" }
        return s
    }

    /// 打码显示主机地址（离线提示页用，避免泄露内网 IP）
    static func maskHost(_ url: String) -> String {
        guard let host = URL(string: url)?.host else { return "XXXX:XXXX" }
        let port = URL(string: url)?.port.map(String.init) ?? ""
        let head = host.count > 2 ? String(host.prefix(2)) : ""
        return head + "XXXX" + (port.isEmpty ? "" : ":\(port)")
    }
}
