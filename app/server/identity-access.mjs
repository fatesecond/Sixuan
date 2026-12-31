import { randomUUID } from 'node:crypto'
import { need, paginate, text } from './database.mjs'
import { capabilities, getCaps, getUser, endAccess, grant, issue, minutes } from './identity-store.mjs'

function isManager(db, id) {
  const account = getUser(db, id)
  return (
    account?.role === 'admin' &&
    account.status === 'active' &&
    account.mfa &&
    getCaps(db, id).includes('accounts')
  )
}

function requestFor(ctx, id, expected) {
  const entry = ctx.db.prepare('SELECT * FROM access_requests WHERE id=?').get(id)
  if (!entry) ctx.fail(404, '权限申请不存在')
  if (entry.state !== expected || entry.expires_at <= Date.now()) ctx.fail(409, '申请已处理或已过期')
  return entry
}

function checkTarget(ctx, entry, target) {
  if (
    !target ||
    target.id !== entry.target ||
    target.status !== 'active' ||
    target.revision !== entry.target_revision ||
    !isManager(ctx.db, entry.initiator)
  ) {
    ctx.fail(409, '申请人或目标账号的权限已变更，请重新申请')
  }
}

export function ensurePromotion(ctx, id, account) {
  const entry = requestFor(ctx, id, 'enrolling')
  checkTarget(ctx, entry, account)
  if (
    entry.role !== 'admin' ||
    !isManager(ctx.db, entry.approver) ||
    new Set([entry.initiator, entry.approver, account.id]).size !== 3
  ) {
    ctx.fail(403, '授权条件已变更，请重新申请')
  }
  return entry
}

function snapshot(db, user) {
  return { role: user.role, status: user.status, caps: getCaps(db, user.id) }
}

function list(ctx) {
  const { db, url } = ctx
  const { page, limit, offset } = paginate(url)
  const q = text(url.searchParams.get('q'), 100).toLowerCase()
  const filter = "status!='deleted' AND (instr(lower(name),?)>0 OR instr(email,?)>0 OR id=?)"
  const total = db.prepare('SELECT COUNT(*) AS n FROM users WHERE ' + filter).get(q, q, q).n
  const users = db
    .prepare(
      'SELECT id,name,email,role,status FROM users WHERE ' +
        filter +
        ' ORDER BY created_at DESC, id LIMIT ? OFFSET ?',
    )
    .all(q, q, q, limit, offset)
    .map((user) => ({
      id: user.id,
      name: user.name,
      ...snapshot(db, user),
      email: user.email.slice(0, 1) + '***@' + user.email.split('@')[1],
    }))
  const requests = db
    .prepare(
      `SELECT r.id,r.initiator,r.target,r.role,r.caps,r.reason,r.state,r.expires_at,
    t.name AS targetName,i.name AS proposerName FROM access_requests r
    JOIN users t ON r.target=t.id JOIN users i ON r.initiator=i.id
    WHERE r.state IN ('pending','enrolling') AND r.expires_at>? ORDER BY r.created_at DESC LIMIT 100`,
    )
    .all(Date.now())
    .map((row) => ({ ...row, caps: JSON.parse(row.caps) }))
  return { users, total, page, limit, requests }
}

function propose(ctx, target, reason) {
  const { role, caps } = ctx.body
  if (target.id === ctx.user.id) ctx.fail(403, '不能为自己申请权限')
  if (target.status !== 'active') ctx.fail(409, '目标账号尚未激活或已被停用')
  if (
    !['user', 'admin'].includes(role) ||
    !Array.isArray(caps) ||
    caps.some((cap) => !capabilities.includes(cap)) ||
    (role === 'admin' ? !caps.length : caps.length > 0)
  )
    ctx.fail(400, '管理员须指定有效职责，普通用户不应持有职责')
  const desired = [...new Set(caps)].sort()
  const before = snapshot(ctx.db, target)
  if (before.role === role && JSON.stringify(before.caps) === JSON.stringify(desired))
    ctx.fail(400, '权限没有变更')
  const pending = ctx.db
    .prepare(
      `SELECT 1 FROM access_requests WHERE target=? AND state IN ('pending','enrolling')
    AND target_revision=? AND expires_at>?`,
    )
    .get(target.id, target.revision, Date.now())
  if (pending) ctx.fail(409, '该账号已有待处理的权限申请')
  const id = randomUUID()
  const now = Date.now()
  ctx.db
    .prepare(
      `INSERT INTO access_requests(id,initiator,target,target_revision,role,caps,reason,state,created_at,expires_at)
    VALUES (?,?,?,?,?,?,?,'pending',?,?)`,
    )
    .run(
      id,
      ctx.user.id,
      target.id,
      target.revision,
      role,
      JSON.stringify(desired),
      reason,
      now,
      now + minutes(1440),
    )
  ctx.audit('grants.propose', target.id, before, { id, role, caps: desired }, reason)
  return { id, state: 'pending' }
}

function decide(ctx, reason) {
  const { db, body, user } = ctx
  const entry = requestFor(ctx, text(body.id, 64, true), 'pending')
  if (entry.initiator === user.id || entry.target === user.id) ctx.fail(403, '须由独立的账号管理员复核')
  if (typeof body.approve !== 'boolean') ctx.fail(400, '请选择批准或退回')
  const target = getUser(db, entry.target)
  const before = snapshot(db, target)
  const desired = JSON.parse(entry.caps)
  let state = 'rejected'
  if (body.approve) {
    checkTarget(ctx, entry, target)
    if (target.role === 'user' && entry.role === 'admin') {
      // Approval alone cannot turn a password-only session into an admin session.
      state = 'enrolling'
      issue(db, ctx.config, target, 'invite', entry.id)
    } else {
      if (before.caps.includes('accounts') && !desired.includes('accounts')) {
        const count = db
          .prepare(
            `SELECT COUNT(*) AS n FROM users u JOIN user_caps c ON u.id=c.user_id
          WHERE u.role='admin' AND u.status='active' AND u.mfa IS NOT NULL AND c.cap='accounts'`,
          )
          .get().n
        if (count <= 1) ctx.fail(409, '必须保留至少一名有效的账号管理员')
      }
      state = 'applied'
      endAccess(db, target.id)
      grant(db, target.id, desired)
      db.prepare(
        `UPDATE users SET role=?,revision=revision+1,
        mfa=CASE WHEN ?='admin' THEN mfa ELSE NULL END WHERE id=?`,
      ).run(entry.role, entry.role, target.id)
      db.prepare(
        `UPDATE access_requests SET state='cancelled'
        WHERE (initiator=? OR approver=?) AND state IN ('pending','enrolling')`,
      ).run(target.id, target.id)
    }
  }
  const now = Date.now()
  db.prepare('UPDATE access_requests SET state=?,approver=?,decided_at=?,expires_at=? WHERE id=?').run(
    state,
    user.id,
    now,
    now + minutes(1440),
    entry.id,
  )
  ctx.audit(
    'grants.' + state,
    target.id,
    before,
    { id: entry.id, state, role: entry.role, caps: desired },
    reason,
  )
  return { id: entry.id, state }
}

export function handleAccounts(ctx) {
  need(ctx, 'accounts')
  const { path, db, body, method } = ctx
  if (method === 'GET' && path === '/api/account/admin/users') {
    ctx.send(list(ctx))
    return true
  }
  if (method !== 'POST') return false
  ctx.recent()
  const reason = text(body.reason, 300, true)
  const result = ctx.tx(() => {
    if (!isManager(db, ctx.user.id)) ctx.fail(403, '账号管理权限已失效')
    if (path === '/api/account/admin/decide') return decide(ctx, reason)
    const target = getUser(db, text(body.targetId, 64, true))
    if (!target || target.status === 'deleted') ctx.fail(404, '账号不存在')
    if (path === '/api/account/admin/propose') return propose(ctx, target, reason)
    if (path !== '/api/account/admin/status') ctx.fail(404, '无此操作')
    if (target.role !== 'user') ctx.fail(403, '不能直接变更管理员状态')
    const action = body.action
    if (!['enable', 'disable', 'revoke', 'verify'].includes(action)) ctx.fail(400, '请选择账号操作')
    if (action === 'verify') {
      if (target.status !== 'pending') ctx.fail(409, '该账号不处于待验证状态')
      db.prepare(
        "UPDATE users SET status='active',verified_at=COALESCE(verified_at,?),revision=revision+1 WHERE id=?",
      ).run(Date.now(), target.id)
      endAccess(db, target.id)
      ctx.audit('account.verify', target.id, { status: target.status }, { status: 'active' }, reason)
      return { ok: true }
    }
    if (!['active', 'disabled'].includes(target.status)) ctx.fail(409, '该账号尚未验证')
    const status = action === 'enable' ? 'active' : action === 'disable' ? 'disabled' : target.status
    db.prepare('UPDATE users SET status=?,revision=revision+1 WHERE id=?').run(status, target.id)
    endAccess(db, target.id)
    db.prepare(
      "UPDATE access_requests SET state='cancelled' WHERE target=? AND state IN ('pending','enrolling')",
    ).run(target.id)
    ctx.audit('account.' + action, target.id, { status: target.status }, { status }, reason)
    return { ok: true }
  })
  ctx.send(result)
  return true
}
