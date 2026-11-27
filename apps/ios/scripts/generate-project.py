#!/usr/bin/env python3
"""Writes Bud.xcodeproj for the iOS prototype (xcodegen/tuist are not used).

Run from anywhere:  python3 apps/ios/scripts/generate-project.py [--team TEAMID]
Source folders are scanned, so adding a .swift file only needs a rerun.
Object IDs are hashes of stable names, so the output is deterministic.
"""
import argparse
import hashlib
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
parser = argparse.ArgumentParser()
parser.add_argument("--team", default=os.environ.get("BUD_IOS_TEAM", ""), help="Apple Developer Team ID for signing (or BUD_IOS_TEAM); empty builds for the simulator only")
parser.add_argument("--bundle", default=os.environ.get("BUD_IOS_BUNDLE", "dev.bud.app.ios"))
args = parser.parse_args()

def oid(*parts):
    return hashlib.md5("/".join(parts).encode()).hexdigest()[:24].upper()

def swift(folder):
    return sorted(str(p.relative_to(ROOT)) for p in (ROOT / folder).rglob("*.swift"))

SHARED = swift("Core") + swift("ScreenTime")
APP_ID = args.bundle
TARGETS = [
    dict(name="Bud", type="com.apple.product-type.application", product="Bud.app",
         sources=swift("App") + SHARED,
         resources=["App/Assets.xcassets", "App/Resources/Recursive.ttf", "App/Resources/Recursive-OFL.txt"],
         settings={"PRODUCT_BUNDLE_IDENTIFIER": APP_ID, "INFOPLIST_FILE": "App/Info.plist",
                   "CODE_SIGN_ENTITLEMENTS": "App/Bud.entitlements",
                   "ASSETCATALOG_COMPILER_APPICON_NAME": "AppIcon",
                   "LD_RUNPATH_SEARCH_PATHS": '"$(inherited) @executable_path/Frameworks"'}),
    dict(name="BudMonitor", type="com.apple.product-type.app-extension", product="BudMonitor.appex",
         sources=swift("Monitor") + SHARED, resources=[],
         settings={"PRODUCT_BUNDLE_IDENTIFIER": APP_ID + ".monitor", "INFOPLIST_FILE": "Monitor/Info.plist",
                   "CODE_SIGN_ENTITLEMENTS": "Monitor/BudMonitor.entitlements"}),
    dict(name="BudShield", type="com.apple.product-type.app-extension", product="BudShield.appex",
         sources=swift("Shield") + SHARED, resources=["Shield/Assets.xcassets"],
         settings={"PRODUCT_BUNDLE_IDENTIFIER": APP_ID + ".shield", "INFOPLIST_FILE": "Shield/Info.plist",
                   "CODE_SIGN_ENTITLEMENTS": "Shield/BudShield.entitlements"}),
    dict(name="BudShieldAction", type="com.apple.product-type.app-extension", product="BudShieldAction.appex",
         sources=swift("ShieldAction") + SHARED, resources=[],
         settings={"PRODUCT_BUNDLE_IDENTIFIER": APP_ID + ".shield-action",
                   "INFOPLIST_FILE": "ShieldAction/Info.plist",
                   "CODE_SIGN_ENTITLEMENTS": "ShieldAction/BudShieldAction.entitlements"}),
    # Hostless logic tests: they compile the shared sources directly and never launch the app.
    dict(name="BudTests", type="com.apple.product-type.bundle.unit-test", product="BudTests.xctest",
         sources=swift("Tests") + SHARED, resources=[],
         settings={"PRODUCT_BUNDLE_IDENTIFIER": APP_ID + ".tests", "GENERATE_INFOPLIST_FILE": "YES",
                   "CODE_SIGN_STYLE": "Manual", "CODE_SIGN_IDENTITY": '"-"', "DEVELOPMENT_TEAM": '""'}),
    # Simulator flow against a local device API (see README); its own scheme.
    dict(name="BudUITests", type="com.apple.product-type.bundle.ui-testing", product="BudUITests.xctest",
         sources=swift("UITests"), resources=[], depends=["Bud"],
         settings={"PRODUCT_BUNDLE_IDENTIFIER": APP_ID + ".uitests", "GENERATE_INFOPLIST_FILE": "YES",
                   "TEST_TARGET_NAME": "Bud", "CODE_SIGN_STYLE": "Manual", "CODE_SIGN_IDENTITY": '"-"',
                   "DEVELOPMENT_TEAM": '""'}),
]
TARGETS[0]["depends"] = ["BudMonitor", "BudShield", "BudShieldAction"]
EXTENSIONS = ["BudMonitor", "BudShield", "BudShieldAction"]
for t in TARGETS:
    if t["type"].endswith("app-extension"):
        t["settings"].update({
            "SKIP_INSTALL": "YES", "APPLICATION_EXTENSION_API_ONLY": "YES",
            "LD_RUNPATH_SEARCH_PATHS": '"$(inherited) @executable_path/Frameworks @executable_path/../../Frameworks"'})

FILE_TYPES = {".swift": "sourcecode.swift", ".plist": "text.plist.xml", ".entitlements": "text.plist.entitlements",
              ".xcassets": "folder.assetcatalog", ".ttf": "file", ".txt": "text"}
PRODUCT_TYPES = {".app": "wrapper.application", ".appex": "wrapper.app-extension", ".xctest": "wrapper.cfbundle"}

objects = {}
def add(key, body):
    objects[key] = body
    return key

# Files and groups mirror the folders.
all_files = sorted(set(sum((t["sources"] + t["resources"] for t in TARGETS), [])) | {
    "App/Info.plist", "App/Bud.entitlements", "Monitor/Info.plist", "Monitor/BudMonitor.entitlements",
    "Shield/Info.plist", "Shield/BudShield.entitlements", "ShieldAction/Info.plist",
    "ShieldAction/BudShieldAction.entitlements"})
file_ref = {}
for path in all_files:
    ext = Path(path).suffix
    file_ref[path] = add(oid("file", path), {
        "isa": "PBXFileReference", "lastKnownFileType": FILE_TYPES.get(ext, "file"),
        "path": Path(path).name, "sourceTree": '"<group>"'})

groups = {}
def group_for(folder):
    if folder in groups:
        return groups[folder]
    key = oid("group", folder)
    groups[folder] = key
    add(key, {"isa": "PBXGroup", "children": [], "path": Path(folder).name, "sourceTree": '"<group>"'})
    parent = str(Path(folder).parent)
    if parent != ".":
        objects[group_for(parent)]["children"].append(key)
    return key
for path in all_files:
    objects[group_for(str(Path(path).parent))]["children"].append(file_ref[path])

product_ref = {}
for t in TARGETS:
    ext = Path(t["product"]).suffix
    product_ref[t["name"]] = add(oid("product", t["name"]), {
        "isa": "PBXFileReference", "explicitFileType": PRODUCT_TYPES[ext], "includeInIndex": "0",
        "path": t["product"], "sourceTree": "BUILT_PRODUCTS_DIR"})
products = add(oid("group", "Products"), {"isa": "PBXGroup", "children": list(product_ref.values()),
                                          "name": "Products", "sourceTree": '"<group>"'})
top = sorted({p.split("/")[0] for p in all_files})
main_group = add(oid("group", "main"), {"isa": "PBXGroup", "children": [groups[f] for f in top] + [products],
                                        "sourceTree": '"<group>"'})

def configs(owner, settings_by_config):
    keys = []
    for name, settings in settings_by_config.items():
        keys.append(add(oid("config", owner, name), {
            "isa": "XCBuildConfiguration", "buildSettings": settings, "name": name}))
    return add(oid("configlist", owner), {
        "isa": "XCConfigurationList", "buildConfigurations": keys,
        "defaultConfigurationIsVisible": "0", "defaultConfigurationName": "Release"})

project_common = {
    "ALWAYS_SEARCH_USER_PATHS": "NO", "CLANG_ENABLE_MODULES": "YES", "CLANG_ENABLE_OBJC_ARC": "YES",
    "CODE_SIGN_STYLE": "Automatic", "DEVELOPMENT_TEAM": args.team or '""', "CURRENT_PROJECT_VERSION": "1",
    "MARKETING_VERSION": "0.1.0", "ENABLE_STRICT_OBJC_MSGSEND": "YES", "ENABLE_USER_SCRIPT_SANDBOXING": "YES",
    "IPHONEOS_DEPLOYMENT_TARGET": "17.0", "SDKROOT": "iphoneos", "SWIFT_VERSION": "5.0",
    "TARGETED_DEVICE_FAMILY": '"1,2"', "SWIFT_EMIT_LOC_STRINGS": "NO", "DEVELOPMENT_LANGUAGE": "en",
}
project_configs = configs("project", {
    "Debug": {**project_common, "DEBUG_INFORMATION_FORMAT": "dwarf", "ENABLE_TESTABILITY": "YES",
              "GCC_OPTIMIZATION_LEVEL": "0", "ONLY_ACTIVE_ARCH": "YES",
              "SWIFT_ACTIVE_COMPILATION_CONDITIONS": '"DEBUG $(inherited)"', "SWIFT_OPTIMIZATION_LEVEL": '"-Onone"'},
    "Release": {**project_common, "DEBUG_INFORMATION_FORMAT": '"dwarf-with-dsym"', "SWIFT_COMPILATION_MODE": "wholemodule",
                "SWIFT_OPTIMIZATION_LEVEL": '"-O"', "VALIDATE_PRODUCT": "YES"},
})

target_keys = {}
for t in TARGETS:
    name = t["name"]
    def build_files(kind, paths):
        return [add(oid("buildfile", name, kind, p), {"isa": "PBXBuildFile", "fileRef": file_ref[p]}) for p in paths]
    phases = [
        add(oid("phase", name, "sources"), {"isa": "PBXSourcesBuildPhase", "buildActionMask": "2147483647",
            "files": build_files("src", t["sources"]), "runOnlyForDeploymentPostprocessing": "0"}),
        add(oid("phase", name, "frameworks"), {"isa": "PBXFrameworksBuildPhase", "buildActionMask": "2147483647",
            "files": [], "runOnlyForDeploymentPostprocessing": "0"}),
        add(oid("phase", name, "resources"), {"isa": "PBXResourcesBuildPhase", "buildActionMask": "2147483647",
            "files": build_files("res", t["resources"]), "runOnlyForDeploymentPostprocessing": "0"}),
    ]
    dependencies = []
    if name == "Bud":
        embeds = [add(oid("buildfile", name, "embed", e), {
            "isa": "PBXBuildFile", "fileRef": product_ref[e],
            "settings": "{ATTRIBUTES = (RemoveHeadersOnCopy, ); }"}) for e in EXTENSIONS]
        phases.append(add(oid("phase", name, "embed"), {
            "isa": "PBXCopyFilesBuildPhase", "buildActionMask": "2147483647", "dstPath": '""',
            "dstSubfolderSpec": "13", "files": embeds, "name": '"Embed Foundation Extensions"',
            "runOnlyForDeploymentPostprocessing": "0"}))

    for e in t.get("depends", []):
        proxy = add(oid("proxy", name, e), {"isa": "PBXContainerItemProxy", "containerPortal": oid("project"),
            "proxyType": "1", "remoteGlobalIDString": oid("target", e), "remoteInfo": e})
        dependencies.append(add(oid("dependency", name, e), {"isa": "PBXTargetDependency",
            "target": oid("target", e), "targetProxy": proxy}))
    settings = dict(t["settings"])
    settings.setdefault("PRODUCT_NAME", '"$(TARGET_NAME)"')
    settings.setdefault("SWIFT_EMIT_LOC_STRINGS", "NO")
    target_keys[name] = add(oid("target", name), {
        "isa": "PBXNativeTarget", "buildConfigurationList": configs(name, {"Debug": settings, "Release": settings}),
        "buildPhases": phases, "buildRules": [], "dependencies": dependencies, "name": name,
        "productName": name, "productReference": product_ref[name], "productType": f'"{t["type"]}"'})

add(oid("project"), {
    "isa": "PBXProject",
    "attributes": "{BuildIndependentTargetsInParallel = 1; LastSwiftUpdateCheck = 2700; LastUpgradeCheck = 2700; }",
    "buildConfigurationList": project_configs, "compatibilityVersion": '"Xcode 14.0"',
    "developmentRegion": "en", "hasScannedForEncodings": "0", "knownRegions": ["en", "Base"],
    "mainGroup": main_group, "productRefGroup": products, "projectDirPath": '""', "projectRoot": '""',
    "targets": [target_keys[t["name"]] for t in TARGETS]})

def value(v, indent):
    pad = "\t" * indent
    if isinstance(v, dict):
        inner = "".join(f"{pad}\t{k} = {value(x, indent + 1)};\n" for k, x in sorted(v.items()))
        return "{\n" + inner + pad + "}"
    if isinstance(v, list):
        return "(\n" + "".join(f"{pad}\t{value(x, indent + 1)},\n" for x in v) + pad + ")"
    s = str(v)
    if s and all(c.isalnum() or c in "._/$-" for c in s) and not s.startswith("$("):
        return s
    if s.startswith(("{", '"')):
        return s
    return '"' + s.replace('"', '\\"') + '"'

out = ["// !$*UTF8*$!", "{", "\tarchiveVersion = 1;", "\tclasses = {", "\t};", "\tobjectVersion = 56;",
       "\tobjects = {"]
for isa in sorted({o["isa"] for o in objects.values()}):
    out.append(f"\n/* Begin {isa} section */")
    for key in sorted(k for k, o in objects.items() if o["isa"] == isa):
        body = objects[key]
        fields = "".join(f"\t\t\t{k} = {value(v, 3)};\n" for k, v in [("isa", isa)] + sorted(
            (k, v) for k, v in body.items() if k != "isa"))
        out.append(f"\t\t{key} = {{\n{fields}\t\t}};")
    out.append(f"/* End {isa} section */")
out += ["\t};", f"\trootObject = {oid('project')};", "}", ""]

project = ROOT / "Bud.xcodeproj"
(project / "xcshareddata" / "xcschemes").mkdir(parents=True, exist_ok=True)
(project / "project.pbxproj").write_text("\n".join(out))

def ref(name):
    return (f'<BuildableReference BuildableIdentifier = "primary" BlueprintIdentifier = "{oid("target", name)}" '
            f'BuildableName = "{next(t["product"] for t in TARGETS if t["name"] == name)}" '
            f'BlueprintName = "{name}" ReferencedContainer = "container:Bud.xcodeproj"></BuildableReference>')
def scheme(testable):
    return f'''<?xml version="1.0" encoding="UTF-8"?>
<Scheme LastUpgradeVersion = "2700" version = "1.7">
   <BuildAction parallelizeBuildables = "YES" buildImplicitDependencies = "YES">
      <BuildActionEntries>
         <BuildActionEntry buildForTesting = "YES" buildForRunning = "YES" buildForProfiling = "YES" buildForArchiving = "YES" buildForAnalyzing = "YES">
            {ref("Bud")}
         </BuildActionEntry>
      </BuildActionEntries>
   </BuildAction>
   <TestAction buildConfiguration = "Debug" selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB" shouldUseLaunchSchemeArgsEnv = "YES">
      <Testables>
         <TestableReference skipped = "NO">
            {ref(testable)}
         </TestableReference>
      </Testables>
   </TestAction>
   <LaunchAction buildConfiguration = "Debug" selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB" launchStyle = "0" useCustomWorkingDirectory = "NO" ignoresPersistentStateOnLaunch = "NO" debugDocumentVersioning = "YES" debugServiceExtension = "internal" allowLocationSimulation = "YES">
      <BuildableProductRunnable runnableDebuggingMode = "0">
         {ref("Bud")}
      </BuildableProductRunnable>
   </LaunchAction>
   <ProfileAction buildConfiguration = "Release" shouldUseLaunchSchemeArgsEnv = "YES" savedToolIdentifier = "" useCustomWorkingDirectory = "NO" debugDocumentVersioning = "YES">
      <BuildableProductRunnable runnableDebuggingMode = "0">
         {ref("Bud")}
      </BuildableProductRunnable>
   </ProfileAction>
   <AnalyzeAction buildConfiguration = "Debug"></AnalyzeAction>
   <ArchiveAction buildConfiguration = "Release" revealArchiveInOrganizer = "YES"></ArchiveAction>
</Scheme>
'''
(project / "xcshareddata" / "xcschemes" / "Bud.xcscheme").write_text(scheme("BudTests"))
(project / "xcshareddata" / "xcschemes" / "BudUITests.xcscheme").write_text(scheme("BudUITests"))
print(f"Wrote {project.relative_to(ROOT.parent.parent)} ({len(objects)} objects, team {args.team or "none"})")
