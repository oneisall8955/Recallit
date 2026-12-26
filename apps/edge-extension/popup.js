'use strict';

const el = (id) => document.getElementById(id);

const statusDot = el('statusDot');
const statusText = el('statusText');
const statusPill = el('statusPill');
const hubUrlInput = el('hubUrl');
const edgeTokenInput = el('edgeToken');
const nodeNameInput = el('nodeName');
const v2exUsernameInput = el('v2exUsername');
const lastSyncText = el('lastSyncText');
const tabPreview = el('tabPreview');
const noteInput = el('noteInput');
const saveConnectBtn = el('saveConnectBtn');
const syncNowBtn = el('syncNowBtn');
const saveTabBtn = el('saveTabBtn');
const toast = el('toast');

let activeTab = { title: '', url: '' };

function showToast(message, isError = false) {
  toast.textContent = message;
  toast.className = `toast show ${isError ? 'err' : 'ok'}`;
}

function renderStatus(wsStatus, wsError) {
  statusDot.className = 'dot';
  if (wsStatus === 'connected') {
    statusDot.classList.add('connected');
    statusText.textContent = '已连接';
    statusPill.title = '已连接 Recall Hub WebSocket';
  } else if (wsStatus === 'connecting') {
    statusDot.classList.add('connecting');
    statusText.textContent = '连接中';
    statusPill.title = '正在连接 Recall Hub...';
  } else if (wsStatus === 'error') {
    statusDot.classList.add('error');
    statusText.textContent = '连接异常';
    statusPill.title = wsError || '连接出错';
  } else {
    statusText.textContent = '未连接';
    statusPill.title = wsError || '尚未连接 Recall Hub';
  }
}

function sendBg(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (resp) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
      } else {
        resolve(resp || { ok: false, error: '无响应' });
      }
    });
  });
}

async function refreshState() {
  const res = await sendBg({ type: 'getState' });
  if (!res.ok) return;
  const cfg = res.config || {};
  hubUrlInput.value = cfg.hubUrl || 'http://127.0.0.1:3456';
  edgeTokenInput.value = cfg.edgeToken || '';
  nodeNameInput.value = cfg.nodeName || 'browser-edge';
  v2exUsernameInput.value = cfg.v2exUsername || '';
  renderStatus(res.wsStatus, res.wsError);
  if (cfg.lastSyncAt && cfg.lastSyncSummary) {
    const dt = new Date(cfg.lastSyncAt);
    const hhmm = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
    lastSyncText.textContent = `上次同步 ${hhmm}：${cfg.lastSyncSummary}`;
  }
  syncNowBtn.disabled = Boolean(res.isSyncing);
}

async function loadActiveTab() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs && tabs[0];
    if (tab) {
      activeTab = { title: tab.title || '', url: tab.url || '' };
      tabPreview.textContent = tab.title ? `${tab.title} — ${tab.url}` : (tab.url || '无有效链接');
      tabPreview.title = tabPreview.textContent;
      return;
    }
  } catch {
    // ignore
  }
  tabPreview.textContent = '未能获取当前标签页';
}

saveConnectBtn.addEventListener('click', async () => {
  saveConnectBtn.disabled = true;
  try {
    const res = await sendBg({
      type: 'saveAndConnect',
      hubUrl: hubUrlInput.value.trim(),
      edgeToken: edgeTokenInput.value.trim(),
      nodeName: nodeNameInput.value.trim(),
      v2exUsername: v2exUsernameInput.value.trim(),
    });
    if (!res.ok) {
      showToast(res.error || '保存失败', true);
      return;
    }
    showToast('已保存配置，正在连接 Recall Hub...');
    renderStatus(res.wsStatus, res.wsError);
    setTimeout(() => { void refreshState(); }, 1000);
  } finally {
    saveConnectBtn.disabled = false;
  }
});

syncNowBtn.addEventListener('click', async () => {
  syncNowBtn.disabled = true;
  syncNowBtn.textContent = '正在同步 V2EX...';
  try {
    const res = await sendBg({ type: 'syncNow' });
    if (!res.ok) {
      showToast(res.error || '同步失败', true);
      return;
    }
    if (res.username) v2exUsernameInput.value = res.username;
    lastSyncText.textContent = `刚刚完成：${res.summary}`;
    showToast(`同步成功：${res.summary}`);
  } finally {
    syncNowBtn.disabled = false;
    syncNowBtn.textContent = '立即同步 V2EX（收藏 / 回复 / 感谢）';
  }
});

saveTabBtn.addEventListener('click', async () => {
  if (!activeTab.url && !activeTab.title) {
    showToast('当前标签页没有可留痕的内容', true);
    return;
  }
  saveTabBtn.disabled = true;
  try {
    const res = await sendBg({
      type: 'saveCurrentTab',
      title: activeTab.title,
      url: activeTab.url,
      note: noteInput.value.trim(),
    });
    if (!res.ok) {
      showToast(res.error || '留痕失败', true);
      return;
    }
    noteInput.value = '';
    showToast('已留痕当前网页到 Recall 时间线！');
  } finally {
    saveTabBtn.disabled = false;
  }
});

void refreshState();
void loadActiveTab();
