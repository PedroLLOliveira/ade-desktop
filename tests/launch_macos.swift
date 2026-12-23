// Open the exact application copied from the DMG through Launch Services.
import AppKit

let url = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let home = CommandLine.arguments[2]
let options = NSWorkspace.OpenConfiguration()
options.createsNewApplicationInstance = true
options.environment = ["ADE_HOME": home]
let deadline = Date().addingTimeInterval(60)
var instance: NSRunningApplication?
var failed = false
NSWorkspace.shared.openApplication(at: url, configuration: options) { app, error in
    instance = app
    failed = error != nil || app == nil
}
func waitFor(_ condition: () -> Bool) -> Bool {
    while !condition() && Date() < deadline {
        RunLoop.current.run(until: Date().addingTimeInterval(0.15))
    }
    return condition()
}
guard waitFor({ instance != nil || failed }), let app = instance else {
    fatalError("Launch Services did not open ADE")
}
guard app.bundleURL?.resolvingSymlinksInPath().path == url.resolvingSymlinksInPath().path else {
    fatalError("Launch Services opened another copy of ADE")
}
let database = home + "/ade.sqlite3"
let ready = waitFor { app.isTerminated || FileManager.default.fileExists(atPath: database) }
RunLoop.current.run(until: Date().addingTimeInterval(2))
let running = ready && !app.isTerminated && FileManager.default.fileExists(atPath: database)
if !app.isTerminated {
    app.terminate()
    if !waitFor({ app.isTerminated }) { app.forceTerminate() }
}
guard running else { fatalError("ADE did not open the isolated profile") }
print("OK Launch Services")
