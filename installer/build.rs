use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};

const ICON: &str = "../src-tauri/icons/icon.ico";

fn digest(file: &Path) -> String {
    let shell = PathBuf::from(env::var_os("SystemRoot").expect("SystemRoot"))
        .join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    let output = Command::new(shell)
        .env("MOLLIPLOG_BUILD_INPUT", file)
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "$ErrorActionPreference='Stop'; (Get-FileHash -Algorithm SHA256 -LiteralPath $env:MOLLIPLOG_BUILD_INPUT).Hash",
        ])
        .output()
        .expect("start SHA-256 calculation");
    let hash = String::from_utf8(output.stdout)
        .expect("ASCII digest")
        .trim()
        .to_ascii_lowercase();
    assert!(
        output.status.success() && hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()),
        "failed to hash MOLLIPLOG_NSIS_PAYLOAD"
    );
    hash
}

fn main() {
    println!("cargo:rerun-if-env-changed=MOLLIPLOG_NSIS_PAYLOAD");
    println!("cargo:rerun-if-changed={ICON}");
    println!("cargo:rerun-if-changed=setup.manifest");
    println!("cargo:rerun-if-changed=src/wizard.html");
    println!("cargo:rerun-if-changed=src/wizard.css");
    println!("cargo:rerun-if-changed=src/wizard.js");

    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let dest = out.join("payload.bin");
    let (hash, bytes) = if let Some(path) = env::var_os("MOLLIPLOG_NSIS_PAYLOAD") {
        let source = PathBuf::from(path)
            .canonicalize()
            .expect("missing MOLLIPLOG_NSIS_PAYLOAD");
        println!("cargo:rerun-if-changed={}", source.display());
        let copied = fs::copy(&source, &dest).expect("copy NSIS payload");
        assert!(copied > 0, "empty NSIS payload");
        (digest(&dest), copied)
    } else {
        fs::write(&dest, []).unwrap();
        (String::new(), 0)
    };

    fs::write(
        out.join("payload.rs"),
        format!(
            "pub const HAS_PAYLOAD: bool = {};\npub const PAYLOAD_SHA256: &str = {hash:?};\npub const PAYLOAD_BYTES: u64 = {bytes};\n",
            !hash.is_empty()
        ),
    )
    .unwrap();

    let mut resource = tauri_winres::WindowsResource::new();
    resource
        .set_icon(ICON)
        .set("ProductName", "Molliplog")
        .set("FileDescription", "몰입로그 설치 (Molliplog Setup)")
        .set("CompanyName", "molliplog")
        .set("LegalCopyright", "Copyright © 2026 shrimpdev")
        .set("OriginalFilename", "molliplog-setup.exe")
        .set("ProductVersion", env!("CARGO_PKG_VERSION"))
        .set("FileVersion", env!("CARGO_PKG_VERSION"));
    resource
        .set_manifest_file("setup.manifest")
        .compile()
        .expect("embed Molliplog icon, version info and asInvoker manifest");
}
