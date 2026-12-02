import {
  browserApi as chrome,
  extractCleanScreenName,
  foldLegacyToggles,
  getLocalDateString,
  getStorageDefaults,
  parseKeywords,
  SYNC_INTERVAL_MINUTES,
  syncCloudKeywords,
} from './utils.js';

const ALARM_NAME = 'cloudKeywordSync';
const AUTH_HEADER =
  'Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';
const MAX_BLOCK_RETRIES = 5;
const PAUSE_MS = 15 * 60 * 1000;
const DAILY_LIMIT = 300;
const BATCH_LIMIT = 30;
const MAX_BLOCKED_USERS = 10000;
const PERMANENT_ERROR_CODES = new Set([34, 50, 63]);
const AUTH_ERROR_CODES = new Set([32, 89, 215, 353]);
const AUTO_BLOCK_KEYS = [
  'autoBlockQueue',
  'autoBlockToday',
  'autoBlockLastDate',
  'autoBlockPausedUntil',
  'autoBlockBatchCount',
  'blockedUsersOnX',
  'whitelist',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let isSyncing = false;

class AsyncQueue {
  queue = [];
  isProcessing = false;
  enqueue(task) {
    const { promise, resolve, reject } = Promise.withResolvers();
    this.queue.push(() => Promise.try(task).then(resolve, reject));
    this.process();
    return promise;
  }
  async process() {
    if (this.isProcessing) return;
    this.isProcessing = true;
    try {
      while (this.queue.length > 0) {
        try {
          await this.queue.shift()();
        } catch (e) {
          console.error('[X-Blocker] Queue task error:', e);
        }
      }
    } finally {
      this.isProcessing = false;
    }
  }
}

const storageQueue = new AsyncQueue();
let globalSpamCache = new Set();
let inMemoryHistory = [];
let inMemoryBlockedCount = 0;
let pendingSpamBatch = [];
let spamBatchTimer = null;
const currentSessionToken = crypto.randomUUID();

function syncGlobalSpamCache() {
  globalSpamCache = new Set([...inMemoryHistory, ...pendingSpamBatch].map((item) => item.id));
}

const initHistoryPromise = storageQueue.enqueue(async () => {
  const items = await chrome.storage.local.get(
    getStorageDefaults('blockedCount', 'blockedHistory'),
  );
  inMemoryHistory = items.blockedHistory;
  inMemoryBlockedCount = items.blockedCount;
  syncGlobalSpamCache();
});

function saveHistoryState() {
  return chrome.storage.local.set({
    blockedCount: inMemoryBlockedCount,
    blockedHistory: inMemoryHistory,
    _historyRev: currentSessionToken,
  });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || changes._historyRev?.newValue === currentSessionToken) return;

  if (changes.blockedHistory) {
    inMemoryHistory = changes.blockedHistory.newValue ?? [];
    syncGlobalSpamCache();
  }
  if (changes.blockedCount) {
    inMemoryBlockedCount = changes.blockedCount.newValue ?? 0;
  }
});

async function doSync() {
  if (isSyncing) return { success: false, reason: 'busy' };
  isSyncing = true;
  try {
    return { success: await syncCloudKeywords() };
  } finally {
    isSyncing = false;
  }
}

async function migrateLegacyCategoryToggles() {
  const legacyKeys = ['cloudCategoryKeywords', 'cloudCategoryUsernames'];
  const items = await chrome.storage.local.get(['cloudCategoryToggles', ...legacyKeys]);
  if (!legacyKeys.some((k) => k in items)) return;
  await chrome.storage.local.set({ cloudCategoryToggles: foldLegacyToggles(items) });
  await chrome.storage.local.remove(legacyKeys);
}

const ALARMS = {
  [ALARM_NAME]: { delayInMinutes: 1, periodInMinutes: SYNC_INTERVAL_MINUTES },
  autoBlockWatchdog: { delayInMinutes: 1, periodInMinutes: 1 },
};

async function ensureAlarms() {
  for (const [name, info] of Object.entries(ALARMS)) {
    if (!(await chrome.alarms.get(name))) chrome.alarms.create(name, info);
  }
}
ensureAlarms();

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  for (const [name, info] of Object.entries(ALARMS)) chrome.alarms.create(name, info);

  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({
    id: 'addToBlocklist',
    title: '添加「%s」到屏蔽词',
    contexts: ['selection'],
    documentUrlPatterns: ['*://*.twitter.com/*', '*://*.x.com/*'],
  });

  if (reason === 'update') await migrateLegacyCategoryToggles();
  doSync();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    doSync();
  } else if (alarm.name === 'autoBlockWatchdog') {
    autoBlockManager.process();
  }
});

const pausedState = () => ({ autoBlockPausedUntil: Date.now() + PAUSE_MS, autoBlockBatchCount: 0 });

class AutoBlockManager {
  isProcessing = false;
  retryCounts = new Map();
  lock = Promise.resolve();

  update(fn) {
    const run = this.lock.then(async () => {
      const state = await chrome.storage.local.get(getStorageDefaults(...AUTO_BLOCK_KEYS));
      const updates = {};
      const today = getLocalDateString();
      if (state.autoBlockLastDate !== today) {
        Object.assign(updates, {
          autoBlockLastDate: today,
          autoBlockToday: 0,
          autoBlockBatchCount: 0,
        });
        Object.assign(state, updates);
      }
      const result = fn(state, updates);
      if (Object.keys(updates).length > 0) await chrome.storage.local.set(updates);
      return result;
    });
    this.lock = run.catch(() => {});
    return run;
  }

  async enqueueBatch(screenNames) {
    const queued = await this.update((state, updates) => {
      const names = new Set(screenNames.map(extractCleanScreenName)).difference(
        new Set(['', ...state.autoBlockQueue, ...state.blockedUsersOnX, ...state.whitelist]),
      );
      if (names.size > 0) updates.autoBlockQueue = [...state.autoBlockQueue, ...names];
      return names.size;
    });
    if (queued > 0) this.process();
    return queued;
  }

  markBlocked(screenName, isBlock, countsTowardLimits = false) {
    return this.update((state, updates) => {
      const blocked = new Set(state.blockedUsersOnX);
      blocked.delete(screenName);
      if (isBlock) blocked.add(screenName);
      updates.blockedUsersOnX = [...blocked].slice(-MAX_BLOCKED_USERS);
      if (countsTowardLimits) {
        updates.autoBlockToday = state.autoBlockToday + 1;
        updates.autoBlockBatchCount = state.autoBlockBatchCount + 1;
      }
    });
  }

  takeNext() {
    return this.update((state, updates) => {
      if (state.autoBlockPausedUntil > Date.now()) return null;
      if (state.autoBlockToday >= DAILY_LIMIT) {
        console.warn('[X-Blocker] Auto block daily limit reached.');
        return null;
      }
      if (state.autoBlockBatchCount >= BATCH_LIMIT) {
        console.warn('[X-Blocker] Auto block batch limit reached. Pausing for 15 mins.');
        Object.assign(updates, pausedState());
        return null;
      }
      const whitelist = new Set(state.whitelist);
      const queue = state.autoBlockQueue.filter((name) => !whitelist.has(name));
      const next = queue.shift() ?? null;
      if (queue.length !== state.autoBlockQueue.length) updates.autoBlockQueue = queue;
      return next;
    });
  }

  pause(screenName, reason) {
    console.warn(`[X-Blocker] ${reason} Pausing auto block for 15 mins.`);
    return this.update((state, updates) => {
      Object.assign(updates, pausedState(), {
        autoBlockQueue: [screenName, ...state.autoBlockQueue.filter((n) => n !== screenName)],
      });
    });
  }

  requeue(screenName) {
    return this.update((state, updates) => {
      updates.autoBlockQueue = [...state.autoBlockQueue, screenName];
    });
  }

  async process() {
    if (this.isProcessing) return;
    this.isProcessing = true;
    try {
      for (let name = await this.takeNext(); name !== null; name = await this.takeNext()) {
        const res = await handleBlockUser(name, true);
        if (res.success) {
          this.retryCounts.delete(name);
          await this.markBlocked(name, true, true);
        } else if (res.status === 429 || res.authFailed) {
          await this.pause(name, res.reason);
          break;
        } else if (res.permanent || (res.status >= 400 && res.status < 500)) {
          this.retryCounts.delete(name);
          console.error('[X-Blocker] Auto block failed for', name, res.reason);
        } else {
          const attempts = (this.retryCounts.get(name) ?? 0) + 1;
          if (attempts > MAX_BLOCK_RETRIES) {
            this.retryCounts.delete(name);
            console.error(`[X-Blocker] Auto block giving up on ${name}:`, res.reason);
          } else {
            this.retryCounts.set(name, attempts);
            console.warn(
              `[X-Blocker] Auto block retry ${attempts}/${MAX_BLOCK_RETRIES} for ${name}:`,
              res.reason,
            );
            await this.requeue(name);
            await sleep(Math.min(30_000, 5_000 * 2 ** (attempts - 1)));
          }
        }
        await sleep(5000 + Math.floor(Math.random() * 5001));
      }
    } catch (e) {
      console.error('[X-Blocker] AutoBlockManager process error:', e);
    } finally {
      this.isProcessing = false;
    }
  }
}

const autoBlockManager = new AutoBlockManager();
autoBlockManager.process();

async function handleManualBlock(screenName, isBlock) {
  const res = await handleBlockUser(screenName, isBlock);
  if (res.success) await autoBlockManager.markBlocked(res.screenName, isBlock);
  return res;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.action === 'syncNow') {
    doSync().then(sendResponse);
    return true;
  }
  if (message.action === 'blockUserOnX' || message.action === 'unblockUserOnX') {
    handleManualBlock(message.screenName, message.action === 'blockUserOnX').then(sendResponse);
    return true;
  }
  if (message.action === 'blockAllHistoryUsers') {
    autoBlockManager
      .enqueueBatch(message.users)
      .then((queued) => sendResponse({ success: true, total: message.users.length, queued }));
    return true;
  }
  if (message.action === 'recordSpam') {
    handleRecordSpam(message.items)
      .then(() => sendResponse({ success: true }))
      .catch((e) => sendResponse({ success: false, error: e.message }));
    return true;
  }
  if (message.action === 'clearSpamCache') {
    clearTimeout(spamBatchTimer);
    spamBatchTimer = null;
    pendingSpamBatch = [];
    notifyContentScripts({ action: 'clearLocalSentIds' });
    storageQueue
      .enqueue(async () => {
        inMemoryHistory = [];
        inMemoryBlockedCount = 0;
        globalSpamCache.clear();
        await saveHistoryState();
        return { success: true };
      })
      .then(sendResponse);
    return true;
  }
  if (message.action === 'removeSpamRecord') {
    handleRemoveSpamRecord(message.id, message.time).then(sendResponse);
    return true;
  }
});

async function notifyContentScripts(message) {
  const tabs = await chrome.tabs.query({ url: ['*://*.twitter.com/*', '*://*.x.com/*'] });
  for (const tab of tabs) {
    chrome.tabs.sendMessage(tab.id, message).catch(() => {});
  }
}

function handleRemoveSpamRecord(id, time) {
  const keep = (item) => !(item.id === id && (!time || item.time === time));

  notifyContentScripts({ action: 'removeLocalSentId', id });

  const pendingBefore = pendingSpamBatch.length;
  pendingSpamBatch = pendingSpamBatch.filter(keep);
  if (pendingSpamBatch.length < pendingBefore) globalSpamCache.delete(id);

  return storageQueue.enqueue(async () => {
    const before = inMemoryHistory.length;
    inMemoryHistory = inMemoryHistory.filter(keep);
    const removedCount = before - inMemoryHistory.length;
    if (removedCount > 0) {
      globalSpamCache.delete(id);
      inMemoryBlockedCount = Math.max(0, inMemoryBlockedCount - removedCount);
      await saveHistoryState();
    }
    return { success: true };
  });
}

function flushSpamBatch() {
  spamBatchTimer = null;
  const batch = pendingSpamBatch;
  pendingSpamBatch = [];

  return storageQueue.enqueue(async () => {
    inMemoryHistory.unshift(...batch.toReversed());
    for (const item of inMemoryHistory.splice(5000)) {
      globalSpamCache.delete(item.id);
    }
    inMemoryBlockedCount += batch.length;
    await saveHistoryState();
  });
}

async function handleRecordSpam(items) {
  await initHistoryPromise;

  const newSpams = [];
  for (const item of items) {
    if (globalSpamCache.has(item.id)) continue;
    globalSpamCache.add(item.id);
    newSpams.push({ ...item, text: item.text.slice(0, 200) });
  }
  if (newSpams.length === 0) return;

  const autoBlockNames = newSpams.filter((s) => s.isAutoBlock).map((s) => s.user);
  if (autoBlockNames.length > 0) autoBlockManager.enqueueBatch(autoBlockNames);

  pendingSpamBatch.push(...newSpams);
  spamBatchTimer ??= setTimeout(flushSpamBatch, 50);
}

async function handleBlockUser(screenName, isBlock) {
  try {
    const cleanName = extractCleanScreenName(screenName);
    if (!cleanName) {
      return { success: false, reason: '无效的用户名', permanent: true };
    }
    const cookie = await chrome.cookies.get({ url: 'https://x.com', name: 'ct0' });
    if (!cookie) {
      return { success: false, reason: '无法获取身份凭证，请确保已登录 X', authFailed: true };
    }

    const response = await fetch(
      `https://x.com/i/api/1.1/blocks/${isBlock ? 'create' : 'destroy'}.json`,
      {
        method: 'POST',
        headers: {
          authorization: AUTH_HEADER,
          'x-csrf-token': cookie.value,
          'content-type': 'application/x-www-form-urlencoded',
        },
        credentials: 'include',
        body: `screen_name=${encodeURIComponent(cleanName)}`,
        signal: AbortSignal.timeout(15000),
      },
    );
    const errors = (await response.json().catch(() => null))?.errors ?? [];
    const codes = errors.map((e) => e.code);

    if (response.ok) {
      if (errors.length === 0) return { success: true, screenName: cleanName };
      return {
        success: false,
        reason: `API 错误: ${errors
          .map((e) => e.message)
          .filter(Boolean)
          .join('; ')}`,
        permanent: codes.every((c) => PERMANENT_ERROR_CODES.has(c)),
      };
    }

    const authFailed =
      response.status === 401 ||
      (response.status === 403 &&
        (codes.length === 0 || codes.some((c) => AUTH_ERROR_CODES.has(c))));
    return {
      success: false,
      reason: authFailed
        ? `登录状态失效 (HTTP ${response.status})，请重新登录 X`
        : `请求失败: HTTP ${response.status}`,
      status: response.status,
      authFailed,
    };
  } catch (error) {
    return { success: false, reason: error.message };
  }
}

chrome.contextMenus.onClicked.addListener(async (info) => {
  if (info.menuItemId !== 'addToBlocklist') return;
  const inputKws = parseKeywords(info.selectionText);
  if (inputKws.length === 0) return;

  const items = await chrome.storage.local.get(getStorageDefaults('keywords'));
  const existing = parseKeywords(items.keywords);
  const newKws = new Set(inputKws).difference(new Set(existing));
  if (newKws.size > 0) {
    await chrome.storage.local.set({ keywords: [...existing, ...newKws].join('\n') });
  }
});
