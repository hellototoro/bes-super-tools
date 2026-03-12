# BES 超级工具

基于 **Tauri 2 + Rust + Vite** 的 BES 超级工具，支持多串口并行烧录、蓝牙信息配置与串口终端。

<img src="docs/res/flash.png" alt="烧录界面" style="width:70%;height:auto;">

<img src="docs/res/com.png" alt="串口界面" style="width:70%;height:auto;">

## 功能概览

- 多串口并行烧录（独立进度、可中断）
- 自动扫描固件文件与手动覆盖
- 蓝牙信息配置（btaddr/bleaddr/name/calib）
- 集成 xterm.js 串口终端（文本/HEX、搜索、日志保存）
- 集成 ADB 客户端（内置 ADB，支持设备扫描、命令执行、logcat 实时输出）
- 本地配置持久化（端口、文件、终端参数）

## 技术栈

- 前端：Vite + 原生 JavaScript + xterm.js
- 桌面壳：Tauri 2
- 后端：Rust（`serialport` + `std::process`）

## 项目结构

```text
bes_flash/
├── index.html                  # 主页面
├── src/
│   ├── app.js                  # 前端入口
│   ├── tauri-ipc.js            # Tauri invoke/event 兼容层
│   ├── flash.js                # 烧录页面逻辑
│   ├── serial-terminal.js      # 终端页面逻辑
│   ├── adb-client.js           # ADB 客户端逻辑
│   ├── port-utils.js           # 公共工具（串口缓存/显示处理）
│   └── app.css
├── src-tauri/
│   ├── src/main.rs             # Tauri 命令与后端核心
│   ├── tauri.conf.json         # Tauri 配置
│   ├── Cargo.toml
│   └── icons/
├── programmer/
├── dldtool.exe
└── docs/
```

## 环境要求

- Node.js 18+
- Rust stable（已安装 `rustup`）
- Windows（当前烧录工具与串口扫描逻辑面向 Windows）

## 安装依赖

```bash
npm install
```

## 开发运行

```bash
npm run dev
```

说明：该命令会启动 Vite 开发服务器并拉起 Tauri 应用。

## 构建发布

```bash
# 产出 release 安装包（NSIS）
npm run build

# 产出 debug 安装包
npm run build:debug
```

构建产物：

- 前端静态资源：`dist/`
- 可执行文件：`src-tauri/target/release/bes-super-tool.exe`
- NSIS 安装包：`src-tauri/target/release/bundle/nsis/`

## 常用命令

```bash
# 仅构建前端
npm run frontend:build

# 仅调试前端（不启动 Tauri）
npm run frontend:dev

# 仅编译 Rust 后端检查
cd src-tauri
cargo check
```

## 代理问题说明

若 `cargo` 下载依赖失败且日志出现 `127.0.0.1:7897`，可临时禁用代理后再执行构建：

```powershell
$env:CARGO_HTTP_PROXY=''
npm run build
```

## 许可证

MIT
