# BES 超级工具 - 开发者文档（Tauri 2）

## 项目概述

本项目当前为 Tauri 2 架构。
当前架构为：

- 前端：`index.html + src/*.js`（Vite 构建）
- 后端：`src-tauri/src/main.rs`（Rust + Tauri 命令）
- 桌面端通信：`@tauri-apps/api` 的 `invoke/listen`

## 当前目录结构

```text
bes_flash/
├── index.html
├── src/
│   ├── app.js
│   ├── tauri-ipc.js
│   ├── flash.js
│   ├── serial-terminal.js
│   ├── port-utils.js
│   └── app.css
├── src-tauri/
│   ├── src/main.rs
│   ├── Cargo.toml
│   ├── tauri.conf.json
│   └── build.rs
├── programmer/
├── dldtool.exe
└── docs/
```

## 核心职责划分

### 前端 (`src/`)

- `flash.js`：烧录页面逻辑（文件扫描、端口选择、命令预览、启动/停止烧录、进度展示）
- `serial-terminal.js`：串口终端逻辑（连接、收发、日志缓存、保存日志）
- `port-utils.js`：串口显示、扫描缓存、跨页面端口共享与选择恢复
- `tauri-ipc.js`：将旧 `ipcRenderer` 风格映射为 Tauri 命令调用，降低页面迁移成本

### 后端 (`src-tauri/src/main.rs`)

- 文件/目录选择
- 固件扫描 (`scan_bin_files`)
- 串口枚举 (`get_ports`)
- 多端口烧录 (`flash_multiple`)
- 烧录中止 (`stop_flash`)
- 串口终端连接/断开/发送
- 终端日志保存
- 事件推送：`flash-output`、`flash-progress`、`flash-reboot-hint`、`terminal-data`

## 开发命令

```bash
npm install
npm run dev
npm run frontend:build
npm run build
```

## 打包说明

- 打包目标为 NSIS（见 `src-tauri/tauri.conf.json`）
- 产物目录：`src-tauri/target/release/bundle/nsis/`
- 资源文件通过 `bundle.resources` 打入安装包：
  - `dldtool.exe`
  - `programmer/programmer1700_dual.bin`
  - `programmer/ota_boot_remap_1700.bin`

## 新增文件类型开发指引

1. 在 `scan_bin_files` 中加入扫描路径和返回字段。
2. 在 `src/flash.js` 的 `currentFiles / fileKeys / UI` 中加入对应项。
3. 在 `flash_multiple` 参数构建逻辑中追加烧录参数。
4. 验证 `dry-run` 预览与真实命令一致。

## 调试建议

- 前端问题：浏览器控制台 + `npm run frontend:dev`
- 后端问题：`src-tauri/src/main.rs` 增加 `println!` 并使用 `cargo check`
- 联调问题：优先检查 `src/tauri-ipc.js` 的命令名映射与参数序列化

## 版本

- 当前重构基线：`v2.1.1 (Tauri 2)`
