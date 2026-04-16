/**
 * serial-terminal.js - 渲染进程（串口终端页面）
 * 
 * 职责：
 * - 串口终端页面的 UI 逻辑和交互
 * - xterm.js 终端管理
 * - 串口连接和数据收发
 * - 终端模式和显示格式控制
 * 
 * 运行环境：浏览器（Tauri WebView）
 * 依赖：依赖 flash.js 初始化的全局页面状态与 ipcRenderer
 */

import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { getPortDisplayLabel } from './port-utils.js';

const ipcRenderer = window.ipcRenderer;
const textDecoder = new TextDecoder();

function decodeBase64ToBytes(base64) {
  if (typeof base64 !== 'string' || base64.length === 0) {
    return new Uint8Array(0);
  }

  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch (error) {
    console.error('terminal-data base64 解码失败:', error);
    return new Uint8Array(0);
  }
}

function sendTerminalData(data) {
  ipcRenderer.send('terminal-send-data', data).catch((err) => {
    console.error('发送数据失败:', err);
    if (term) {
      term.writeln(`\x1b[31m❌ 发送失败: ${err.message}\x1b[0m`);
    }
  });
}

async function showConfirmDialog(options) {
  const dialog = window.appDialog;
  if (dialog && typeof dialog.confirm === 'function') {
    return dialog.confirm(options);
  }
  return confirm(options?.message || '');
}

let term = null;
let fitAddon = null;
let searchAddon = null;
let currentPort = null;
let isConnected = false;
let termElements = null;
let isInitialized = false;
let terminalBuffer = []; // 存储终端输出的缓冲区
let terminalDisplayBuffer = []; // 当前终端可重放的显示缓冲区
let searchElements = null; // 搜索相关元素
let filterElements = null; // 过滤相关元素
let activeFilter = {
  keyword: '',
  caseSensitive: false
};
const CUSTOM_BAUDRATE_VALUE = '__custom__';
const MAX_BAUDRATE = 4294967295;

// 默认配置
const DEFAULT_CONFIG = {
  baudrate: '2000000',
  databits: '8',
  stopbits: '1',
  parity: 'none',
  displayMode: 'text',
  interactiveMode: false,
  localEcho: false,
  autoScroll: true,
  showTimestamp: false,
  logFilterEnabled: false
};

function normalizeBaudrateValue(value) {
  return String(value ?? '').trim();
}

function isPresetBaudrate(value) {
  const normalized = normalizeBaudrateValue(value);
  if (!termElements?.baudrate) {
    return false;
  }

  return Array.from(termElements.baudrate.options).some((option) => option.value === normalized);
}

function syncBaudrateCustomUi(preferredValue = '') {
  if (!termElements?.baudrate || !termElements?.baudrateCustom) {
    return;
  }

  const isCustom = termElements.baudrate.value === CUSTOM_BAUDRATE_VALUE;
  termElements.baudrateCustom.style.display = isCustom ? 'inline-block' : 'none';
  termElements.baudrateCustom.disabled = isConnected || !isCustom;

  if (isCustom) {
    const normalized = normalizeBaudrateValue(preferredValue || termElements.baudrateCustom.value);
    if (normalized) {
      termElements.baudrateCustom.value = normalized;
    }
  }
}

function applySavedBaudrate(value) {
  if (!termElements?.baudrate || !termElements?.baudrateCustom) {
    return;
  }

  const normalized = normalizeBaudrateValue(value);
  if (normalized && isPresetBaudrate(normalized) && normalized !== CUSTOM_BAUDRATE_VALUE) {
    termElements.baudrate.value = normalized;
    termElements.baudrateCustom.value = '';
    syncBaudrateCustomUi();
    return;
  }

  termElements.baudrate.value = CUSTOM_BAUDRATE_VALUE;
  termElements.baudrateCustom.value = normalized || '';
  syncBaudrateCustomUi(normalized);
}

function getBaudrateValue() {
  if (!termElements?.baudrate) {
    return '';
  }

  if (termElements.baudrate.value === CUSTOM_BAUDRATE_VALUE) {
    return normalizeBaudrateValue(termElements.baudrateCustom?.value);
  }

  return normalizeBaudrateValue(termElements.baudrate.value);
}

function parseBaudrateValue(rawValue) {
  const normalized = normalizeBaudrateValue(rawValue);
  if (!/^\d+$/.test(normalized)) {
    return null;
  }

  const parsed = Number(normalized);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > MAX_BAUDRATE) {
    return null;
  }

  return parsed;
}

function isEditableTarget(target) {
  if (!(target instanceof HTMLElement)) {
    return false;
  }

  if (target.isContentEditable) {
    return true;
  }

  const tagName = target.tagName;
  return tagName === 'INPUT' || tagName === 'TEXTAREA' || tagName === 'SELECT';
}

// 保存终端配置
function saveTerminalConfig() {
  if (!termElements) return;
  
  const config = {
    baudrate: getBaudrateValue(),
    databits: termElements.databits.value,
    stopbits: termElements.stopbits.value,
    parity: termElements.parity.value,
    displayMode: termElements.displayMode.value,
    interactiveMode: termElements.interactiveMode.checked,
    localEcho: termElements.localEcho.checked,
    autoScroll: termElements.autoScroll.checked,
    showTimestamp: termElements.showTimestamp.checked,
    logFilterEnabled: termElements.filterEnabled.checked
  };
  
  localStorage.setItem('terminalConfig', JSON.stringify(config));
  console.log('终端配置已保存:', config);
}

// 恢复终端配置
function restoreTerminalConfig() {
  if (!termElements) return;
  
  const savedConfig = localStorage.getItem('terminalConfig');
  if (!savedConfig) {
    console.log('没有保存的配置，使用默认值');
    return;
  }
  
  try {
    const config = JSON.parse(savedConfig);
    
    // 恢复串口配置
    if (config.baudrate) {
      applySavedBaudrate(config.baudrate);
    } else {
      applySavedBaudrate(DEFAULT_CONFIG.baudrate);
    }
    if (config.databits) termElements.databits.value = config.databits;
    if (config.stopbits) termElements.stopbits.value = config.stopbits;
    if (config.parity) termElements.parity.value = config.parity;
    
    // 恢复显示配置
    if (config.displayMode) termElements.displayMode.value = config.displayMode;
    if (typeof config.interactiveMode === 'boolean') termElements.interactiveMode.checked = config.interactiveMode;
    if (typeof config.localEcho === 'boolean') termElements.localEcho.checked = config.localEcho;
    if (typeof config.autoScroll === 'boolean') termElements.autoScroll.checked = config.autoScroll;
    if (typeof config.showTimestamp === 'boolean') termElements.showTimestamp.checked = config.showTimestamp;
    if (typeof config.logFilterEnabled === 'boolean') termElements.filterEnabled.checked = config.logFilterEnabled;
    
    console.log('终端配置已恢复:', config);
    
    // 如果是终端模式，隐藏发送区域
    if (config.interactiveMode) {
      termElements.sendSection.style.display = 'none';
    }
  } catch (e) {
    console.error('恢复配置失败:', e);
  }
}

// 添加日志到缓冲区
function pushLimitedEntry(bufferList, entry) {
  bufferList.push(entry);
  if (bufferList.length > 10000) {
    bufferList.shift();
  }
}

function addToBuffer(buffer) {
  const bytes = Uint8Array.from(buffer);
  const entry = {
    timestamp: new Date().toISOString(),
    text: textDecoder.decode(bytes),
    bytes
  };

  pushLimitedEntry(terminalBuffer, entry);
  pushLimitedEntry(terminalDisplayBuffer, entry);

  return entry;
}

function isFilterActive() {
  return Boolean(termElements?.filterEnabled?.checked) && activeFilter.keyword.length > 0;
}

function matchesActiveFilter(text = '') {
  if (!isFilterActive()) {
    return true;
  }

  if (activeFilter.caseSensitive) {
    return text.includes(activeFilter.keyword);
  }

  return text.toLowerCase().includes(activeFilter.keyword.toLowerCase());
}

function updateFilterStatus() {
  if (!filterElements?.filterStatus) {
    return;
  }

  if (!isFilterActive()) {
    filterElements.filterStatus.textContent = `显示全部日志 (${terminalDisplayBuffer.length} 条)`;
    return;
  }

  const matchedCount = terminalDisplayBuffer.reduce((count, entry) => (
    count + (matchesActiveFilter(entry.text) ? 1 : 0)
  ), 0);

  if (matchedCount === 0) {
    filterElements.filterStatus.textContent = '过滤中: 无匹配日志';
    return;
  }

  filterElements.filterStatus.textContent = `过滤中: 显示 ${matchedCount} / ${terminalDisplayBuffer.length} 条`;
}

function syncFilterUi() {
  if (!filterElements?.filterBar || !termElements?.filterEnabled) {
    return;
  }

  filterElements.filterBar.style.display = termElements.filterEnabled.checked ? 'flex' : 'none';
}

function clearTerminalViewport() {
  if (!term) {
    return;
  }

  term.clear();
  term.write('\x1b[2J\x1b[H');
}

function formatHexOutput(bytes) {
  let hexStr = '';
  for (let i = 0; i < bytes.length; i++) {
    hexStr += bytes[i].toString(16).padStart(2, '0').toUpperCase() + ' ';
    if ((i + 1) % 16 === 0) {
      hexStr += '\r\n';
    }
  }
  return hexStr;
}

function formatTextOutput(bytes) {
  let str = '';
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i];
    if ((byte >= 32 && byte <= 126) || byte === 10 || byte === 13 || byte === 9) {
      str += String.fromCharCode(byte);
    } else {
      str += '\x1b[90m·\x1b[0m';
    }
  }
  return str;
}

function renderTerminalEntry(entry) {
  if (!term) {
    return;
  }

  const isInteractive = termElements && termElements.interactiveMode.checked;
  const displayMode = termElements ? termElements.displayMode.value : 'text';

  if (isInteractive) {
    term.write(entry.text);
    return;
  }

  if (termElements && termElements.showTimestamp.checked) {
    const timestamp = new Date(entry.timestamp).toLocaleTimeString();
    term.write(`\x1b[90m[${timestamp}] \x1b[0m`);
  }

  if (displayMode === 'hex') {
    const hexStr = formatHexOutput(entry.bytes);
    term.write(`\x1b[33m${hexStr}\x1b[0m`);
    if (entry.bytes.length % 16 !== 0) {
      term.write('\r\n');
    }
    return;
  }

  term.write(formatTextOutput(entry.bytes));
}

function rebuildTerminalOutput() {
  if (!term) {
    return;
  }

  clearTerminalViewport();

  terminalDisplayBuffer.forEach((entry) => {
    if (matchesActiveFilter(entry.text)) {
      renderTerminalEntry(entry);
    }
  });

  if (termElements && termElements.autoScroll.checked) {
    term.scrollToBottom();
  }

  updateFilterStatus();
}

function applyLogFilter() {
  if (!filterElements?.filterInput || !filterElements?.filterCase) {
    return;
  }

  activeFilter = {
    keyword: filterElements.filterInput.value.trim(),
    caseSensitive: filterElements.filterCase.checked
  };

  rebuildTerminalOutput();
}

function clearLogFilter() {
  if (!filterElements?.filterInput || !filterElements?.filterCase) {
    return;
  }

  filterElements.filterInput.value = '';
  filterElements.filterCase.checked = false;
  activeFilter = {
    keyword: '',
    caseSensitive: false
  };

  rebuildTerminalOutput();
}

function getEntriesForSave() {
  if (!isFilterActive()) {
    return terminalBuffer;
  }

  return terminalBuffer.filter((entry) => matchesActiveFilter(entry.text));
}

function syncTerminalConnectionUi() {
  if (!termElements) {
    return;
  }

  const hasSelectedPort = Boolean(termElements.portSelect?.value);

  termElements.connect.style.display = isConnected ? 'none' : 'inline-block';
  termElements.disconnect.style.display = isConnected ? 'inline-block' : 'none';

  termElements.connect.disabled = isConnected || !hasSelectedPort;
  termElements.disconnect.disabled = !isConnected;
  termElements.portSelect.disabled = isConnected;
  termElements.baudrate.disabled = isConnected;
  if (termElements.baudrateCustom) {
    termElements.baudrateCustom.disabled = isConnected || termElements.baudrate.value !== CUSTOM_BAUDRATE_VALUE;
  }
  termElements.databits.disabled = isConnected;
  termElements.stopbits.disabled = isConnected;
  termElements.parity.disabled = isConnected;
  termElements.scanPorts.disabled = isConnected;
  termElements.sendBtn.disabled = !isConnected;
}

// 更新串口下拉列表
function updatePortSelect(ports) {
  if (!termElements || !termElements.portSelect) return;
  
  const currentValue = termElements.portSelect.value;
  
  // 清空选项
  termElements.portSelect.innerHTML = '<option value="">请选择串口</option>';
  
  // 添加端口选项
  ports.forEach(port => {
    const option = document.createElement('option');
    option.value = port.name;
    option.textContent = getPortDisplayLabel(port);
    termElements.portSelect.appendChild(option);
  });
  
  // 尝试恢复上次选择的串口
  const lastPort = localStorage.getItem('terminalLastPort');
  if (lastPort && ports.some(p => p.name === lastPort)) {
    termElements.portSelect.value = lastPort;
    console.log(`💾 已恢复上次选择的串口: ${lastPort}`);
  } else if (currentValue && ports.some(p => p.name === currentValue)) {
    // 如果没有保存的串口，尝试恢复当前选择
    termElements.portSelect.value = currentValue;
  } else {
    termElements.portSelect.value = '';
  }

  syncTerminalConnectionUi();
  
  if (term) {
    term.writeln(`\x1b[36m✅ 已更新串口列表 (${ports.length} 个)\x1b[0m`);
  }
}

// 初始化终端
function initTerminal() {
  if (isInitialized) {
    return;
  }
  
  // 获取元素引用
  termElements = {
    portSelect: document.getElementById('term-port'),
    baudrate: document.getElementById('term-baudrate'),
    baudrateCustom: document.getElementById('term-baudrate-custom'),
    databits: document.getElementById('term-databits'),
    stopbits: document.getElementById('term-stopbits'),
    parity: document.getElementById('term-parity'),
    scanPorts: document.getElementById('term-scan-ports'),
    connect: document.getElementById('term-connect'),
    disconnect: document.getElementById('term-disconnect'),
    clear: document.getElementById('term-clear'),
    saveLog: document.getElementById('term-save-log'),
    autoScroll: document.getElementById('term-auto-scroll'),
    showTimestamp: document.getElementById('term-show-timestamp'),
    filterEnabled: document.getElementById('term-filter-enabled'),
    displayMode: document.getElementById('term-display-mode'),
    interactiveMode: document.getElementById('term-interactive-mode'),
    localEcho: document.getElementById('term-local-echo'),
    sendInput: document.getElementById('term-send-input'),
    sendMode: document.getElementById('term-send-mode'),
    sendBtn: document.getElementById('term-send-btn'),
    sendNewline: document.getElementById('term-send-newline'),
    sendSection: document.querySelector('.terminal-send')
  };
  
  // 获取搜索相关元素
  searchElements = {
    searchBox: document.getElementById('term-search-box'),
    searchInput: document.getElementById('term-search-input'),
    searchPrev: document.getElementById('term-search-prev'),
    searchNext: document.getElementById('term-search-next'),
    searchCase: document.getElementById('term-search-case'),
    searchRegex: document.getElementById('term-search-regex'),
    searchClose: document.getElementById('term-search-close')
  };

  filterElements = {
    filterBar: document.getElementById('term-filter-bar'),
    filterInput: document.getElementById('term-filter-input'),
    filterCase: document.getElementById('term-filter-case'),
    filterClear: document.getElementById('term-filter-clear'),
    filterStatus: document.getElementById('term-filter-status')
  };
  
  // 检查关键元素
  if (!termElements.scanPorts || !termElements.portSelect) {
    console.error('❌ 关键元素未找到');
    return;
  }
  
  // 初始化 xterm.js
  term = new Terminal({
    fontFamily: '"Cascadia Code", Consolas, "Courier New", monospace',
    fontSize: 14,
    theme: {
      background: '#000000',
      foreground: '#ffffff',
      cursor: '#ffffff',
      selection: '#4d4d4d'
    },
    cursorBlink: true,
    cursorStyle: 'block',
    scrollback: 10000,
    tabStopWidth: 4,
    // 启用文本选择和复制
    allowTransparency: false,
    convertEol: true
  });
  
  fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  
  // 加载搜索插件
  searchAddon = new SearchAddon();
  term.loadAddon(searchAddon);
  
  const terminalContainer = document.getElementById('terminal');
  if (!terminalContainer) {
    console.error('❌ terminal 容器未找到');
    return;
  }
  
  term.open(terminalContainer);
  fitAddon.fit();
  
  // 延迟再次调整，确保容器尺寸已稳定
  setTimeout(() => {
    if (fitAddon) fitAddon.fit();
  }, 100);
  setTimeout(() => {
    if (fitAddon) fitAddon.fit();
  }, 300);
  
  // 添加右键菜单支持（复制选中文本）
  terminalContainer.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const selection = term.getSelection();
    if (selection) {
      // 复制到剪贴板
      navigator.clipboard.writeText(selection).then(() => {
        console.log('已复制选中文本到剪贴板');
      }).catch(err => {
        console.error('复制失败:', err);
      });
    }
  });
  
  // 添加Ctrl+C复制支持（当有选中文本时）
  // 监听整个文档的按键事件
  const handleCopy = (e) => {
    // 只在终端页面激活且按下Ctrl+C时处理
    const terminalPage = document.getElementById('terminal-page');
    if (!terminalPage || !terminalPage.classList.contains('active')) {
      return;
    }
    
    if (e.ctrlKey && e.key === 'c') {
      // 可编辑控件内使用浏览器原生复制，避免误拦截表单输入
      if (isEditableTarget(document.activeElement)) {
        return;
      }
      
      // 使用 hasSelection 检查是否有选中文本
      if (term.hasSelection()) {
        const selection = term.getSelection();
        if (selection) {
          e.preventDefault();
          e.stopPropagation();
          e.stopImmediatePropagation(); // 阻止所有后续处理
          
          navigator.clipboard.writeText(selection).then(() => {
            console.log('✅ 已复制终端选中文本到剪贴板');
          }).catch(err => {
            console.error('❌ 复制失败:', err);
          });
        }
      }
    }
  };
  
  // 添加到文档级别，使用捕获阶段（优先级更高）
  document.addEventListener('keydown', handleCopy, true);
  
  // 保存引用以便后续清理（如果需要）
  term._copyHandler = handleCopy;
  
  // 添加Ctrl+V粘贴支持
  const handlePaste = async (e) => {
    // 只在终端页面激活且按下Ctrl+V时处理
    const terminalPage = document.getElementById('terminal-page');
    if (!terminalPage || !terminalPage.classList.contains('active')) {
      return;
    }
    
    if (e.ctrlKey && e.key === 'v') {
      // 可编辑控件内使用浏览器原生粘贴，避免终端接管 Ctrl+V
      if (isEditableTarget(document.activeElement)) {
        return;
      }
      
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      
      try {
        // 读取剪贴板内容
        const text = await navigator.clipboard.readText();
        if (!text) {
          console.log('剪贴板为空');
          return;
        }
        
        console.log(`✅ 已读取剪贴板内容: ${text.length} 字符`);
        
        // 如果终端模式启用且已连接，发送到串口
        if (isConnected && termElements.interactiveMode.checked) {
          // 发送到串口
          sendTerminalData(text);
          
          // 本地回显（如果启用）
          if (termElements.localEcho.checked) {
            term.write(text);
          }
        } else {
          // 非终端模式或未连接，直接显示在终端
          term.write(text);
        }
      } catch (err) {
        console.error('❌ 粘贴失败:', err);
        if (term) {
          term.writeln(`\x1b[31m❌ 粘贴失败: ${err.message}\x1b[0m`);
        }
      }
    }
  };
  
  // 添加粘贴事件监听
  document.addEventListener('keydown', handlePaste, true);
  term._pasteHandler = handlePaste;
  
  // 添加Ctrl+F查找支持
  const handleSearch = (e) => {
    // 只在终端页面激活且按下Ctrl+F时处理
    const terminalPage = document.getElementById('terminal-page');
    if (!terminalPage || !terminalPage.classList.contains('active')) {
      return;
    }
    
    if (e.ctrlKey && e.key === 'f') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      
      // 显示搜索框
      if (searchElements && searchElements.searchBox) {
        searchElements.searchBox.style.display = 'flex';
        searchElements.searchInput.focus();
        console.log('✅ 打开搜索框');
      }
    }
    
    // Esc 键关闭搜索框
    if (e.key === 'Escape') {
      if (searchElements && searchElements.searchBox && searchElements.searchBox.style.display !== 'none') {
        e.preventDefault();
        searchElements.searchBox.style.display = 'none';
        term.focus();
        console.log('✅ 关闭搜索框');
      }
    }
  };
  
  // 添加搜索事件监听
  document.addEventListener('keydown', handleSearch, true);
  term._searchHandler = handleSearch;
  
  term.writeln('\x1b[32m=== BES 串口终端 ===\x1b[0m');
  term.writeln('\x1b[33m提示: 请点击"扫描串口"按钮\x1b[0m');
  term.writeln('');
  updateFilterStatus();
  
  // 窗口大小变化时调整终端大小
  window.addEventListener('resize', () => {
    if (fitAddon) {
      fitAddon.fit();
    }
  });
  
  // 窗口获得焦点时也调整（修复Alt键后显示正常的问题）
  window.addEventListener('focus', () => {
    if (fitAddon) {
      setTimeout(() => fitAddon.fit(), 50);
    }
  });
  
  // 处理终端输入（用户输入会发送到串口）
  term.onData(data => {
    // 如果是 Ctrl+C (\x03) 且有选中文本，则不处理，让复制功能优先
    if (data === '\x03' && term.hasSelection()) {
      return; // 忽略，让 keydown 事件处理复制
    }
    
    // 如果是 Ctrl+V (\x16)，则不处理，让粘贴功能优先
    if (data === '\x16') {
      return; // 忽略，让 keydown 事件处理粘贴
    }
    
    // 只在终端模式启用时处理输入
    if (isConnected && termElements.interactiveMode.checked) {
      // 发送到串口
      sendTerminalData(data);
      
      // 本地回显（如果启用）
      if (termElements.localEcho.checked) {
        // 处理特殊字符
        if (data === '\r') {
          // 回车键：显示回车换行
          term.write('\r\n');
        } else if (data === '\x7F' || data === '\b') {
          // 退格键：删除前一个字符
          term.write('\b \b');
        } else {
          // 普通字符：直接显示
          term.write(data);
        }
      }
    }
  });
  
  // 加载缓存的串口列表（如果有）
  const cachedPorts = window.commonUtils.getCachedPorts();
  if (cachedPorts.length > 0) {
    updatePortSelect(cachedPorts);
  }
  
  // 监听串口变化（烧录工具页面扫描后）
  window.commonUtils.onPortChange((ports) => {
    console.log('终端收到串口变化通知:', ports.length);
    updatePortSelect(ports);
  });
  
  // 恢复上次的配置
  restoreTerminalConfig();
  syncFilterUi();
  syncTerminalConnectionUi();
  
  // 绑定事件
  bindEvents();
  
  isInitialized = true;
}

// 绑定所有事件
function bindEvents() {
  termElements.portSelect.addEventListener('change', () => {
    syncTerminalConnectionUi();
  });

  termElements.baudrate.addEventListener('change', () => {
    syncBaudrateCustomUi();
    saveTerminalConfig();
  });

  termElements.baudrateCustom.addEventListener('input', saveTerminalConfig);
  termElements.baudrateCustom.addEventListener('change', saveTerminalConfig);

  // 扫描串口
  termElements.scanPorts.addEventListener('click', async () => {
    await window.commonUtils.scanPortsWithHandlers({
      forceRefresh: true,
      onSuccess: (ports) => {
        if (term) {
          term.writeln(`\x1b[36m✅ 扫描到 ${ports.length} 个串口\x1b[0m`);
        }
      },
      onError: (error) => {
        if (term) {
          term.writeln(`\x1b[31m❌ 扫描失败: ${error}\x1b[0m`);
        }
      }
    });
  });
  
  // 连接串口
  termElements.connect.addEventListener('click', async () => {
    const port = termElements.portSelect.value;
    if (!port) {
      if (term) term.writeln('\x1b[31m❌ 请先选择串口\x1b[0m');
      return;
    }
    
    const baudRate = parseBaudrateValue(getBaudrateValue());
    if (!baudRate) {
      if (term) term.writeln('\x1b[31m❌ 请输入有效的波特率（1 - 4294967295 的正整数）\x1b[0m');
      termElements.baudrate.value = CUSTOM_BAUDRATE_VALUE;
      syncBaudrateCustomUi();
      termElements.baudrateCustom?.focus();
      return;
    }

    const config = {
      port: port,
      baudRate,
      dataBits: parseInt(termElements.databits.value),
      stopBits: parseInt(termElements.stopbits.value),
      parity: termElements.parity.value
    };
    
    try {
      const result = await ipcRenderer.invoke('terminal-connect', config);
      
      if (result.success) {
        isConnected = true;
        currentPort = port;
        
        // 保存串口选择到 localStorage
        localStorage.setItem('terminalLastPort', port);
        console.log(`💾 已保存串口选择: ${port}`);
        
        syncTerminalConnectionUi();
        
        if (term) {
          term.writeln(`\x1b[32m✅ 已连接到 ${port} (${config.baudRate} bps)\x1b[0m`);
          term.writeln(`\x1b[90m💡 提示: 日志正在自动记录，可随时点击"保存日志"按钮\x1b[0m`);
        }
      } else {
        if (term) {
          term.writeln(`\x1b[31m❌ 连接失败: ${result.error}\x1b[0m`);
        }
      }
    } catch (error) {
      if (term) {
        term.writeln(`\x1b[31m❌ 连接失败: ${error.message}\x1b[0m`);
      }
    }
  });
  
  // 断开连接
  termElements.disconnect.addEventListener('click', async () => {
    try {
      await ipcRenderer.invoke('terminal-disconnect');
      
      isConnected = false;
      currentPort = null;
      syncTerminalConnectionUi();
      
      if (term) {
        term.writeln('\x1b[33m✅ 已断开连接\x1b[0m');
      }
    } catch (error) {
      if (term) {
        term.writeln(`\x1b[31m❌ 断开失败: ${error.message}\x1b[0m`);
      }
    }
  });
  
  // 清屏
  termElements.clear.addEventListener('click', async () => {
    if (term) {
      clearTerminalViewport();
      terminalDisplayBuffer = [];
      
      // 询问是否清除日志缓冲区
      if (terminalBuffer.length > 0) {
        const shouldClearBuffer = await showConfirmDialog({
          title: '清除日志缓冲区',
          message: `当前有 ${terminalBuffer.length} 条日志记录，是否同时清除？\n（点击“保存日志”按钮可先保存）`,
          confirmText: '清除',
          cancelText: '保留',
          variant: 'danger'
        });
        if (shouldClearBuffer) {
          terminalBuffer = [];
          term.writeln('\x1b[36m✅ 已清除日志缓冲区\x1b[0m');
        } else {
          term.writeln('\x1b[33m⚠ 日志缓冲区保留\x1b[0m');
        }
      }

      updateFilterStatus();
    }
  });
  
  // 保存日志
  termElements.saveLog.addEventListener('click', async () => {
    try {
      const entriesToSave = getEntriesForSave();

      if (entriesToSave.length === 0) {
        if (term) {
          term.writeln(`\x1b[33m⚠ 没有日志内容\x1b[0m`);
        }
        return;
      }
      
      // 生成日志内容
      let logContent = '=== BES 串口终端日志 ===\n';
      logContent += `生成时间: ${new Date().toLocaleString()}\n`;
      logContent += `记录条数: ${entriesToSave.length}\n`;
      if (isFilterActive()) {
        logContent += `过滤关键字: ${activeFilter.keyword}\n`;
        logContent += `区分大小写: ${activeFilter.caseSensitive ? '是' : '否'}\n`;
      }
      logContent += '='.repeat(50) + '\n\n';
      
      entriesToSave.forEach(entry => {
        const time = new Date(entry.timestamp).toLocaleTimeString();
        logContent += `[${time}] ${entry.text}\n`;
      });
      
      // 调用主进程保存
      const result = await ipcRenderer.invoke('save-terminal-log', logContent);
      
      if (result.success && term) {
        term.writeln(`\x1b[32m✅ 日志已保存到: ${result.filePath}\x1b[0m`);
      } else if (result.canceled && term) {
        term.writeln(`\x1b[33m⚠ 取消保存\x1b[0m`);
      } else if (term) {
        term.writeln(`\x1b[31m❌ 保存失败: ${result.error}\x1b[0m`);
      }
    } catch (error) {
      if (term) {
        term.writeln(`\x1b[31m❌ 保存失败: ${error.message}\x1b[0m`);
      }
    }
  });
  
  // 发送数据
  function sendData() {
    const input = termElements.sendInput.value;
    if (!input || !isConnected) return;
    
    const mode = termElements.sendMode.value;
    const addNewline = termElements.sendNewline.checked;
    
    let dataToSend = input;
    if (addNewline && mode === 'text') {
      dataToSend += '\r\n';
    }
    
    if (mode === 'hex') {
      // HEX 模式：解析十六进制字符串
      const hexStr = input.replace(/\s/g, '');
      if (!/^[0-9A-Fa-f]+$/.test(hexStr)) {
        if (term) term.writeln('\x1b[31m❌ HEX 格式错误\x1b[0m');
        return;
      }
      if (hexStr.length % 2 !== 0) {
        if (term) term.writeln('\x1b[31m❌ HEX 数据长度必须为偶数\x1b[0m');
        return;
      }
      
      const bytes = [];
      for (let i = 0; i < hexStr.length; i += 2) {
        bytes.push(parseInt(hexStr.substr(i, 2), 16));
      }
      dataToSend = Uint8Array.from(bytes);
    }
    
    sendTerminalData(dataToSend);
    
    // 回显
    if (term && termElements.showTimestamp.checked) {
      const timestamp = new Date().toLocaleTimeString();
      term.write(`\x1b[90m[${timestamp}] \x1b[0m`);
    }
    if (term) {
      term.write(`\x1b[36m>> ${input}\x1b[0m`);
      if (addNewline || mode === 'hex') {
        term.writeln('');
      }
    }
    
    termElements.sendInput.value = '';
  }
  
  termElements.sendBtn.addEventListener('click', sendData);
  termElements.sendInput.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
      sendData();
    }
  });
  
  // 终端模式切换
  termElements.interactiveMode.addEventListener('change', () => {
    const isInteractive = termElements.interactiveMode.checked;
    
    if (isInteractive) {
      // 启用终端模式：隐藏发送区域，显示提示
      termElements.sendSection.style.display = 'none';
    } else {
      // 禁用终端模式：显示发送区域
      termElements.sendSection.style.display = 'flex';
    }
    
    // 保存配置
    saveTerminalConfig();
    rebuildTerminalOutput();

    if (term && isConnected) {
      if (isInteractive) {
        term.writeln('\r\n\x1b[32m✓ 终端模式已启用，可以直接在终端输入\x1b[0m');
      } else {
        term.writeln('\r\n\x1b[33m✓ 终端模式已禁用，请使用下方发送区域\x1b[0m');
      }
    }
  });
  
  // 监听所有配置项的变化，自动保存
  termElements.databits.addEventListener('change', saveTerminalConfig);
  termElements.stopbits.addEventListener('change', saveTerminalConfig);
  termElements.parity.addEventListener('change', saveTerminalConfig);
  termElements.displayMode.addEventListener('change', () => {
    saveTerminalConfig();
    rebuildTerminalOutput();
  });
  termElements.localEcho.addEventListener('change', saveTerminalConfig);
  termElements.autoScroll.addEventListener('change', saveTerminalConfig);
  termElements.showTimestamp.addEventListener('change', () => {
    saveTerminalConfig();
    rebuildTerminalOutput();
  });
  termElements.filterEnabled.addEventListener('change', () => {
    saveTerminalConfig();
    syncFilterUi();
    rebuildTerminalOutput();
  });

  if (filterElements?.filterInput) {
    filterElements.filterInput.addEventListener('input', applyLogFilter);
    filterElements.filterInput.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        clearLogFilter();
        term?.focus();
      }
    });
  }

  filterElements?.filterCase?.addEventListener('change', applyLogFilter);
  filterElements?.filterClear?.addEventListener('click', () => {
    clearLogFilter();
    term?.focus();
  });
  
  // 绑定搜索相关事件
  if (searchElements) {
    // 搜索输入框 - Enter 下一个，Shift+Enter 上一个
    searchElements.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (e.shiftKey) {
          doSearch(false); // 上一个
        } else {
          doSearch(true); // 下一个
        }
      }
    });
    
    // 搜索输入框 - 实时搜索
    searchElements.searchInput.addEventListener('input', () => {
      doSearch(true);
    });
    
    // 上一个按钮
    searchElements.searchPrev.addEventListener('click', () => {
      doSearch(false);
    });
    
    // 下一个按钮
    searchElements.searchNext.addEventListener('click', () => {
      doSearch(true);
    });
    
    // 关闭按钮
    searchElements.searchClose.addEventListener('click', () => {
      searchElements.searchBox.style.display = 'none';
      term.focus();
    });
  }
}

// 执行搜索
function doSearch(forward = true) {
  if (!searchAddon || !searchElements) return;
  
  const searchText = searchElements.searchInput.value;
  if (!searchText) return;
  
  const options = {
    caseSensitive: searchElements.searchCase.checked,
    regex: searchElements.searchRegex.checked,
    incremental: true
  };
  
  if (forward) {
    searchAddon.findNext(searchText, options);
  } else {
    searchAddon.findPrevious(searchText, options);
  }
}

// 接收串口数据
ipcRenderer.on('terminal-data', (event, data) => {
  if (!term) return;
  
  let buffer = new Uint8Array(0);
  if (typeof data === 'string') {
    buffer = decodeBase64ToBytes(data);
  } else if (data instanceof Uint8Array) {
    buffer = data;
  } else if (Array.isArray(data)) {
    buffer = Uint8Array.from(data);
  }
  
  if (buffer.length === 0) {
    return;
  }

  const entry = addToBuffer(buffer);

  if (matchesActiveFilter(entry.text)) {
    renderTerminalEntry(entry);

    if (termElements && termElements.autoScroll.checked) {
      term.scrollToBottom();
    }
  }

  updateFilterStatus();
});

// 获取当前连接状态
function getTerminalPortStatus() {
  return {
    isConnected: isConnected,
    currentPort: currentPort
  };
}

// 断开终端连接（供外部调用）
async function disconnectTerminal() {
  if (!isConnected) {
    return { success: true, message: '终端未连接' };
  }
  
  try {
    await ipcRenderer.invoke('terminal-disconnect');
    
    isConnected = false;
    const port = currentPort;
    currentPort = null;
    
    if (termElements) {
      syncTerminalConnectionUi();
    }
    
    if (term) {
      term.writeln(`\x1b[33m✅ 已断开连接（烧录需要）\x1b[0m`);
    }
    
    return { success: true, port: port };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

// 调整终端大小（供外部调用）
function resizeTerminal() {
  if (!term || !fitAddon) {
    return;
  }
  
  try {
    // 强制重新计算终端大小
    fitAddon.fit();
    console.log('终端大小已调整');
  } catch (error) {
    console.error('调整终端大小失败:', error);
  }
}

// 导出函数
window.initTerminal = initTerminal;
window.getTerminalPortStatus = getTerminalPortStatus;
window.disconnectTerminal = disconnectTerminal;
window.resizeTerminal = resizeTerminal;
