const installButton = document.getElementById('install-app');
const installDialog = document.getElementById('install-help');
const closeButton = document.getElementById('close-install-help');
const nativeInstallButton = document.getElementById('native-install');
const installStatus = document.getElementById('install-status');
const standaloneMedia = window.matchMedia('(display-mode: standalone)');
const originalButtonLabel = installButton?.textContent.trim() || '添加到手机桌面';

let deferredInstallPrompt = null;
let installInProgress = false;
let installationConfirmed = false;
let actionMessage = '';
let registrationMessage = '';

function isStandalone() {
  return installationConfirmed || standaloneMedia.matches || navigator.standalone === true;
}

function updateInstallControls() {
  const installed = isStandalone();
  if (installButton) {
    installButton.textContent = installed ? '已添加到桌面' : originalButtonLabel;
    installButton.disabled = installed;
    installButton.setAttribute('aria-disabled', String(installed));
  }
  if (nativeInstallButton) {
    nativeInstallButton.hidden = installed || !deferredInstallPrompt;
    nativeInstallButton.disabled = installed || installInProgress || !deferredInstallPrompt;
  }
  if (!installStatus) return;
  if (installed) {
    installStatus.textContent = '已添加到桌面。查询最新票价仍需联网，私人页面仍按原方式登录。';
    return;
  }
  const message = installInProgress
    ? '请在浏览器弹窗中选择是否安装。'
    : actionMessage || (deferredInstallPrompt
      ? '浏览器提供了安装入口，可点击下方安装按钮。若没有生成图标，也可按说明添加桌面快捷方式。'
      : '按下方 Android 或 iPhone 说明添加到主屏幕。是否提供安装入口取决于浏览器，也可以添加桌面快捷方式。');
  installStatus.textContent = [message, registrationMessage].filter(Boolean).join(' ');
}

function openInstallHelp() {
  updateInstallControls();
  if (!installDialog || isStandalone() || installDialog.open) return;
  if (typeof installDialog.showModal === 'function') {
    try {
      installDialog.showModal();
      return;
    } catch {
      // Older browsers can still display the existing installation instructions.
    }
  }
  installDialog.setAttribute('open', '');
  closeButton?.focus();
}

function closeInstallHelp() {
  if (!installDialog?.open) return;
  if (typeof installDialog.close === 'function') installDialog.close();
  else installDialog.removeAttribute('open');
  if (installButton && !installButton.disabled) installButton.focus();
}

installButton?.addEventListener('click', openInstallHelp);
closeButton?.addEventListener('click', closeInstallHelp);
installDialog?.addEventListener('cancel', event => {
  event.preventDefault();
  closeInstallHelp();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && installDialog?.open) {
    event.preventDefault();
    closeInstallHelp();
  }
});

if (installStatus) {
  installStatus.setAttribute('role', 'status');
  installStatus.setAttribute('aria-live', 'polite');
}

window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  deferredInstallPrompt = event;
  actionMessage = '';
  updateInstallControls();
});

nativeInstallButton?.addEventListener('click', async () => {
  if (!deferredInstallPrompt || installInProgress || isStandalone()) return;
  const promptEvent = deferredInstallPrompt;
  deferredInstallPrompt = null;
  installInProgress = true;
  actionMessage = '';
  updateInstallControls();
  try {
    // Call only from this explicit user gesture; each saved event is used once.
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    actionMessage = choice?.outcome === 'accepted'
      ? '安装请求已确认，是否完成以浏览器提示为准。若未生成图标，可按下方说明通过菜单添加快捷方式。'
      : '你没有确认安装，仍可在浏览器中使用，或按下方说明添加桌面快捷方式。';
  } catch {
    actionMessage = '浏览器未完成安装，仍可在浏览器中使用，或按下方说明通过菜单添加到主屏幕。';
  } finally {
    installInProgress = false;
    updateInstallControls();
  }
});

window.addEventListener('appinstalled', () => {
  installationConfirmed = true;
  deferredInstallPrompt = null;
  actionMessage = '';
  updateInstallControls();
});
if (typeof standaloneMedia.addEventListener === 'function') {
  standaloneMedia.addEventListener('change', updateInstallControls);
} else if (typeof standaloneMedia.addListener === 'function') {
  standaloneMedia.addListener(updateInstallControls);
}

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !window.isSecureContext) {
    registrationMessage = '当前浏览器未启用桌面支持，仍可正常在浏览器中使用。';
    updateInstallControls();
    return;
  }
  try {
    await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  } catch {
    registrationMessage = '桌面支持暂未启用，仍可正常在浏览器中使用。';
    updateInstallControls();
  }
}

updateInstallControls();
if (document.readyState === 'complete') registerServiceWorker();
else window.addEventListener('load', registerServiceWorker, { once: true });
