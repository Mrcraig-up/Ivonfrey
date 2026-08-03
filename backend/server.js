// IVONFREY — Stock & Till backend
// Real server + Postgres database (works with any Postgres, including free hosts like Neon).
const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
const crypto = require('crypto');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '..', 'frontend')));

const connectionString = process.env.DATABASE_URL || 'postgres://postgres:testpass@localhost:5432/ivonfrey_test';
const isLocal = /localhost|127\.0\.0\.1/.test(connectionString);
const pool = new Pool({ connectionString, ssl: isLocal ? false : { rejectUnauthorized: false } });

// Small helpers so the rest of the file can stay close to plain SQL, using
// "?" placeholders like before — translated to Postgres's $1,$2... here.
function toPg(sql) { let i = 0; return sql.replace(/\?/g, () => '$' + (++i)); }
async function dbRun(sql, params = []) { return pool.query(toPg(sql), params); }
async function dbGet(sql, params = []) { const r = await pool.query(toPg(sql), params); return r.rows[0]; }
async function dbAll(sql, params = []) { const r = await pool.query(toPg(sql), params); return r.rows; }
const uid = (p) => p + '_' + crypto.randomBytes(4).toString('hex');

/* ---------------- SCHEMA + SEED ---------------- */
async function setup() {
  await dbRun(`
    CREATE TABLE IF NOT EXISTS branches(
      id TEXT PRIMARY KEY, name TEXT NOT NULL, location TEXT, client_ref TEXT UNIQUE
    );
    CREATE TABLE IF NOT EXISTS employees(
      id TEXT PRIMARY KEY, work_id TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
      role TEXT NOT NULL, branch_id TEXT NOT NULL, client_ref TEXT UNIQUE
    );
    CREATE TABLE IF NOT EXISTS products(
      id TEXT PRIMARY KEY, sku TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
      category TEXT NOT NULL, unit TEXT NOT NULL,
      price REAL NOT NULL, cost REAL NOT NULL, reorder_level REAL NOT NULL, client_ref TEXT UNIQUE
    );
    CREATE TABLE IF NOT EXISTS stock(
      branch_id TEXT NOT NULL, product_id TEXT NOT NULL, qty REAL NOT NULL DEFAULT 0,
      PRIMARY KEY(branch_id, product_id)
    );
    CREATE TABLE IF NOT EXISTS sales(
      id TEXT PRIMARY KEY, seq TEXT NOT NULL, branch_id TEXT NOT NULL, employee_id TEXT NOT NULL,
      total REAL NOT NULL, timestamp BIGINT NOT NULL, client_ref TEXT UNIQUE
    );
    CREATE TABLE IF NOT EXISTS sale_items(
      id SERIAL PRIMARY KEY, sale_id TEXT NOT NULL, product_id TEXT NOT NULL,
      qty REAL NOT NULL, price REAL NOT NULL
    );
    CREATE TABLE IF NOT EXISTS stock_requests(
      id TEXT PRIMARY KEY, branch_id TEXT NOT NULL, product_id TEXT NOT NULL,
      qty REAL NOT NULL, type TEXT NOT NULL, reason TEXT,
      requested_by TEXT NOT NULL, requested_at BIGINT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      confirmed_by TEXT, confirmed_at BIGINT, client_ref TEXT UNIQUE
    );
    CREATE TABLE IF NOT EXISTS audit_log(
      id TEXT PRIMARY KEY, timestamp BIGINT NOT NULL, branch_id TEXT,
      employee_id TEXT, action TEXT NOT NULL, details TEXT
    );
    CREATE TABLE IF NOT EXISTS counters(
      name TEXT PRIMARY KEY, value INTEGER NOT NULL
    );
  `);

  const { c: branchCount } = await dbGet('SELECT COUNT(*)::int c FROM branches');
  if (branchCount === 0) {
    const b1 = uid('br');
    const admin = uid('emp'), m1 = uid('emp'), c1 = uid('emp'), c2 = uid('emp');

    await dbRun('INSERT INTO branches(id,name,location) VALUES (?,?,?)', [b1, 'Mutoko (Head Office)', 'Mutoko Growth Point, Mashonaland East']);

    await dbRun('INSERT INTO employees(id,work_id,name,role,branch_id) VALUES (?,?,?,?,?)', [admin, 'ADM-001', 'System Administrator', 'Administrator', 'ALL']);
    await dbRun('INSERT INTO employees(id,work_id,name,role,branch_id) VALUES (?,?,?,?,?)', [m1, 'IVF-001', 'Craig Munashe', 'Manager', b1]);
    await dbRun('INSERT INTO employees(id,work_id,name,role,branch_id) VALUES (?,?,?,?,?)', [c1, 'IVF-002', 'Rutendo Chikara', 'Cashier', b1]);
    await dbRun('INSERT INTO employees(id,work_id,name,role,branch_id) VALUES (?,?,?,?,?)', [c2, 'IVF-003', 'Blessing Ndlovu', 'Cashier', b1]);

    const seedProducts = [
      ['CHM-001','Roundup Herbicide','Chemicals','L',28.00,19.00,10],
      ['CHM-002','Chlorine Granules','Chemicals','kg',4.20,3.05,25],
      ['CHM-003','Liquid Chlorine (Bulk)','Chemicals','L',2.80,1.90,60],
      ['FRT-001','NPK Compound D','Fertilisers','kg',1.60,1.15,150],
      ['FRT-002','Urea 46%','Fertilisers','kg',1.75,1.25,150],
      ['FRT-003','Foliar Feed Concentrate','Fertilisers','ml',0.06,0.04,4000],
      ['PMP-001','1HP Submersible Water Pump','Water Pumps','unit',165.00,120.00,4],
      ['PMP-002','Surface Jet Pump 0.5HP','Water Pumps','unit',95.00,68.00,4],
      ['PIP-001','Class B Pipe 3/4in x6m','Pipes & Fittings','length',8.50,5.80,40],
      ['PIP-002','PVC Elbow 3/4in','Pipes & Fittings','piece',0.60,0.35,200],
      ['PIP-003','HDPE Pipe 1in Coil 50m','Pipes & Fittings','coil',55.00,40.00,10],
      ['TL-001','Claw Hammer 16oz','Tools','piece',9.50,6.00,20],
      ['EL-001','2.5mm Twin and Earth Cable','Electrical','roll',48.00,35.00,8],
      ['PT-001','PVA Paint White','Paints','L',1.60,1.15,200],
    ];
    // Product catalogue is a starting template; stock quantities start at zero so the
    // branch builds up real counts via the Add/Confirm workflow.
    for (const row of seedProducts) {
      const id = uid('prod');
      await dbRun('INSERT INTO products(id,sku,name,category,unit,price,cost,reorder_level) VALUES (?,?,?,?,?,?,?,?)', [id, ...row]);
      await dbRun('INSERT INTO stock(branch_id,product_id,qty) VALUES (?,?,0)', [b1, id]);
    }
    await dbRun('INSERT INTO counters(name,value) VALUES (?,?)', ['receipt_seq', 0]);
    console.log('Database seeded.');
  }
  const seqExists = await dbGet('SELECT 1 FROM counters WHERE name=?', ['receipt_seq']);
  if (!seqExists) await dbRun('INSERT INTO counters(name,value) VALUES (?,?)', ['receipt_seq', 0]);
}

async function logAudit({ branchId, employeeId, action, details }) {
  await dbRun('INSERT INTO audit_log(id,timestamp,branch_id,employee_id,action,details) VALUES (?,?,?,?,?,?)',
    [uid('aud'), Date.now(), branchId || null, employeeId || null, action, details || '']);
}
async function nextWorkId() {
  const rows = await dbAll('SELECT work_id FROM employees');
  let max = 0;
  rows.forEach(r => { const m = r.work_id.match(/(\d+)$/); if (m) max = Math.max(max, parseInt(m[1], 10)); });
  return 'IVF-' + String(max + 1).padStart(3, '0');
}
function toEmpDTO(e) { return { id: e.id, workId: e.work_id, name: e.name, role: e.role, branchId: e.branch_id }; }

// Wrap async route handlers so thrown/rejected errors become clean 500s instead of crashing the process.
const h = (fn) => (req, res) => fn(req, res).catch((e) => { console.error(e); res.status(500).json({ error: 'Server error.' }); });

/* ---------------- AUTH ---------------- */
app.post('/api/auth/login', h(async (req, res) => {
  const { workId, name } = req.body || {};
  if (!workId || !name) return res.status(400).json({ error: 'Work ID and Name are required.' });
  const emp = await dbGet('SELECT * FROM employees WHERE LOWER(work_id)=LOWER(?) AND LOWER(name)=LOWER(?)', [workId.trim(), name.trim()]);
  if (!emp) return res.status(401).json({ error: "Work ID and Name don't match our records." });
  await logAudit({ branchId: emp.branch_id === 'ALL' ? null : emp.branch_id, employeeId: emp.id, action: 'Log in', details: `${emp.name} (${emp.work_id}) logged in` });
  res.json({ employee: toEmpDTO(emp) });
}));
app.post('/api/auth/logout', h(async (req, res) => {
  const { employeeId, branchId } = req.body || {};
  const emp = await dbGet('SELECT * FROM employees WHERE id=?', [employeeId]);
  if (emp) await logAudit({ branchId, employeeId, action: 'Log out', details: `${emp.name} (${emp.work_id}) logged out` });
  res.json({ ok: true });
}));

/* ---------------- BRANCHES ---------------- */
app.get('/api/branches', h(async (req, res) => {
  const rows = await dbAll('SELECT * FROM branches');
  res.json(rows.map(b => ({ id: b.id, name: b.name, location: b.location })));
}));
app.post('/api/branches', h(async (req, res) => {
  const { name, location, actorId, clientRef } = req.body || {};
  if (!name) return res.status(400).json({ error: 'Branch name is required.' });
  if (clientRef) {
    const existing = await dbGet('SELECT * FROM branches WHERE client_ref=?', [clientRef]);
    if (existing) return res.json({ id: existing.id, name: existing.name, location: existing.location });
  }
  const actor = await dbGet('SELECT * FROM employees WHERE id=?', [actorId]);
  if (!actor || actor.role !== 'Administrator') return res.status(403).json({ error: 'Only the Administrator can add branches.' });
  const id = uid('br');
  await dbRun('INSERT INTO branches(id,name,location,client_ref) VALUES (?,?,?,?)', [id, name, location || '', clientRef || null]);
  const products = await dbAll('SELECT id FROM products');
  for (const p of products) await dbRun('INSERT INTO stock(branch_id,product_id,qty) VALUES (?,?,0)', [id, p.id]);
  await logAudit({ branchId: id, employeeId: actorId, action: 'Add branch', details: `${name} (${location || '—'}) added` });
  res.json({ id, name, location });
}));
app.delete('/api/branches/:id', h(async (req, res) => {
  const { actorId } = req.body || {};
  const actor = await dbGet('SELECT * FROM employees WHERE id=?', [actorId]);
  if (!actor || actor.role !== 'Administrator') return res.status(403).json({ error: 'Only the Administrator can remove branches.' });
  const branch = await dbGet('SELECT * FROM branches WHERE id=?', [req.params.id]);
  if (!branch) return res.status(404).json({ error: 'Not found.' });
  const { c: branchCount } = await dbGet('SELECT COUNT(*)::int c FROM branches');
  if (branchCount <= 1) return res.status(400).json({ error: 'Cannot remove the only remaining branch.' });
  const { c: empCount } = await dbGet('SELECT COUNT(*)::int c FROM employees WHERE branch_id=?', [branch.id]);
  if (empCount > 0) return res.status(400).json({ error: `${branch.name} still has ${empCount} employee(s) assigned. Reassign or remove them first.` });
  const stockRows = await dbAll('SELECT qty FROM stock WHERE branch_id=? AND qty>0', [branch.id]);
  if (stockRows.length > 0) return res.status(400).json({ error: `${branch.name} still has stock on hand. Zero it out (remove/transfer stock) before removing the branch.` });
  await dbRun('DELETE FROM stock WHERE branch_id=?', [branch.id]);
  await dbRun('DELETE FROM branches WHERE id=?', [branch.id]);
  await logAudit({ branchId: null, employeeId: actorId, action: 'Remove branch', details: `${branch.name} (${branch.location || '—'}) removed` });
  res.json({ ok: true });
}));

/* ---------------- EMPLOYEES ---------------- */
app.get('/api/employees', h(async (req, res) => {
  const rows = await dbAll('SELECT * FROM employees');
  res.json(rows.map(toEmpDTO));
}));
app.post('/api/employees', h(async (req, res) => {
  const { name, workId, role, branchId, actorId, clientRef } = req.body || {};
  if (clientRef) {
    const existing = await dbGet('SELECT * FROM employees WHERE client_ref=?', [clientRef]);
    if (existing) return res.json(toEmpDTO(existing));
  }
  const actor = await dbGet('SELECT * FROM employees WHERE id=?', [actorId]);
  if (!actor || (actor.role !== 'Administrator' && actor.role !== 'Manager')) {
    return res.status(403).json({ error: 'Only Administrators and Managers can add employees.' });
  }
  if (!name || !workId || !role || !branchId) return res.status(400).json({ error: 'Missing fields.' });
  if (actor.role === 'Manager' && branchId !== actor.branch_id) {
    return res.status(403).json({ error: 'Managers can only add employees to their own branch.' });
  }
  if (role === 'Administrator' && actor.role !== 'Administrator') {
    return res.status(403).json({ error: 'Only an Administrator can create another Administrator.' });
  }
  const exists = await dbGet('SELECT 1 FROM employees WHERE LOWER(work_id)=LOWER(?)', [workId]);
  if (exists) return res.status(409).json({ error: 'That Work ID is already assigned to another employee.' });
  const id = uid('emp');
  await dbRun('INSERT INTO employees(id,work_id,name,role,branch_id,client_ref) VALUES (?,?,?,?,?,?)', [id, workId, name, role, branchId, clientRef || null]);
  await logAudit({ branchId, employeeId: actorId, action: 'Add employee', details: `${name} (${workId}, ${role}) added` });
  res.json(toEmpDTO({ id, work_id: workId, name, role, branch_id: branchId }));
}));
app.get('/api/employees/next-work-id', h(async (req, res) => res.json({ workId: await nextWorkId() })));
app.delete('/api/employees/:id', h(async (req, res) => {
  const { actorId } = req.body || {};
  const actor = await dbGet('SELECT * FROM employees WHERE id=?', [actorId]);
  const target = await dbGet('SELECT * FROM employees WHERE id=?', [req.params.id]);
  if (!actor || !target) return res.status(404).json({ error: 'Not found.' });
  if (actor.role !== 'Administrator' && actor.role !== 'Manager') return res.status(403).json({ error: 'Not permitted.' });
  if (target.role === 'Administrator') return res.status(403).json({ error: 'Cannot remove an Administrator.' });
  if (target.id === actor.id) return res.status(400).json({ error: 'You cannot remove yourself.' });
  await dbRun('DELETE FROM employees WHERE id=?', [target.id]);
  await logAudit({ branchId: target.branch_id, employeeId: actorId, action: 'Remove employee', details: `${target.name} (${target.work_id}) removed` });
  res.json({ ok: true });
}));

/* ---------------- PRODUCTS ---------------- */
app.get('/api/products', h(async (req, res) => {
  const rows = await dbAll('SELECT * FROM products');
  res.json(rows.map(p => ({ id: p.id, sku: p.sku, name: p.name, category: p.category, unit: p.unit, price: p.price, cost: p.cost, reorderLevel: p.reorder_level })));
}));
app.post('/api/products', h(async (req, res) => {
  const { sku, name, category, unit, price, cost, reorderLevel, openingStock, branchId, actorId, clientRef } = req.body || {};
  if (clientRef) {
    const existing = await dbGet('SELECT * FROM products WHERE client_ref=?', [clientRef]);
    if (existing) return res.json({ id: existing.id, sku: existing.sku, name: existing.name, category: existing.category, unit: existing.unit, price: existing.price, cost: existing.cost, reorderLevel: existing.reorder_level });
  }
  if (!sku || !name || !category || !unit) return res.status(400).json({ error: 'Missing fields.' });
  const exists = await dbGet('SELECT 1 FROM products WHERE LOWER(sku)=LOWER(?)', [sku]);
  if (exists) return res.status(409).json({ error: 'That SKU already exists.' });
  const id = uid('prod');
  await dbRun('INSERT INTO products(id,sku,name,category,unit,price,cost,reorder_level,client_ref) VALUES (?,?,?,?,?,?,?,?,?)',
    [id, sku, name, category, unit, price || 0, cost || 0, reorderLevel || 0, clientRef || null]);
  const branches = await dbAll('SELECT id FROM branches');
  for (const b of branches) await dbRun('INSERT INTO stock(branch_id,product_id,qty) VALUES (?,?,?)', [b.id, id, b.id === branchId ? (openingStock || 0) : 0]);
  await logAudit({ branchId, employeeId: actorId, action: 'Add product', details: `${name} (${sku}) added, opening stock ${openingStock || 0} ${unit}` });
  res.json({ id, sku, name, category, unit, price, cost, reorderLevel });
}));
app.put('/api/products/:id', h(async (req, res) => {
  const { sku, name, category, unit, price, cost, reorderLevel, actorId, branchId } = req.body || {};
  const p = await dbGet('SELECT * FROM products WHERE id=?', [req.params.id]);
  if (!p) return res.status(404).json({ error: 'Not found.' });
  await dbRun('UPDATE products SET sku=?,name=?,category=?,unit=?,price=?,cost=?,reorder_level=? WHERE id=?', [sku, name, category, unit, price, cost, reorderLevel, p.id]);
  await logAudit({ branchId, employeeId: actorId, action: 'Edit product', details: `${name} (${sku}) updated` });
  res.json({ ok: true });
}));
app.delete('/api/products/:id', h(async (req, res) => {
  const { actorId, branchId } = req.body || {};
  const p = await dbGet('SELECT * FROM products WHERE id=?', [req.params.id]);
  if (!p) return res.status(404).json({ error: 'Not found.' });
  await dbRun('DELETE FROM products WHERE id=?', [p.id]);
  await dbRun('DELETE FROM stock WHERE product_id=?', [p.id]);
  await logAudit({ branchId, employeeId: actorId, action: 'Delete product', details: `${p.name} (${p.sku}) removed from catalogue` });
  res.json({ ok: true });
}));

/* ---------------- STOCK ---------------- */
app.get('/api/stock', h(async (req, res) => {
  const { branchId } = req.query;
  if (!branchId) return res.status(400).json({ error: 'branchId required.' });
  const rows = await dbAll('SELECT product_id, qty FROM stock WHERE branch_id=?', [branchId]);
  const map = {}; rows.forEach(r => { map[r.product_id] = Number(r.qty); });
  res.json(map);
}));

/* ---------------- STOCK REQUESTS (add/confirm workflow) ---------------- */
app.get('/api/stock-requests', h(async (req, res) => {
  const { branchId, all } = req.query;
  const rows = all === '1'
    ? await dbAll('SELECT * FROM stock_requests ORDER BY requested_at DESC LIMIT 200')
    : await dbAll('SELECT * FROM stock_requests WHERE branch_id=? ORDER BY requested_at DESC LIMIT 200', [branchId]);
  res.json(rows.map(r => ({ id: r.id, branchId: r.branch_id, productId: r.product_id, qty: r.qty, type: r.type, reason: r.reason,
    requestedBy: r.requested_by, requestedAt: Number(r.requested_at), status: r.status, confirmedBy: r.confirmed_by, confirmedAt: r.confirmed_at ? Number(r.confirmed_at) : null })));
}));
app.post('/api/stock-requests', h(async (req, res) => {
  const { branchId, productId, qty, type, reason, actorId, clientRef } = req.body || {};
  if (clientRef) {
    const existing = await dbGet('SELECT * FROM stock_requests WHERE client_ref=?', [clientRef]);
    if (existing) return res.json({ id: existing.id, status: existing.status });
  }
  if (!branchId || !productId || !qty || !type) return res.status(400).json({ error: 'Missing fields.' });
  const p = await dbGet('SELECT * FROM products WHERE id=?', [productId]);
  const id = uid('req');
  await dbRun(`INSERT INTO stock_requests(id,branch_id,product_id,qty,type,reason,requested_by,requested_at,status,client_ref) VALUES (?,?,?,?,?,?,?,?,'pending',?)`,
    [id, branchId, productId, qty, type, reason || '—', actorId, Date.now(), clientRef || null]);
  await logAudit({ branchId, employeeId: actorId, action: 'Stock entry submitted', details: `${p ? p.name : productId}: ${type} ${qty} ${p ? p.unit : ''} — ${reason || '—'} (awaiting confirmation)` });
  res.json({ id, status: 'pending' });
}));
app.post('/api/stock-requests/:id/confirm', h(async (req, res) => {
  const { actorId } = req.body || {};
  const r = await dbGet('SELECT * FROM stock_requests WHERE id=?', [req.params.id]);
  if (!r) return res.status(404).json({ error: 'Not found.' });
  if (r.status !== 'pending') return res.status(400).json({ error: 'Already resolved.' });
  if (r.requested_by === actorId) return res.status(403).json({ error: 'A different employee must confirm this entry.' });
  const p = await dbGet('SELECT * FROM products WHERE id=?', [r.product_id]);
  const cur = await dbGet('SELECT qty FROM stock WHERE branch_id=? AND product_id=?', [r.branch_id, r.product_id]);
  const before = cur ? Number(cur.qty) : 0;
  const after = r.type === 'add' ? before + Number(r.qty) : Math.max(0, before - Number(r.qty));
  if (cur) await dbRun('UPDATE stock SET qty=? WHERE branch_id=? AND product_id=?', [after, r.branch_id, r.product_id]);
  else await dbRun('INSERT INTO stock(branch_id,product_id,qty) VALUES (?,?,?)', [r.branch_id, r.product_id, after]);
  await dbRun("UPDATE stock_requests SET status='confirmed', confirmed_by=?, confirmed_at=? WHERE id=?", [actorId, Date.now(), r.id]);
  await logAudit({ branchId: r.branch_id, employeeId: actorId, action: 'Stock confirmed', details: `${p.name}: ${before} → ${after} ${p.unit} (${r.type} ${r.qty})` });
  res.json({ ok: true, before, after });
}));
app.post('/api/stock-requests/:id/reject', h(async (req, res) => {
  const { actorId } = req.body || {};
  const r = await dbGet('SELECT * FROM stock_requests WHERE id=?', [req.params.id]);
  if (!r) return res.status(404).json({ error: 'Not found.' });
  if (r.status !== 'pending') return res.status(400).json({ error: 'Already resolved.' });
  const isOwner = r.requested_by === actorId;
  const p = await dbGet('SELECT * FROM products WHERE id=?', [r.product_id]);
  await dbRun("UPDATE stock_requests SET status='rejected', confirmed_by=?, confirmed_at=? WHERE id=?", [actorId, Date.now(), r.id]);
  await logAudit({ branchId: r.branch_id, employeeId: actorId, action: isOwner ? 'Stock entry cancelled' : 'Stock rejected', details: `${p.name}: ${r.type} ${r.qty} ${p.unit} ${isOwner ? 'cancelled by requester' : 'rejected'}` });
  res.json({ ok: true });
}));

/* ---------------- SALES / POS ---------------- */
app.post('/api/sales', h(async (req, res) => {
  const { branchId, employeeId, items, clientRef } = req.body || {};
  if (clientRef) {
    const existing = await dbGet('SELECT * FROM sales WHERE client_ref=?', [clientRef]);
    if (existing) {
      const its = await dbAll('SELECT product_id, qty, price FROM sale_items WHERE sale_id=?', [existing.id]);
      return res.json({ id: existing.id, seq: existing.seq, total: existing.total, timestamp: Number(existing.timestamp),
        items: its.map(i => ({ productId: i.product_id, qty: i.qty, price: i.price })) });
    }
  }
  if (!branchId || !employeeId || !Array.isArray(items) || items.length === 0) return res.status(400).json({ error: 'Missing fields.' });

  for (const it of items) {
    const cur = await dbGet('SELECT qty FROM stock WHERE branch_id=? AND product_id=?', [branchId, it.productId]);
    if (!cur || Number(cur.qty) < it.qty) return res.status(409).json({ error: 'Insufficient stock for one or more items.' });
  }
  const seqRow = await dbGet('SELECT value FROM counters WHERE name=?', ['receipt_seq']);
  const nextSeq = seqRow.value + 1;
  await dbRun('UPDATE counters SET value=? WHERE name=?', [nextSeq, 'receipt_seq']);
  const seq = 'IVF-' + String(nextSeq).padStart(6, '0');

  const saleId = uid('sale');
  const total = items.reduce((a, it) => a + it.price * it.qty, 0);
  await dbRun('INSERT INTO sales(id,seq,branch_id,employee_id,total,timestamp,client_ref) VALUES (?,?,?,?,?,?,?)', [saleId, seq, branchId, employeeId, total, Date.now(), clientRef || null]);
  for (const it of items) {
    await dbRun('INSERT INTO sale_items(sale_id,product_id,qty,price) VALUES (?,?,?,?)', [saleId, it.productId, it.qty, it.price]);
    await dbRun('UPDATE stock SET qty = qty - ? WHERE branch_id=? AND product_id=?', [it.qty, branchId, it.productId]);
  }
  await logAudit({ branchId, employeeId, action: 'Sale', details: `${seq} — ${items.length} item line(s), $${total.toFixed(2)}` });
  res.json({ id: saleId, seq, total, timestamp: Date.now(), items });
}));
app.get('/api/sales', h(async (req, res) => {
  const { branchId } = req.query;
  const sales = branchId
    ? await dbAll('SELECT * FROM sales WHERE branch_id=? ORDER BY timestamp DESC LIMIT 300', [branchId])
    : await dbAll('SELECT * FROM sales ORDER BY timestamp DESC LIMIT 300');
  const out = [];
  for (const s of sales) {
    const its = await dbAll('SELECT product_id, qty, price FROM sale_items WHERE sale_id=?', [s.id]);
    out.push({ id: s.id, seq: s.seq, branchId: s.branch_id, employeeId: s.employee_id, total: s.total, timestamp: Number(s.timestamp),
      items: its.map(i => ({ productId: i.product_id, qty: i.qty, price: i.price })) });
  }
  res.json(out);
}));

/* ---------------- AUDIT LOG ---------------- */
app.get('/api/audit', h(async (req, res) => {
  const { branchId, all } = req.query;
  const rows = all === '1'
    ? await dbAll('SELECT * FROM audit_log ORDER BY timestamp DESC LIMIT 500')
    : await dbAll('SELECT * FROM audit_log WHERE branch_id=? ORDER BY timestamp DESC LIMIT 500', [branchId]);
  res.json(rows.map(a => ({ id: a.id, timestamp: Number(a.timestamp), branchId: a.branch_id, employeeId: a.employee_id, action: a.action, details: a.details })));
}));

app.get('/api/health', (req, res) => res.json({ ok: true, time: Date.now() }));

const PORT = process.env.PORT || 3000;
setup()
  .then(() => app.listen(PORT, () => console.log(`IVONFREY backend running on http://localhost:${PORT}`)))
  .catch((e) => { console.error('Failed to start:', e); process.exit(1); });
