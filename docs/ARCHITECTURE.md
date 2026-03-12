# 架构说明（Tauri 2）

## 1. 总体架构

```text
前端（Vite / Browser）
  index.html + src/*.js
      |
      | invoke/listen
      v
后端（Tauri / Rust）
  src-tauri/src/main.rs
      |
      +-- 文件系统（固件扫描、日志保存）
      +-- 串口（serialport）
      +-- 子进程（dldtool.exe）
```

## 2. 前端模块

- `src/app.js`
  - 前端入口，加载样式与业务模块
- `src/tauri-ipc.js`
  - 提供 `window.ipcRenderer` 兼容层
  - 将旧通道名映射到 Tauri 命令名
- `src/flash.js`
  - 烧录页面逻辑
  - 文件扫描、端口管理、命令预览、烧录控制、进度展示
- `src/serial-terminal.js`
  - 串口终端逻辑
  - xterm.js 渲染、串口收发、日志缓存/导出
- `src/adb-client.js`
  - ADB 客户端逻辑
  - 设备扫描、命令执行、logcat 输出
- `src/port-utils.js`
  - 串口显示文案清洗
  - 串口缓存（TTL 5s）与端口变化通知
  - 跨页面端口选择恢复

## 3. 后端命令

位于 `src-tauri/src/main.rs`：

- `get_default_programmer`
- `select_directory`
- `select_file`
- `scan_bin_files`
- `get_ports`
- `adb_list_devices`
- `adb_execute`
- `adb_open_shell`
- `adb_start_logcat`
- `adb_stop_logcat`
- `flash_multiple`
- `stop_flash`
- `terminal_connect`
- `terminal_disconnect`
- `terminal_send_data`
- `save_terminal_log`

## 4. 事件通道

后端通过 `app.emit` 推送：

- `flash-output`
- `flash-progress`
- `flash-reboot-hint`
- `terminal-data`（base64 编码字节流）
- `adb-output`
- `adb-logcat-status`

## 5. 烧录流程

1. 前端收集选中的串口与文件配置。
2. 调用 `flash_multiple`。
3. 后端为每个串口并发启动 `dldtool.exe`。
4. 后端解析输出并持续发送 `flash-output/flash-progress`。
5. 前端按端口更新进度与状态。
6. 用户触发 `stop_flash` 时，后端结束子进程。

## 6. 串口终端流程

1. 前端调用 `terminal_connect`，传入串口参数。
2. 后端打开串口并启动读取线程。
3. 收到数据后 emit `terminal-data`。
4. 前端解码后按文本/HEX 模式显示。
5. 发送数据通过 `terminal_send_data`。
6. 断开连接调用 `terminal_disconnect`。

## 7. 资源与打包

- 配置文件：`src-tauri/tauri.conf.json`
- 资源打包：`dldtool.exe`、`programmer/*.bin`、`platform-tools/adb.exe`（含 ADB 依赖 DLL）
- 构建命令：
  - 开发：`npm run dev`
  - 发布：`npm run build`
