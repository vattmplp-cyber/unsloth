// aarch64-pc-windows-msvc needs clang on PATH: ring and aws-lc-sys assemble via cc-rs with clang.
fn main() {
    println!("cargo:rerun-if-changed=windows/app-manifest.xml");
    for name in [
        "UNSLOTH_DESKTOP_BACKEND_VERSION",
        "UNSLOTH_DISABLE_RELEASE_AUTO_REPAIR",
        "UNSLOTH_PRESERVE_BACKEND_PACKAGES",
    ] {
        println!("cargo:rerun-if-env-changed={name}");
    }
    let windows = tauri_build::WindowsAttributes::new()
        .app_manifest(include_str!("windows/app-manifest.xml"));
    tauri_build::try_build(tauri_build::Attributes::new().windows_attributes(windows))
        .expect("failed to build Tauri application resources");
}
