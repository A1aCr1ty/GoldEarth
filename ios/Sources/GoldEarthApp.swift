import SwiftUI
import SafariServices
import Combine

@main
struct GoldEarthApp: App {
    var body: some Scene {
        WindowGroup {
            RootView()
        }
    }
}

enum BridgeDefaults {
    static var server: String {
        guard let raw = Bundle.main.object(forInfoDictionaryKey: "GoldEarthDefaultBridgeURL") as? String else { return "" }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed == "$(DEFAULT_BRIDGE_HOST)" ? "" : trimmed
    }

    static func normalizedBase(_ raw: String) -> String {
        var value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        while value.hasSuffix("/") { value.removeLast() }
        if !value.lowercased().hasPrefix("http://") && !value.lowercased().hasPrefix("https://") {
            value = "http://" + value
        }
        return value
    }
}

final class BridgeSession: ObservableObject {
    @Published var server: String {
        didSet { UserDefaults.standard.set(server, forKey: "bridgeServer") }
    }
    @Published var token: String {
        didSet { UserDefaults.standard.set(token, forKey: "bridgeToken") }
    }
    @Published var showSettings = false

    init() {
        let defaults = UserDefaults.standard
        self.server = defaults.string(forKey: "bridgeServer") ?? BridgeDefaults.server
        self.token = defaults.string(forKey: "bridgeToken") ?? ""
    }

    var pageURL: URL? {
        guard !token.isEmpty, !server.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        let base = BridgeDefaults.normalizedBase(server)
        guard var components = URLComponents(string: base) else { return nil }
        var items = components.queryItems ?? []
        items.append(URLQueryItem(name: "token", value: token))
        components.queryItems = items
        var urlString = components.url?.absoluteString ?? base
        if !urlString.contains("#") { urlString += "#/home" }
        return URL(string: urlString)
    }
}

struct RootView: View {
    @StateObject private var session = BridgeSession()

    var body: some View {
        Group {
            if let url = session.pageURL, !session.showSettings {
                WebViewContainer(url: url, onOpenSettings: { session.showSettings = true })
                    .id(url.absoluteString)
                    .ignoresSafeArea()
            } else {
                ConnectionSetupView()
            }
        }
        .environmentObject(session)
    }
}

struct ConnectionSetupView: View {
    @EnvironmentObject private var session: BridgeSession
    @State private var serverInput = ""
    @State private var codeInput = ""
    @State private var busy = false
    @State private var errorText = ""
    @FocusState private var focusedField: Bool

    var body: some View {
        NavigationView {
            Form {
                Section {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("连接电脑上的 GoldEarth")
                            .font(.title2.bold())
                        Text("手机端直接复用电脑上的笔记、行情、知识库和 Agent。请保持电脑端 GoldEarth 和桥接服务运行，并让手机与电脑连接同一 Wi-Fi。")
                            .font(.footnote)
                            .foregroundColor(.secondary)
                    }
                    .padding(.vertical, 8)
                }
                Section("电脑服务") {
                    TextField("例如 192.168.1.20:17890", text: $serverInput)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled(true)
                        .focused($focusedField)
                    TextField("6 位配对码", text: $codeInput)
                        .keyboardType(.numberPad)
                        .onChange(of: codeInput) { newValue in
                            let digits = String(newValue.filter { $0.isNumber }.prefix(6))
                            if digits != newValue { codeInput = digits }
                        }
                }
                Section {
                    Button {
                        Task { await pair() }
                    } label: {
                        HStack {
                            Spacer()
                            if busy { ProgressView().padding(.trailing, 8) }
                            Text(busy ? "正在配对…" : "配对并打开 GoldEarth").fontWeight(.semibold)
                            Spacer()
                        }
                    }
                    .disabled(busy || codeInput.count != 6 || serverInput.trimmingCharacters(in: .whitespaces).isEmpty)
                }
                if !errorText.isEmpty {
                    Section {
                        Text(errorText).font(.footnote).foregroundColor(.red)
                    }
                }
                Section {
                    Text("配对码显示在电脑桥接服务的启动信息中。首次配对成功后，令牌会保存在本机，下次打开 App 直接进入。")
                        .font(.caption)
                        .foregroundColor(.secondary)
                }
            }
            .navigationTitle("GoldEarth")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if !session.token.isEmpty && session.pageURL != nil {
                    ToolbarItem(placement: .navigationBarLeading) {
                        Button("返回") { session.showSettings = false }
                    }
                }
            }
            .onAppear {
                if serverInput.isEmpty { serverInput = session.server }
                focusedField = serverInput.isEmpty
            }
        }
        .navigationViewStyle(StackNavigationViewStyle())
    }

    private func pair() async {
        busy = true
        errorText = ""
        let base = BridgeDefaults.normalizedBase(serverInput)
        guard let pairURL = URL(string: base + "/api/pair") else {
            errorText = "电脑地址格式不正确"
            busy = false
            return
        }
        var request = URLRequest(url: pairURL, timeoutInterval: 15)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONSerialization.data(withJSONObject: ["code": codeInput])
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            guard status == 200, let token = object?["token"] as? String, !token.isEmpty else {
                errorText = (object?["error"] as? String) ?? "配对失败（HTTP \(status)）"
                busy = false
                return
            }
            session.server = base
            session.token = token
            codeInput = ""
            session.showSettings = false
        } catch {
            errorText = "无法连接电脑桥接服务：\(error.localizedDescription)。请确认地址正确、电脑和手机在同一 Wi-Fi。"
        }
        busy = false
    }
}

final class WebViewStore: ObservableObject {
    @Published var reloadID = 0
    @Published var reloadHandler: (() -> Void)?
}

struct WebViewContainer: View {
    let url: URL
    let onOpenSettings: () -> Void
    @StateObject private var store = WebViewStore()
    @State private var loadFailed = false
    @State private var failureText = ""

    var body: some View {
        ZStack {
            BridgeWebView(url: url, store: store, onFailure: { message in
                failureText = message
                loadFailed = true
            }, onLoaded: {
                loadFailed = false
            })
            if loadFailed {
                VStack(spacing: 14) {
                    Image(systemName: "wifi.exclamationmark").font(.system(size: 42)).foregroundColor(.orange)
                    Text("无法连接到电脑端").font(.headline)
                    Text(failureText).font(.footnote).foregroundColor(.secondary).multilineTextAlignment(.center).padding(.horizontal, 28)
                    HStack(spacing: 12) {
                        Button("重试") {
                            loadFailed = false
                            store.reloadHandler?()
                        }
                        .buttonStyle(.borderedProminent)
                        Button("连接设置", action: onOpenSettings)
                            .buttonStyle(.bordered)
                    }
                }
                .padding()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color(UIColor.systemBackground))
            }
        }
    }
}
