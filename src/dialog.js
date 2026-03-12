const DIALOG_ROOT_ID = 'app-dialog-root';

let dialogQueue = Promise.resolve();

function ensureDialogRoot() {
  let root = document.getElementById(DIALOG_ROOT_ID);
  if (root) {
    return root;
  }

  root = document.createElement('div');
  root.id = DIALOG_ROOT_ID;
  document.body.appendChild(root);
  return root;
}

function buildMessageFragment(message) {
  const fragment = document.createDocumentFragment();
  const lines = String(message || '').split(/\r?\n/);

  lines.forEach((line, index) => {
    const paragraph = document.createElement('p');
    paragraph.className = 'app-dialog-message';
    paragraph.textContent = line;
    fragment.appendChild(paragraph);

    if (index < lines.length - 1 && line.trim().length === 0) {
      paragraph.classList.add('app-dialog-message-spacer');
    }
  });

  return fragment;
}

function showConfirmDialog({
  title = '提示',
  message = '',
  confirmText = '确定',
  cancelText = '取消',
  variant = 'primary',
} = {}) {
  return new Promise((resolve) => {
    const root = ensureDialogRoot();

    const overlay = document.createElement('div');
    overlay.className = 'app-dialog-overlay';

    const panel = document.createElement('section');
    panel.className = 'app-dialog-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-labelledby', 'app-dialog-title');

    const header = document.createElement('header');
    header.className = 'app-dialog-header';

    const badge = document.createElement('span');
    badge.className = 'app-dialog-badge';
    badge.textContent = variant === 'danger' ? '!' : '?';

    const titleEl = document.createElement('h3');
    titleEl.id = 'app-dialog-title';
    titleEl.className = 'app-dialog-title';
    titleEl.textContent = title;

    header.appendChild(badge);
    header.appendChild(titleEl);

    const body = document.createElement('div');
    body.className = 'app-dialog-body';
    body.appendChild(buildMessageFragment(message));

    const actions = document.createElement('footer');
    actions.className = 'app-dialog-actions';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'app-dialog-btn app-dialog-btn-ghost';
    cancelBtn.textContent = cancelText;

    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = `app-dialog-btn app-dialog-btn-${variant}`;
    confirmBtn.textContent = confirmText;

    actions.appendChild(cancelBtn);
    actions.appendChild(confirmBtn);

    panel.appendChild(header);
    panel.appendChild(body);
    panel.appendChild(actions);
    overlay.appendChild(panel);
    root.appendChild(overlay);

    requestAnimationFrame(() => {
      overlay.classList.add('show');
      confirmBtn.focus();
    });

    let isClosed = false;

    const close = (confirmed) => {
      if (isClosed) {
        return;
      }
      isClosed = true;

      document.removeEventListener('keydown', onKeyDown, true);
      overlay.classList.remove('show');
      overlay.classList.add('closing');

      window.setTimeout(() => {
        overlay.remove();
      }, 140);

      resolve(confirmed);
    };

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close(false);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        close(true);
      }
    };

    confirmBtn.addEventListener('click', () => close(true));
    cancelBtn.addEventListener('click', () => close(false));
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) {
        close(false);
      }
    });
    document.addEventListener('keydown', onKeyDown, true);
  });
}

function confirm(options) {
  dialogQueue = dialogQueue.then(() => showConfirmDialog(options));
  return dialogQueue;
}

window.appDialog = Object.assign(window.appDialog || {}, { confirm });

