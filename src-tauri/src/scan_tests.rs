use super::*;
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

fn unique_temp_dir(prefix: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    std::env::temp_dir().join(format!("{}_{}", prefix, nanos))
}

#[test]
fn entry_preferred_candidates_use_relative_paths_only() {
    let base = PathBuf::from(r"D:\sdk");
    let entry = FlashFileEntry {
        key: "hifi4".to_string(),
        display_name: "HIFI4".to_string(),
        file_name: "nuttx_hifi.bin".to_string(),
        address: "0x30E10000".to_string(),
        relative_paths: vec!["rtos/nuttx".to_string(), ".".to_string()],
    };

    let candidates = entry_preferred_candidates(&base, &entry);

    assert!(candidates.contains(&base.join("rtos").join("nuttx").join("nuttx_hifi.bin")));
    assert!(candidates.contains(&base.join("nuttx_hifi.bin")));
}

#[test]
fn should_network_relative_deep_scan_depends_on_per_entry_cache_hit() {
    let temp_dir = unique_temp_dir("bes_scan_test");
    fs::create_dir_all(&temp_dir).expect("create temp dir");

    let source = temp_dir.join("source.bin");
    let cached = temp_dir.join("cached.bin");
    fs::write(&source, b"source").expect("write source");
    fs::write(&cached, b"cached").expect("write cached");

    let mut manifest = HashMap::<String, CacheEntry>::new();
    manifest.insert(
        "entry".to_string(),
        CacheEntry {
            source: path_to_string(&source),
            size: 6,
            modified_secs: 0,
            cached_file: path_to_string(&cached),
        },
    );

    let with_cache = vec![source.clone()];
    let no_cache = vec![temp_dir.join("other.bin")];

    assert!(!should_network_relative_deep_scan(true, &manifest, &with_cache));
    assert!(should_network_relative_deep_scan(true, &manifest, &no_cache));
    assert!(!should_network_relative_deep_scan(false, &manifest, &no_cache));

    let _ = fs::remove_file(&source);
    let _ = fs::remove_file(&cached);
    let _ = fs::remove_dir_all(&temp_dir);
}
