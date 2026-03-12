/**
 * flash.js - 渲染进程（烧录工具页面）
 * 
 * 职责：
 * - 烧录工具页面的 UI 逻辑和交互
 * - 文件选择和扫描
 * - 串口选择和管理
 * - 烧录流程控制
 * - 使用全局 ipcRenderer 与 Tauri 后端通信
 * 
 * 运行环境：浏览器（Tauri WebView）
 * 依赖：需要在 port-utils.js 和 serial-terminal.js 之前加载
 */

import { getPortDisplayLabel } from './port-utils.js';

const ipcRenderer = window.ipcRenderer;

function basename(filePath) {
  if (!filePath) return '';
  const normalized = String(filePath).replace(/\\/g, '/');
  const index = normalized.lastIndexOf('/');
  return index >= 0 ? normalized.substring(index + 1) : normalized;
}

function hasFilePath(filePath) {
  return typeof filePath === 'string' && filePath.trim().length > 0;
}

function getErrorMessage(err) {
  if (err && typeof err === 'object' && 'message' in err) {
    return String(err.message || '未知错误');
  }
  return String(err || '未知错误');
}

const BLUETOOTH_INFO_KEY = 'bluetooth_info';
const LEGACY_FACTORY_INFO_KEY = 'bluetooth_info_s';

// 标签页切换
document.addEventListener('DOMContentLoaded', async () => {
  
  const tabBtns = document.querySelectorAll('.tab-btn');
  const tabContents = document.querySelectorAll('.tab-content');
  const tabOrder = Array.from(tabBtns).map(btn => btn.dataset.tab);
  let activeTab = document.querySelector('.tab-btn.active')?.dataset.tab || 'flash';
  
  function playTabSlideAnimation(content, direction) {
    const enterClass = direction >= 0 ? 'tab-slide-in-right' : 'tab-slide-in-left';
    content.classList.remove('tab-slide-in-left', 'tab-slide-in-right');
    // Force reflow so the same animation can replay on repeated switches.
    void content.offsetWidth;
    content.classList.add(enterClass);
    content.addEventListener('animationend', () => {
      content.classList.remove('tab-slide-in-left', 'tab-slide-in-right');
    }, { once: true });
  }
  
  tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const targetTab = btn.dataset.tab;
      if (!targetTab || targetTab === activeTab) {
        return;
      }
      const currentIndex = tabOrder.indexOf(activeTab);
      const targetIndex = tabOrder.indexOf(targetTab);
      const direction = targetIndex >= currentIndex ? 1 : -1;
      
      // 更新按钮状态
      tabBtns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      
      // 更新内容显示
      tabContents.forEach(content => {
        if (content.id === `${targetTab}-page`) {
          content.classList.add('active');
          
          // 强制设置 display 样式
          if (targetTab === 'terminal') {
            content.style.display = 'flex';
            content.style.flexDirection = 'column';
          } else if (targetTab === 'adb') {
            content.style.display = 'flex';
            content.style.flexDirection = 'column';
          } else {
            content.style.display = 'grid';
          }
          playTabSlideAnimation(content, direction);
          
          // 如果切换到终端页面，初始化终端并调整大小
          if (targetTab === 'terminal') {
            if (window.initTerminal) {
              setTimeout(() => window.initTerminal(), 100);
            }
            // 如果终端已经初始化，重新调整大小
            if (window.resizeTerminal) {
              setTimeout(() => window.resizeTerminal(), 150);
            }
          } else if (targetTab === 'adb') {
            if (window.initAdbClient) {
              setTimeout(() => window.initAdbClient(), 100);
            }
          }
        } else {
          content.classList.remove('active');
          content.style.display = 'none';
        }
      });
      activeTab = targetTab;
    });
  });
  
  // ========== 应用初始化 ==========
  await initializeApp();
});

// 文件状态存储
let currentFiles = {
  programmer: '',
  nuttx_bl: '',
  nuttx_ota: '',
  nuttx_tee: '',
  nuttx_ap: '',
  nuttx_apc1: '',
  nuttx_bth: '',
  nuttx_bthcp: '',
  nuttx_audio: '',
  smf_json: '',
  hifi4: '',
  vad_dll: '',
  up_dll: ''
};

// 端口列表
let availablePorts = [];
let selectedPorts = [];
let progressState = {};
let lastPortSelectionLogKey = '';

// DOM 元素
const elements = {
  scanPorts: document.getElementById('scan-ports'),
  portDropdownToggle: document.getElementById('port-dropdown-toggle'),
  portSelectionText: document.getElementById('port-selection-text'),
  basePath: document.getElementById('base-path'),
  selectBasePath: document.getElementById('select-base-path'),
  scanFiles: document.getElementById('scan-files'),
  selectAllFiles: document.getElementById('select-all-files'),
  portsList: document.getElementById('ports-list'),
  startFlash: document.getElementById('start-flash'),
  stopFlash: document.getElementById('stop-flash'),
  dryRun: document.getElementById('dry-run'),
  clearOutput: document.getElementById('clear-output'),
  output: document.getElementById('output'),
  progressList: document.getElementById('flash-progress-list'),
  // 蓝牙信息元素
  bluetoothBtAddr: document.getElementById('bluetooth-btaddr'),
  bluetoothBleAddr: document.getElementById('bluetooth-bleaddr'),
  bluetoothBleName: document.getElementById('bluetooth-blename'),
  bluetoothBtName: document.getElementById('bluetooth-btname'),
  bluetoothBtCalib: document.getElementById('bluetooth-btcalib'),
  generateBtAddr: document.getElementById('generate-btaddr'),
  generateBleAddr: document.getElementById('generate-bleaddr')
};

const fileKeys = ['nuttx_bl', 'nuttx_ota', 'nuttx_tee', 'nuttx_ap', 'nuttx_apc1', 'nuttx_bth', 'nuttx_bthcp', 'nuttx_audio', 'smf_json', 'hifi4', 'vad_dll', 'up_dll', BLUETOOTH_INFO_KEY];
const fileDisplayNames = {
  nuttx_bl: 'nuttx_bl.bin',
  nuttx_ota: 'nuttx_ota.bin',
  nuttx_tee: 'nuttx_tee.bin',
  nuttx_ap: 'nuttx_ap.bin',
  nuttx_apc1: 'nuttx_apc1.bin',
  nuttx_bth: 'nuttx_bth.bin',
  nuttx_bthcp: 'nuttx_bthcp.bin',
  nuttx_audio: 'nuttx_audio.bin',
  smf_json: 'smf.json',
  hifi4: 'nuttx_hifi.bin',
  vad_dll: 'VAD DLL',
  up_dll: 'UP DLL',
  [BLUETOOTH_INFO_KEY]: '蓝牙信息'
};
const MAC_HEX_PATTERN = /^[0-9A-Fa-f]{12}$/;
const DECIMAL_PATTERN = /^\d+$/;

function normalizeFileKey(name) {
  if (name === LEGACY_FACTORY_INFO_KEY) {
    return BLUETOOTH_INFO_KEY;
  }
  return name;
}

function getFileCheckbox(name) {
  const normalized = normalizeFileKey(name);
  return document.getElementById(`check-${normalized}`)
    || (normalized === BLUETOOTH_INFO_KEY ? document.getElementById(`check-${LEGACY_FACTORY_INFO_KEY}`) : null);
}

function forEachFileCheckbox(callback) {
  fileKeys.forEach(name => {
    const checkbox = getFileCheckbox(name);
    if (checkbox) {
      callback(name, checkbox);
    }
  });
}

function setAllFileCheckboxes(checked) {
  forEachFileCheckbox((_name, checkbox) => {
    checkbox.checked = checked;
  });
}

function areAllFilesChecked() {
  let hasCheckbox = false;
  let allChecked = true;
  forEachFileCheckbox((_name, checkbox) => {
    hasCheckbox = true;
    if (!checkbox.checked) {
      allChecked = false;
    }
  });
  return hasCheckbox && allChecked;
}

function updateSelectAllFilesButton() {
  if (!elements.selectAllFiles) {
    return;
  }
  const allChecked = areAllFilesChecked();
  elements.selectAllFiles.dataset.mode = allChecked ? 'unselect' : 'select';
  elements.selectAllFiles.textContent = allChecked ? '⬜ 取消全选' : '✅ 全选';
}

if (elements.portsList) {
  elements.portsList.addEventListener('click', (e) => {
    e.stopPropagation();
  });
}

// 选择根目录
elements.selectBasePath.addEventListener('click', async () => {
  try {
    const dir = await ipcRenderer.invoke('select-directory');
    if (dir) {
      elements.basePath.value = dir;
      // 保存根目录路径
      saveFilePaths();
    }
  } catch (err) {
    addOutput(`❌ 选择目录失败: ${err.message || err}`, 'error');
  }
});

// 扫描文件
elements.scanFiles.addEventListener('click', async () => {
  const basePath = elements.basePath.value;
  if (!basePath) {
    addOutput('❌ 请先选择 Bin 文件根目录', 'error');
    return;
  }

  try {
    addOutput('🔍 开始扫描文件...', 'info');
    const files = await ipcRenderer.invoke('scan-bin-files', basePath);
    currentFiles = files;
    
    // 更新输入框显示
    updateFileInputs();

    // 扫描后默认全选
    setAllFileCheckboxes(true);
    updateSelectAllFilesButton();

    // 保存文件路径到 localStorage
    saveFilePaths();
    
    addOutput('✅ 文件扫描完成', 'success');
  } catch (err) {
    addOutput(`❌ 文件扫描失败: ${err.message || err}`, 'error');
  }
});

// 全选烧录文件
if (elements.selectAllFiles) {
  elements.selectAllFiles.addEventListener('click', () => {
    const mode = elements.selectAllFiles.dataset.mode || (areAllFilesChecked() ? 'unselect' : 'select');
    const shouldSelectAll = mode === 'select';
    setAllFileCheckboxes(shouldSelectAll);
    saveFilePaths();
    updateSelectAllFilesButton();
    addOutput(shouldSelectAll ? '✅ 已全选烧录文件' : '⬜ 已取消全选烧录文件', 'info');
  });
}

if (elements.clearOutput) {
  elements.clearOutput.addEventListener('click', () => {
    elements.output.innerHTML = '';
  });
}

// 手动选择文件
document.querySelectorAll('.btn-select-file').forEach(btn => {
  btn.addEventListener('click', async (e) => {
    try {
      const fileKey = e.target.dataset.file;
      const filePath = await ipcRenderer.invoke('select-file');
      
      if (filePath) {
        currentFiles[fileKey] = filePath;
        updateFileInputs();
        
        // 保存文件路径到 localStorage
        saveFilePaths();
        
        addOutput(`✅ 已选择 ${fileKey}: ${basename(filePath)}`, 'info');
      }
    } catch (err) {
      addOutput(`❌ 选择文件失败: ${err.message || err}`, 'error');
    }
  });
});

// 更新文件输入框显示
function updateFileInputs() {
  Object.entries(currentFiles).forEach(([key, filePath]) => {
    const input = document.getElementById(`file-${key}`);
    if (input) {
      input.value = filePath || '';
    }
  });
}

// 保存文件路径到 localStorage
function saveFilePaths() {
  const filePaths = {
    basePath: elements.basePath.value,
    files: { ...currentFiles }
  };
  localStorage.setItem('filePaths', JSON.stringify(filePaths));

  // 保存勾选状态
  const fileEnabled = {};
  forEachFileCheckbox((name, checkbox) => {
    fileEnabled[name] = checkbox.checked;
  });
  localStorage.setItem('fileEnabled', JSON.stringify(fileEnabled));

  // 保存蓝牙信息配置
  saveBluetoothInfoConfig();
}

// ========== 蓝牙信息配置 ==========

// 生成随机 MAC 地址（12位十六进制）
function generateRandomMacAddress() {
  const hex = '0123456789ABCDEF';
  let mac = '';
  for (let i = 0; i < 12; i++) {
    mac += hex.charAt(Math.floor(Math.random() * 16));
  }
  return mac;
}

// 获取蓝牙信息参数数组
function getBluetoothInfoArgs() {
  const btaddr = elements.bluetoothBtAddr.value.trim().toUpperCase();
  const bleaddr = elements.bluetoothBleAddr.value.trim().toUpperCase();
  const blename = elements.bluetoothBleName.value.trim();
  const btname = elements.bluetoothBtName.value.trim();
  const btcalib = elements.bluetoothBtCalib.value.trim();

  const args = [];
  if (btaddr) {
    args.push('--btaddr', btaddr);
  }
  if (bleaddr) {
    args.push('--bleaddr', bleaddr);
  }
  if (blename) {
    args.push('--blename', blename);
  }
  if (btname) {
    args.push('--btname', btname);
  }
  if (btcalib) {
    args.push('--btcalib', btcalib);
  }
  return args;
}

function validateBluetoothInfoConfig() {
  const btaddr = elements.bluetoothBtAddr.value.trim();
  const bleaddr = elements.bluetoothBleAddr.value.trim();
  const btcalib = elements.bluetoothBtCalib.value.trim();
  const errors = [];

  if (btaddr && !MAC_HEX_PATTERN.test(btaddr)) {
    errors.push('BT Address 必须是 12 位十六进制字符（示例: 62601F040E66）');
  }

  if (bleaddr && !MAC_HEX_PATTERN.test(bleaddr)) {
    errors.push('BLE Address 必须是 12 位十六进制字符（示例: 62601F040E65）');
  }

  if (btcalib && !DECIMAL_PATTERN.test(btcalib)) {
    errors.push('BT Calib 必须是十进制整数');
  }

  return { valid: errors.length === 0, errors };
}

// 保存蓝牙信息配置
function saveBluetoothInfoConfig() {
  const config = {
    btaddr: elements.bluetoothBtAddr.value,
    bleaddr: elements.bluetoothBleAddr.value,
    blename: elements.bluetoothBleName.value,
    btname: elements.bluetoothBtName.value,
    btcalib: elements.bluetoothBtCalib.value
  };
  localStorage.setItem('bluetoothInfoConfig', JSON.stringify(config));
}

// 恢复蓝牙信息配置
function restoreBluetoothInfoConfig() {
  const saved = localStorage.getItem('bluetoothInfoConfig') || localStorage.getItem('factoryInfoConfig');
  if (saved) {
    try {
      const config = JSON.parse(saved);
      if (config.btaddr) elements.bluetoothBtAddr.value = config.btaddr;
      if (config.bleaddr) elements.bluetoothBleAddr.value = config.bleaddr;
      if (config.blename) elements.bluetoothBleName.value = config.blename;
      if (config.btname) elements.bluetoothBtName.value = config.btname;
      if (config.btcalib) elements.bluetoothBtCalib.value = config.btcalib;
      return true;
    } catch (e) {
      console.error('恢复蓝牙信息配置失败:', e);
    }
  }
  // 如果没有保存的配置，设置默认值
  elements.bluetoothBtAddr.value = '62601F040E66';
  elements.bluetoothBleAddr.value = '62601F040E65';
  elements.bluetoothBleName.value = 'LN_S-LE';
  elements.bluetoothBtName.value = 'LN_S';
  elements.bluetoothBtCalib.value = '127';
  return false;
}

// 初始化蓝牙信息事件监听器
function initBluetoothInfoListeners() {
  // 随机生成 BT 地址
  elements.generateBtAddr.addEventListener('click', () => {
    elements.bluetoothBtAddr.value = generateRandomMacAddress();
    saveBluetoothInfoConfig();
  });

  // 随机生成 BLE 地址
  elements.generateBleAddr.addEventListener('click', () => {
    elements.bluetoothBleAddr.value = generateRandomMacAddress();
    saveBluetoothInfoConfig();
  });

  // 输入框变化时保存
   [elements.bluetoothBtAddr, elements.bluetoothBleAddr, elements.bluetoothBleName, 
   elements.bluetoothBtName, elements.bluetoothBtCalib].forEach(input => {
    input.addEventListener('input', () => {
      saveBluetoothInfoConfig();
    });
  });
}

// ===========================================

// 从 localStorage 恢复文件路径
function restoreFilePaths() {
  const saved = localStorage.getItem('filePaths');
  if (saved) {
    try {
      const { basePath, files } = JSON.parse(saved);
      
      // 恢复根目录路径
      if (basePath) {
        elements.basePath.value = basePath;
      }
      
      // 恢复文件路径（只恢复存在的文件）
      let restoredCount = 0;
      Object.entries(files).forEach(([key, filePath]) => {
        if (filePath) {
          currentFiles[key] = filePath;
          restoredCount++;
        }
      });
      
      updateFileInputs();
      
      if (restoredCount > 0) {
        addOutput(`💾 已恢复 ${restoredCount} 个文件路径`, 'info');
      }
      
      // 恢复勾选状态
      const savedEnabled = localStorage.getItem('fileEnabled');
      if (savedEnabled) {
        try {
          const fileEnabled = JSON.parse(savedEnabled);
          Object.entries(fileEnabled).forEach(([name, enabled]) => {
            const checkbox = getFileCheckbox(name);
            if (checkbox) {
              checkbox.checked = enabled;
            }
          });
        } catch (e) {
          console.error('恢复勾选状态失败:', e);
        }
      }
      
      return restoredCount > 0;
    } catch (e) {
      console.error('恢复文件路径失败:', e);
    }
  }
  return false;
}

// 处理串口扫描结果的公共函数
function handlePortScanResult(ports, showRestoreMessage = true) {
  availablePorts = ports;
  
  if (ports.length === 0) {
    selectedPorts = [];
    localStorage.setItem('selectedPorts', JSON.stringify(selectedPorts));
    elements.portsList.innerHTML = '<div class="dropdown-empty">未检测到可用串口</div>';
    elements.portDropdownToggle.disabled = true;
    elements.portSelectionText.textContent = '未选择端口';
    return;
  }
  
  // 恢复上次的端口选择
  selectedPorts = window.commonUtils.restorePortSelection(availablePorts);
  
  renderPortsList();
  updatePortSelection();
  elements.portDropdownToggle.disabled = false;
  
  if (showRestoreMessage && selectedPorts.length > 0) {
    addOutput(`💾 已恢复上次选择的端口`, 'info');
  }
}

// 扫描串口
elements.scanPorts.addEventListener('click', async () => {
  addOutput('🔍 正在扫描串口...', 'info');

  await window.commonUtils.scanPortsWithHandlers({
    forceRefresh: true,
    onSuccess: (ports) => {
      addOutput(`✅ 找到 ${ports.length} 个可用串口`, 'success');
    },
    onError: (error) => {
      addOutput(`❌ 扫描失败: ${error}`, 'error');
    }
  });
});

// 下拉框切换
elements.portDropdownToggle.addEventListener('click', (e) => {
  e.stopPropagation();
  elements.portsList.classList.toggle('show');
});

// 点击页面其他地方关闭下拉框
document.addEventListener('click', () => {
  elements.portsList.classList.remove('show');
});

// 渲染端口列表
function renderPortsList() {
  const allSelected = selectedPorts.length > 0 && selectedPorts.length === availablePorts.length;
  
  let html = `
    <div class="port-item port-select-all">
      <label>
        <input type="checkbox" id="select-all-checkbox" ${allSelected ? 'checked' : ''}>
        <span><strong>全选</strong></span>
      </label>
    </div>
    <div class="dropdown-divider"></div>
  `;
  
  html += availablePorts.map(port => 
    `<div class="port-item">
      <label>
        <input type="checkbox" class="port-checkbox" value="${port.index}" ${selectedPorts.includes(port.index) ? 'checked' : ''}>
        <span>${getPortDisplayLabel(port)}</span>
      </label>
    </div>`
  ).join('');
  
  elements.portsList.innerHTML = html;
  
  // 绑定全选复选框事件
  const selectAllCheckbox = document.getElementById('select-all-checkbox');
  if (selectAllCheckbox) {
    selectAllCheckbox.addEventListener('change', (e) => {
      e.stopPropagation();
      if (e.target.checked) {
        selectedPorts = availablePorts.map(p => p.index);
      } else {
        selectedPorts = [];
      }
      renderPortsList();
      updatePortSelection();
    });
  }
  
  // 绑定单个端口复选框事件
  document.querySelectorAll('.port-checkbox').forEach(checkbox => {
    checkbox.addEventListener('change', (e) => {
      e.stopPropagation();
      const portIndex = e.target.value;
      if (e.target.checked) {
        if (!selectedPorts.includes(portIndex)) {
          selectedPorts.push(portIndex);
        }
      } else {
        selectedPorts = selectedPorts.filter(p => p !== portIndex);
      }
      renderPortsList();
      updatePortSelection();
    });
  });
}

function collectFlashSelection() {
  const enabledFiles = {};
  const missingFiles = [];
  let bluetoothInfoEnabled = false;

  forEachFileCheckbox((name, checkbox) => {
    if (!checkbox.checked) {
      return;
    }

    if (name === BLUETOOTH_INFO_KEY) {
      bluetoothInfoEnabled = true;
      return;
    }

    const filePath = currentFiles[name];
    if (hasFilePath(filePath)) {
      enabledFiles[name] = filePath;
    } else {
      missingFiles.push(fileDisplayNames[name] || name);
    }
  });

  return { enabledFiles, missingFiles, bluetoothInfoEnabled };
}

function collectValidatedFlashSelection() {
  const selection = collectFlashSelection();

  if (selection.missingFiles.length > 0) {
    addOutput(`⚠️ 以下勾选文件缺少路径，已自动跳过: ${selection.missingFiles.join(', ')}`, 'warning');
  }

  if (selection.bluetoothInfoEnabled) {
    const validation = validateBluetoothInfoConfig();
    if (!validation.valid) {
      validation.errors.forEach(message => addOutput(`❌ ${message}`, 'error'));
      return null;
    }
  }

  const hasFlashPayload = Object.keys(selection.enabledFiles).length > 0 || selection.bluetoothInfoEnabled;
  if (!hasFlashPayload) {
    addOutput('❌ 当前没有可烧录内容，请至少勾选并配置一个烧录项', 'error');
    return null;
  }

  return selection;
}

function buildFlashArgsForPort(port, programmerPath, enabledFiles, bluetoothInfoEnabled) {
  const args = [port, programmerPath];

  if (hasFilePath(enabledFiles.nuttx_bl)) {
    args.push('-M', enabledFiles.nuttx_bl);
  }

  args.push('--set-dual-chip', '1');

  ['nuttx_ota', 'nuttx_tee', 'nuttx_apc1', 'nuttx_bth', 'nuttx_bthcp'].forEach(img => {
    if (hasFilePath(enabledFiles[img])) {
      args.push('-M', enabledFiles[img]);
    }
  });

  if (hasFilePath(enabledFiles.nuttx_ap)) {
    args.push('-M', '--appbinary', enabledFiles.nuttx_ap);
  }

  if (hasFilePath(enabledFiles.nuttx_audio)) {
    args.push('--addr', '0x30D90000', enabledFiles.nuttx_audio);
  }

  if (hasFilePath(enabledFiles.hifi4)) {
    args.push('--addr', '0x30E10000', enabledFiles.hifi4);
  }

  if (bluetoothInfoEnabled) {
    args.push(...getBluetoothInfoArgs());
  }

  if (hasFilePath(enabledFiles.smf_json)) {
    args.push('--addr', '0x30FD0000', enabledFiles.smf_json);
    args.push('--addr', '0x282FB000', enabledFiles.smf_json);
  }

  if (hasFilePath(enabledFiles.vad_dll)) {
    args.push('--addr', '0x2830B000', enabledFiles.vad_dll);
  }

  if (hasFilePath(enabledFiles.up_dll)) {
    args.push('--addr', '0x30FAA000', enabledFiles.up_dll);
  }

  args.push('--pgm-rate', '2000000');
  return args;
}

function formatCommandArg(arg) {
  if (!/[^\w./:-]/.test(arg)) {
    return arg;
  }
  return `"${arg.replace(/"/g, '\\"')}"`;
}

// 更新端口选择状态
function updatePortSelection() {
  // 保存端口选择到 localStorage
  localStorage.setItem('selectedPorts', JSON.stringify(selectedPorts));
  
  if (selectedPorts.length === 0) {
    elements.portSelectionText.textContent = '未选择端口';
  } else if (selectedPorts.length === 1) {
    // 只选择一个端口时，直接显示端口号
    const selectedPort = availablePorts.find(p => p.index === selectedPorts[0]);
    elements.portSelectionText.textContent = selectedPort ? selectedPort.name : `COM${selectedPorts[0]}`;
  } else {
    // 选择多个端口时，显示数量
    elements.portSelectionText.textContent = `已选择 ${selectedPorts.length} 个端口`;
  }
  
  if (selectedPorts.length > 0) {
    const portNames = selectedPorts.map(index => {
      const port = availablePorts.find(p => p.index === index);
      return port ? port.name : `COM${index}`;
    }).join(', ');
    const selectionKey = selectedPorts.join(',');
    if (selectionKey !== lastPortSelectionLogKey) {
      addOutput(`✅ 已选择串口: ${portNames}`, 'info');
      lastPortSelectionLogKey = selectionKey;
    }
  } else {
    lastPortSelectionLogKey = '';
  }
}

// 更新文件状态显示
// 获取端口显示名称
function getPortNameByIndex(portIndex) {
  const key = String(portIndex);
  const port = availablePorts.find(p => String(p.index) === key);
  return port ? port.name : `COM${key}`;
}

// 进度展示
const progressStatusText = {
  waiting: '待开始',
  running: '烧录中',
  success: '成功',
  error: '失败',
  stopped: '已终止'
};

const progressStatusClass = {
  waiting: 'status-wait',
  running: 'status-running',
  success: 'status-success',
  error: 'status-error',
  stopped: 'status-stopped'
};

function createProgressItem(portIndex, portName) {
  const key = String(portIndex);
  const item = document.createElement('div');
  item.className = 'progress-item';
  item.dataset.port = key;
  item.innerHTML = `
    <div class="progress-header">
      <div class="progress-title">
        <span class="progress-port">${portName}</span>
        <span class="progress-status status-wait">待开始</span>
      </div>
      <div class="progress-percent">0%</div>
    </div>
    <div class="progress-bar">
      <div class="progress-fill" style="width: 0%;"></div>
    </div>
  `;
  return item;
}

function ensureProgressItem(portIndex) {
  const key = String(portIndex);
  let item = elements.progressList.querySelector(`[data-port="${key}"]`);
  if (!item) {
    const portName = getPortNameByIndex(portIndex);
    item = createProgressItem(portIndex, portName);
    elements.progressList.appendChild(item);
  }

  if (!progressState[key]) {
    progressState[key] = { percent: 0, status: 'waiting' };
  }

  return item;
}

function initProgressList() {
  progressState = {};
  elements.progressList.innerHTML = '';

  if (selectedPorts.length === 0) {
    elements.progressList.innerHTML = '<p class="hint">请先选择串口</p>';
    return;
  }

  selectedPorts.forEach(portIndex => {
    const portName = getPortNameByIndex(portIndex);
    const item = createProgressItem(String(portIndex), portName);
    elements.progressList.appendChild(item);
    progressState[String(portIndex)] = { percent: 0, status: 'waiting' };
  });
}

function updateProgressUI(portIndex, { percent, status, message }) {
  const key = String(portIndex);
  const item = ensureProgressItem(key);
  if (!item) return;

  const barEl = item.querySelector('.progress-bar');
  const fill = item.querySelector('.progress-fill');
  const percentText = item.querySelector('.progress-percent');

  if (typeof percent === 'number' && !Number.isNaN(percent)) {
    const clamped = Math.max(0, Math.min(100, Math.round(percent)));
    progressState[key].percent = clamped;
    if (barEl) barEl.classList.remove('indeterminate');
    if (fill) fill.style.width = `${clamped}%`;
    if (percentText) percentText.textContent = `${clamped}%`;
  } else if (status === 'running') {
    // 没有明确百分比时显示不确定进度动画
    if (barEl) barEl.classList.add('indeterminate');
    if (fill) fill.style.width = '100%';
    if (percentText) percentText.textContent = '···';
  }

  if (status) {
    progressState[key].status = status;
    const statusSpan = item.querySelector('.progress-status');
    if (statusSpan) {
      const cls = progressStatusClass[status] || '';
      statusSpan.className = `progress-status ${cls}`;
      // message 优先，用于显示“等待设备重启”等提示
      statusSpan.textContent = message || progressStatusText[status] || status;
    }

    // 非运行态时移除不确定动画
    if (status !== 'running' && barEl) {
      barEl.classList.remove('indeterminate');
      if (fill && typeof progressState[key].percent === 'number') {
        fill.style.width = `${progressState[key].percent}%`;
      }
      if (percentText && typeof progressState[key].percent === 'number') {
        percentText.textContent = `${progressState[key].percent}%`;
      }
    }
  }
}

function markAllProgressStopped(message = '已手动终止') {
  Object.keys(progressState).forEach(portIndex => {
    const status = progressState[portIndex]?.status;
    if (status === 'running' || status === 'waiting') {
      updateProgressUI(portIndex, { status: 'stopped', message });
    }
  });
}

// 预览命令
elements.dryRun.addEventListener('click', () => {
  if (selectedPorts.length === 0) {
    addOutput('❌ 请先选择串口', 'error');
    return;
  }

  if (!hasFilePath(currentFiles.programmer)) {
    addOutput('❌ 缺少 programmer bin 文件', 'error');
    return;
  }

  const selection = collectValidatedFlashSelection();
  if (!selection) {
    return;
  }

  addOutput('📋 预览命令:', 'info');
  
  selectedPorts.forEach(port => {
    const args = buildFlashArgsForPort(
      port,
      currentFiles.programmer,
      selection.enabledFiles,
      selection.bluetoothInfoEnabled
    );
    addOutput(`[端口 ${port}] dldtool.exe ${args.map(formatCommandArg).join(' ')}`, 'command');
  });
});

// 开始烧录
elements.startFlash.addEventListener('click', async () => {
  if (selectedPorts.length === 0) {
    addOutput('❌ 请先选择串口', 'error');
    return;
  }
  
  // 检查串口终端是否连接了要烧录的串口
  if (window.getTerminalPortStatus) {
    const terminalStatus = window.getTerminalPortStatus();
    if (terminalStatus.isConnected && terminalStatus.currentPort) {
      // 检查终端连接的串口是否在烧录列表中
      const terminalPortName = terminalStatus.currentPort;
      const flashingPort = availablePorts.find(p => 
        selectedPorts.includes(p.index) && p.name === terminalPortName
      );
      
      if (flashingPort) {
        addOutput(`⚠️ 串口终端正在使用 ${terminalPortName}，自动断开中...`, 'warning');
        
        if (window.disconnectTerminal) {
          const result = await window.disconnectTerminal();
          if (result.success) {
            addOutput(`✅ 已断开终端连接: ${result.port}`, 'success');
            // 等待一下确保串口完全释放
            await new Promise(resolve => setTimeout(resolve, 300));
          } else {
            addOutput(`❌ 断开终端失败: ${result.error}`, 'error');
            addOutput('💡 请手动切换到串口终端页面并断开连接', 'warning');
            return;
          }
        }
      }
    }
  }

  if (!hasFilePath(currentFiles.programmer)) {
    addOutput('❌ 缺少 programmer bin 文件', 'error');
    return;
  }

  const selection = collectValidatedFlashSelection();
  if (!selection) {
    return;
  }

  // 初始化进度展示
  initProgressList();
  selectedPorts.forEach(portIndex => {
    updateProgressUI(portIndex, { status: 'running', message: '准备烧录...' });
  });

  // 切换按钮状态
  elements.startFlash.style.display = 'none';
  elements.stopFlash.style.display = 'inline-block';
  elements.dryRun.disabled = true;
  elements.scanPorts.disabled = true;
  
  addOutput(`🚀 开始烧录 ${selectedPorts.length} 个串口...`, 'info');
  addOutput('=' .repeat(60), 'divider');

  try {
    const results = await ipcRenderer.invoke('flash-multiple', {
      ports: selectedPorts,
      programmer: currentFiles.programmer,
      files: selection.enabledFiles,
      bluetoothInfo: selection.bluetoothInfoEnabled ? getBluetoothInfoArgs() : null
    });

    addOutput('=' .repeat(60), 'divider');
    
    // 统计结果
    const successCount = results.filter(r => r.success).length;
    const failCount = results.length - successCount;
    
    if (failCount === 0) {
      addOutput(`🎉 全部烧录完成！成功: ${successCount}`, 'success');
    } else {
      addOutput(`⚠️ 烧录完成！成功: ${successCount}, 失败: ${failCount}`, 'warning');
    }
    
    // 显示每个端口的结果
    results.forEach(result => {
      if (result.success) {
        addOutput(`  ✅ 端口 ${result.port}: 成功`, 'success');
        updateProgressUI(result.port, {
          percent: 100,
          status: 'success',
          message: '完成'
        });
      } else {
        addOutput(`  ❌ 端口 ${result.port}: 失败 (退出码: ${result.exitCode})`, 'error');
        updateProgressUI(result.port, {
          status: progressState[String(result.port)]?.status === 'stopped' ? 'stopped' : 'error',
          message: `退出码: ${result.exitCode}`
        });
      }
    });
  } catch (err) {
    const message = getErrorMessage(err);
    addOutput('❌ 烧录错误: ' + message, 'error');
    Object.keys(progressState).forEach(portIndex => {
      const status = progressState[portIndex]?.status;
      if (status === 'running' || status === 'waiting') {
        updateProgressUI(portIndex, { status: 'error', message: '烧录异常: ' + message });
      }
    });
  } finally {
    // 恢复按钮状态
    elements.startFlash.style.display = 'inline-block';
    elements.stopFlash.style.display = 'none';
    elements.dryRun.disabled = false;
    elements.scanPorts.disabled = false;
  }
});

// 终止烧录
elements.stopFlash.addEventListener('click', async () => {
  addOutput('⛔ 正在终止烧录...', 'warning');
  
  try {
    const result = await ipcRenderer.invoke('stop-flash');
    
    if (result.success) {
      if (result.message) {
        addOutput(`ℹ️ ${result.message}`, 'info');
      } else {
        addOutput('✅ 已终止烧录进程', 'info');
        markAllProgressStopped('用户终止');
      }
    } else {
      addOutput(`❌ ${result.error || result.message || '终止失败'}`, 'error');
    }
  } catch (err) {
    addOutput('❌ 终止失败: ' + getErrorMessage(err), 'error');
  }
  
  // 恢复按钮状态
  elements.startFlash.style.display = 'inline-block';
  elements.stopFlash.style.display = 'none';
  elements.dryRun.disabled = false;
  elements.scanPorts.disabled = false;
});

// 接收烧录输出
ipcRenderer.on('flash-output', (event, data) => {
  addOutput(data, 'output');
});

// 接收烧录进度
ipcRenderer.on('flash-progress', (event, payload) => {
  if (!payload || !payload.port) return;
  const progressNumber = Number(payload.progress);
  const hasProgress = Number.isFinite(progressNumber);
  const derivedStatus = payload.status || (hasProgress ? 'running' : null);
  let msg = payload.message;
  if (!msg && hasProgress && progressNumber > 0 && derivedStatus === 'running') {
    msg = '烧录中...';
  }
  updateProgressUI(payload.port, {
    percent: hasProgress ? progressNumber : undefined,
    status: derivedStatus,
    message: msg
  });
});

// 接收重启提示
ipcRenderer.on('flash-reboot-hint', (event, port) => {
  addOutput(`⚠️ [端口 ${port}] 等待设备响应，请重启电路板...`, 'warning');
  updateProgressUI(port, { message: '等待设备重启...' });
});

// 添加输出
function addOutput(text, type = 'output') {
  const colors = {
    error: '#ff6b6b',
    success: '#51cf66',
    info: '#4dabf7',
    warning: '#ffa94d',
    command: '#ffd43b',
    divider: '#666',
    output: '#d4d4d4'
  };

  const color = colors[type] || colors.output;
  const prefix = type === 'divider' ? '' : `[${new Date().toLocaleTimeString()}] `;
  
  const line = document.createElement('div');
  line.style.color = color;
  line.textContent = prefix + text;
  
  elements.output.appendChild(line);
  elements.output.scrollTop = elements.output.scrollHeight;
}

// 应用初始化函数
async function initializeApp() {
  addOutput('🎉 BES 超级工具已启动', 'success');
  addOutput('版本: 2.1.2 (Tauri 2)', 'info');
  
  // 恢复上次的文件路径
  const filesRestored = restoreFilePaths();
  updateSelectAllFilesButton();
  
  // 如果没有恢复到文件且没有默认根目录，提示用户选择
  if (!filesRestored && !elements.basePath.value) {
    addOutput('📁 请选择 Bin 文件根目录，然后点击"扫描"按钮', 'warning');
  }
  
  // 自动扫描 programmer（如果还没有）
  if (!currentFiles.programmer) {
    try {
      const programmerPath = await ipcRenderer.invoke('get-default-programmer');
      if (programmerPath) {
        currentFiles.programmer = programmerPath;
        updateFileInputs();
        saveFilePaths();
        addOutput('✅ 已找到 programmer1700_dual.bin', 'success');
      } else {
        addOutput('⚠️ 未找到默认 programmer1700_dual.bin，请手动选择', 'warning');
      }
    } catch (err) {
      console.error('获取默认 programmer 失败:', err);
    }
  }
  
  // 尝试自动扫描串口
  console.log('[初始化] 开始自动扫描串口...');
  console.log('[初始化] window.commonUtils =', window.commonUtils);
  
  if (!window.commonUtils) {
    console.error('[初始化] window.commonUtils 未定义！port-utils.js 可能未加载');
    addOutput('❌ 工具模块加载失败，请刷新页面', 'error');
    return;
  }
  
  const result = await window.commonUtils.scanPortsWithHandlers({
    onSuccess: (ports, scanResult) => {
      if (ports.length > 0) {
        handlePortScanResult(ports);
        if (!scanResult.cached) {
          addOutput(`✅ 自动扫描到 ${ports.length} 个串口`, 'success');
          console.log('[初始化] 显示：自动扫描到串口');
        } else {
          addOutput(`✅ 加载缓存的 ${ports.length} 个串口`, 'info');
          console.log('[初始化] 显示：加载缓存的串口');
        }
      } else {
        console.log('[初始化] 未扫描到串口');
        addOutput('⚠️ 未检测到可用串口', 'warning');
      }
    },
    onError: (error) => {
      console.log('[初始化] 扫描失败:', error);
      addOutput(`❌ 串口扫描失败: ${error}`, 'error');
    }
  });
  console.log('[初始化] 扫描结果:', result);
  
  // 监听其他页面的串口扫描结果（例如终端页面扫描后）
  window.commonUtils.onPortChange((ports) => {
    console.log('收到串口变化通知:', ports.length);
    handlePortScanResult(ports, false);
  });

  // 为所有文件勾选框添加事件监听器
  forEachFileCheckbox((_name, checkbox) => {
    checkbox.addEventListener('change', () => {
      saveFilePaths();
      updateSelectAllFilesButton();
    });
  });

  // 初始化蓝牙信息配置
  restoreBluetoothInfoConfig();
  initBluetoothInfoListeners();
}
