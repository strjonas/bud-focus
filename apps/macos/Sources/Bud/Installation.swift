import Foundation

enum Installation {
    static func register() throws {
        let bundle = Bundle.main
        guard bundle.bundleIdentifier == "dev.bud.app", bundle.bundleURL.pathExtension == "app",
              let launcher = bundle.url(forResource:"native-host",withExtension:nil),
              let key = bundle.url(forResource:"extension-id",withExtension:"txt") else {
            throw Failure("Open the packaged Bud.app to register Chrome and start at login.")
        }
        let extensionID = try String(contentsOf:key,encoding:.utf8).trimmingCharacters(in:.whitespacesAndNewlines)
        guard extensionID.count == 32,extensionID.allSatisfy({("a"..."p").contains(String($0))}) else {
            throw Failure("Invalid packaged Chrome extension identity")
        }
        let home = FileManager.default.homeDirectoryForCurrentUser
        let host = home.appendingPathComponent("Library/Application Support/Google/Chrome/NativeMessagingHosts/dev.bud.host.json")
        let login = home.appendingPathComponent("Library/LaunchAgents/dev.bud.login.plist")
        let manifest: [String:Any] = ["name":"dev.bud.host","description":"Bud local schedule broker","path":launcher.path,"type":"stdio",
                                    "allowed_origins":["chrome-extension://"+extensionID+"/"]]
        let agent: [String:Any] = ["Label":"dev.bud.login","ProgramArguments":["/usr/bin/open",bundle.bundleURL.path],
                                 "RunAtLoad":true,"LimitLoadToSessionType":"Aqua"]
        try save(JSONSerialization.data(withJSONObject:manifest,options:[.prettyPrinted,.sortedKeys]),to:host)
        try save(PropertyListSerialization.data(fromPropertyList:agent,format:.xml,options:0),to:login)
    }
    private static func save(_ data:Data,to url:URL) throws {
        try FileManager.default.createDirectory(at:url.deletingLastPathComponent(),withIntermediateDirectories:true)
        // Opening Bud again is safe and keeps the registration correct if it moved.
        if (try? Data(contentsOf:url)) != data {try data.write(to:url,options:.atomic)}
        try FileManager.default.setAttributes([.posixPermissions:0o600],ofItemAtPath:url.path)
    }
}
