#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use anyhow::Result;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use chrono::Local;
use once_cell::sync::Lazy;
use regex::Regex;
use rfd::FileDialog;
use serde::{Deserialize, Serialize};
use serialport::{DataBits, Parity, SerialPort, SerialPortType, StopBits};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

const MAX_RUNNING_PROGRESS: u8 = 90;
const WAITING_SYNC_PROGRESS: u8 = 85;
const ADB_EXEC_TIMEOUT_MS: u64 = 10_000;

static PERCENT_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(\d{1,3})%").unwrap());
static SEC_LEN_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)sec_len\s*=\s*(\d+)").unwrap());
static COM_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?i)COM(\d+)").unwrap());
static COM_IN_PARENS_RE: Lazy<Regex> =
    Lazy::new(|| Regex::new(r"(?i)\(\s*COM\d+\s*\)").unwrap());
static MULTI_SPACE_RE: Lazy<Regex> = Lazy::new(|| Regex::new(r"\s+").unwrap());
static DEFAULT_FLASH_FILE_CONFIG_JSON: &str = include_str!("../resources/flash_file_config.default.json");

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

#[cfg(windows)]
const CREATE_NEW_CONSOLE: u32 = 0x00000010;

#[cfg(windows)]
fn set_command_no_window(command: &mut Command) {
    use std::os::windows::process::CommandExt;

    command.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn set_command_no_window(_command: &mut Command) {}

#[derive(Clone, Default)]
struct AppState {
    flash_stop_requested: Arc<AtomicBool>,
    flash_pids: Arc<Mutex<HashMap<String, u32>>>,
    terminal: Arc<Mutex<Option<TerminalConnection>>>,
    adb_logcat_pid: Arc<Mutex<Option<u32>>>,
}

struct TerminalConnection {
    port_name: String,
    writer: Arc<Mutex<Box<dyn SerialPort>>>,
    stop_flag: Arc<AtomicBool>,
    reader_handle: Option<thread::JoinHandle<()>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct FlashFileEntry {
    key: String,
    #[serde(default)]
    display_name: String,
    file_name: String,
    address: String,
    #[serde(default)]
    relative_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct FlashFileConfigFile {
    entries: Vec<FlashFileEntry>,
}

#[derive(Debug, Clone, Serialize)]
struct PortInfo {
    index: String,
    name: String,
    description: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FlashConfig {
    ports: Vec<String>,
    programmer: String,
    files: HashMap<String, String>,
    file_entries: Option<Vec<FlashFileEntry>>,
    bluetooth_info: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FlashResult {
    port: String,
    success: bool,
    output: String,
    exit_code: i32,
}

#[derive(Debug, Clone, Serialize)]
struct FlashProgressPayload {
    port: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    progress: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TerminalConfig {
    port: String,
    baud_rate: u32,
    data_bits: u8,
    stop_bits: u8,
    parity: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ActionResult {
    success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    port: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveLogResult {
    success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    canceled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    file_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AdbDevice {
    serial: String,
    state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    product: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    device: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    transport_id: Option<String>,
    raw: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AdbListResult {
    adb_path: String,
    devices: Vec<AdbDevice>,
    stdout: String,
    stderr: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AdbExecRequest {
    serial: Option<String>,
    args: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AdbExecResult {
    success: bool,
    exit_code: i32,
    adb_path: String,
    command_preview: String,
    stdout: String,
    stderr: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AdbLogcatConfig {
    serial: Option<String>,
    extra_args: Option<Vec<String>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AdbOpenShellRequest {
    serial: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AdbLogcatStatusPayload {
    running: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    serial: Option<String>,
    message: String,
}

fn path_to_string(path: &Path) -> String {
    path.to_string_lossy().to_string()
}

fn default_flash_file_entries() -> Vec<FlashFileEntry> {
    default_flash_file_config().entries
}

fn default_flash_file_config() -> FlashFileConfigFile {
    serde_json::from_str(DEFAULT_FLASH_FILE_CONFIG_JSON)
        .expect("invalid default flash file config JSON")
}

// Flash config load/save normalization
fn normalize_flash_file_entries(entries: &[FlashFileEntry]) -> Vec<FlashFileEntry> {
    let mut used_keys = HashSet::<String>::new();
    let mut normalized_entries = Vec::<FlashFileEntry>::new();

    for (index, entry) in entries.iter().enumerate() {
        let display_name = if entry.display_name.trim().is_empty() {
            entry.file_name.trim()
        } else {
            entry.display_name.trim()
        };
        let file_name = entry.file_name.trim();
        if display_name.is_empty() || file_name.is_empty() {
            continue;
        }

        let mut key = entry.key.trim().to_ascii_lowercase();
        if key.is_empty() {
            key = file_name
                .chars()
                .map(|ch| if ch.is_ascii_alphanumeric() { ch } else { '_' })
                .collect::<String>();
        }
        key = key.trim_matches('_').to_string();
        if key.is_empty() {
            key = format!("flash_item_{}", index + 1);
        }

        let base_key = key.clone();
        let mut suffix = 2_usize;
        while used_keys.contains(&key) {
            key = format!("{}_{}", base_key, suffix);
            suffix += 1;
        }
        used_keys.insert(key.clone());

        let normalized_relative_paths = entry
            .relative_paths
            .iter()
            .map(|path| path.replace('\\', "/").trim().trim_matches('/').to_string())
            .filter(|path| !path.is_empty())
            .collect::<Vec<_>>();

        normalized_entries.push(FlashFileEntry {
            key,
            display_name: display_name.to_string(),
            file_name: file_name.to_string(),
            address: entry.address.trim().to_string(),
            relative_paths: normalized_relative_paths,
        });
    }

    if normalized_entries.is_empty() {
        return default_flash_file_entries();
    }

    normalized_entries
}

fn flash_file_config_path(app: &AppHandle) -> PathBuf {
    if let Ok(dir) = app.path().app_config_dir() {
        return dir.join("flash_file_config.json");
    }

    if let Ok(dir) = std::env::current_dir() {
        return dir.join("flash_file_config.json");
    }

    PathBuf::from("flash_file_config.json")
}

fn save_flash_file_config_internal(
    app: &AppHandle,
    entries: &[FlashFileEntry],
) -> std::result::Result<FlashFileConfigFile, String> {
    let normalized_entries = normalize_flash_file_entries(entries);
    let config = FlashFileConfigFile {
        entries: normalized_entries,
    };

    let path = flash_file_config_path(app);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|err| err.to_string())?;
    }

    let data = serde_json::to_string_pretty(&config).map_err(|err| err.to_string())?;
    fs::write(&path, data).map_err(|err| err.to_string())?;
    Ok(config)
}

fn load_flash_file_config_internal(app: &AppHandle) -> FlashFileConfigFile {
    let path = flash_file_config_path(app);
    if let Ok(data) = fs::read_to_string(&path) {
        if let Ok(config) = serde_json::from_str::<FlashFileConfigFile>(&data) {
            let normalized = FlashFileConfigFile {
                entries: normalize_flash_file_entries(&config.entries),
            };
            if normalized != config {
                let _ = save_flash_file_config_internal(app, &normalized.entries);
            }
            return normalized;
        }
    }

    let default_config = default_flash_file_config();
    let _ = save_flash_file_config_internal(app, &default_config.entries);
    default_config
}

fn split_flash_addresses(address_text: &str) -> Vec<String> {
    address_text
        .split(|ch| ch == ',' || ch == '，')
        .map(|item| item.trim())
        .filter(|item| !item.is_empty())
        .map(|item| item.to_string())
        .collect()
}

fn should_flash_before_dual_chip(entry: &FlashFileEntry) -> bool {
    entry.key.eq_ignore_ascii_case("nuttx_bl")
        || entry.file_name.eq_ignore_ascii_case("nuttx_bl.bin")
}

fn append_flash_args_for_entry(args: &mut Vec<String>, entry: &FlashFileEntry, path: &str) {
    let address = entry.address.trim();
    if address.eq_ignore_ascii_case("appbinary") {
        args.push("-M".to_string());
        args.push("--appbinary".to_string());
        args.push(path.to_string());
        return;
    }

    let addresses = split_flash_addresses(address);
    if addresses.is_empty() {
        args.push("-M".to_string());
        args.push(path.to_string());
        return;
    }

    for addr in addresses {
        args.push("--addr".to_string());
        args.push(addr);
        args.push(path.to_string());
    }
}

// Scan candidate construction and strategy
fn candidate_from_relative_path(base: &Path, relative_path: &str, file_name: &str) -> Option<PathBuf> {
    let normalized = relative_path.replace('\\', "/");
    let trimmed = normalized.trim().trim_matches('/');
    if trimmed.is_empty() || trimmed == "." {
        return Some(base.join(file_name));
    }

    let candidate = base.join(trimmed);
    if candidate.is_file() {
        return Some(candidate);
    }

    Some(candidate.join(file_name))
}

fn entry_preferred_candidates(
    base: &Path,
    entry: &FlashFileEntry,
) -> Vec<PathBuf> {
    entry
        .relative_paths
        .iter()
        .filter_map(|path| candidate_from_relative_path(base, path, &entry.file_name))
        .collect::<Vec<_>>()
}

fn should_network_relative_deep_scan(
    is_network_base: bool,
    cache_manifest: &HashMap<String, CacheEntry>,
    preferred_candidates: &[PathBuf],
) -> bool {
    is_network_base
        && !preferred_candidates
            .iter()
            .any(|source| has_valid_cached_source(cache_manifest, source))
}

#[cfg(test)]
mod scan_tests;

fn has_valid_cached_source(manifest: &HashMap<String, CacheEntry>, source: &Path) -> bool {
    let source_text = path_to_string(source);
    manifest.values().any(|entry| {
        entry.source.eq_ignore_ascii_case(&source_text) && Path::new(&entry.cached_file).exists()
    })
}

fn first_existing(candidates: Vec<PathBuf>) -> Option<PathBuf> {
    candidates.into_iter().find(|path| path.exists())
}

fn find_file_in_relative_paths(
    base: &Path,
    relative_paths: &[String],
    target_name: &str,
) -> Option<PathBuf> {
    for relative_path in relative_paths {
        let normalized = relative_path.replace('\\', "/");
        let trimmed = normalized.trim().trim_matches('/');
        let dir = if trimmed.is_empty() || trimmed == "." {
            base.to_path_buf()
        } else {
            base.join(trimmed)
        };

        if !dir.exists() {
            continue;
        }

        let direct = dir.join(target_name);
        if direct.exists() {
            return Some(direct);
        }
    }

    None
}

fn resolve_resource_path(app: &AppHandle, relative: &str) -> PathBuf {
    let mut candidates = Vec::<PathBuf>::new();

    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join(relative));
    }

    // Tauri dev/runtime can place bundled resources under "resources".
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join(relative));
        candidates.push(cwd.join("resources").join(relative));
        candidates.push(cwd.join("..").join(relative));
        candidates.push(cwd.join("..").join("resources").join(relative));
    }

    // Compile-time manifest dir helps locate workspace resources in dev mode.
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    candidates.push(manifest_dir.join(relative));
    candidates.push(manifest_dir.join("..").join(relative));

    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            candidates.push(parent.join(relative));
            candidates.push(parent.join("resources").join(relative));
            candidates.push(parent.join("..").join(relative));
            candidates.push(parent.join("..").join("resources").join(relative));
            candidates.push(parent.join("..").join("..").join(relative));
            candidates.push(parent.join("..").join("..").join("resources").join(relative));
        }
    }

    first_existing(candidates).unwrap_or_else(|| PathBuf::from(relative))
}

fn command_available(command: &str, check_args: &[&str]) -> bool {
    let mut cmd = Command::new(command);
    set_command_no_window(&mut cmd);
    cmd.args(check_args)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

fn resolve_adb_executable(app: &AppHandle) -> Result<String> {
    for relative in [
        "adb.exe",
        "adb/adb.exe",
        "platform-tools/adb.exe",
        "platform-tools/adb",
        "adb/adb",
    ] {
        let candidate = resolve_resource_path(app, relative);
        if candidate.exists() && candidate.is_file() {
            return Ok(path_to_string(&candidate));
        }
    }

    if command_available("adb", &["version"]) {
        return Ok("adb".to_string());
    }

    Err(anyhow::anyhow!(
        "未找到 adb 可执行文件，请确认打包资源中包含 platform-tools/adb.exe 或将 adb 加入 PATH"
    ))
}

fn quote_shell_arg(text: &str) -> String {
    if text.contains(' ') || text.contains('"') {
        format!("\"{}\"", text.replace('"', "\\\""))
    } else {
        text.to_string()
    }
}

fn escape_ps_single_quoted(text: &str) -> String {
    text.replace('\'', "''")
}

fn encode_powershell_command(text: &str) -> String {
    let mut utf16le = Vec::<u8>::new();
    for unit in text.encode_utf16() {
        utf16le.extend_from_slice(&unit.to_le_bytes());
    }
    BASE64.encode(utf16le)
}

fn is_likely_interactive_adb_command(args: &[String]) -> bool {
    let Some(first) = args.first() else {
        return false;
    };

    if first.eq_ignore_ascii_case("logcat") {
        return true;
    }

    if !first.eq_ignore_ascii_case("shell") {
        return false;
    }

    if args.len() == 1 {
        return true;
    }

    if let Some(second) = args.get(1) {
        if args.len() <= 2
            && matches!(
                second.to_ascii_lowercase().as_str(),
                "sh" | "bash" | "cmd" | "su"
            )
        {
            return true;
        }
    }

    false
}

fn parse_adb_devices(stdout: &str) -> Vec<AdbDevice> {
    let mut devices = Vec::<AdbDevice>::new();

    for line in stdout.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with("List of devices attached") || trimmed.starts_with('*') {
            continue;
        }

        let mut tokens = trimmed.split_whitespace();
        let Some(serial) = tokens.next() else {
            continue;
        };

        let state = tokens.next().unwrap_or("unknown").to_string();
        let mut model = None::<String>;
        let mut product = None::<String>;
        let mut device = None::<String>;
        let mut transport_id = None::<String>;

        for token in tokens {
            if let Some(value) = token.strip_prefix("model:") {
                if !value.is_empty() {
                    model = Some(value.to_string());
                }
                continue;
            }
            if let Some(value) = token.strip_prefix("product:") {
                if !value.is_empty() {
                    product = Some(value.to_string());
                }
                continue;
            }
            if let Some(value) = token.strip_prefix("device:") {
                if !value.is_empty() {
                    device = Some(value.to_string());
                }
                continue;
            }
            if let Some(value) = token.strip_prefix("transport_id:") {
                if !value.is_empty() {
                    transport_id = Some(value.to_string());
                }
            }
        }

        devices.push(AdbDevice {
            serial: serial.to_string(),
            state,
            model,
            product,
            device,
            transport_id,
            raw: trimmed.to_string(),
        });
    }

    devices
}

fn stop_adb_logcat_internal(state: &AppState) -> Result<bool> {
    let pid = {
        let mut guard = state
            .adb_logcat_pid
            .lock()
            .map_err(|_| anyhow::anyhow!("adb logcat lock poisoned"))?;
        guard.take()
    };

    if let Some(pid) = pid {
        kill_pid(pid);
        return Ok(true);
    }

    Ok(false)
}

fn emit_adb_logcat_status(app: &AppHandle, running: bool, serial: Option<String>, message: &str) {
    let payload = AdbLogcatStatusPayload {
        running,
        serial,
        message: message.to_string(),
    };

    let _ = app.emit("adb-logcat-status", payload);
}

fn emit_flash_progress(
    app: &AppHandle,
    port: &str,
    progress: Option<u8>,
    status: Option<&str>,
    message: Option<&str>,
) {
    let payload = FlashProgressPayload {
        port: port.to_string(),
        progress,
        status: status.map(|value| value.to_string()),
        message: message.map(|value| value.to_string()),
    };

    let _ = app.emit("flash-progress", payload);
}

fn calculate_total_bytes(files: &HashMap<String, String>) -> u64 {
    let mut total = 0_u64;

    for (key, file_path) in files {
        let path = Path::new(file_path);
        if !path.exists() || !path.is_file() {
            continue;
        }

        if let Ok(meta) = fs::metadata(path) {
            total += meta.len();
            if key == "smf_json" {
                total += meta.len();
            }
        }
    }

    total
}

#[cfg(windows)]
fn is_network_path(path: &str) -> bool {
    let p = Path::new(path);
    if let Some(std::path::Component::Prefix(prefix)) = p.components().next() {
        match prefix.kind() {
            std::path::Prefix::UNC(..) | std::path::Prefix::VerbatimUNC(..) => return true,
            std::path::Prefix::Disk(drive) | std::path::Prefix::VerbatimDisk(drive) => {
                let drive_letter = (drive as char).to_ascii_uppercase();
                let root: Vec<u16> = format!("{}:\\", drive_letter)
                    .encode_utf16()
                    .chain(std::iter::once(0))
                    .collect();

                extern "system" {
                    fn GetDriveTypeW(lpRootPathName: *const u16) -> u32;
                }

                const DRIVE_REMOTE: u32 = 4;
                unsafe {
                    return GetDriveTypeW(root.as_ptr()) == DRIVE_REMOTE;
                }
            }
            _ => {}
        }
    }
    path.starts_with("\\\\")
}

#[cfg(not(windows))]
fn is_network_path(_path: &str) -> bool {
    false
}

/// Persistent cache directory for network files.
fn get_flash_cache_dir() -> PathBuf {
    let base = std::env::temp_dir().join("bes-flash-cache");
    let _ = fs::create_dir_all(&base);
    base
}

/// Metadata fingerprint used to detect remote file changes.
#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
struct CacheEntry {
    source: String,
    size: u64,
    /// Last-modified time stored as milliseconds since UNIX epoch.
    modified_secs: i64,
    cached_file: String,
}

/// Manifest file that tracks all cached entries.
fn cache_manifest_path() -> PathBuf {
    get_flash_cache_dir().join("manifest.json")
}

fn load_cache_manifest() -> HashMap<String, CacheEntry> {
    let path = cache_manifest_path();
    if let Ok(data) = fs::read_to_string(&path) {
        serde_json::from_str(&data).unwrap_or_default()
    } else {
        HashMap::new()
    }
}

fn save_cache_manifest(manifest: &HashMap<String, CacheEntry>) {
    let path = cache_manifest_path();
    if let Ok(data) = serde_json::to_string_pretty(manifest) {
        let _ = fs::write(&path, data);
    }
}

/// Build a stable cache key from source path. Uses a simple hash to keep filenames
/// short while avoiding collisions.
fn cache_key_for(source: &str) -> String {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    source.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

/// Try to cache a single network file. Returns the local cached path on success,
/// or the original path if it's not a network file or caching fails.
fn cache_single_file(
    source: &str,
    key: &str,
    manifest: &mut HashMap<String, CacheEntry>,
    cache_dir: &Path,
) -> (String, CacheStatus) {
    if source.trim().is_empty() || !is_network_path(source) {
        return (source.to_string(), CacheStatus::Local);
    }

    let filename = Path::new(source)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| format!("{}.bin", key));

    // Read remote file metadata (fast — only stat, no data transfer)
    let remote_meta = match fs::metadata(source) {
        Ok(meta) => meta,
        Err(_) => return (source.to_string(), CacheStatus::Error),
    };
    let remote_size = remote_meta.len();
    let remote_modified = remote_meta
        .modified()
        .unwrap_or(std::time::UNIX_EPOCH)
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64;

    let cache_key = format!("{}_{}", key, cache_key_for(source));

    // Check if we have a valid cached copy
    if let Some(entry) = manifest.get(&cache_key) {
        if entry.source == source
            && entry.size == remote_size
            && entry.modified_secs == remote_modified
            && Path::new(&entry.cached_file).exists()
        {
            return (entry.cached_file.clone(), CacheStatus::Hit);
        }
    }

    // Cache miss — need to copy
    let dest = cache_dir.join(format!("{}_{}", cache_key, filename));

    if fs::copy(source, &dest).is_err() {
        return (source.to_string(), CacheStatus::Error);
    }

    let dest_str = path_to_string(&dest);
    manifest.insert(
        cache_key,
        CacheEntry {
            source: source.to_string(),
            size: remote_size,
            modified_secs: remote_modified,
            cached_file: dest_str.clone(),
        },
    );

    (dest_str, CacheStatus::Copied)
}

#[derive(PartialEq)]
enum CacheStatus {
    Local,
    Hit,
    Copied,
    Error,
}

/// Cache network files locally. Only copies files whose metadata (size/mtime) has changed.
fn cache_network_files(
    app: &AppHandle,
    files: &mut HashMap<String, String>,
    stop_flag: &AtomicBool,
) -> std::result::Result<(), String> {
    let mut network_entries: Vec<(String, String)> = Vec::new();

    for (key, path) in files.iter() {
        if !path.trim().is_empty() && is_network_path(path) {
            network_entries.push((key.clone(), path.clone()));
        }
    }

    if network_entries.is_empty() {
        return Ok(());
    }

    let cache_dir = get_flash_cache_dir();
    let mut manifest = load_cache_manifest();

    let total = network_entries.len();
    let _ = app.emit(
        "flash-output",
        format!("📂 检测到 {} 个文件位于网络路径，正在检查缓存...", total),
    );

    let mut copied = 0_usize;
    let mut cached_hit = 0_usize;

    for (i, (key, source)) in network_entries.iter().enumerate() {
        if stop_flag.load(Ordering::SeqCst) {
            return Err("用户取消烧录".to_string());
        }

        let filename = Path::new(source)
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| format!("{}.bin", key));

        let (cached_path, status) =
            cache_single_file(source, key, &mut manifest, &cache_dir);

        match status {
            CacheStatus::Hit => {
                files.insert(key.clone(), cached_path);
                cached_hit += 1;
                let _ = app.emit(
                    "flash-output",
                    format!("  ⚡ ({}/{}) 缓存命中: {}", i + 1, total, filename),
                );
            }
            CacheStatus::Copied => {
                files.insert(key.clone(), cached_path);
                copied += 1;
                let _ = app.emit(
                    "flash-output",
                    format!("  📥 ({}/{}) 已复制: {}", i + 1, total, filename),
                );
            }
            CacheStatus::Error => {
                let _ = app.emit(
                    "flash-output",
                    format!("  ⚠️ ({}/{}) 缓存失败，使用原路径: {}", i + 1, total, filename),
                );
            }
            CacheStatus::Local => {}
        }
    }

    save_cache_manifest(&manifest);

    if copied > 0 {
        let _ = app.emit(
            "flash-output",
            format!("✅ 文件准备完成（缓存命中 {}，新复制 {}）", cached_hit, copied),
        );
    } else {
        let _ = app.emit(
            "flash-output",
            format!("✅ 全部 {} 个文件缓存命中，无需复制", cached_hit),
        );
    }

    Ok(())
}

/// Pre-warm the cache for network files found during scan.
/// Only copies files into cache; does NOT replace paths in the returned map so that
/// flash_multiple always re-validates remote metadata before using cached copies.
fn cache_scanned_bin_files(app: &AppHandle, files: &HashMap<String, String>) {
    let network_fields: Vec<(&String, &String)> = files
        .iter()
        .filter(|(_, v)| !v.trim().is_empty() && is_network_path(v))
        .collect();

    if network_fields.is_empty() {
        return;
    }

    let cache_dir = get_flash_cache_dir();
    let mut manifest = load_cache_manifest();
    let mut copied = 0_usize;
    let mut cached_hit = 0_usize;
    let total = network_fields.len();

    for (key, source) in &network_fields {
        let (_, status) = cache_single_file(source, key, &mut manifest, &cache_dir);
        match status {
            CacheStatus::Hit => cached_hit += 1,
            CacheStatus::Copied => copied += 1,
            _ => {}
        }
    }

    save_cache_manifest(&manifest);
    let _ = app.emit(
        "flash-output",
        format!(
            "📂 扫描文件缓存: 共 {} 个网络文件（缓存命中 {}，新复制 {}）",
            total, cached_hit, copied
        ),
    );
}

fn spawn_reader_thread<R: Read + Send + 'static>(
    mut reader: R,
    tx: std::sync::mpsc::Sender<String>,
) {
    thread::spawn(move || {
        let mut buffer = [0_u8; 4096];
        loop {
            match reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(size) => {
                    let chunk = String::from_utf8_lossy(&buffer[..size]).to_string();
                    if tx.send(chunk).is_err() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    });
}

fn kill_pid(pid: u32) {
    #[cfg(target_os = "windows")]
    {
        let mut command = Command::new("taskkill");
        set_command_no_window(&mut command);
        let _ = command
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }

    #[cfg(not(target_os = "windows"))]
    {
        let mut command = Command::new("kill");
        set_command_no_window(&mut command);
        let _ = command
            .args(["-9", &pid.to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

fn parse_data_bits(data_bits: u8) -> DataBits {
    match data_bits {
        5 => DataBits::Five,
        6 => DataBits::Six,
        7 => DataBits::Seven,
        _ => DataBits::Eight,
    }
}

fn parse_stop_bits(stop_bits: u8) -> StopBits {
    match stop_bits {
        2 => StopBits::Two,
        _ => StopBits::One,
    }
}

fn parse_parity(parity: &str) -> Parity {
    match parity.to_ascii_lowercase().as_str() {
        "odd" => Parity::Odd,
        "even" => Parity::Even,
        _ => Parity::None,
    }
}

fn simplify_port_description(port_name: &str, description: &str) -> String {
    let mut text = COM_IN_PARENS_RE.replace_all(description, "").to_string();
    text = text.replace(port_name, "");
    text = MULTI_SPACE_RE.replace_all(text.trim(), " ").to_string();
    text = text
        .trim_matches(|c: char| {
            c.is_whitespace()
                || matches!(c, '-' | '—' | '–' | ':' | ';' | ',' | '|' | '(' | ')' | '[' | ']')
        })
        .to_string();

    if text.is_empty() {
        "Serial Device".to_string()
    } else {
        text
    }
}

fn disconnect_terminal_internal(state: &AppState) -> Result<Option<String>> {
    let mut connection = {
        let mut guard = state
            .terminal
            .lock()
            .map_err(|_| anyhow::anyhow!("terminal lock poisoned"))?;
        guard.take()
    };

    if let Some(ref mut conn) = connection {
        conn.stop_flag.store(true, Ordering::SeqCst);
        if let Some(handle) = conn.reader_handle.take() {
            let _ = handle.join();
        }
    }

    Ok(connection.map(|conn| conn.port_name))
}

fn run_flash_for_port(
    app: AppHandle,
    state: AppState,
    config: FlashConfig,
    port: String,
    total_bytes: u64,
) -> FlashResult {
    let dldtool_path = resolve_resource_path(&app, "dldtool.exe");
    if !dldtool_path.exists() {
        return FlashResult {
            port,
            success: false,
            output: "dldtool.exe 不存在".to_string(),
            exit_code: -1,
        };
    }

    let mut args: Vec<String> = Vec::new();
    args.push(port.clone());
    args.push(config.programmer.clone());

    let file_entries = config
        .file_entries
        .clone()
        .unwrap_or_else(default_flash_file_entries);

    let selected_entries: Vec<(FlashFileEntry, String)> = file_entries
        .into_iter()
        .filter_map(|entry| {
            config
                .files
                .get(&entry.key)
                .filter(|path| !path.trim().is_empty())
                .map(|path| (entry, path.clone()))
        })
        .collect();

    for (entry, path) in selected_entries
        .iter()
        .filter(|(entry, _)| should_flash_before_dual_chip(entry))
    {
        append_flash_args_for_entry(&mut args, entry, path);
    }

    let has_post_dual_entries = selected_entries
        .iter()
        .any(|(entry, _)| !should_flash_before_dual_chip(entry));
    let has_bluetooth_info = config
        .bluetooth_info
        .as_ref()
        .is_some_and(|items| !items.is_empty());

    if has_post_dual_entries || has_bluetooth_info {
        args.push("--set-dual-chip".to_string());
        args.push("1".to_string());
    }

    for (entry, path) in selected_entries
        .iter()
        .filter(|(entry, _)| !should_flash_before_dual_chip(entry))
    {
        append_flash_args_for_entry(&mut args, entry, path);
    }

    if let Some(bluetooth_info) = config.bluetooth_info.as_ref() {
        args.extend(bluetooth_info.clone());
    }

    args.push("--pgm-rate".to_string());
    args.push("2000000".to_string());

    let mut command = Command::new(&dldtool_path);
    set_command_no_window(&mut command);
    command
        .args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null());

    if let Some(parent) = dldtool_path.parent() {
        command.current_dir(parent);
    }

    let mut child = match command.spawn() {
        Ok(process) => process,
        Err(err) => {
            return FlashResult {
                port,
                success: false,
                output: format!("启动烧录进程失败: {err}"),
                exit_code: -1,
            }
        }
    };

    let pid = child.id();
    if let Ok(mut pids) = state.flash_pids.lock() {
        pids.insert(port.clone(), pid);
    }

    emit_flash_progress(&app, &port, None, Some("running"), Some("准备烧录..."));

    let (tx, rx) = std::sync::mpsc::channel::<String>();

    if let Some(stdout) = child.stdout.take() {
        spawn_reader_thread(stdout, tx.clone());
    }
    if let Some(stderr) = child.stderr.take() {
        spawn_reader_thread(stderr, tx.clone());
    }

    drop(tx);

    let mut output = String::new();
    let mut last_progress = 0_u8;
    let mut bytes_sent = 0_u64;
    let burn_chunk_default = 32768_u64;

    let mut sync_started = false;
    let mut hint_shown = false;
    let mut sync_last_activity: Option<Instant> = None;
    let mut exit_code = -1_i32;

    let process_text = |text: String,
                        output: &mut String,
                        last_progress: &mut u8,
                        bytes_sent: &mut u64,
                        sync_started: &mut bool,
                        hint_shown: &mut bool,
                        sync_last_activity: &mut Option<Instant>| {
        output.push_str(&text);

        let _ = app.emit("flash-output", format!("[端口 {}] {}", port, text));

        let mut max_progress = *last_progress;
        for capture in PERCENT_RE.captures_iter(&text) {
            if let Some(match_item) = capture.get(1) {
                if let Ok(value) = match_item.as_str().parse::<u8>() {
                    if value > max_progress && value <= 100 {
                        max_progress = value;
                    }
                }
            }
        }

        if max_progress > *last_progress {
            let capped = max_progress.min(MAX_RUNNING_PROGRESS);
            *last_progress = capped;
            emit_flash_progress(
                &app,
                &port,
                Some(capped),
                Some("running"),
                Some("烧录中..."),
            );
        }

        if total_bytes > 0 {
            let mut added_bytes = 0_u64;
            for capture in SEC_LEN_RE.captures_iter(&text) {
                if let Some(match_item) = capture.get(1) {
                    if let Ok(value) = match_item.as_str().parse::<u64>() {
                        added_bytes += value;
                    }
                }
            }

            if added_bytes == 0 {
                let lower = text.to_ascii_lowercase();
                if lower.contains("send") && lower.contains("burn") && lower.contains("data") {
                    added_bytes = burn_chunk_default;
                }
            }

            if added_bytes > 0 {
                *bytes_sent += added_bytes;
                let pct_raw = ((*bytes_sent as f64 / total_bytes as f64) * 100.0).round() as u8;
                let pct = pct_raw.max(*last_progress).min(MAX_RUNNING_PROGRESS);
                if pct > *last_progress {
                    *last_progress = pct;
                    emit_flash_progress(&app, &port, Some(pct), Some("running"), Some("烧录中..."));
                }
            }
        }

        if text.contains("Wait for SYNC started") {
            *sync_started = true;
            *hint_shown = false;
            *sync_last_activity = Some(Instant::now());

            if *last_progress > WAITING_SYNC_PROGRESS {
                *last_progress = WAITING_SYNC_PROGRESS;
            }

            emit_flash_progress(
                &app,
                &port,
                Some(*last_progress),
                Some("running"),
                Some("等待设备重启..."),
            );
        } else if *sync_started {
            *sync_last_activity = Some(Instant::now());
        }
    };

    loop {
        match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(text) => {
                process_text(
                    text,
                    &mut output,
                    &mut last_progress,
                    &mut bytes_sent,
                    &mut sync_started,
                    &mut hint_shown,
                    &mut sync_last_activity,
                );
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {}
        }

        if sync_started && !hint_shown {
            if let Some(last_activity) = sync_last_activity {
                if last_activity.elapsed() >= Duration::from_secs(1) {
                    hint_shown = true;
                    let _ = app.emit("flash-reboot-hint", port.clone());
                }
            }
        }

        match child.try_wait() {
            Ok(Some(status)) => {
                exit_code = status.code().unwrap_or(-1);
                break;
            }
            Ok(None) => {}
            Err(err) => {
                output.push_str(&format!("\n等待进程结束失败: {err}"));
                break;
            }
        }
    }

    while let Ok(text) = rx.try_recv() {
        process_text(
            text,
            &mut output,
            &mut last_progress,
            &mut bytes_sent,
            &mut sync_started,
            &mut hint_shown,
            &mut sync_last_activity,
        );
    }

    let _ = child.wait();

    if let Ok(mut pids) = state.flash_pids.lock() {
        pids.remove(&port);
    }

    let stopped = state.flash_stop_requested.load(Ordering::SeqCst);
    let status = if stopped && exit_code != 0 {
        "stopped"
    } else if exit_code == 0 {
        "success"
    } else {
        "error"
    };

    let final_progress = if status == "success" {
        100
    } else {
        last_progress
    };

    emit_flash_progress(
        &app,
        &port,
        Some(final_progress),
        Some(status),
        Some(match status {
            "success" => "烧录完成",
            "stopped" => "已终止",
            _ => "烧录失败",
        }),
    );

    let final_success = status == "success";

    FlashResult {
        port,
        success: final_success,
        output,
        exit_code,
    }
}

#[tauri::command]
fn get_default_programmer(app: AppHandle) -> Option<String> {
    let programmer = resolve_resource_path(&app, "programmer/programmer1700_dual.bin");
    if programmer.exists() {
        Some(path_to_string(&programmer))
    } else {
        None
    }
}

#[tauri::command]
fn get_flash_file_config(app: AppHandle) -> FlashFileConfigFile {
    load_flash_file_config_internal(&app)
}

#[tauri::command]
fn save_flash_file_config(
    app: AppHandle,
    config: FlashFileConfigFile,
) -> std::result::Result<FlashFileConfigFile, String> {
    save_flash_file_config_internal(&app, &config.entries)
}

#[tauri::command]
fn reset_flash_file_config(app: AppHandle) -> std::result::Result<FlashFileConfigFile, String> {
    let config = default_flash_file_config();
    save_flash_file_config_internal(&app, &config.entries)
}

#[tauri::command]
fn select_directory() -> Option<String> {
    FileDialog::new()
        .pick_folder()
        .map(|path| path_to_string(&path))
}

#[tauri::command]
fn select_file() -> Option<String> {
    FileDialog::new()
        .add_filter("Firmware/JSON/DLL Files", &["bin", "json", "dll"])
        .add_filter("All Files", &["*"])
        .pick_file()
        .map(|path| path_to_string(&path))
}

fn scan_bin_files_sync(
    app: &AppHandle,
    base_path: &str,
) -> std::result::Result<HashMap<String, String>, String> {
    let mut files = HashMap::<String, String>::new();
    let base = PathBuf::from(base_path);
    if !base.exists() {
        return Err(format!("扫描目录不存在: {}", base_path));
    }

    if !base.is_dir() {
        return Err(format!("扫描目录不是文件夹: {}", base_path));
    }

    let programmer = resolve_resource_path(&app, "programmer/programmer1700_dual.bin");
    if programmer.exists() {
        files.insert("programmer".to_string(), path_to_string(&programmer));
    }

    let config = load_flash_file_config_internal(&app);
    let all_entries = config.entries;
    let is_network_base = is_network_path(base_path);
    let cache_manifest = if is_network_base {
        load_cache_manifest()
    } else {
        HashMap::new()
    };
    for entry in &all_entries {
        let preferred_candidates = entry_preferred_candidates(&base, entry);
        let _use_network_relative_deep_scan = should_network_relative_deep_scan(
            is_network_base,
            &cache_manifest,
            &preferred_candidates,
        );

        let preferred = first_existing(preferred_candidates);
        let found = if preferred.is_some() {
            preferred
        } else {
            // All flash file lookup paths are driven by per-entry relative_paths.
            // No recursive traversal: direct lookup only.
            find_file_in_relative_paths(
                &base,
                &entry.relative_paths,
                &entry.file_name,
            )
        };
        if let Some(path) = found {
            files.insert(entry.key.clone(), path_to_string(&path));
        }
    }

    // Pre-warm cache for network files (does not replace paths)
    cache_scanned_bin_files(&app, &files);

    Ok(files)
}

#[tauri::command]
async fn scan_bin_files(
    app: AppHandle,
    base_path: String,
) -> std::result::Result<HashMap<String, String>, String> {
    let normalized_base_path = base_path.trim().trim_matches('"').to_string();
    let app_handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || scan_bin_files_sync(&app_handle, &normalized_base_path))
        .await
        .map_err(|err| format!("扫描任务执行失败: {}", err))?
}

#[tauri::command]
fn get_ports() -> Vec<PortInfo> {
    let mut ports = Vec::<PortInfo>::new();

    if let Ok(list) = serialport::available_ports() {
        for item in list {
            let name = item.port_name.clone();
            let Some(capture) = COM_RE.captures(&name) else {
                continue;
            };

            let Some(index_match) = capture.get(1) else {
                continue;
            };

            let raw_description = match item.port_type {
                SerialPortType::UsbPort(info) => {
                    let mut parts = Vec::<String>::new();
                    if let Some(manufacturer) = info.manufacturer {
                        if !manufacturer.trim().is_empty() {
                            parts.push(manufacturer);
                        }
                    }
                    if let Some(product) = info.product {
                        if !product.trim().is_empty() {
                            parts.push(product);
                        }
                    }
                    if parts.is_empty() {
                        "USB Serial".to_string()
                    } else {
                        parts.join(" ")
                    }
                }
                SerialPortType::PciPort => "PCI Serial".to_string(),
                SerialPortType::BluetoothPort => "Bluetooth Serial".to_string(),
                SerialPortType::Unknown => "Serial Device".to_string(),
            };
            let description = simplify_port_description(&name, &raw_description);

            ports.push(PortInfo {
                index: index_match.as_str().to_string(),
                name,
                description,
            });
        }
    }

    ports.sort_by_key(|item| item.index.parse::<u32>().unwrap_or(u32::MAX));
    ports
}

#[tauri::command]
fn adb_list_devices(app: AppHandle) -> std::result::Result<AdbListResult, String> {
    let adb = resolve_adb_executable(&app).map_err(|err| err.to_string())?;

    let mut command = Command::new(&adb);
    set_command_no_window(&mut command);
    let output = command
        .args(["devices", "-l"])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null())
        .output()
        .map_err(|err| format!("执行 adb devices 失败: {err}"))?;

    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    let devices = parse_adb_devices(&stdout);

    if !output.status.success() {
        let message = if stderr.trim().is_empty() {
            "adb devices 执行失败".to_string()
        } else {
            format!("adb devices 执行失败: {}", stderr.trim())
        };
        return Err(message);
    }

    Ok(AdbListResult {
        adb_path: adb,
        devices,
        stdout,
        stderr,
    })
}

fn adb_execute_inner(
    app: AppHandle,
    request: AdbExecRequest,
) -> std::result::Result<AdbExecResult, String> {
    let adb = resolve_adb_executable(&app).map_err(|err| err.to_string())?;

    let mut args: Vec<String> = request
        .args
        .into_iter()
        .map(|item| item.trim().to_string())
        .filter(|item| !item.is_empty())
        .collect();

    if let Some(first) = args.first() {
        if first.eq_ignore_ascii_case("adb") {
            args.remove(0);
        }
    }

    if args.is_empty() {
        return Err("ADB 命令不能为空".to_string());
    }

    if is_likely_interactive_adb_command(&args) {
        return Err(
            "检测到交互/常驻命令（如 adb shell、adb shell exec、adb logcat）。当前“执行命令”仅支持一次性命令，请补充具体子命令，或使用“打开 PowerShell（ADB 环境）/启动 Logcat”。"
                .to_string(),
        );
    }

    let serial = request
        .serial
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());

    let mut command = Command::new(&adb);
    set_command_no_window(&mut command);
    let mut preview = Vec::<String>::new();
    preview.push(adb.clone());

    if let Some(serial) = serial.as_ref() {
        command.arg("-s").arg(serial);
        preview.push("-s".to_string());
        preview.push(serial.clone());
    }

    command
        .args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null());

    preview.extend(args.clone());

    let command_preview = preview
        .iter()
        .map(|item| quote_shell_arg(item))
        .collect::<Vec<_>>()
        .join(" ");

    let child = command
        .spawn()
        .map_err(|err| format!("执行 adb 命令失败: {err}"))?;
    let pid = child.id();

    let (tx, rx) = std::sync::mpsc::channel();
    thread::spawn(move || {
        let _ = tx.send(child.wait_with_output());
    });

    let output = match rx.recv_timeout(Duration::from_millis(ADB_EXEC_TIMEOUT_MS)) {
        Ok(result) => result.map_err(|err| format!("执行 adb 命令失败: {err}"))?,
        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
            kill_pid(pid);
            return Err(format!(
                "ADB 命令执行超过 {} 秒，已自动终止。若需持续输出，请使用“启动 Logcat”。",
                ADB_EXEC_TIMEOUT_MS / 1000
            ));
        }
        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
            return Err("ADB 命令执行线程异常中断".to_string())
        }
    };

    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    let success = output.status.success();
    let exit_code = output.status.code().unwrap_or(if success { 0 } else { -1 });

    Ok(AdbExecResult {
        success,
        exit_code,
        adb_path: adb,
        command_preview,
        stdout,
        stderr,
    })
}

#[tauri::command]
async fn adb_execute(
    app: AppHandle,
    request: AdbExecRequest,
) -> std::result::Result<AdbExecResult, String> {
    tauri::async_runtime::spawn_blocking(move || adb_execute_inner(app, request))
        .await
        .map_err(|err| format!("执行 adb 命令任务异常: {err}"))?
}

#[tauri::command]
fn adb_open_shell(app: AppHandle, request: AdbOpenShellRequest) -> ActionResult {
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        let _ = request;
        return ActionResult {
            success: false,
            error: Some("ADB Shell 窗口模式目前仅支持 Windows".to_string()),
            message: None,
            port: None,
        };
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;

        let adb = match resolve_adb_executable(&app) {
            Ok(path) => path,
            Err(err) => {
                return ActionResult {
                    success: false,
                    error: Some(err.to_string()),
                    message: None,
                    port: None,
                };
            }
        };

        let serial = request
            .serial
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .unwrap_or_default();

        let adb_path = PathBuf::from(&adb);
        let adb_home = adb_path
            .parent()
            .filter(|path| path.exists())
            .map(path_to_string)
            .unwrap_or_default();

        let script = format!(
            r#"$ErrorActionPreference = 'Continue'
$env:ADB_BIN = '{adb_bin}'
$env:ADB_HOME = '{adb_home}'
$env:ADB_SERIAL = '{serial}'

if ($env:ADB_HOME -and (Test-Path $env:ADB_HOME)) {{
  if ($env:PATH -notlike "*$($env:ADB_HOME)*") {{
    $env:PATH = "$($env:ADB_HOME);$env:PATH"
  }}
  Set-Location $env:ADB_HOME
}}

Write-Host 'ADB PowerShell 模式已启动' -ForegroundColor Green
Write-Host ("ADB_BIN=" + $env:ADB_BIN) -ForegroundColor DarkGray
if ($env:ADB_SERIAL) {{
  Write-Host ("当前设备: " + $env:ADB_SERIAL) -ForegroundColor Yellow
  function adbs {{ & $env:ADB_BIN -s $env:ADB_SERIAL @args }}
  Write-Host '快捷命令: adbs <args>  等价于 adb -s $env:ADB_SERIAL <args>' -ForegroundColor DarkCyan
}}
Write-Host '示例: adb devices / adb shell exec / adbs shell exec' -ForegroundColor DarkCyan
Write-Host '输入 exit 可关闭窗口' -ForegroundColor DarkGray
"#,
            adb_bin = escape_ps_single_quoted(&adb),
            adb_home = escape_ps_single_quoted(&adb_home),
            serial = escape_ps_single_quoted(&serial),
        );

        let encoded = encode_powershell_command(&script);
        let mut command = Command::new("powershell.exe");
        command
            .args([
                "-NoExit",
                "-NoLogo",
                "-ExecutionPolicy",
                "Bypass",
                "-EncodedCommand",
                &encoded,
            ])
            .creation_flags(CREATE_NEW_CONSOLE);

        if !adb_home.is_empty() {
            command.current_dir(&adb_home);
        }

        match command.spawn() {
            Ok(_) => ActionResult {
                success: true,
                error: None,
                message: Some(
                    "已打开 PowerShell ADB 窗口（已注入 ADB_BIN/ADB_HOME/PATH 环境）".to_string(),
                ),
                port: None,
            },
            Err(err) => ActionResult {
                success: false,
                error: Some(format!("启动 PowerShell 失败: {err}")),
                message: None,
                port: None,
            },
        }
    }
}

#[tauri::command]
fn adb_start_logcat(
    app: AppHandle,
    state: State<'_, AppState>,
    config: AdbLogcatConfig,
) -> ActionResult {
    if let Err(err) = stop_adb_logcat_internal(state.inner()) {
        return ActionResult {
            success: false,
            error: Some(format!("停止已有 ADB logcat 失败: {err}")),
            message: None,
            port: None,
        };
    }

    let adb = match resolve_adb_executable(&app) {
        Ok(path) => path,
        Err(err) => {
            return ActionResult {
                success: false,
                error: Some(err.to_string()),
                message: None,
                port: None,
            }
        }
    };

    let serial = config
        .serial
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());

    let mut args = Vec::<String>::new();
    if let Some(serial) = serial.as_ref() {
        args.push("-s".to_string());
        args.push(serial.clone());
    }
    args.push("logcat".to_string());

    let mut has_extra_arg = false;
    if let Some(extra_args) = config.extra_args {
        for arg in extra_args {
            let trimmed = arg.trim();
            if !trimmed.is_empty() {
                args.push(trimmed.to_string());
                has_extra_arg = true;
            }
        }
    }

    if !has_extra_arg {
        args.push("-v".to_string());
        args.push("time".to_string());
    }

    let mut command = Command::new(&adb);
    set_command_no_window(&mut command);
    command
        .args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null());

    let adb_path_ref = Path::new(&adb);
    if adb_path_ref.exists() {
        if let Some(parent) = adb_path_ref.parent() {
            command.current_dir(parent);
        }
    }

    let mut child = match command.spawn() {
        Ok(process) => process,
        Err(err) => {
            return ActionResult {
                success: false,
                error: Some(format!("启动 adb logcat 失败: {err}")),
                message: None,
                port: None,
            }
        }
    };

    let pid = child.id();
    if let Ok(mut guard) = state.adb_logcat_pid.lock() {
        *guard = Some(pid);
    } else {
        kill_pid(pid);
        return ActionResult {
            success: false,
            error: Some("无法保存 ADB logcat 状态".to_string()),
            message: None,
            port: None,
        };
    }

    let app_clone = app.clone();
    let state_clone = state.inner().clone();
    let serial_clone = serial.clone();

    emit_adb_logcat_status(&app, true, serial.clone(), "ADB logcat 已启动");

    thread::spawn(move || {
        let (tx, rx) = std::sync::mpsc::channel::<String>();

        if let Some(stdout) = child.stdout.take() {
            spawn_reader_thread(stdout, tx.clone());
        }
        if let Some(stderr) = child.stderr.take() {
            spawn_reader_thread(stderr, tx.clone());
        }

        drop(tx);

        let mut exit_code = -1_i32;

        loop {
            match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(text) => {
                    let _ = app_clone.emit("adb-output", text);
                }
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {}
            }

            match child.try_wait() {
                Ok(Some(status)) => {
                    exit_code = status.code().unwrap_or(-1);
                    break;
                }
                Ok(None) => {}
                Err(err) => {
                    let _ = app_clone.emit("adb-output", format!("[ADB] 读取 logcat 状态失败: {err}\n"));
                    break;
                }
            }
        }

        while let Ok(text) = rx.try_recv() {
            let _ = app_clone.emit("adb-output", text);
        }

        let _ = child.wait();

        let should_emit_status = if let Ok(mut guard) = state_clone.adb_logcat_pid.lock() {
            if let Some(current_pid) = *guard {
                if current_pid == pid {
                    *guard = None;
                    true
                } else {
                    false
                }
            } else {
                false
            }
        } else {
            false
        };

        if should_emit_status {
            let message = if exit_code == 0 {
                "ADB logcat 已停止".to_string()
            } else {
                format!("ADB logcat 已退出 (code={exit_code})")
            };
            emit_adb_logcat_status(&app_clone, false, serial_clone, &message);
        }
    });

    ActionResult {
        success: true,
        error: None,
        message: Some("ADB logcat 已启动".to_string()),
        port: serial,
    }
}

#[tauri::command]
fn adb_stop_logcat(app: AppHandle, state: State<'_, AppState>) -> ActionResult {
    match stop_adb_logcat_internal(state.inner()) {
        Ok(true) => {
            emit_adb_logcat_status(&app, false, None, "ADB logcat 已停止");
            ActionResult {
                success: true,
                error: None,
                message: Some("ADB logcat 已停止".to_string()),
                port: None,
            }
        }
        Ok(false) => ActionResult {
            success: false,
            error: None,
            message: Some("ADB logcat 未运行".to_string()),
            port: None,
        },
        Err(err) => ActionResult {
            success: false,
            error: Some(format!("停止 ADB logcat 失败: {err}")),
            message: None,
            port: None,
        },
    }
}

#[tauri::command]
async fn flash_multiple(
    app: AppHandle,
    state: State<'_, AppState>,
    mut config: FlashConfig,
) -> std::result::Result<Vec<FlashResult>, String> {
    disconnect_terminal_internal(state.inner()).map_err(|err| err.to_string())?;

    let mut seen_ports = HashSet::<String>::new();
    let mut normalized_ports = Vec::<String>::new();
    for raw in config.ports {
        let port = raw.trim().to_string();
        if port.is_empty() {
            continue;
        }
        if seen_ports.insert(port.clone()) {
            normalized_ports.push(port);
        }
    }

    if normalized_ports.is_empty() {
        return Err("未选择烧录端口".to_string());
    }
    config.ports = normalized_ports;

    config.programmer = config.programmer.trim().to_string();
    if config.programmer.is_empty() {
        return Err("缺少 programmer 文件路径".to_string());
    }

    let programmer_path = Path::new(&config.programmer);
    if !programmer_path.exists() || !programmer_path.is_file() {
        return Err(format!("programmer 文件不存在: {}", config.programmer));
    }

    let dldtool_path = resolve_resource_path(&app, "dldtool.exe");
    if !dldtool_path.exists() || !dldtool_path.is_file() {
        return Err(format!("dldtool.exe 不存在: {}", path_to_string(&dldtool_path)));
    }

    state.flash_stop_requested.store(false, Ordering::SeqCst);

    // Cache network files locally to avoid slow VPN/network I/O
    for port in &config.ports {
        emit_flash_progress(&app, port, None, Some("running"), Some("正在准备文件..."));
    }
    cache_network_files(
        &app,
        &mut config.files,
        &state.flash_stop_requested,
    )?;

    let total_bytes = calculate_total_bytes(&config.files);

    let mut tasks = Vec::new();
    for port in config.ports.clone() {
        let app_clone = app.clone();
        let state_clone = state.inner().clone();
        let config_clone = config.clone();

        tasks.push(tauri::async_runtime::spawn_blocking(move || {
            run_flash_for_port(app_clone, state_clone, config_clone, port, total_bytes)
        }));
    }

    let mut results = Vec::new();
    for task in tasks {
        match task.await {
            Ok(result) => results.push(result),
            Err(err) => return Err(format!("烧录任务异常: {err}")),
        }
    }

    Ok(results)
}

#[tauri::command]
fn stop_flash(state: State<'_, AppState>) -> ActionResult {
    state.flash_stop_requested.store(true, Ordering::SeqCst);

    let pids: Vec<u32> = {
        let mut map = match state.flash_pids.lock() {
            Ok(guard) => guard,
            Err(_) => {
                return ActionResult {
                    success: false,
                    error: Some("无法访问烧录进程列表".to_string()),
                    message: None,
                    port: None,
                };
            }
        };

        map.drain().map(|(_, pid)| pid).collect()
    };

    if pids.is_empty() {
        return ActionResult {
            success: true,
            error: None,
            message: Some("没有正在运行的烧录进程".to_string()),
            port: None,
        };
    }

    for pid in pids {
        kill_pid(pid);
    }

    ActionResult {
        success: true,
        error: None,
        message: None,
        port: None,
    }
}

#[tauri::command]
fn terminal_connect(
    app: AppHandle,
    state: State<'_, AppState>,
    config: TerminalConfig,
) -> ActionResult {
    if let Err(err) = disconnect_terminal_internal(state.inner()) {
        return ActionResult {
            success: false,
            error: Some(format!("关闭已有串口连接失败: {err}")),
            message: None,
            port: None,
        };
    }

    let builder = serialport::new(&config.port, config.baud_rate)
        .data_bits(parse_data_bits(config.data_bits))
        .stop_bits(parse_stop_bits(config.stop_bits))
        .parity(parse_parity(&config.parity))
        .timeout(Duration::from_millis(100));

    let port = match builder.open() {
        Ok(port) => port,
        Err(err) => {
            return ActionResult {
                success: false,
                error: Some(err.to_string()),
                message: None,
                port: None,
            }
        }
    };

    let mut reader = match port.try_clone() {
        Ok(port) => port,
        Err(err) => {
            return ActionResult {
                success: false,
                error: Some(format!("复制串口句柄失败: {err}")),
                message: None,
                port: None,
            }
        }
    };

    let writer = Arc::new(Mutex::new(port));
    let stop_flag = Arc::new(AtomicBool::new(false));

    let stop_clone = stop_flag.clone();
    let app_clone = app.clone();

    let reader_handle = thread::spawn(move || {
        let mut buffer = [0_u8; 1024];

        while !stop_clone.load(Ordering::SeqCst) {
            match reader.read(&mut buffer) {
                Ok(0) => {}
                Ok(size) => {
                    let payload = BASE64.encode(&buffer[..size]);
                    let _ = app_clone.emit("terminal-data", payload);
                }
                Err(err) if err.kind() == std::io::ErrorKind::TimedOut => {}
                Err(err) => {
                    let error_text = format!("\r\n[错误] {}\r\n", err);
                    let payload = BASE64.encode(error_text.as_bytes());
                    let _ = app_clone.emit("terminal-data", payload);
                    break;
                }
            }
        }
    });

    let connection = TerminalConnection {
        port_name: config.port.clone(),
        writer,
        stop_flag,
        reader_handle: Some(reader_handle),
    };

    match state.terminal.lock() {
        Ok(mut guard) => {
            *guard = Some(connection);
        }
        Err(_) => {
            return ActionResult {
                success: false,
                error: Some("无法保存串口连接状态".to_string()),
                message: None,
                port: None,
            }
        }
    }

    ActionResult {
        success: true,
        error: None,
        message: None,
        port: None,
    }
}

#[tauri::command]
fn terminal_disconnect(state: State<'_, AppState>) -> ActionResult {
    match disconnect_terminal_internal(state.inner()) {
        Ok(_) => ActionResult {
            success: true,
            error: None,
            message: None,
            port: None,
        },
        Err(err) => ActionResult {
            success: false,
            error: Some(err.to_string()),
            message: None,
            port: None,
        },
    }
}

#[tauri::command]
fn terminal_send_data(state: State<'_, AppState>, data: Vec<u8>) -> ActionResult {
    let writer = {
        let guard = match state.terminal.lock() {
            Ok(guard) => guard,
            Err(_) => {
                return ActionResult {
                    success: false,
                    error: Some("无法访问串口连接状态".to_string()),
                    message: None,
                    port: None,
                }
            }
        };

        guard.as_ref().map(|connection| connection.writer.clone())
    };

    let Some(writer) = writer else {
        return ActionResult {
            success: false,
            error: Some("串口未连接".to_string()),
            message: None,
            port: None,
        };
    };

    let mut port = match writer.lock() {
        Ok(port) => port,
        Err(_) => {
            return ActionResult {
                success: false,
                error: Some("串口写入锁异常".to_string()),
                message: None,
                port: None,
            }
        }
    };

    if let Err(err) = port.write_all(&data) {
        return ActionResult {
            success: false,
            error: Some(err.to_string()),
            message: None,
            port: None,
        };
    }

    ActionResult {
        success: true,
        error: None,
        message: None,
        port: None,
    }
}

#[tauri::command]
fn save_terminal_log(log_content: String) -> SaveLogResult {
    let file_name = format!(
        "terminal-log-{}.txt",
        Local::now().format("%Y-%m-%dT%H-%M-%S")
    );

    let save_path = FileDialog::new()
        .set_title("保存终端日志")
        .set_file_name(&file_name)
        .add_filter("Text Files", &["txt"])
        .add_filter("Log Files", &["log"])
        .add_filter("All Files", &["*"])
        .save_file();

    let Some(path) = save_path else {
        return SaveLogResult {
            success: false,
            canceled: Some(true),
            file_path: None,
            error: None,
        };
    };

    if let Err(err) = fs::write(&path, log_content) {
        return SaveLogResult {
            success: false,
            canceled: None,
            file_path: None,
            error: Some(err.to_string()),
        };
    }

    SaveLogResult {
        success: true,
        canceled: None,
        file_path: Some(path_to_string(&path)),
        error: None,
    }
}

fn main() {
    tauri::Builder::default()
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            get_default_programmer,
            get_flash_file_config,
            save_flash_file_config,
            reset_flash_file_config,
            select_directory,
            select_file,
            scan_bin_files,
            get_ports,
            adb_list_devices,
            adb_execute,
            adb_open_shell,
            adb_start_logcat,
            adb_stop_logcat,
            flash_multiple,
            stop_flash,
            terminal_connect,
            terminal_disconnect,
            terminal_send_data,
            save_terminal_log
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
