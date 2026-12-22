import SwiftUI

@main
struct BreezePadApp: App {
    /// 状态栏深色文字（白底），对齐网页端浅色主题
    init() {
        UITextField.appearance().tintColor = UIColor(red: 0x10/255, green: 0xB9/255, blue: 0x81/255, alpha: 1)
    }

    var body: some Scene {
        WindowGroup {
            // WebView 内部自行 ignoresSafeArea 全屏；配置页/离线页遵守安全区，避免顶到刘海
            ContentView()
        }
    }
}
