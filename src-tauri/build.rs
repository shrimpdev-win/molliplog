fn main() {
    let policy_path =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/config/backup-policy.json");
    println!("cargo:rerun-if-changed={}", policy_path.display());
    let policy: serde_json::Value = serde_json::from_str(
        &std::fs::read_to_string(policy_path).expect("read shared backup policy"),
    )
    .expect("valid backup policy JSON");
    let positive = |key: &str| {
        policy[key]
            .as_u64()
            .filter(|value| *value > 0)
            .unwrap_or_else(|| panic!("backup policy {key} must be a positive integer"))
    };
    for key in [
        "dailyDays",
        "checkpointCopies",
        "beforeRestoreCopies",
        "intervalMinutes",
    ] {
        positive(key);
    }
    // TypeScript imports this JSON directly. Rust derives its retention constants
    // at build time, so changing policy cannot leave a second handwritten value.
    let generated = format!(
        "pub const CHECKPOINT_COPIES: usize = {};\npub const BEFORE_RESTORE_COPIES: usize = {};\n",
        positive("checkpointCopies"),
        positive("beforeRestoreCopies")
    );
    let output = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    std::fs::write(output.join("backup_policy.rs"), generated)
        .expect("write backup policy constants");
    tauri_build::build()
}
