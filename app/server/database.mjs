import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

export const now = () => new Date().toISOString()
export const uid = () => randomUUID()
export function fail(status, message, code) {
  throw Object.assign(new Error(message), { status, code })
}
export function check(ok, message, status = 400) {
  if (!ok) fail(status, message)
}
export function text(value, max, required = false) {
  if (typeof value !== 'string') {
    check(value == null, '请填写文本')
    value = ''
  }
  const s = value.trim()
  check(!required || s, '请补齐必填项')
  check(s.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(s), '字段过长或包含控制字符')
  return s
}
export function can(ctx, cap) {
  return ctx.user?.role === 'admin' && ctx.user.caps.includes(cap)
}
export function importEditor(ctx) {
  return (
    can(ctx, 'edit') &&
    ctx.db.prepare("SELECT value FROM identity_settings WHERE key='import-editor'").get()?.value ===
      ctx.user.id
  )
}
export function need(ctx, ...caps) {
  if (!ctx.user) fail(401, '请登录')
  if (caps.length && !caps.some((c) => can(ctx, c))) fail(403, '没有相应权限')
}
export function paginate(url, max = 60) {
  const page = Number(url.searchParams.get('page') || 1),
    limit = Number(url.searchParams.get('limit') || 24)
  check(
    Number.isSafeInteger(page) && page > 0 && page < 1000000 && Number.isSafeInteger(limit) && limit > 0,
    '分页参数无效',
  )
  return { page, limit: Math.min(limit, max), offset: (page - 1) * Math.min(limit, max) }
}
export function atomic(db, fn) {
  if (db.isTransaction) return fn()
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    if (result?.then) throw new TypeError('transactions must be synchronous')
    db.exec('COMMIT')
    return result
  } catch (e) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw e
  }
}

export function openDatabase(root) {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(root, 'site.sqlite'), { timeout: 3000 })
  db.exec(
    'PRAGMA busy_timeout=3000;PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;PRAGMA wal_autocheckpoint=800;PRAGMA foreign_keys=ON;PRAGMA trusted_schema=OFF;',
  )
  if (db.prepare('PRAGMA user_version').get().user_version > 1)
    throw Error('数据库版本高于当前程序支持的版本')
  atomic(db, () =>
    db.exec(`
    CREATE TABLE IF NOT EXISTS works(
      id TEXT PRIMARY KEY,legacy_id TEXT UNIQUE,legacy_time TEXT,position INTEGER,
      state TEXT NOT NULL DEFAULT 'unpublished' CHECK(state IN ('unpublished','online','offline','archived')),
      live_id TEXT,head_id TEXT,revision INTEGER DEFAULT 1,first_published TEXT,
      generation INTEGER NOT NULL DEFAULT 0,updated TEXT NOT NULL,
      CHECK(state!='online' OR (live_id IS NOT NULL AND first_published IS NOT NULL))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS versions(
      id TEXT PRIMARY KEY,work_id TEXT NOT NULL REFERENCES works(id),number INTEGER NOT NULL,base_generation INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('draft','submitted','approved','returned','withdrawn','published','superseded')),
      data TEXT NOT NULL,editor TEXT,contributors TEXT NOT NULL DEFAULT '[]',submitted_by TEXT,approved_by TEXT,
      render_key TEXT,digest TEXT,note TEXT NOT NULL DEFAULT '',updated TEXT NOT NULL,UNIQUE(work_id,number)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS version_queue ON versions(status,updated);
    CREATE TRIGGER IF NOT EXISTS protect_frozen BEFORE UPDATE OF data,editor,contributors,submitted_by ON versions
      WHEN OLD.status!='draft' BEGIN SELECT RAISE(ABORT,'immutable version'); END;
    CREATE TABLE IF NOT EXISTS assets(
      id TEXT PRIMARY KEY,object_key TEXT NOT NULL,hash TEXT NOT NULL,name TEXT NOT NULL,width INTEGER NOT NULL,height INTEGER NOT NULL,
      owner TEXT,rights TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1,ready INTEGER NOT NULL DEFAULT 0,until TEXT,created TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS asset_expiry ON assets(ready,until);
    CREATE TABLE IF NOT EXISTS asset_refs(version_id TEXT REFERENCES versions(id),asset_id TEXT REFERENCES assets(id),
      purpose TEXT CHECK(purpose IN ('cover','backdrop')),PRIMARY KEY(version_id,purpose)) STRICT;
    CREATE INDEX IF NOT EXISTS ref_ids ON asset_refs(asset_id);
    CREATE TABLE IF NOT EXISTS published(
      id TEXT PRIMARY KEY REFERENCES works(id),version_id TEXT NOT NULL UNIQUE REFERENCES versions(id),doc TEXT NOT NULL,
      query_text TEXT NOT NULL,category TEXT NOT NULL,year INTEGER NOT NULL,score INTEGER NOT NULL,sort_title TEXT NOT NULL,
      first_published TEXT NOT NULL,featured INTEGER NOT NULL,feature_order INTEGER NOT NULL,
      cover_id TEXT NOT NULL REFERENCES assets(id),backdrop_id TEXT REFERENCES assets(id),cover_until TEXT NOT NULL,backdrop_until TEXT,render_key TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS pub_score ON published(score DESC,first_published DESC,id);
    CREATE INDEX IF NOT EXISTS pub_first ON published(first_published DESC,id);
    CREATE INDEX IF NOT EXISTS pub_category ON published(category,year,score);
    CREATE INDEX IF NOT EXISTS pub_year ON published(year);
    CREATE TABLE IF NOT EXISTS version_tags(version_id TEXT REFERENCES versions(id),label TEXT,PRIMARY KEY(version_id,label)) STRICT;
    CREATE INDEX IF NOT EXISTS tag_index ON version_tags(label,version_id);
    CREATE TABLE IF NOT EXISTS favorites(user_id TEXT,work_id TEXT REFERENCES works(id),created_at TEXT NOT NULL,PRIMARY KEY(user_id,work_id)) STRICT;
    CREATE INDEX IF NOT EXISTS saved_order ON favorites(user_id,created_at DESC);
    CREATE TABLE IF NOT EXISTS audit(
      id INTEGER PRIMARY KEY,actor TEXT NOT NULL,action TEXT NOT NULL,target TEXT NOT NULL,at TEXT NOT NULL,
      reason TEXT NOT NULL,request_id TEXT NOT NULL,before_json TEXT,after_json TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS audit_target ON audit(target,id DESC);
    CREATE TRIGGER IF NOT EXISTS no_audit_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT,'append only'); END;
    CREATE TRIGGER IF NOT EXISTS no_audit_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT,'append only'); END;
    CREATE TABLE IF NOT EXISTS command_keys(id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,result TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS complaints(id TEXT PRIMARY KEY,work_id TEXT,message TEXT,contact TEXT,status TEXT,at TEXT,decision TEXT) STRICT;
    CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,kind TEXT NOT NULL,payload TEXT NOT NULL,at TEXT NOT NULL,attempts INTEGER DEFAULT 0,
      completed TEXT, last_error TEXT) STRICT;
    CREATE TABLE IF NOT EXISTS migration(source TEXT PRIMARY KEY,hash TEXT NOT NULL,target TEXT NOT NULL,kind TEXT,report TEXT,at TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS migration_issues(source TEXT PRIMARY KEY,reason TEXT NOT NULL,at TEXT NOT NULL) STRICT;
    PRAGMA user_version=1;
  `),
  )
  return db
}
function scrub(v) {
  if (typeof v === 'string')
    return v
      .replace(/[^\s@]+@[^\s@]+/g, '[邮箱]')
      .replace(/https?:\/\/[^\s]+/g, '[链接]')
      .slice(0, 1000)
  if (Array.isArray(v)) return v.slice(0, 50).map(scrub)
  if (v && typeof v === 'object')
    return Object.fromEntries(
      Object.entries(v)
        .filter(
          ([k]) => !/pass|secret|otp|email|evidence|cookie|token|credential|code|session|contact/i.test(k),
        )
        .map(([k, s]) => [k, scrub(s)]),
    )
  return v ?? null
}
export function audit(ctx, action, target, before, after, reason = '') {
  ctx.db
    .prepare(
      'INSERT INTO audit(actor,action,target,at,reason,request_id,before_json,after_json) VALUES (?,?,?,?,?,?,?,?)',
    )
    .run(
      ctx.user?.id || ctx.actor || 'system',
      action,
      scrub(String(target)),
      now(),
      scrub(String(reason || '')),
      ctx.requestId || uid(),
      JSON.stringify(scrub(before)),
      JSON.stringify(scrub(after)),
    )
}
export function enqueue(db, id, kind, payload) {
  db.prepare('INSERT OR IGNORE INTO jobs(id,kind,payload,at) VALUES(?,?,?,?)').run(
    id,
    kind,
    JSON.stringify(payload),
    now(),
  )
}
