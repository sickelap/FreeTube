import { BrowserWindow } from 'electron'
import { IpcChannels, SyncEvents, MAIN_PROFILE_ID } from '../../constants'
import * as baseHandlers from '../../datastores/handlers/base'

// Lazy-load to avoid hard dependency if user never enables sync
let createClient
try {
  // eslint-disable-next-line n/no-missing-require
  ;({ createClient } = require('webdav'))
} catch (_) {
  // no-op; we'll throw if user enables sync without dependency present
}

/**
 * WebDAV sync module for subscriptions and watch history.
 *
 * Remote layout under `remoteDir`:
 * - history.json => { version: 1, items: HistoryRecord[] }
 * - subscriptions.json => { version: 1, profiles: ProfileSubscriptions[] }
 */

const DEFAULT_REMOTE_DIR = '/freetube'

const state = {
  enabled: false,
  url: '',
  username: '',
  password: '',
  remoteDir: DEFAULT_REMOTE_DIR,
  intervalMinutes: 15,
  timer: /** @type {NodeJS.Timeout | null} */(null),
  syncing: false,
}

function getClientOrThrow() {
  if (!createClient) {
    throw new Error('Missing webdav dependency. Please run: yarn add webdav')
  }
  if (!state.url) {
    throw new Error('WebDAV URL not configured')
  }
  return createClient(state.url, {
    username: state.username || undefined,
    password: state.password || undefined,
  })
}

// Utilities
const delay = (ms) => new Promise((r) => setTimeout(r, ms))

function broadcast(channel, payload) {
  BrowserWindow.getAllWindows().forEach((win) => {
    try {
      if (win?.webContents) {
        win.webContents.send(channel, payload)
      }
    } catch (_) { /* ignore */ }
  })
}

function normalizeDirPath(p) {
  if (!p) return DEFAULT_REMOTE_DIR
  if (!p.startsWith('/')) p = `/${p}`
  // drop trailing slash
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1)
  return p
}

async function ensureRemoteDir(client, dir) {
  try {
    const exists = await client.exists(dir)
    if (!exists) {
      // createDirectory supports recursive in modern webdav package
      try {
        await client.createDirectory(dir, { recursive: true })
      } catch (_) {
        // fallback: try stepwise
        const parts = dir.split('/').filter(Boolean)
        let cur = ''
        for (const part of parts) {
          cur += `/${part}`
          // eslint-disable-next-line no-await-in-loop
          if (!(await client.exists(cur))) {
            // eslint-disable-next-line no-await-in-loop
            await client.createDirectory(cur)
          }
        }
      }
    }
  } catch (err) {
    throw new Error(`Failed to ensure WebDAV directory: ${err}`)
  }
}

async function readJson(client, path, fallback) {
  try {
    const buf = await client.getFileContents(path)
    if (!buf) return fallback
    const txt = Buffer.isBuffer(buf) ? buf.toString('utf8') : (typeof buf === 'string' ? buf : '')
    if (!txt) return fallback
    try {
      return JSON.parse(txt)
    } catch (_) {
      return fallback
    }
  } catch (err) {
    // treat 404 as empty
    return fallback
  }
}

async function writeJson(client, path, data) {
  const contents = Buffer.from(JSON.stringify(data))
  await client.putFileContents(path, contents, { overwrite: true })
}

// Merge logic
function mergeHistory(localItems, remoteItems) {
  /** @type {Map<string, any>} */
  const byId = new Map()
  const add = (it) => {
    const prev = byId.get(it.videoId)
    if (!prev) {
      byId.set(it.videoId, it)
      return
    }
    // Combine fields
    const merged = { ...prev }
    // Use entry with newer timeWatched for recency and fields
    const newer = (it.timeWatched || 0) >= (prev.timeWatched || 0) ? it : prev
    Object.assign(merged, newer)
    // Merge watchProgress conservatively: keep the larger progress
    if (typeof prev.watchProgress === 'number' || typeof it.watchProgress === 'number') {
      merged.watchProgress = Math.max(prev.watchProgress || 0, it.watchProgress || 0)
    }
    // Merge last viewed playlist data if present on either
    for (const k of ['lastViewedPlaylistId', 'lastViewedPlaylistType', 'lastViewedPlaylistItemId']) {
      merged[k] = (newer[k] != null ? newer[k] : (prev[k] != null ? prev[k] : undefined))
    }
    byId.set(it.videoId, merged)
  }
  for (const it of remoteItems || []) add(it)
  for (const it of localItems || []) add(it)
  const merged = Array.from(byId.values())
  merged.sort((a, b) => (b.timeWatched || 0) - (a.timeWatched || 0))
  return merged
}

function mergeSubscriptions(localProfiles, remoteProfiles) {
  /** @type {Map<string, any>} */
  const byProfile = new Map()
  const put = (p) => {
    const existing = byProfile.get(p._id)
    if (!existing) {
      const merged = { ...p, subscriptions: Array.isArray(p.subscriptions) ? [...p.subscriptions] : [] }
      byProfile.set(p._id, merged)
      return
    }
    // Merge subscriptions by channel id
    const map = new Map()
    for (const ch of existing.subscriptions || []) map.set(ch.id, ch)
    for (const ch of p.subscriptions || []) {
      const prev = map.get(ch.id)
      if (!prev) {
        map.set(ch.id, ch)
      } else {
        // Prefer richer metadata if present
        map.set(ch.id, {
          id: ch.id,
          name: ch.name || prev.name || undefined,
          thumbnail: ch.thumbnail || prev.thumbnail || undefined,
        })
      }
    }
    existing.subscriptions = Array.from(map.values())
    // Update name if new profile has a non-empty name
    if (p.name && !existing.name) existing.name = p.name
    // Keep colors from existing
  }
  for (const p of remoteProfiles || []) put(p)
  for (const p of localProfiles || []) put(p)
  return Array.from(byProfile.values())
}

async function loadLocalHistory() {
  const items = await baseHandlers.history.find()
  return items || []
}

async function loadLocalProfiles() {
  const profiles = await baseHandlers.profiles.find()
  return profiles || []
}

function pickMinimalProfile(p) {
  return {
    _id: p._id,
    name: p.name,
    subscriptions: Array.isArray(p.subscriptions) ? p.subscriptions.map(({ id, name, thumbnail }) => ({ id, name, thumbnail })) : []
  }
}

async function applyLocalHistoryOverwrite(mergedHistory) {
  // The DB handler expects full records array
  await baseHandlers.history.overwrite(mergedHistory)
  // Broadcast to renderer windows
  broadcast(IpcChannels.SYNC_HISTORY, { event: SyncEvents.GENERAL.OVERWRITE, data: mergedHistory })
}

async function applyLocalProfilesUpserts(mergedProfiles) {
  // Upsert profiles one by one; only update subscriptions and preserve other fields
  const localProfiles = await loadLocalProfiles()
  const localById = new Map(localProfiles.map(p => [p._id, p]))

  for (const merged of mergedProfiles) {
    const local = localById.get(merged._id)
    if (!local) {
      // Create a minimal profile if missing
      const newProfile = {
        _id: merged._id || MAIN_PROFILE_ID,
        name: merged.name || 'Default',
        bgColor: '#ff0000',
        textColor: '#ffffff',
        subscriptions: merged.subscriptions || []
      }
      // eslint-disable-next-line no-await-in-loop
      await baseHandlers.profiles.upsert(newProfile)
      broadcast(IpcChannels.SYNC_PROFILES, { event: SyncEvents.GENERAL.UPSERT, data: newProfile })
    } else {
      // Update only subscriptions; preserve colors, etc.
      const updated = { ...local, subscriptions: merged.subscriptions || [] }
      // eslint-disable-next-line no-await-in-loop
      await baseHandlers.profiles.upsert(updated)
      broadcast(IpcChannels.SYNC_PROFILES, { event: SyncEvents.GENERAL.UPSERT, data: pickMinimalProfile(updated) })
    }
  }
}

async function fetchWebdavSettingsFromDb() {
  const keys = [
    'webdavEnabled',
    'webdavUrl',
    'webdavUsername',
    'webdavPassword',
    'webdavRemotePath',
    'webdavSyncIntervalMinutes',
  ]
  const results = await Promise.all(keys.map((_id) => baseHandlers.settings._findOne(_id)))
  const map = new Map(results.filter(Boolean).map(({ _id, value }) => [_id, value]))
  return {
    enabled: Boolean(map.get('webdavEnabled')),
    url: map.get('webdavUrl') || '',
    username: map.get('webdavUsername') || '',
    password: map.get('webdavPassword') || '',
    remoteDir: normalizeDirPath(map.get('webdavRemotePath') || DEFAULT_REMOTE_DIR),
    intervalMinutes: Number(map.get('webdavSyncIntervalMinutes') || 15) || 15,
  }
}

async function loadRemoteSnapshots(client, dir) {
  const historyJson = await readJson(client, `${dir}/history.json`, { version: 1, items: [] })
  const subsJson = await readJson(client, `${dir}/subscriptions.json`, { version: 1, profiles: [] })
  return {
    history: Array.isArray(historyJson.items) ? historyJson.items : [],
    profiles: Array.isArray(subsJson.profiles) ? subsJson.profiles : []
  }
}

async function writeRemoteSnapshots(client, dir, historyItems, profileSubs) {
  await writeJson(client, `${dir}/history.json`, { version: 1, items: historyItems })
  const minimalProfiles = profileSubs.map(pickMinimalProfile)
  await writeJson(client, `${dir}/subscriptions.json`, { version: 1, profiles: minimalProfiles })
}

async function doSync() {
  if (!state.enabled || state.syncing) return { ok: false, reason: state.enabled ? 'busy' : 'disabled' }
  state.syncing = true
  try {
    const client = getClientOrThrow()
    await ensureRemoteDir(client, state.remoteDir)

    const localHistory = await loadLocalHistory()
    const localProfiles = await loadLocalProfiles()
    const snapshots = await loadRemoteSnapshots(client, state.remoteDir)

    const mergedHistory = mergeHistory(localHistory, snapshots.history)
    const mergedProfiles = mergeSubscriptions(localProfiles.map(pickMinimalProfile), snapshots.profiles)

    // Apply locally first (win-local updates), then push remote
    await applyLocalHistoryOverwrite(mergedHistory)
    await applyLocalProfilesUpserts(mergedProfiles)

    await writeRemoteSnapshots(client, state.remoteDir, mergedHistory, mergedProfiles)

    return { ok: true }
  } catch (err) {
    return { ok: false, error: String(err) }
  } finally {
    state.syncing = false
  }
}

function clearTimer() {
  if (state.timer) {
    clearInterval(state.timer)
    state.timer = null
  }
}

async function reconfigureFromDb() {
  const cfg = await fetchWebdavSettingsFromDb()
  state.enabled = cfg.enabled
  state.url = cfg.url
  state.username = cfg.username
  state.password = cfg.password
  state.remoteDir = cfg.remoteDir
  state.intervalMinutes = cfg.intervalMinutes

  clearTimer()

  if (state.enabled) {
    // Staggered start to avoid startup spikes
    state.timer = setInterval(() => { doSync().catch(() => {}) }, Math.max(1, state.intervalMinutes) * 60_000)
  }
}

export async function initWebdavSync() {
  await reconfigureFromDb()
}

export async function onSettingChanged(_id, value) {
  switch (_id) {
    case 'webdavEnabled':
    case 'webdavUrl':
    case 'webdavUsername':
    case 'webdavPassword':
    case 'webdavRemotePath':
    case 'webdavSyncIntervalMinutes':
      await reconfigureFromDb()
      break
    default:
      break
  }
}

export async function syncNow() {
  // Small debounce to batch rapid-fire updates
  await delay(100)
  return doSync()
}

export async function testConnection() {
  try {
    const client = getClientOrThrow()
    await ensureRemoteDir(client, state.remoteDir)
    // simple stat to verify access
    await client.stat(state.remoteDir)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: String(err) }
  }
}

