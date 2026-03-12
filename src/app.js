import '@xterm/xterm/css/xterm.css';
import { getCurrentWindow } from '@tauri-apps/api/window';

import './tauri-ipc.js';
import './dialog.js';
import './flash.js';
import './serial-terminal.js';
import './adb-client.js';

function setupDragRegionFallback() {
  // Browser-only preview has no Tauri window.
  if (!window.__TAURI_INTERNALS__) return;

  const regions = document.querySelectorAll('.window-drag-region');
  if (!regions.length) return;

  const appWindow = getCurrentWindow();
  const interactiveSelector = 'button, a, input, select, textarea, label, [role="button"]';

  const DRAG_THRESHOLD = 4; // px – avoid triggering OS drag on plain clicks

  const onMouseDown = (event) => {
    if (event.button !== 0) return;

    const target = event.target;
    const targetElement = target instanceof Element
      ? target
      : (target instanceof Node ? target.parentElement : null);
    if (targetElement?.closest(interactiveSelector)) return;

    // Prevent focus / text-selection side effects.
    event.preventDefault();

    // Double-click: toggle maximize / restore.
    if (event.detail >= 2) {
      appWindow.isMaximized().then((maximized) => {
        return maximized ? appWindow.unmaximize() : appWindow.maximize();
      }).catch((error) => {
        console.error('[window] maximize toggle failed:', error);
      });
      return;
    }

    const startX = event.screenX;
    const startY = event.screenY;
    let dragging = false;

    const onMouseMove = (moveEvent) => {
      if (dragging) return;
      const dx = moveEvent.screenX - startX;
      const dy = moveEvent.screenY - startY;
      if (dx * dx + dy * dy >= DRAG_THRESHOLD * DRAG_THRESHOLD) {
        dragging = true;
        cleanup();
        appWindow.startDragging().catch((error) => {
          console.error('[window] startDragging failed:', error);
        });
      }
    };

    const onMouseUp = () => cleanup();

    const cleanup = () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  };

  regions.forEach((region) => {
    region.addEventListener('mousedown', onMouseDown);
  });
}

function setupWindowControls() {
  // Browser-only preview has no Tauri window.
  if (!window.__TAURI_INTERNALS__) return;

  const minBtn = document.getElementById('win-minimize');
  const maxBtn = document.getElementById('win-maximize');
  const closeBtn = document.getElementById('win-close');
  if (!minBtn || !maxBtn || !closeBtn) return;

  const appWindow = getCurrentWindow();

  const syncMaximizeButtonState = async () => {
    try {
      const isMaximized = await appWindow.isMaximized();
      maxBtn.textContent = isMaximized ? '❐' : '☐';
      maxBtn.title = isMaximized ? '还原' : '最大化';
      maxBtn.setAttribute('aria-label', isMaximized ? '还原' : '最大化');
    } catch {
      // Ignore state sync errors.
    }
  };

  minBtn.addEventListener('click', () => {
    appWindow.minimize().catch((error) => {
      console.error('[window] minimize failed:', error);
    });
  });

  maxBtn.addEventListener('click', async () => {
    try {
      if (await appWindow.isMaximized()) {
        await appWindow.unmaximize();
      } else {
        await appWindow.maximize();
      }
    } catch (error) {
      console.error('[window] maximize toggle failed:', error);
    } finally {
      void syncMaximizeButtonState();
    }
  });

  closeBtn.addEventListener('click', () => {
    appWindow.close().catch((error) => {
      console.error('[window] close failed:', error);
    });
  });

  void syncMaximizeButtonState();
  appWindow.onResized(() => {
    void syncMaximizeButtonState();
  }).catch((error) => {
    console.error('[window] onResized subscription failed:', error);
  });
}

function setupDesktopWindowUi() {
  setupDragRegionFallback();
  setupWindowControls();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', setupDesktopWindowUi, { once: true });
} else {
  setupDesktopWindowUi();
}
