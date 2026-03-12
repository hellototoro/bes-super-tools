/**
 * port-utils.js - 串口相关公共工具
 *
 * 职责：
 * - 串口扫描封装和缓存管理
 * - 端口选择存储恢复
 * - 串口显示文案清洗
 * - 挂载 window.commonUtils 供页面模块复用
 */

const ipcRenderer = window.ipcRenderer;

let cachedPorts = [];
let lastScanTime = 0;
const SCAN_CACHE_DURATION = 5000;
const portChangeListeners = [];

export function getPortDisplayLabel(port) {
  const name = String(port?.name || '').trim();
  const rawDescription = String(port?.description || '').trim();

  if (!name) return rawDescription || 'Serial Device';
  if (!rawDescription) return name;

  const description = rawDescription
    .replace(/\(\s*COM\d+\s*\)/ig, '')
    .split(name)
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[\s\-–—:;,|()]+|[\s\-–—:;,|()]+$/g, '');

  return description ? `${name} - ${description}` : name;
}

export async function scanPorts(forceRefresh = false, silent = false) {
  const now = Date.now();
  if (!forceRefresh && cachedPorts.length > 0 && now - lastScanTime < SCAN_CACHE_DURATION) {
    console.log('使用缓存的串口列表');
    return { success: true, ports: cachedPorts, cached: true };
  }

  try {
    const ports = await ipcRenderer.invoke('get-ports');
    cachedPorts = ports;
    lastScanTime = now;

    if (!silent) {
      notifyPortChange(ports);
    }

    console.log(`扫描到 ${ports.length} 个串口`);
    return { success: true, ports, cached: false };
  } catch (error) {
    console.error('扫描串口失败:', error);
    return { success: false, error: error.message, ports: [], cached: false };
  }
}

export async function scanPortsWithHandlers({
  forceRefresh = false,
  silent = false,
  onSuccess,
  onError
} = {}) {
  const result = await scanPorts(forceRefresh, silent);
  if (result.success) {
    if (typeof onSuccess === 'function') {
      onSuccess(result.ports || [], result);
    }
  } else if (typeof onError === 'function') {
    onError(result.error || '未知错误', result);
  }
  return result;
}

export function getCachedPorts() {
  return cachedPorts;
}

export function onPortChange(callback) {
  if (typeof callback === 'function') {
    portChangeListeners.push(callback);
  }
}

function notifyPortChange(ports) {
  portChangeListeners.forEach((listener) => {
    try {
      listener(ports);
    } catch (error) {
      console.error('串口变化监听器出错:', error);
    }
  });
}

export function restorePortSelection(availablePorts, storageKey = 'selectedPorts') {
  const savedPorts = localStorage.getItem(storageKey);
  if (!savedPorts) return [];

  try {
    const savedPortsArray = JSON.parse(savedPorts);
    if (!Array.isArray(savedPortsArray)) {
      return [];
    }

    const availableSet = new Set(availablePorts.map((port) => String(port.index)));
    return savedPortsArray
      .map((port) => String(port))
      .filter((port) => availableSet.has(port));
  } catch (_error) {
    return [];
  }
}

window.commonUtils = Object.assign(window.commonUtils || {}, {
  scanPorts,
  scanPortsWithHandlers,
  getCachedPorts,
  onPortChange,
  restorePortSelection
});
