/**
 * adb-client.js - 渲染进程（ADB 客户端页面）
 *
 * 职责：
 * - ADB 可执行文件选择与自动探测
 * - 设备列表扫描与目标设备选择
 * - ADB 一次性命令执行
 * - logcat 实时输出启停
 */

const ipcRenderer = window.ipcRenderer;

const STORAGE_KEYS = {
  device: 'adbClientDevice',
  command: 'adbClientCommand',
  logcatArgs: 'adbClientLogcatArgs',
};

let isInitialized = false;
let isLogcatRunning = false;
let isScanningDevices = false;
let adbElements = null;

function splitCommandLine(input) {
  if (!input || !input.trim()) {
    return [];
  }

  const args = [];
  const regex = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|([^\s]+)/g;
  let match = null;

  while ((match = regex.exec(input)) !== null) {
    const [, quotedDouble, quotedSingle, bare] = match;
    const token = quotedDouble ?? quotedSingle ?? bare;
    if (token) {
      args.push(token.replace(/\\"/g, '"').replace(/\\'/g, "'"));
    }
  }

  return args;
}

function getSelectedSerial() {
  if (!adbElements || !adbElements.deviceSelect) {
    return null;
  }
  const value = adbElements.deviceSelect.value?.trim();
  return value ? value : null;
}

function isLikelyInteractiveAdbArgs(args) {
  if (!Array.isArray(args) || args.length === 0) {
    return false;
  }

  const normalized = args
    .map((item) => String(item || '').trim().toLowerCase())
    .filter((item) => item.length > 0);

  if (normalized.length === 0) {
    return false;
  }

  if (normalized[0] === 'logcat') {
    return true;
  }

  if (normalized[0] !== 'shell') {
    return false;
  }

  if (normalized.length === 1) {
    return true;
  }

  if (normalized.length <= 2 && ['oasis', 'sh', 'bash', 'cmd', 'su'].includes(normalized[1])) {
    return true;
  }

  return false;
}

function addAdbOutput(text, type = 'info') {
  if (!adbElements || !adbElements.output) return;

  const line = document.createElement('div');
  line.className = `adb-output-line ${type}`;
  line.textContent = `[${new Date().toLocaleTimeString()}] ${text}`;
  adbElements.output.appendChild(line);
  adbElements.output.scrollTop = adbElements.output.scrollHeight;
}

function setLogcatRunning(running) {
  isLogcatRunning = !!running;
  if (!adbElements) return;
  adbElements.startLogcat.disabled = isLogcatRunning;
  adbElements.stopLogcat.disabled = !isLogcatRunning;
}

function renderDeviceList(devices) {
  if (!adbElements || !adbElements.deviceSelect) return;

  const lastDevice = localStorage.getItem(STORAGE_KEYS.device) || '';
  adbElements.deviceSelect.innerHTML = '<option value="">自动选择（不指定 -s）</option>';

  devices.forEach((device) => {
    const option = document.createElement('option');
    option.value = device.serial;
    const modelText = device.model ? ` (${device.model})` : '';
    option.textContent = `${device.serial} [${device.state}]${modelText}`;
    adbElements.deviceSelect.appendChild(option);
  });

  if (lastDevice && devices.some((item) => item.serial === lastDevice)) {
    adbElements.deviceSelect.value = lastDevice;
  }
}

async function scanAdbDevices() {
  if (isScanningDevices) {
    return;
  }

  isScanningDevices = true;
  if (adbElements?.scanDevices) {
    adbElements.scanDevices.disabled = true;
  }

  try {
    addAdbOutput('正在扫描 ADB 设备...', 'info');
    const result = await ipcRenderer.invoke('adb-list-devices');

    if (!result || !Array.isArray(result.devices)) {
      addAdbOutput('设备扫描返回格式异常', 'error');
      return;
    }

    renderDeviceList(result.devices);

    if (result.devices.length === 0) {
      addAdbOutput('未发现在线设备', 'warning');
    } else {
      addAdbOutput(`扫描完成，发现 ${result.devices.length} 台设备`, 'success');
    }
  } catch (error) {
    addAdbOutput(`扫描设备失败: ${error.message}`, 'error');
  } finally {
    isScanningDevices = false;
    if (adbElements?.scanDevices) {
      adbElements.scanDevices.disabled = false;
    }
  }
}

async function runAdbCommand() {
  const rawCommand = adbElements.commandInput.value.trim();
  if (!rawCommand) {
    addAdbOutput('请输入 ADB 命令参数，例如: shell getprop ro.product.model', 'warning');
    return;
  }

  const args = splitCommandLine(rawCommand);
  if (args.length === 0) {
    addAdbOutput('命令参数解析失败', 'error');
    return;
  }

  if (isLikelyInteractiveAdbArgs(args)) {
    addAdbOutput('该命令属于交互/常驻命令，当前“执行命令”仅支持一次性命令。请补充具体子命令，或使用“打开 PowerShell（ADB 环境）/启动 Logcat”。', 'warning');
    return;
  }

  adbElements.runCommand.disabled = true;
  localStorage.setItem(STORAGE_KEYS.command, rawCommand);

  try {
    const result = await ipcRenderer.invoke('adb-execute', {
      serial: getSelectedSerial(),
      args,
    });

    addAdbOutput(`$ ${result.commandPreview}`, 'command');
    if (result.stdout && result.stdout.trim()) {
      result.stdout.split(/\r?\n/).forEach((line) => {
        if (line.trim().length > 0) {
          addAdbOutput(line, 'output');
        }
      });
    }
    if (result.stderr && result.stderr.trim()) {
      result.stderr.split(/\r?\n/).forEach((line) => {
        if (line.trim().length > 0) {
          addAdbOutput(line, result.success ? 'warning' : 'error');
        }
      });
    }

    if (result.success) {
      addAdbOutput(`命令执行完成 (exit=${result.exitCode})`, 'success');
    } else {
      addAdbOutput(`命令执行失败 (exit=${result.exitCode})`, 'error');
    }
  } catch (error) {
    addAdbOutput(`执行命令失败: ${error.message}`, 'error');
  } finally {
    adbElements.runCommand.disabled = false;
  }
}

async function openAdbShellWindow() {
  adbElements.openShell.disabled = true;

  try {
    const result = await ipcRenderer.invoke('adb-open-shell', {
      serial: getSelectedSerial(),
    });

    if (result.success) {
      addAdbOutput(result.message || '已打开 PowerShell ADB 窗口', 'success');
    } else {
      addAdbOutput(result.error || result.message || '打开 PowerShell 失败', 'error');
    }
  } catch (error) {
    addAdbOutput(`打开 PowerShell 失败: ${error.message}`, 'error');
  } finally {
    adbElements.openShell.disabled = false;
  }
}

async function startLogcat() {
  if (isLogcatRunning) {
    return;
  }

  const rawExtraArgs = adbElements.logcatArgs.value.trim();
  const extraArgs = rawExtraArgs ? splitCommandLine(rawExtraArgs) : [];
  localStorage.setItem(STORAGE_KEYS.logcatArgs, rawExtraArgs);

  adbElements.startLogcat.disabled = true;

  try {
    const result = await ipcRenderer.invoke('adb-start-logcat', {
      serial: getSelectedSerial(),
      extraArgs,
    });

    if (result.success) {
      setLogcatRunning(true);
      addAdbOutput(result.message || 'ADB logcat 已启动', 'success');
    } else {
      addAdbOutput(result.error || result.message || 'ADB logcat 启动失败', 'error');
      setLogcatRunning(false);
    }
  } catch (error) {
    addAdbOutput(`启动 logcat 失败: ${error.message}`, 'error');
    setLogcatRunning(false);
  }
}

async function stopLogcat() {
  if (!isLogcatRunning) {
    return;
  }

  adbElements.stopLogcat.disabled = true;

  try {
    const result = await ipcRenderer.invoke('adb-stop-logcat');
    if (result.success) {
      addAdbOutput(result.message || 'ADB logcat 已停止', 'info');
      setLogcatRunning(false);
    } else {
      addAdbOutput(result.error || result.message || 'ADB logcat 未运行', 'warning');
      const normalized = String(result.message || result.error || '').toLowerCase();
      if (normalized.includes('未运行') || normalized.includes('not running')) {
        setLogcatRunning(false);
      }
    }
  } catch (error) {
    addAdbOutput(`停止 logcat 失败: ${error.message}`, 'error');
    adbElements.stopLogcat.disabled = false;
  }
}

function bindAdbEvents() {
  adbElements.scanDevices.addEventListener('click', scanAdbDevices);
  adbElements.runCommand.addEventListener('click', runAdbCommand);
  adbElements.openShell.addEventListener('click', openAdbShellWindow);
  adbElements.commandInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      runAdbCommand();
    }
  });

  adbElements.startLogcat.addEventListener('click', startLogcat);
  adbElements.stopLogcat.addEventListener('click', stopLogcat);

  adbElements.clearOutput.addEventListener('click', () => {
    adbElements.output.innerHTML = '';
  });

  adbElements.deviceSelect.addEventListener('change', () => {
    localStorage.setItem(STORAGE_KEYS.device, adbElements.deviceSelect.value || '');
  });

  ipcRenderer.on('adb-output', (_event, payload) => {
    if (typeof payload !== 'string' || !payload) {
      return;
    }

    payload.split(/\r?\n/).forEach((line) => {
      if (line.trim().length > 0) {
        addAdbOutput(line, 'output');
      }
    });
  });

  ipcRenderer.on('adb-logcat-status', (_event, payload) => {
    if (!payload) {
      return;
    }

    setLogcatRunning(!!payload.running);
    addAdbOutput(payload.message || (payload.running ? 'ADB logcat 运行中' : 'ADB logcat 已停止'), payload.running ? 'success' : 'info');
  });
}

async function initAdbClient() {
  if (isInitialized) {
    return;
  }

  adbElements = {
    scanDevices: document.getElementById('adb-scan-devices'),
    deviceSelect: document.getElementById('adb-device'),
    commandInput: document.getElementById('adb-command'),
    runCommand: document.getElementById('adb-run'),
    openShell: document.getElementById('adb-open-shell'),
    logcatArgs: document.getElementById('adb-logcat-args'),
    startLogcat: document.getElementById('adb-logcat-start'),
    stopLogcat: document.getElementById('adb-logcat-stop'),
    clearOutput: document.getElementById('adb-clear'),
    output: document.getElementById('adb-output'),
  };

  if (!adbElements.output) {
    console.error('ADB 客户端关键元素缺失');
    return;
  }

  const savedCommand = localStorage.getItem(STORAGE_KEYS.command);
  if (savedCommand) {
    adbElements.commandInput.value = savedCommand;
  } else {
    adbElements.commandInput.value = 'shell getprop ro.product.model';
  }

  const savedLogcatArgs = localStorage.getItem(STORAGE_KEYS.logcatArgs);
  adbElements.logcatArgs.value = savedLogcatArgs || '-v time';

  bindAdbEvents();
  setLogcatRunning(false);
  addAdbOutput('ADB 客户端已初始化（使用内置 ADB）', 'success');
  await scanAdbDevices();

  isInitialized = true;
}

window.initAdbClient = initAdbClient;
