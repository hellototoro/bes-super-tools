import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

// Provide an Electron-like ipcRenderer facade for legacy UI modules.

function getCommand(channel) {
  const mapping = {
    'get-default-programmer': 'get_default_programmer',
    'select-directory': 'select_directory',
    'select-file': 'select_file',
    'scan-bin-files': 'scan_bin_files',
    'get-flash-file-config': 'get_flash_file_config',
    'save-flash-file-config': 'save_flash_file_config',
    'reset-flash-file-config': 'reset_flash_file_config',
    'get-ports': 'get_ports',
    'adb-list-devices': 'adb_list_devices',
    'adb-execute': 'adb_execute',
    'adb-open-shell': 'adb_open_shell',
    'adb-start-logcat': 'adb_start_logcat',
    'adb-stop-logcat': 'adb_stop_logcat',
    'flash-multiple': 'flash_multiple',
    'stop-flash': 'stop_flash',
    'terminal-connect': 'terminal_connect',
    'terminal-disconnect': 'terminal_disconnect',
    'save-terminal-log': 'save_terminal_log',
    'terminal-send-data': 'terminal_send_data',
  };
  return mapping[channel] || channel;
}

function toBytes(data) {
  if (typeof data === 'string') {
    return Array.from(new TextEncoder().encode(data));
  }
  if (data instanceof Uint8Array) {
    return Array.from(data);
  }
  if (Array.isArray(data)) {
    return data;
  }
  return [];
}

const ipcRenderer = {
  async invoke(channel, payload) {
    const command = getCommand(channel);
    if (channel === 'scan-bin-files') {
      return invoke(command, { basePath: payload });
    }
    if (channel === 'flash-multiple') {
      return invoke(command, { config: payload });
    }
    if (channel === 'adb-execute') {
      return invoke(command, { request: payload });
    }
    if (channel === 'adb-open-shell') {
      return invoke(command, { request: payload });
    }
    if (channel === 'adb-start-logcat') {
      return invoke(command, { config: payload });
    }
    if (channel === 'terminal-connect') {
      return invoke(command, { config: payload });
    }
    if (channel === 'save-terminal-log') {
      return invoke(command, { logContent: payload });
    }
    if (typeof payload === 'undefined') {
      return invoke(command);
    }
    if (payload !== null && typeof payload === 'object' && !Array.isArray(payload)) {
      return invoke(command, payload);
    }
    return invoke(command, { payload });
  },

  async send(channel, payload) {
    if (channel === 'terminal-send-data') {
      return invoke(getCommand(channel), { data: toBytes(payload) });
    }
    return invoke(getCommand(channel), { payload });
  },

  on(channel, callback) {
    listen(channel, (event) => {
      callback(event, event.payload);
    }).catch((err) => {
      console.error(`Failed to listen on ${channel}:`, err);
    });
  },
};

window.ipcRenderer = ipcRenderer;
