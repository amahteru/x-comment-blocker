export const browserApi = globalThis.browser ?? globalThis.chrome;

const CLOUD_KEYWORDS_API =
  'https://api.github.com/repos/amahteru/x-comment-blocker/contents/keywords.txt';
const CLOUD_KEYWORDS_CDN =
  'https://fastly.jsdelivr.net/gh/amahteru/x-comment-blocker@main/keywords.txt';
export const SYNC_INTERVAL_MINUTES = 360;
export const SYNC_INTERVAL_MS = SYNC_INTERVAL_MINUTES * 60 * 1000;
export const FETCH_TIMEOUT_MS = 15000;
const invisibleCharsRegex = /\p{Default_Ignorable_Code_Point}/gv;
const hasInvisibleCharsRegex = /\p{Default_Ignorable_Code_Point}/v;

export function cleanInvisibleChars(str) {
  if (!str) return '';
  return hasInvisibleCharsRegex.test(str) ? str.replace(invisibleCharsRegex, '') : str;
}

export const escapeRegExp = (s) =>
  s ? (RegExp.escape?.(s) ?? s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) : '';

const fastHandleRegex = /^[@\/]?(?<handle>[a-zA-Z0-9_]{1,15})$/v;

const keywordRegexPattern = /^\/(?<pattern>.+)\/(?<flags>[a-zA-Z]*)$/v;

export function isKeywordRegex(k) {
  return typeof k === 'string' && keywordRegexPattern.test(k);
}

export function compileKeywordRegex(k) {
  const m = typeof k === 'string' && keywordRegexPattern.exec(k);
  return m ? new RegExp(m.groups.pattern, m.groups.flags.replace(/[gy]/gv, '')) : null;
}

const categoryHeaderRegex = /^#(?:\s*\[(?<bracketName>[^\]]+)\]|\s+(?<spaceName>\S+.*))$/v;

function isCategoryHeader(line) {
  return typeof line === 'string' && categoryHeaderRegex.test(line);
}

export function extractCleanScreenName(input) {
  if (!input) return '';
  const simpleMatch = fastHandleRegex.exec(input);
  if (simpleMatch) {
    return simpleMatch.groups.handle.toLowerCase();
  }
  const cleaned = cleanInvisibleChars(input).trim();
  const match = cleaned.match(/(?:^|\/|@)(?<handle>[a-zA-Z0-9_]{1,15})(?:\/|\?|$)/v);
  if (match) return match.groups.handle.toLowerCase();
  return '';
}

export function getLocalDateString(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export const STORAGE_DEFAULTS = {
  keywords: '',
  cloudEnabled: true,
  cloudKeywords: '',
  cloudCategoryToggles: {},
  checkUsername: true,
  onlyComments: true,
  blockSpecialChars: false,
  blockEmoji: false,
  blockGrok: false,
  enabled: true,
  blockedCount: 0,
  blockedHistory: [],
  lastSyncTime: 0,
  syncStatus: '',
  syncError: '',
  cloudETag: '',
  blockedUsersOnX: [],
  historyFilterReason: 'all',
  autoBlockKeywords: [],
  disabledCloudKeywords: [],
  autoBlockQueue: [],
  autoBlockToday: 0,
  autoBlockLastDate: '',
  autoBlockPausedUntil: 0,
  autoBlockBatchCount: 0,
  whitelist: [],
};

export function foldLegacyToggles({
  cloudCategoryToggles = {},
  cloudCategoryKeywords,
  cloudCategoryUsernames,
}) {
  const toggles = { ...cloudCategoryToggles };
  if (cloudCategoryKeywords === false) toggles.常规屏蔽词 ??= false;
  if (cloudCategoryUsernames === false) toggles.用户名 ??= false;
  return toggles;
}

export function getStorageDefaults(...keys) {
  const result = {};
  for (const key of keys) {
    if (Object.hasOwn(STORAGE_DEFAULTS, key)) {
      const v = STORAGE_DEFAULTS[key];
      result[key] = typeof v === 'object' && v ? (Array.isArray(v) ? [] : { ...v }) : v;
    }
  }
  return result;
}

export function parseKeywords(text) {
  if (!text) return [];
  if (Array.isArray(text)) {
    return text.flatMap((item) => parseKeywords(item));
  }
  if (typeof text !== 'string') return [];
  const result = [];
  for (const line of text.split('\n')) {
    const k = cleanInvisibleChars(line).trim();
    if (!k || k === '#' || isCategoryHeader(k)) continue;
    result.push(isKeywordRegex(k) ? k : k.toLowerCase());
  }
  return result;
}

export function parseCategorizedKeywords(text) {
  const result = {};
  if (!text) return result;
  let currentCategory = '常规屏蔽词';
  result[currentCategory] = [];

  for (const line of text.split('\n')) {
    const cleaned = cleanInvisibleChars(line).trim();
    if (!cleaned || cleaned === '#') continue;

    const headerMatch = categoryHeaderRegex.exec(cleaned);
    if (headerMatch) {
      const catName = (headerMatch.groups.bracketName || headerMatch.groups.spaceName || '').trim();
      if (catName) {
        currentCategory = catName;
        result[currentCategory] ??= [];
      }
      continue;
    }

    const item = isKeywordRegex(cleaned) ? cleaned : cleaned.toLowerCase();
    result[currentCategory].push(item);
  }

  if (result.常规屏蔽词.length === 0 && Object.keys(result).length > 1) {
    delete result.常规屏蔽词;
  }

  return result;
}

export async function syncCloudKeywords() {
  const { cloudEnabled, cloudETag } = await browserApi.storage.local.get(
    getStorageDefaults('cloudEnabled', 'cloudETag'),
  );
  if (!cloudEnabled) return false;

  try {
    let response;
    let isCDN = false;
    try {
      response = await fetch(CLOUD_KEYWORDS_API, {
        headers: {
          Accept: 'application/vnd.github.v3.raw',
          ...(cloudETag && { 'If-None-Match': cloudETag }),
        },
        cache: 'no-store',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!response.ok && response.status !== 304)
        throw new Error(`API HTTP Error: ${response.status}`);
    } catch (apiError) {
      console.warn('[x-comment-blocker] API update failed, falling back to CDN:', apiError);
      isCDN = true;
      response = await fetch(`${CLOUD_KEYWORDS_CDN}?t=${Date.now()}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`CDN HTTP Error: ${response.status}`);
    }

    const syncOk = { lastSyncTime: Date.now(), syncStatus: 'ok', syncError: '' };
    if (response.status === 304) {
      await browserApi.storage.local.set(syncOk);
      return true;
    }

    const text = await response.text();
    const storageItems = await browserApi.storage.local.get(
      getStorageDefaults('disabledCloudKeywords', 'autoBlockKeywords', 'keywords'),
    );
    const cloudSet = new Set(parseKeywords(text));
    const userKws = new Set(parseKeywords(storageItems.keywords));

    await browserApi.storage.local.set({
      ...syncOk,
      cloudKeywords: text
        .split('\n')
        .map((line) => cleanInvisibleChars(line).trim())
        .filter(Boolean)
        .join('\n'),
      disabledCloudKeywords: storageItems.disabledCloudKeywords.filter((k) => cloudSet.has(k)),
      autoBlockKeywords: storageItems.autoBlockKeywords.filter(
        (k) => cloudSet.has(k) || userKws.has(k),
      ),
      cloudETag: isCDN ? '' : (response.headers.get('ETag') ?? ''),
    });
    return true;
  } catch (e) {
    await browserApi.storage.local.set({
      syncStatus: 'error',
      syncError: e.name === 'TimeoutError' ? '同步超时，请检查网络' : '网络连接失败',
    });
    return false;
  }
}
