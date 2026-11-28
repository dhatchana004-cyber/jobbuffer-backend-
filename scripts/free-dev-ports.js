const { execSync } = require('child_process');
const net = require('net');
const path = require('path');

if (process.platform !== 'win32') {
  process.exit(0);
}

const PORT = Number(process.env.PORT) || 5008;
const SECONDARY_PORT = PORT === 5008 ? 5000 : 5008;
const backendDir = path.resolve(__dirname, '..').toLowerCase();

function getOwnAncestorPids() {
  const ancestors = new Set([process.pid, process.ppid]);
  try {
    const out = execSync(
      'powershell -NoProfile -Command "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId | ConvertTo-Json -Compress"',
      { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }
    );
    const list = JSON.parse(out || '[]');
    const byPid = new Map();
    for (const item of Array.isArray(list) ? list : [list]) {
      if (item && item.ProcessId) byPid.set(item.ProcessId, item.ParentProcessId);
    }
    let cur = process.pid;
    for (let i = 0; i < 12; i++) {
      const parent = byPid.get(cur);
      if (!parent || ancestors.has(parent)) break;
      ancestors.add(parent);
      cur = parent;
    }
  } catch {}
  return ancestors;
}

function getStaleBackendPids(ancestors) {
  const pids = new Set();

  // 1. Find any listener holding PORT or SECONDARY_PORT
  try {
    const psPorts = `powershell -NoProfile -Command "Get-NetTCPConnection -LocalPort ${PORT},${SECONDARY_PORT} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique"`;
    const out = execSync(psPorts, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
    for (const line of out.split(/\r?\n/)) {
      const pid = Number(line.trim());
      if (pid && !ancestors.has(pid)) pids.add(pid);
    }
  } catch {}

  // 2. Also clean up stale nodemon / ts-node instances from this backend directory
  try {
    const out = execSync(
      'powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \\"Name = \'node.exe\'\\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress"',
      { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }
    );
    const list = JSON.parse(out || '[]');
    for (const proc of Array.isArray(list) ? list : [list]) {
      const pid = Number(proc?.ProcessId);
      const cmd = String(proc?.CommandLine || '').toLowerCase();
      if (!pid || ancestors.has(pid)) continue;
      if (cmd.includes(backendDir) && (cmd.includes('nodemon') || cmd.includes('server.ts'))) {
        pids.add(pid);
      }
    }
  } catch {}

  return Array.from(pids);
}

function canBind(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '0.0.0.0');
  });
}

(async () => {
  const ancestors = getOwnAncestorPids();
  const stalePids = getStaleBackendPids(ancestors);

  if (stalePids.length > 0) {
    console.log(`[PREDEV] Stopping ${stalePids.length} existing backend process(es) on ports ${PORT}/${SECONDARY_PORT}: ${stalePids.join(', ')}`);
    for (const pid of stalePids) {
      try {
        execSync(`taskkill /F /PID ${pid} /T`, { stdio: 'ignore' });
      } catch {}
    }

    for (let i = 0; i < 10; i++) {
      const okPrimary = await canBind(PORT);
      const okSec = await canBind(SECONDARY_PORT);
      if (okPrimary && okSec) break;
      await new Promise(r => setTimeout(r, 200));
    }
  }
})();
