import {
  browserApi as chrome,
  compileKeywordRegex,
  escapeRegExp,
  extractCleanScreenName,
  foldLegacyToggles,
  getLocalDateString,
  getStorageDefaults,
  isKeywordRegex,
  parseCategorizedKeywords,
  parseKeywords,
  STORAGE_DEFAULTS,
  SYNC_INTERVAL_MS,
} from './utils.js';

let userKeywords = [];
let autoBlockKeywords = new Set();
let isEditingAutoBlock = false;
let cloudCategoryToggles = {};

const ICON_EDIT =
  '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"></path></svg>';
const ICON_DEL =
  '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
const ICON_CHECK =
  '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>';
const ICON_BAN =
  '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"></line></svg>';

function setSafeHtml(element, html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  element.replaceChildren(...doc.body.childNodes);
}

const keywordList = document.getElementById('keywordList');
const keywordCount = document.getElementById('keywordCount');
const autoBlockCount = document.getElementById('autoBlockCount');
const editAutoBlockBtn = document.getElementById('editAutoBlockBtn');
const saveAutoBlockBtn = document.getElementById('saveAutoBlockBtn');
const newKeywordInput = document.getElementById('newKeyword');
const addBtn = document.getElementById('addBtn');
const importBtn = document.getElementById('importBtn');
const exportBtn = document.getElementById('exportBtn');
const importFile = document.getElementById('importFile');
const exportAllBtn = document.getElementById('exportAllBtn');
const importAllBtn = document.getElementById('importAllBtn');
const importAllFile = document.getElementById('importAllFile');
const checkUsernameEl = document.getElementById('checkUsername');
const onlyCommentsEl = document.getElementById('onlyComments');
const blockSpecialCharsEl = document.getElementById('blockSpecialChars');
const blockEmojiEl = document.getElementById('blockEmoji');
const blockGrokEl = document.getElementById('blockGrok');
const enableToggleEl = document.getElementById('enableToggle');
const cloudToggleEl = document.getElementById('cloudToggle');
const cloudInfoEl = document.getElementById('cloudInfo');
const syncBtn = document.getElementById('sync-btn');
const statusEl = document.getElementById('status');
const blockedCountEl = document.getElementById('blockedCount');
const resetCountBtn = document.getElementById('resetCount');

const viewHistoryBtn = document.getElementById('viewHistory');
const historyModal = document.getElementById('historyModal');
const closeHistoryBtn = document.getElementById('closeHistory');
const historyList = document.getElementById('historyList');

let whitelist = [];
const openWhitelistBtn = document.getElementById('openWhitelistBtn');
const whitelistModal = document.getElementById('whitelistModal');
const closeWhitelistBtn = document.getElementById('closeWhitelist');
const whitelistCount = document.getElementById('whitelistCount');
const newWhitelistUser = document.getElementById('newWhitelistUser');
const addWhitelistBtn = document.getElementById('addWhitelistBtn');
const whitelistList = document.getElementById('whitelistList');
const whitelistScrollContainer = document.getElementById('whitelistScrollContainer');

const openCloudModalBtn = document.getElementById('openCloudModalBtn');
const cloudModal = document.getElementById('cloudModal');
const closeCloudBtn = document.getElementById('closeCloud');
const cloudKeywordList = document.getElementById('cloudKeywordList');
const cloudScrollContainer = document.getElementById('cloudScrollContainer');
const cloudModalSubtitle = document.getElementById('cloudModalSubtitle');

const filterCloudBtn = document.getElementById('filterCloudBtn');
const cloudFilterDropdown = document.getElementById('cloudFilterDropdown');

const toggleCloudSearchBtn = document.getElementById('toggleCloudSearchBtn');
const cloudSearchContainer = document.getElementById('cloudSearchContainer');
const cloudSearchInput = document.getElementById('cloudSearchInput');

const editCloudAutoBlockBtn = document.getElementById('editCloudAutoBlockBtn');
const saveCloudAutoBlockBtn = document.getElementById('saveCloudAutoBlockBtn');
const selectAllCloudBtn = document.getElementById('selectAllCloudBtn');
let isEditingCloudAutoBlock = false;

let currentCloudSearchQuery = '';

let statusTimer = 0;
function showStatus(text) {
  statusEl.textContent = text;
  statusEl.classList.add('visible');
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    statusEl.classList.remove('visible');
  }, 1500);
}

async function save(updates) {
  await chrome.storage.local.set(updates);
  showStatus('已自动保存');
}

function saveKeywords() {
  return save({
    keywords: userKeywords.join('\n'),
    autoBlockKeywords: Array.from(autoBlockKeywords),
  });
}

function saveAutoBlockKeywords() {
  autoBlockCount.textContent = autoBlockKeywords.size;
  return save({ autoBlockKeywords: Array.from(autoBlockKeywords) });
}

function downloadFile(content, type, filename) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  el('a', { href: url, download: filename }).click();
  URL.revokeObjectURL(url);
}

function setupSearch(button, container, input, onQuery) {
  let timer = null;
  let applied = '';
  const apply = (query) => {
    applied = query;
    onQuery(query);
  };
  const close = () => {
    clearTimeout(timer);
    container.classList.remove('open');
    input.value = '';
    if (applied) apply('');
  };
  button.addEventListener('click', () => {
    if (container.classList.contains('open')) return close();
    container.classList.add('open');
    input.focus();
  });
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => apply(input.value.toLowerCase()), 200);
  });
  return close;
}

function toggleAutoBlockKeyword(kw, enabled) {
  autoBlockKeywords[enabled ? 'add' : 'delete'](kw);
  saveAutoBlockKeywords();
}

editAutoBlockBtn.addEventListener('click', () => {
  isEditingAutoBlock = true;
  editAutoBlockBtn.style.display = 'none';
  saveAutoBlockBtn.style.display = 'inline-flex';
  renderUserKeywords();
});

saveAutoBlockBtn.addEventListener('click', () => {
  isEditingAutoBlock = false;
  saveAutoBlockBtn.style.display = 'none';
  editAutoBlockBtn.style.display = 'inline-flex';
  renderUserKeywords();
});

function updateEnabledState() {
  document.body.classList.toggle('disabled', !enableToggleEl.checked);
}

function el(tag, props = {}, children) {
  const element = document.createElement(tag);
  const { innerHTML, dataset, ...rest } = props;
  Object.assign(element, rest);
  if (dataset) {
    Object.assign(element.dataset, dataset);
  }
  if (innerHTML) {
    setSafeHtml(element, innerHTML);
  }
  if (children) {
    element.append(...children);
  }
  return element;
}

function emptyHistoryHint(text = '暂无记录') {
  return el('div', { className: 'history-item' }, [
    el('div', {
      className: 'history-item-text',
      style: 'text-align: center; color: var(--text-muted); padding: 12px 0;',
      textContent: text,
    }),
  ]);
}

function paintBlockBtn(btn) {
  const isBlocked = currentBlockedUsersOnXSet.has(btn.dataset.screenName);
  btn.textContent = isBlocked ? '已拉黑' : '拉黑';
  btn.classList.toggle('success', isBlocked);
  btn.title = isBlocked ? '点击解除拉黑' : '在 X 上拉黑该账号';
}

function updateBlockBtns(screenName, loading = false) {
  for (const btn of document.querySelectorAll(
    `button.btn-block-x[data-screen-name="${screenName}"]`,
  )) {
    btn.disabled = loading;
    if (loading) btn.textContent = '请求中...';
    else paintBlockBtn(btn);
  }
}

function renderUserKeywords(animateIndex = -1, fadeIndex = -1) {
  if (userKeywords.length === 0) {
    keywordList.replaceChildren(
      el('div', { className: 'empty-hint', textContent: '暂无自定义屏蔽词' }),
    );
    document.querySelector('.keyword-stats').style.display = 'none';
    return;
  }

  document.querySelector('.keyword-stats').style.display = 'flex';

  const tags = userKeywords.map((kw, index) => {
    const editBtn = el('button', {
      className: 'tag-btn tag-btn-edit',
      innerHTML: ICON_EDIT,
      title: '编辑',
    });
    const delBtn = el('button', {
      className: 'tag-btn tag-btn-del',
      innerHTML: ICON_DEL,
      title: '删除',
      onclick: () => {
        if (tag.classList.contains('fade-out-tag')) return;
        tag.classList.remove('fade-in-tag');
        tag.classList.add('fade-out-tag');
        const kwToRemove = kw;
        setTimeout(() => {
          const idx = userKeywords.indexOf(kwToRemove);
          if (idx !== -1) {
            userKeywords = userKeywords.toSpliced(idx, 1);
            autoBlockKeywords.delete(kwToRemove);
          }
          renderUserKeywords();
          saveKeywords();
        }, 200);
      },
    });

    const isRegex = isKeywordRegex(kw);
    const isAutoBlock = autoBlockKeywords.has(kw);

    let tagChildren = [];
    if (isEditingAutoBlock) {
      const checkbox = el('input', {
        type: 'checkbox',
        className: 'tag-checkbox',
        checked: isAutoBlock,
        onchange: (e) => toggleAutoBlockKeyword(kw, e.target.checked),
      });
      tagChildren = [el('span', { className: 'tag-text', textContent: kw, title: kw }), checkbox];
    } else {
      tagChildren = [
        el('span', { className: 'tag-text', textContent: kw, title: kw }),
        editBtn,
        delBtn,
      ];
    }

    const tag = el(
      'span',
      {
        className: `keyword-tag${isRegex ? ' regex-tag' : ''}${isAutoBlock && !isEditingAutoBlock ? ' is-autoblock' : ''}${index === animateIndex ? ' fade-in-tag' : ''}${index === fadeIndex ? ' fade-in' : ''}`,
      },
      tagChildren,
    );

    if (!isEditingAutoBlock) {
      editBtn.onclick = () => startEdit(tag, index);
    }
    return tag;
  });

  keywordList.replaceChildren(...tags);
  keywordCount.textContent = `共 ${userKeywords.length} 个自定义词`;
  autoBlockCount.textContent = autoBlockKeywords.size;
}

function startEdit(tagEl, index) {
  tagEl.replaceChildren();
  tagEl.classList.add('is-editing');

  const input = el('input', {
    className: 'tag-edit-input',
    value: userKeywords[index],
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      confirmEdit(input, index);
    } else if (e.key === 'Escape') {
      renderUserKeywords(-1, index);
    }
  });

  const confirmBtn = el('button', {
    className: 'tag-btn tag-btn-save',
    innerHTML: ICON_CHECK,
    title: '确认',
    onclick: () => confirmEdit(input, index),
  });
  const cancelBtn = el('button', {
    className: 'tag-btn tag-btn-del',
    innerHTML: ICON_DEL,
    title: '取消',
    onclick: () => renderUserKeywords(-1, index),
  });

  tagEl.append(input, confirmBtn, cancelBtn);

  input.focus();
  input.select();
}

function validateKeywords(kws, inputEl) {
  try {
    for (const kw of kws) compileKeywordRegex(kw);
    return true;
  } catch {
    showStatus('正则表达式语法错误');
    inputEl.focus();
    return false;
  }
}

function confirmEdit(inputEl, index) {
  const inputKws = parseKeywords(inputEl.value);
  let changed = false;
  if (inputKws.length > 0) {
    const newVal = inputKws.at(0);
    if (!validateKeywords([newVal], inputEl)) return;
    const existingIndex = userKeywords.indexOf(newVal);
    if (existingIndex === -1 || existingIndex === index) {
      if (userKeywords[index] !== newVal) {
        const oldVal = userKeywords[index];
        userKeywords[index] = newVal;
        if (autoBlockKeywords.has(oldVal)) {
          autoBlockKeywords.delete(oldVal);
          autoBlockKeywords.add(newVal);
        }
        changed = true;
      }
    } else {
      showStatus(isKeywordRegex(newVal) ? '该正则已存在' : '该屏蔽词已存在');
    }
  }
  renderUserKeywords(-1, index);
  if (changed) saveKeywords();
}

function addKeyword() {
  const inputKws = parseKeywords(newKeywordInput.value);
  if (inputKws.length === 0 || !validateKeywords(inputKws, newKeywordInput)) return;

  const newKws = new Set(inputKws).difference(new Set(userKeywords));

  newKeywordInput.value = '';
  newKeywordInput.focus();

  if (newKws.size === 0) {
    showStatus(isKeywordRegex(inputKws.at(0)) ? '该正则已存在' : '该屏蔽词已存在');
    return;
  }

  userKeywords.push(...newKws);
  renderUserKeywords(userKeywords.length - 1);
  saveKeywords();
  keywordList.scrollTop = keywordList.scrollHeight;
}

addBtn.addEventListener('click', addKeyword);

newKeywordInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    addKeyword();
  }
});

exportBtn.addEventListener('click', () => {
  if (userKeywords.length === 0) {
    showStatus('词库为空');
    return;
  }
  downloadFile(
    userKeywords.join('\n'),
    'text/plain;charset=utf-8',
    `x-comment-blocker-keywords-${getLocalDateString()}.txt`,
  );
  showStatus('导出成功');
});

importBtn.addEventListener('click', () => {
  importFile.click();
});

importFile.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;

  try {
    const content = await file.text();
    let importedKeywords = [];
    let importedAutoBlocks = [];

    try {
      const parsed = JSON.parse(content);
      importedKeywords = parseKeywords(parsed?.keywords ?? parsed);
      importedAutoBlocks = parseKeywords(parsed?.autoBlockKeywords);
    } catch {
      importedKeywords = parseKeywords(content);
    }

    if (importedKeywords.length === 0) {
      showStatus('未发现有效屏蔽词');
      return;
    }

    const uniqueNewKws = Array.from(new Set(importedKeywords).difference(new Set(userKeywords)));

    if (uniqueNewKws.length > 0) {
      userKeywords.push(...uniqueNewKws);
    }

    if (importedAutoBlocks.length > 0) {
      for (const kw of importedAutoBlocks) {
        if (userKeywords.includes(kw)) {
          autoBlockKeywords.add(kw);
        }
      }
    }

    renderUserKeywords();
    await saveKeywords();
    if (uniqueNewKws.length > 0) {
      showStatus(`成功导入 ${uniqueNewKws.length} 个新屏蔽词`);
    } else {
      showStatus('未发现新词，词库已包含这些内容');
    }
  } catch (err) {
    console.error('[x-comment-blocker] Import error:', err);
    showStatus('导入失败，文件格式有误');
  } finally {
    importFile.value = '';
  }
});

exportAllBtn.addEventListener('click', async () => {
  try {
    downloadFile(
      JSON.stringify(await chrome.storage.local.get(null), null, 2),
      'application/json;charset=utf-8',
      `x-comment-blocker-backup-${getLocalDateString()}.json`,
    );
    showStatus('全量导出成功');
  } catch {
    showStatus('导出失败');
  }
});

importAllBtn.addEventListener('click', () => {
  importAllFile.click();
});

function sanitizeHistoryItem(item) {
  return {
    id: String(item.id ?? ''),
    text: String(item.text ?? ''),
    user: String(item.user ?? ''),
    displayName: String(item.displayName ?? ''),
    reason: String(item.reason ?? ''),
    time: Number(item.time) || 0,
    isAutoBlock: item.isAutoBlock === true,
  };
}

function sanitizeImportedState(obj) {
  const out = {};
  for (const [key, fallback] of Object.entries(STORAGE_DEFAULTS)) {
    if (!(key in obj)) continue;
    const value = obj[key];
    if (key === 'blockedHistory') {
      out[key] = Array.isArray(value)
        ? value.filter((item) => item && typeof item === 'object').map(sanitizeHistoryItem)
        : [];
    } else if (key === 'cloudCategoryToggles') {
      out[key] = Object.fromEntries(
        Object.entries(value && typeof value === 'object' ? value : {}).map(([k, v]) => [
          k,
          v === true,
        ]),
      );
    } else if (Array.isArray(fallback)) {
      out[key] = Array.isArray(value) ? value.filter((v) => typeof v === 'string') : [];
    } else if (typeof fallback === 'boolean') {
      out[key] = value === true;
    } else if (typeof fallback === 'number') {
      out[key] = Number(value) || 0;
    } else {
      out[key] = String(value ?? '');
    }
  }
  if ('cloudCategoryKeywords' in obj || 'cloudCategoryUsernames' in obj) {
    out.cloudCategoryToggles = foldLegacyToggles({ ...obj, ...out });
  }
  return out;
}

importAllFile.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;

  try {
    const content = await file.text();
    const parsed = JSON.parse(content);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const sanitized = sanitizeImportedState(parsed);
      const currentKeys = Object.keys(await chrome.storage.local.get(null));
      try {
        await chrome.storage.local.set(sanitized);
      } catch {
        showStatus('恢复失败:文件数据超出存储容量,原有数据未受影响');
        return;
      }
      const staleKeys = currentKeys.filter((k) => !(k in sanitized));
      if (staleKeys.length > 0) {
        chrome.storage.local.remove(staleKeys).catch(() => {});
      }
      showStatus('全量恢复成功,重新加载中...');
      setTimeout(() => {
        window.location.reload();
      }, 1500);
    } else {
      showStatus('无效的配置文件格式');
    }
  } catch {
    showStatus('文件读取或解析失败');
  } finally {
    importAllFile.value = '';
  }
});

function formatHistoryTime(timestamp) {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
  const date = new Date(timestamp);
  const now = new Date();

  const isSameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (isSameDay) {
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    return `${hours}:${minutes}`;
  } else if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  } else {
    return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
  }
}

const rtf = new Intl.RelativeTimeFormat('zh-CN', { numeric: 'always' });

function relativeTime(ts) {
  if (!ts) return '';
  const diffSec = Math.round((ts - Date.now()) / 1000);
  if (diffSec > -60) return '刚刚同步';
  if (diffSec > -3600) return `${rtf.format(Math.ceil(diffSec / 60), 'minute')}同步`;
  if (diffSec > -86400) return `${rtf.format(Math.ceil(diffSec / 3600), 'hour')}同步`;
  return `${rtf.format(Math.ceil(diffSec / 86400), 'day')}同步`;
}

async function loadCloudKeywords(...extraKeys) {
  const items = await chrome.storage.local.get(
    getStorageDefaults('cloudKeywords', 'cloudCategoryToggles', ...extraKeys),
  );
  const categorized = parseCategorizedKeywords(items.cloudKeywords);
  const activeCategories = Object.keys(categorized).filter(
    (catName) => items.cloudCategoryToggles[catName] ?? true,
  );
  return {
    items,
    categorized,
    activeCategories,
    keywords: activeCategories.flatMap((catName) => categorized[catName]),
  };
}

const filterCloudList = (list) =>
  currentCloudSearchQuery
    ? list.filter((kw) => kw.toLowerCase().includes(currentCloudSearchQuery))
    : list;

async function updateCloudInfo() {
  const { items, keywords } = await loadCloudKeywords('lastSyncTime', 'syncStatus', 'syncError');
  const countText = keywords.length > 0 ? `${keywords.length} 个词` : '';

  cloudInfoEl.classList.remove('error');

  if (items.syncStatus === 'error') {
    cloudInfoEl.classList.add('error');
    cloudInfoEl.textContent = countText ? `${countText} · 同步失败` : '同步失败';
  } else if (items.lastSyncTime) {
    const timeText = relativeTime(items.lastSyncTime);
    cloudInfoEl.textContent = countText ? `${countText} · ${timeText}` : timeText;
  } else {
    cloudInfoEl.textContent = countText;
  }
}

function updateCloudFilterDropdown(categorized) {
  const categories = Object.keys(categorized);
  if (categories.length === 0) {
    categories.push('常规屏蔽词');
  }

  const options = categories.map((catName) => {
    const isActive = cloudCategoryToggles[catName] ?? true;
    return el('div', {
      className: `dropdown-option ${isActive ? 'active' : ''}`,
      textContent: catName,
      onclick: async (e) => {
        e.stopPropagation();
        const nextState = !(cloudCategoryToggles[catName] ?? true);
        cloudCategoryToggles[catName] = nextState;
        await chrome.storage.local.set({ cloudCategoryToggles });
        renderCloudKeywords();
        updateCloudInfo();
        showStatus('已更新分类设置');
      },
    });
  });

  cloudFilterDropdown.replaceChildren(...options);
}

async function renderCloudKeywords() {
  const { items, categorized, activeCategories, keywords } =
    await loadCloudKeywords('disabledCloudKeywords');
  cloudCategoryToggles = items.cloudCategoryToggles;
  updateCloudFilterDropdown(categorized);

  let disabledList = items.disabledCloudKeywords;

  if (Object.keys(categorized).length > 0 && activeCategories.length === 0) {
    cloudKeywordList.replaceChildren(
      el('div', {
        className: 'empty-hint',
        textContent: '未启用任何云端分类',
      }),
    );
    cloudModalSubtitle.textContent = '';
    return;
  }

  const cloudList = filterCloudList(keywords);

  if (cloudList.length === 0) {
    cloudKeywordList.replaceChildren(
      el('div', {
        className: 'empty-hint',
        textContent: currentCloudSearchQuery ? '没有找到匹配的屏蔽词' : '暂无云端屏蔽词',
      }),
    );
    if (currentCloudSearchQuery) {
      cloudModalSubtitle.textContent = `(搜索到 ${cloudList.length} 个词)`;
    } else {
      cloudModalSubtitle.textContent = '';
    }
    return;
  }

  cloudModalSubtitle.textContent = currentCloudSearchQuery
    ? `(搜索到 ${cloudList.length} 个词)`
    : `(共 ${cloudList.length} 个词)`;
  const highlightRegex =
    currentCloudSearchQuery && new RegExp(escapeRegExp(currentCloudSearchQuery), 'giv');
  const tags = cloudList.map((kw) => {
    const isRegex = isKeywordRegex(kw);
    const textSpan = el('span', { className: 'tag-text', textContent: kw, title: kw });

    highlightText(textSpan, highlightRegex);

    const isDisabled = disabledList.includes(kw);
    const isAutoBlock = autoBlockKeywords.has(kw);

    let tagChildren = [];
    if (isEditingCloudAutoBlock) {
      const checkbox = el('input', {
        type: 'checkbox',
        className: 'tag-checkbox',
        checked: isAutoBlock,
        onchange: (e) => toggleAutoBlockKeyword(kw, e.target.checked),
      });
      tagChildren = [textSpan, checkbox];
    } else {
      const banBtn = el('button', {
        className: 'tag-btn tag-btn-del',
        innerHTML: ICON_BAN,
        title: isDisabled ? '取消禁用' : '禁用',
        onclick: async () => {
          if (isDisabled) {
            disabledList = disabledList.filter((k) => k !== kw);
          } else {
            disabledList.push(kw);
          }
          await chrome.storage.local.set({ disabledCloudKeywords: disabledList });
          renderCloudKeywords();
        },
      });
      tagChildren = [textSpan, banBtn];
    }

    return el(
      'span',
      {
        className: `keyword-tag${isRegex ? ' regex-tag' : ''}${isDisabled ? ' is-disabled' : ''}${isAutoBlock && !isEditingCloudAutoBlock ? ' is-autoblock' : ''}`,
      },
      tagChildren,
    );
  });

  cloudKeywordList.replaceChildren(...tags);

  const savedScroll = localStorage.getItem('cloudScrollTop');
  if (!currentCloudSearchQuery && savedScroll) {
    cloudScrollContainer.scrollTop = Number(savedScroll);
  }
}

filterCloudBtn.addEventListener('click', () => {
  cloudFilterDropdown.classList.toggle('open');
});

const closeCloudSearch = setupSearch(
  toggleCloudSearchBtn,
  cloudSearchContainer,
  cloudSearchInput,
  (query) => {
    currentCloudSearchQuery = query;
    renderCloudKeywords();
  },
);

function exitCloudAutoBlockEdit() {
  isEditingCloudAutoBlock = false;
  saveCloudAutoBlockBtn.style.display = 'none';
  selectAllCloudBtn.style.display = 'none';
  editCloudAutoBlockBtn.style.display = 'inline-flex';
  filterCloudBtn.style.display = 'inline-flex';
}

editCloudAutoBlockBtn.addEventListener('click', () => {
  isEditingCloudAutoBlock = true;
  editCloudAutoBlockBtn.style.display = 'none';
  filterCloudBtn.style.display = 'none';
  cloudFilterDropdown.classList.remove('open');
  saveCloudAutoBlockBtn.style.display = 'inline-flex';
  selectAllCloudBtn.style.display = 'inline-flex';
  renderCloudKeywords();
});

saveCloudAutoBlockBtn.addEventListener('click', () => {
  exitCloudAutoBlockEdit();
  renderCloudKeywords();
  renderUserKeywords();
});

selectAllCloudBtn.addEventListener('click', async () => {
  const cloudList = filterCloudList((await loadCloudKeywords()).keywords);
  if (cloudList.length === 0) return;

  const allSelected = cloudList.every((kw) => autoBlockKeywords.has(kw));
  for (const kw of cloudList) autoBlockKeywords[allSelected ? 'delete' : 'add'](kw);

  await saveAutoBlockKeywords();
  renderCloudKeywords();
});

openCloudModalBtn.addEventListener('click', () => {
  renderCloudKeywords();
  cloudModal.classList.add('open');
});

closeCloudBtn.addEventListener('click', () => {
  cloudModal.classList.remove('open');
  cloudFilterDropdown.classList.remove('open');
  if (isEditingCloudAutoBlock) {
    exitCloudAutoBlockEdit();
    renderUserKeywords();
  }
  closeCloudSearch();
});

let cloudScrollDebounceTimer = null;
cloudScrollContainer.addEventListener('scroll', () => {
  clearTimeout(cloudScrollDebounceTimer);
  if (currentCloudSearchQuery) return;
  const currentScroll = cloudScrollContainer.scrollTop;
  cloudScrollDebounceTimer = setTimeout(() => {
    localStorage.setItem('cloudScrollTop', currentScroll);
  }, 100);
});

async function triggerCloudSync(manual = false) {
  try {
    const result = await chrome.runtime.sendMessage({ action: 'syncNow' });
    if (!result?.success) {
      if (manual) showStatus('同步失败，请检查网络');
    } else {
      if (manual) showStatus('云端词库已同步');

      const items = await chrome.storage.local.get(getStorageDefaults('autoBlockKeywords'));
      autoBlockKeywords = new Set(items.autoBlockKeywords);
      if (cloudModal.classList.contains('open')) {
        renderCloudKeywords();
      }
      renderUserKeywords();
    }
  } catch {
    if (manual) showStatus('同步失败，请检查网络');
  }

  updateCloudInfo();

  if (syncBtn.classList.contains('syncing')) {
    const startTime = parseInt(syncBtn.dataset.syncStartTime || Date.now(), 10);
    const elapsed = Date.now() - startTime;
    const animationDuration = 1000;
    const mod = elapsed % animationDuration;
    const remaining = mod === 0 ? 0 : animationDuration - mod;

    setTimeout(() => {
      syncBtn.classList.remove('syncing');
    }, remaining);
  }
}

const SETTING_INPUTS = [
  [enableToggleEl, 'enabled'],
  [checkUsernameEl, 'checkUsername'],
  [onlyCommentsEl, 'onlyComments'],
  [blockSpecialCharsEl, 'blockSpecialChars'],
  [blockEmojiEl, 'blockEmoji'],
  [blockGrokEl, 'blockGrok'],
  [cloudToggleEl, 'cloudEnabled'],
];

for (const [input, key] of SETTING_INPUTS) {
  input.addEventListener('change', () => save({ [key]: input.checked }));
}
enableToggleEl.addEventListener('change', updateEnabledState);

syncBtn.addEventListener('click', () => {
  syncBtn.dataset.syncStartTime = Date.now();
  syncBtn.classList.add('syncing');
  triggerCloudSync(true);
});

document.addEventListener('DOMContentLoaded', async () => {
  const settingsHeader = document.getElementById('settingsHeader');
  const settingsContent = document.getElementById('settingsContent');
  const settingsArrow = document.getElementById('settingsArrow');

  settingsHeader.addEventListener('click', () => {
    settingsContent.classList.toggle('open');
    settingsArrow.classList.toggle('open');
  });

  const items = await chrome.storage.local.get(
    getStorageDefaults(
      'keywords',
      'autoBlockKeywords',
      'cloudCategoryToggles',
      'blockedCount',
      'lastSyncTime',
      'cloudKeywords',
      'whitelist',
      ...SETTING_INPUTS.map(([, key]) => key),
    ),
  );

  whitelist = items.whitelist;
  userKeywords = parseKeywords(items.keywords);
  autoBlockKeywords = new Set(items.autoBlockKeywords).intersection(
    new Set([...userKeywords, ...parseKeywords(items.cloudKeywords)]),
  );
  if (autoBlockKeywords.size !== items.autoBlockKeywords.length) {
    await chrome.storage.local.set({ autoBlockKeywords: Array.from(autoBlockKeywords) });
  }
  cloudCategoryToggles = items.cloudCategoryToggles;
  for (const [input, key] of SETTING_INPUTS) input.checked = items[key];
  blockedCountEl.textContent = items.blockedCount;

  updateEnabledState();
  renderUserKeywords();
  updateCloudInfo();

  if (!items.lastSyncTime || Date.now() - items.lastSyncTime > SYNC_INTERVAL_MS) {
    syncBtn.dataset.syncStartTime = Date.now();
    syncBtn.classList.add('syncing');
    triggerCloudSync();
  }
});

resetCountBtn.addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ action: 'clearSpamCache' }).catch(() => {});
});

let currentHistory = [];
let filteredHistory = [];
let currentBlockedUsersOnXSet = new Set();
let historyNextIndex = 0;
const HISTORY_PAGE_SIZE = 50;
let isHistoryLoading = false;
let currentFilterReason = 'all';
let currentSearchQuery = '';

const filterHistoryBtn = document.getElementById('filterHistoryBtn');
const filterDropdown = document.getElementById('filterDropdown');
const blockAllHistoryBtn = document.getElementById('blockAllHistoryBtn');
const toggleSearchBtn = document.getElementById('toggleSearchBtn');
const historySearchContainer = document.getElementById('historySearchContainer');
const historySearchInput = document.getElementById('historySearchInput');

const toggleWhitelistSearchBtn = document.getElementById('toggleWhitelistSearchBtn');
const whitelistSearchContainer = document.getElementById('whitelistSearchContainer');
const whitelistSearchInput = document.getElementById('whitelistSearchInput');
let currentWhitelistSearchQuery = '';

let isConfirmingBlockAll = false;
let blockAllConfirmTimer = null;
const originalHtml = blockAllHistoryBtn.innerHTML;

const resetBtnState = () => {
  isConfirmingBlockAll = false;
  setSafeHtml(blockAllHistoryBtn, originalHtml);
  blockAllHistoryBtn.classList.remove('danger-confirm');
};

blockAllHistoryBtn.addEventListener('click', async (e) => {
  const usersToBlock = Array.from(
    new Set(filteredHistory.map((item) => extractCleanScreenName(item.user)).filter(Boolean)),
  ).filter((name) => !whitelist.includes(name));

  if (usersToBlock.length === 0) {
    showStatus('当前列表没有可拉黑的用户');
    return;
  }

  if (!isConfirmingBlockAll) {
    e.stopPropagation();
    isConfirmingBlockAll = true;
    setSafeHtml(
      blockAllHistoryBtn,
      `<svg aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 6px;"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>确认拉黑(${usersToBlock.length})`,
    );
    blockAllHistoryBtn.classList.add('danger-confirm');

    blockAllConfirmTimer = setTimeout(resetBtnState, 3000);
    return;
  }

  clearTimeout(blockAllConfirmTimer);
  resetBtnState();

  blockAllHistoryBtn.disabled = true;
  blockAllHistoryBtn.title = '正在加入拉黑队列...';

  try {
    const result = await chrome.runtime.sendMessage({
      action: 'blockAllHistoryUsers',
      users: usersToBlock,
    });
    if (result?.success) {
      if (result.queued > 0) {
        showStatus(`已将 ${result.queued} 个用户加入拉黑队列`);
      } else if (result.total > 0) {
        showStatus('历史用户均已拉黑或正在处理中');
      } else {
        showStatus('暂无可拉黑的历史用户');
      }
    } else {
      showStatus(result?.reason || '批量拉黑失败');
    }
  } catch {
    showStatus('请求失败');
  } finally {
    blockAllHistoryBtn.disabled = false;
    blockAllHistoryBtn.title = '拉黑列表';
  }
});

const closeHistorySearch = setupSearch(
  toggleSearchBtn,
  historySearchContainer,
  historySearchInput,
  (query) => {
    currentSearchQuery = query;
    applyHistoryFilter();
  },
);

const closeWhitelistSearch = setupSearch(
  toggleWhitelistSearchBtn,
  whitelistSearchContainer,
  whitelistSearchInput,
  (query) => {
    currentWhitelistSearchQuery = query;
    renderWhitelist();
  },
);

const moreActionsBtn = document.getElementById('moreActionsBtn');
const moreDropdown = document.getElementById('moreDropdown');

filterHistoryBtn.addEventListener('click', () => {
  filterDropdown.classList.toggle('open');
  moreDropdown.classList.remove('open');
});

moreActionsBtn.addEventListener('click', () => {
  moreDropdown.classList.toggle('open');
  filterDropdown.classList.remove('open');
});

document.addEventListener('click', (e) => {
  for (const [dropdown, toggle] of [
    [filterDropdown, filterHistoryBtn],
    [moreDropdown, moreActionsBtn],
    [cloudFilterDropdown, filterCloudBtn],
  ]) {
    if (!dropdown.contains(e.target) && !toggle.contains(e.target)) {
      dropdown.classList.remove('open');
    }
  }
});

moreDropdown.addEventListener('click', (e) => {
  if (e.target.closest('.dropdown-option')) moreDropdown.classList.remove('open');
});

filterDropdown.addEventListener('click', async (e) => {
  const option = e.target.closest('.dropdown-option');
  if (!option || option.dataset.reason === currentFilterReason) return;
  for (const opt of filterDropdown.querySelectorAll('.dropdown-option')) {
    opt.classList.toggle('active', opt === option);
  }
  currentFilterReason = option.dataset.reason;
  await chrome.storage.local.set({ historyFilterReason: currentFilterReason });
  applyHistoryFilter();
});

function updateFilterOptions() {
  const reasonsSet = new Set();
  let checkBlocked = currentBlockedUsersOnXSet.size > 0;

  for (let i = 0; i < currentHistory.length; i++) {
    const item = currentHistory[i];
    if (item.reason) reasonsSet.add(item.reason);
    if (checkBlocked && currentBlockedUsersOnXSet.has(extractCleanScreenName(item.user))) {
      reasonsSet.add('__blocked_on_x__');
      checkBlocked = false;
    }
  }

  const reasons = Array.from(reasonsSet).sort((a, b) => {
    if (a === '__blocked_on_x__') return -1;
    if (b === '__blocked_on_x__') return 1;
    return a.localeCompare(b);
  });

  if (currentFilterReason !== 'all' && !reasons.includes(currentFilterReason)) {
    currentFilterReason = 'all';
  }

  const allOption = el('div', {
    className: `dropdown-option ${currentFilterReason === 'all' ? 'active' : ''}`,
    dataset: { reason: 'all' },
    textContent: '全部原因',
  });

  const optionNodes = reasons.map((reason) =>
    el('div', {
      className: `dropdown-option ${currentFilterReason === reason ? 'active' : ''}`,
      dataset: { reason },
      textContent: reason === '__blocked_on_x__' ? '已拉黑' : reason,
    }),
  );

  filterDropdown.replaceChildren(allOption, ...optionNodes);
}

function highlightText(element, query) {
  if (!element || !query) return;
  const regex = query instanceof RegExp ? query : new RegExp(escapeRegExp(query), 'giv');
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const matches = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    for (const match of node.textContent.matchAll(regex)) {
      if (match[0].length) matches.push({ node, index: match.index, length: match[0].length });
    }
  }
  matches.toReversed().forEach(({ node, index, length }) => {
    const after = node.splitText(index);
    after.splitText(length);
    const mark = el('mark', {
      className: 'search-highlight',
      textContent: after.textContent,
    });
    after.parentNode.replaceChild(mark, after);
  });
}

function applyHistoryFilter() {
  let filtered = currentHistory;

  if (currentFilterReason !== 'all') {
    if (currentFilterReason === '__blocked_on_x__') {
      filtered = filtered.filter((item) => {
        const screenName = extractCleanScreenName(item.user);
        return currentBlockedUsersOnXSet.has(screenName);
      });
    } else {
      filtered = filtered.filter((item) => item.reason === currentFilterReason);
    }
  }

  if (currentSearchQuery !== '') {
    const cleanSearchQuery = currentSearchQuery.replace(/^[@\/]/v, '');
    filtered = filtered.filter((item) => {
      const text = item.text?.toLowerCase() ?? '';
      const handle = extractCleanScreenName(item.user);
      const displayName = item.displayName?.toLowerCase() ?? '';
      return (
        text.includes(currentSearchQuery) ||
        (cleanSearchQuery && handle?.includes(cleanSearchQuery)) ||
        displayName.includes(currentSearchQuery)
      );
    });
  }

  filteredHistory = filtered;

  historyNextIndex = 0;
  historyList.replaceChildren();
  historyList.scrollTop = 0;

  if (filteredHistory.length === 0) {
    historyList.replaceChildren(emptyHistoryHint());
    return;
  }

  renderHistoryPage();
}

function renderHistoryPage() {
  if (isHistoryLoading) return;
  isHistoryLoading = true;

  const start = historyNextIndex;
  const end = Math.min(start + HISTORY_PAGE_SIZE, filteredHistory.length);

  if (start >= filteredHistory.length) {
    isHistoryLoading = false;
    return;
  }

  const cleanSearchQuery = currentSearchQuery.replace(/^[@\/]/v, '');
  const targetHighlightQuery = cleanSearchQuery || currentSearchQuery;
  const targetHighlightRegex =
    targetHighlightQuery && new RegExp(escapeRegExp(targetHighlightQuery), 'giv');
  const searchRegex = currentSearchQuery && new RegExp(escapeRegExp(currentSearchQuery), 'giv');

  const newSpans = [];
  const fragment = document.createDocumentFragment();
  for (let i = start; i < end; i++) {
    const item = filteredHistory[i];
    const handle = extractCleanScreenName(item.user);

    const userInfo = el('div', { className: 'history-item-user-info' });
    const displayName = handle ? item.displayName : (item.user ?? '未知用户');
    if (displayName) {
      const nameSpan = el('span', {
        className: 'history-display-name',
        textContent: displayName,
        title: displayName,
      });
      highlightText(nameSpan, targetHighlightRegex);
      userInfo.append(nameSpan);
      newSpans.push(nameSpan);
    }
    if (handle) {
      const handleSpan = el('span', { className: 'history-handle', textContent: `@${handle}` });
      highlightText(handleSpan, targetHighlightRegex);
      userInfo.append(handleSpan);
    }

    const removeBtn = el('button', {
      className: 'btn-remove-x',
      innerHTML: ICON_DEL,
      title: '从记录中移除此项',
    });
    const actionsChildren = [
      el('span', { className: 'history-time', textContent: formatHistoryTime(item.time) }),
      removeBtn,
    ];

    if (handle) {
      const screenName = handle;
      const blockBtn = el('button', { className: 'btn-block-x', dataset: { screenName } });
      paintBlockBtn(blockBtn);

      blockBtn.onclick = async () => {
        const isCurrentlyBlocked = currentBlockedUsersOnXSet.has(screenName);
        updateBlockBtns(screenName, true);

        try {
          const action = isCurrentlyBlocked ? 'unblockUserOnX' : 'blockUserOnX';
          const res = await chrome.runtime.sendMessage({ action, screenName });
          if (res?.success) {
            currentBlockedUsersOnXSet[isCurrentlyBlocked ? 'delete' : 'add'](screenName);
          } else {
            showStatus(res?.reason || '操作失败');
          }
        } catch {
          showStatus('请求失败');
        }
        updateBlockBtns(screenName);
      };
      actionsChildren.push(blockBtn);
    }

    const actionsDiv = el('div', { className: 'history-item-actions' }, actionsChildren);

    let displayText = item.text || '[无内容或已隐藏]';
    if (item.reason) displayText = `[${item.reason}] ${displayText}`;
    const textDiv = el('div', { className: 'history-item-text', textContent: displayText });
    highlightText(textDiv, searchRegex);

    const div = el('div', { className: 'history-item' }, [
      el('div', { className: 'history-item-header' }, [userInfo, actionsDiv]),
      textDiv,
    ]);

    removeBtn.onclick = async () => {
      removeBtn.disabled = true;
      div.style.opacity = '0.5';
      await chrome.runtime
        .sendMessage({ action: 'removeSpamRecord', id: item.id, time: item.time })
        .catch(() => {});
      div.remove();

      const isMatch = (h) => !(h.id === item.id && (!item.time || h.time === item.time));
      currentHistory = currentHistory.filter(isMatch);
      filteredHistory = filteredHistory.filter(isMatch);

      const oldReason = currentFilterReason;
      updateFilterOptions();
      if (oldReason !== currentFilterReason) {
        await chrome.storage.local.set({ historyFilterReason: currentFilterReason });
        applyHistoryFilter();
        return;
      }

      historyNextIndex = Math.max(0, historyNextIndex - 1);
      if (filteredHistory.length === 0) {
        historyList.replaceChildren(emptyHistoryHint());
      } else if (historyList.querySelectorAll('.history-item').length === 0) {
        renderHistoryPage();
      }
    };

    fragment.appendChild(div);
  }
  historyList.appendChild(fragment);

  newSpans
    .filter((span) => span.scrollWidth > span.clientWidth)
    .forEach((span) => {
      span.classList.add('is-overflowing');
    });

  historyNextIndex = end;
  isHistoryLoading = false;
}

historyList.addEventListener('scroll', () => {
  if (historyList.scrollTop + historyList.clientHeight >= historyList.scrollHeight - 50) {
    renderHistoryPage();
  }
});

viewHistoryBtn.addEventListener('click', async () => {
  historyModal.classList.add('open');
  historyList.replaceChildren(emptyHistoryHint('加载中...'));

  const items = await chrome.storage.local.get(
    getStorageDefaults('blockedHistory', 'blockedUsersOnX', 'historyFilterReason'),
  );
  currentHistory = items.blockedHistory;
  currentBlockedUsersOnXSet = new Set(items.blockedUsersOnX);

  const oldReason = items.historyFilterReason;
  currentFilterReason = oldReason;
  updateFilterOptions();

  if (currentFilterReason !== oldReason) {
    await chrome.storage.local.set({ historyFilterReason: currentFilterReason });
  }

  applyHistoryFilter();
});

closeHistoryBtn.addEventListener('click', () => {
  historyModal.classList.remove('open');
  closeHistorySearch();
});

function renderWhitelist(animateIndex = -1, fadeIndex = -1) {
  const query = currentWhitelistSearchQuery.trim();
  const cleanQuery = query.replace(/^[@\/]/v, '');
  const filteredWhitelist = whitelist.filter((handle) =>
    cleanQuery ? handle.toLowerCase().includes(cleanQuery) : true,
  );

  if (filteredWhitelist.length === 0) {
    whitelistList.replaceChildren(
      el('div', {
        className: 'empty-hint',
        textContent: whitelist.length === 0 ? '暂无白名单用户' : '未找到匹配的白名单用户',
      }),
    );
    whitelistCount.textContent = `(${whitelist.length})`;
    return;
  }

  whitelistCount.textContent = `(${whitelist.length})`;

  const highlightRegex =
    (cleanQuery || query) && new RegExp(escapeRegExp(cleanQuery || query), 'giv');
  const nodes = filteredWhitelist.map((handle) => {
    const index = whitelist.indexOf(handle);
    const textSpan = el('span', { className: 'tag-text', textContent: `@${handle}` });
    highlightText(textSpan, highlightRegex);

    const editBtn = el('button', {
      className: 'tag-btn tag-btn-edit',
      innerHTML: ICON_EDIT,
      title: '编辑',
      onclick: () => startEditWhitelist(itemEl, handle),
    });

    const delBtn = el('button', {
      className: 'tag-btn tag-btn-del',
      innerHTML: ICON_DEL,
      title: '删除',
      onclick: () => {
        itemEl.classList.remove('fade-in-tag');
        itemEl.classList.add('fade-out-tag');
        const hToRemove = handle;
        setTimeout(async () => {
          whitelist = whitelist.filter((h) => h !== hToRemove);
          await chrome.storage.local.set({ whitelist });
          renderWhitelist();
        }, 200);
      },
    });

    const itemEl = el(
      'span',
      {
        className: `keyword-tag${index === animateIndex ? ' fade-in-tag' : ''}${index === fadeIndex ? ' fade-in' : ''}`,
      },
      [textSpan, editBtn, delBtn],
    );
    return itemEl;
  });

  whitelistList.replaceChildren(...nodes);
}

function startEditWhitelist(tagEl, oldHandle) {
  tagEl.replaceChildren();
  tagEl.classList.add('is-editing');

  const input = el('input', {
    className: 'tag-edit-input',
    value: oldHandle,
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      confirmEditWhitelist(input, oldHandle);
    } else if (e.key === 'Escape') {
      renderWhitelist();
    }
  });

  const confirmBtn = el('button', {
    className: 'tag-btn tag-btn-save',
    innerHTML: ICON_CHECK,
    title: '确认',
    onclick: () => confirmEditWhitelist(input, oldHandle),
  });

  const cancelBtn = el('button', {
    className: 'tag-btn tag-btn-del',
    innerHTML: ICON_DEL,
    title: '取消',
    onclick: () => renderWhitelist(),
  });

  tagEl.append(input, confirmBtn, cancelBtn);

  input.focus();
  input.select();
}

async function confirmEditWhitelist(inputEl, oldHandle) {
  const newVal = extractCleanScreenName(inputEl.value);
  if (!newVal) {
    showStatus('请输入有效的用户名');
    return;
  }

  const existingIndex = whitelist.indexOf(newVal);
  const oldIndex = whitelist.indexOf(oldHandle);

  if (existingIndex === -1 || existingIndex === oldIndex) {
    if (whitelist[oldIndex] !== newVal) {
      whitelist[oldIndex] = newVal;
      await chrome.storage.local.set({ whitelist });
      renderWhitelist();
    } else {
      renderWhitelist();
    }
  } else {
    showStatus('该用户已在白名单中');
    renderWhitelist();
  }
}

openWhitelistBtn.addEventListener('click', async () => {
  const items = await chrome.storage.local.get(getStorageDefaults('whitelist'));
  whitelist = items.whitelist;
  renderWhitelist();
  whitelistModal.classList.add('open');
});

closeWhitelistBtn.addEventListener('click', () => {
  whitelistModal.classList.remove('open');
  closeWhitelistSearch();
});

addWhitelistBtn.addEventListener('click', async () => {
  const val = newWhitelistUser.value;
  const handle = extractCleanScreenName(val);
  if (!handle) {
    showStatus('请输入有效的用户名');
    return;
  }
  if (!whitelist.includes(handle)) {
    whitelist.push(handle);
    await chrome.storage.local.set({ whitelist });
    renderWhitelist(whitelist.length - 1);
    newWhitelistUser.value = '';
    whitelistScrollContainer.scrollTop = whitelistScrollContainer.scrollHeight;
  } else {
    showStatus('该用户已在白名单中');
  }
});

newWhitelistUser.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    addWhitelistBtn.click();
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.blockedCount) {
    blockedCountEl.textContent = changes.blockedCount.newValue ?? 0;
  }
  if (changes.autoBlockKeywords) {
    autoBlockKeywords = new Set(changes.autoBlockKeywords.newValue ?? []);
  }
  if (changes.blockedUsersOnX) {
    currentBlockedUsersOnXSet = new Set(changes.blockedUsersOnX.newValue ?? []);
    document.querySelectorAll('button.btn-block-x').forEach(paintBlockBtn);
  }
  if (changes.blockedHistory && historyModal.classList.contains('open')) {
    const newHistory = changes.blockedHistory.newValue ?? [];
    const oldHistory = changes.blockedHistory.oldValue ?? [];
    const isNewItemAdded =
      newHistory.length > oldHistory.length ||
      (newHistory.length > 0 &&
        oldHistory.length > 0 &&
        newHistory.length === oldHistory.length &&
        newHistory[0].id !== oldHistory[0].id);

    if (isNewItemAdded) {
      currentHistory = newHistory;
      refreshHistoryDisplay();
    }
  }
});

async function refreshHistoryDisplay() {
  const prevScrollTop = historyList.scrollTop;
  const prevScrollHeight = historyList.scrollHeight;
  const prevRenderedCount = historyList.querySelectorAll('.history-item').length;
  const prevFilteredLength = filteredHistory.length;

  const oldReason = currentFilterReason;
  updateFilterOptions();
  if (oldReason !== currentFilterReason) {
    await chrome.storage.local.set({ historyFilterReason: currentFilterReason });
  }

  applyHistoryFilter();

  const addedCount = Math.max(0, filteredHistory.length - prevFilteredLength);
  const targetCount = Math.min(prevRenderedCount + addedCount, filteredHistory.length);
  while (historyNextIndex < targetCount) {
    renderHistoryPage();
  }

  const heightDiff = historyList.scrollHeight - prevScrollHeight;
  if (prevScrollTop === 0) {
    historyList.scrollTop = 0;
  } else {
    historyList.scrollTop = Math.max(0, prevScrollTop + heightDiff);
  }
}
