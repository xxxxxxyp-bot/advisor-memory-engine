'use strict';
/**
 * Cross-platform (macOS Apple Silicon/Intel & Windows 10/11 + Linux) Python / PyMuPDF
 * discovery, environment repair, and installation diagnostics.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

let cachedWorkingPython;
let hasCachedWorkingPython = false;

function clearPythonCache() {
  cachedWorkingPython = null;
  hasCachedWorkingPython = false;
}

function getPathKey(envObj) {
  return Object.keys(envObj).find(k => k.toLowerCase() === 'path') || 'PATH';
}

function extendedEnv(baseEnv = process.env, platform = process.platform) {
  const env = { ...baseEnv };
  env.PYTHONUTF8 = '1';
  env.PYTHONIOENCODING = 'utf-8';

  const home = os.homedir();
  const pathKey = getPathKey(env);
  const rawPath = env[pathKey] || '';
  const delim = platform === 'win32' ? ';' : ':';
  const existing = rawPath.split(delim).filter(Boolean);

  const extra = [];
  if (platform === 'darwin') {
    extra.push(
      '/opt/homebrew/bin',
      '/opt/homebrew/sbin',
      '/usr/local/bin',
      '/usr/local/sbin',
      path.join(home, '.local', 'bin'),
      path.join(home, '.cargo', 'bin'),
      path.join(home, 'miniforge3', 'bin'),
      path.join(home, 'mambaforge', 'bin'),
      path.join(home, 'miniconda3', 'bin'),
      path.join(home, 'anaconda3', 'bin'),
      '/Library/Frameworks/Python.framework/Versions/Current/bin',
      '/Library/Frameworks/Python.framework/Versions/3.12/bin',
      '/Library/Frameworks/Python.framework/Versions/3.11/bin'
    );
  } else if (platform === 'win32') {
    const localApp = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const progFiles = env.ProgramFiles || 'C:\\Program Files';
    extra.push(
      path.join(home, '.local', 'bin'),
      path.join(home, '.cargo', 'bin'),
      path.join(localApp, 'uv'),
      path.join(localApp, 'Programs', 'uv'),
      path.join(home, 'scoop', 'shims')
    );
    for (const ver of ['Python313', 'Python312', 'Python311', 'Python310']) {
      extra.push(path.join(localApp, 'Programs', 'Python', ver));
      extra.push(path.join(localApp, 'Programs', 'Python', ver, 'Scripts'));
      extra.push(path.join(progFiles, ver));
      extra.push(path.join(progFiles, ver, 'Scripts'));
    }
    for (const conda of ['miniforge3', 'miniconda3', 'anaconda3']) {
      extra.push(path.join(home, conda));
      extra.push(path.join(home, conda, 'Scripts'));
    }
  } else {
    extra.push(
      path.join(home, '.local', 'bin'),
      path.join(home, '.cargo', 'bin'),
      '/usr/local/bin',
      path.join(home, 'miniforge3', 'bin'),
      path.join(home, 'miniconda3', 'bin')
    );
  }

  const seen = new Set();
  const merged = [];
  const ordered = platform === 'darwin' ? [...extra, ...existing] : [...existing, ...extra];
  for (const dir of ordered) {
    if (!dir) continue;
    const norm = platform === 'win32' ? dir.toLowerCase() : dir;
    if (!seen.has(norm)) {
      seen.add(norm);
      merged.push(dir);
    }
  }
  env[pathKey] = merged.join(delim);
  return env;
}

function venvPythonPath(venvDir, platform = process.platform) {
  return platform === 'win32'
    ? path.join(venvDir, 'Scripts', 'python.exe')
    : path.join(venvDir, 'bin', 'python');
}

function persistentVenvDir() {
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  return path.join(dshHome, 'advisor-memory', '.venv');
}

function defaultIngestorDir() {
  const cands = [
    path.resolve(__dirname, '../../pdf-ingestor'),
    path.resolve(__dirname, '../../../pdf-ingestor')
  ];
  return cands.find(d => fs.existsSync(d)) || cands[0];
}

function buildInstallHint(platform = process.platform, arch = process.arch) {
  if (platform === 'darwin') {
    const brewNote = arch === 'arm64'
      ? 'Apple Silicon Mac detected: avoid system Python 3.9 (/usr/bin/python3). Install uv or Python 3.12 via Homebrew:\n  brew install uv   # or: brew install python@3.12'
      : 'macOS: install uv or Python 3.12 via Homebrew:\n  brew install uv   # or: brew install python@3.12';
    return `${brewNote}\nThen run:\n  npm run setup:advisor -- --skip-seed --setup-python\n(Or ask the DSH Agent to run advisor_install_pack with setupPython: true)`;
  }
  if (platform === 'win32') {
    return 'Windows 10/11: install uv or Python 3.12 (not the Windows Store stub):\n  winget install --id astral-sh.uv -e   # or: winget install --id Python.Python.3.12 -e\nThen run:\n  npm run setup:advisor -- --skip-seed --setup-python\n(Or ask the DSH Agent to run advisor_install_pack with setupPython: true)';
  }
  return 'Install uv or Python 3.10+ (python3-venv), then run:\n  npm run setup:advisor -- --skip-seed --setup-python';
}

function probePython(bin, prefixArgs = [], { requirePymupdf = true, env } = {}) {
  if (!bin) return { ok: false, error: 'empty python binary path' };
  const isBareName = !path.isAbsolute(bin) && !bin.includes(path.sep) && !bin.includes('/');
  if (!isBareName && !fs.existsSync(bin)) {
    return { ok: false, bin, prefixArgs, error: `not found: ${bin}` };
  }

  const script = [
    'import json, sys',
    'out = {"executable": sys.executable, "version": sys.version.split()[0], "major": sys.version_info[0], "minor": sys.version_info[1]}',
    'try:',
    '    import pymupdf as m',
    '    out["pymupdfVersion"] = getattr(m, "__version__", "unknown")',
    'except Exception as e:',
    '    try:',
    '        import fitz as m',
    '        out["pymupdfVersion"] = getattr(m, "__version__", "unknown")',
    '    except Exception:',
    '        out["pymupdfError"] = str(e)',
    'try:',
    '    import PIL',
    '    out["pilVersion"] = getattr(PIL, "__version__", "unknown")',
    'except Exception as e:',
    '    out["pilError"] = str(e)',
    'print(json.dumps(out))'
  ].join('\n');

  const res = spawnSync(bin, [...prefixArgs, '-c', script], {
    env: env || extendedEnv(),
    encoding: 'utf8',
    timeout: 10000,
    windowsHide: true
  });

  if (res.error || res.status !== 0) {
    return {
      ok: false,
      bin,
      prefixArgs,
      error: (res.error && res.error.message) || String(res.stderr || '').trim() || `exit code ${res.status}`
    };
  }

  let info;
  try {
    const lines = String(res.stdout || '').trim().split(/\r?\n/).filter(Boolean);
    info = JSON.parse(lines[lines.length - 1]);
  } catch (err) {
    return { ok: false, bin, prefixArgs, error: `invalid probe output: ${err.message}` };
  }

  if (!info.executable || info.executable.toLowerCase().includes('windowsapps')) {
    return { ok: false, bin, prefixArgs, error: 'Windows Store Python stub detected' };
  }

  const hasPymupdf = Boolean(info.pymupdfVersion);
  const hasPil = Boolean(info.pilVersion);
  const ok = !requirePymupdf || (hasPymupdf && hasPil);
  let error = null;
  if (requirePymupdf && !hasPymupdf) error = `Missing pymupdf: ${info.pymupdfError || 'not installed'}`;
  else if (requirePymupdf && !hasPil) error = `Missing Pillow: ${info.pilError || 'not installed'}`;

  return {
    ok,
    bin,
    prefixArgs,
    executable: info.executable,
    version: info.version,
    major: info.major,
    minor: info.minor,
    pymupdfVersion: info.pymupdfVersion || null,
    pilVersion: info.pilVersion || null,
    error
  };
}

function candidateBinaries(platform = process.platform) {
  const cands = [];
  const pVenv = venvPythonPath(persistentVenvDir(), platform);
  const bVenv = venvPythonPath(path.resolve(__dirname, '../../pdf-ingestor/.venv'), platform);
  const sVenv = venvPythonPath(path.resolve(__dirname, '../../../pdf-ingestor/.venv'), platform);

  cands.push([pVenv, []], [bVenv, []], [sVenv, []]);
  if (platform === 'posix' || platform === 'linux') {
    cands.push([path.join(persistentVenvDir(), 'bin', 'python3'), []]);
  }

  if (platform === 'darwin') {
    const home = os.homedir();
    cands.push(
      ['/opt/homebrew/bin/python3.12', []],
      ['/opt/homebrew/bin/python3.11', []],
      ['/opt/homebrew/bin/python3.13', []],
      ['/opt/homebrew/bin/python3.10', []],
      ['/opt/homebrew/bin/python3', []],
      ['/usr/local/bin/python3.12', []],
      ['/usr/local/bin/python3.11', []],
      ['/usr/local/bin/python3', []],
      [path.join(home, 'miniforge3', 'bin', 'python'), []],
      [path.join(home, 'miniconda3', 'bin', 'python'), []],
      [path.join(home, 'anaconda3', 'bin', 'python'), []],
      ['python3.12', []],
      ['python3.11', []],
      ['python3', []]
    );
  } else if (platform === 'win32') {
    const env = extendedEnv(process.env, 'win32');
    const pathDirs = (env[getPathKey(env)] || '').split(';').filter(Boolean);
    for (const dir of pathDirs) {
      const exe = path.join(dir, 'python.exe');
      if (!exe.toLowerCase().includes('windowsapps') && fs.existsSync(exe)) {
        cands.push([exe, []]);
      }
    }
    cands.push(
      ['py', ['-3.12']],
      ['py', ['-3.11']],
      ['py', ['-3.13']],
      ['py', ['-3.10']],
      ['py', ['-3']],
      ['python', []],
      ['python3', []]
    );
  } else {
    cands.push(
      ['python3.12', []],
      ['python3.11', []],
      ['python3.10', []],
      ['python3', []],
      ['python', []]
    );
  }

  const seen = new Set();
  return cands.filter(([bin, args]) => {
    const k = `${bin}\0${args.join(' ')}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function findWorkingPython(explicitPath) {
  const custom = explicitPath || process.env.ADVISOR_PDF_INGEST_PYTHON;
  if (!custom && hasCachedWorkingPython && cachedWorkingPython && fs.existsSync(cachedWorkingPython.executable)) {
    return cachedWorkingPython;
  }

  const env = extendedEnv();
  const cands = [];
  if (custom) cands.push([custom, []]);
  cands.push(...candidateBinaries());

  for (const [bin, args] of cands) {
    const probed = probePython(bin, args, { requirePymupdf: true, env });
    if (probed.ok) {
      if (!custom) {
        cachedWorkingPython = probed;
        hasCachedWorkingPython = true;
      }
      return probed;
    }
  }
  return null;
}

function findUvBinary() {
  const env = extendedEnv();
  const delim = process.platform === 'win32' ? ';' : ':';
  const exeName = process.platform === 'win32' ? 'uv.exe' : 'uv';
  const dirs = (env[getPathKey(env)] || '').split(delim).filter(Boolean);
  for (const dir of dirs) {
    const full = path.join(dir, exeName);
    try {
      if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
    } catch { /* ignore */ }
  }
  return null;
}

function findBasePythonForVenv() {
  const env = extendedEnv();
  const raw = candidateBinaries().filter(([bin]) => {
    const b = String(bin);
    return !b.includes(`${path.sep}.venv${path.sep}`) && !b.includes('/.venv/');
  });
  const viable = [];
  for (const [bin, args] of raw) {
    const probed = probePython(bin, args, { requirePymupdf: false, env });
    if (!probed.ok || probed.major !== 3) continue;
    let rank = 10;
    if (probed.minor === 12) rank = 100;
    else if (probed.minor === 11) rank = 90;
    else if (probed.minor === 13) rank = 85;
    else if (probed.minor === 10) rank = 80;
    else if (probed.minor >= 14) rank = 60;
    else if (probed.minor === 9) rank = 20; // macOS system /usr/bin/python3 3.9 fallback only
    viable.push({ rank, probed });
  }
  viable.sort((a, b) => b.rank - a.rank);
  return viable.length ? viable[0].probed : null;
}

function isWritableDir(dir) {
  try {
    fs.accessSync(dir, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function runStep(bin, args, { env, quiet }) {
  return spawnSync(bin, args, {
    env,
    encoding: 'utf8',
    stdio: quiet ? 'pipe' : 'inherit',
    windowsHide: true,
    timeout: 240000
  });
}

function chooseTargetVenvDir(ingestorDir, preferredVenvDir) {
  if (preferredVenvDir) return path.resolve(preferredVenvDir);
  const inNodeModules = ingestorDir && ingestorDir.split(path.sep).includes('node_modules');
  if (ingestorDir && !inNodeModules && fs.existsSync(ingestorDir) && isWritableDir(ingestorDir)) {
    return path.join(ingestorDir, '.venv');
  }
  return persistentVenvDir();
}

function setupPythonVenv({ ingestorDir = defaultIngestorDir(), preferredVenvDir, quiet = false } = {}) {
  const env = extendedEnv();
  const targetVenv = chooseTargetVenvDir(ingestorDir, preferredVenvDir);
  const pyBin = venvPythonPath(targetVenv);
  const uv = findUvBinary();
  const hasIngestorPkg = Boolean(ingestorDir && fs.existsSync(path.join(ingestorDir, 'pyproject.toml')));

  fs.mkdirSync(path.dirname(targetVenv), { recursive: true });

  // Fast path: already healthy
  const preCheck = probePython(pyBin, [], { requirePymupdf: true, env });
  if (preCheck.ok) {
    clearPythonCache();
    return { venvDir: targetVenv, python: preCheck.executable, pymupdfVersion: preCheck.pymupdfVersion, method: 'existing' };
  }

  let method = 'venv+pip';
  if (uv) {
    method = 'uv';
    if (!fs.existsSync(pyBin)) {
      let mk = runStep(uv, ['venv', '--python', '3.12', targetVenv], { env, quiet });
      if (mk.status !== 0) {
        mk = runStep(uv, ['venv', targetVenv], { env, quiet });
      }
      if (mk.status !== 0) {
        throw new Error(`uv failed to create venv at ${targetVenv}: ${mk.stderr || ''}\n${buildInstallHint()}`);
      }
    }
    const pkgs = ['pymupdf', 'pillow'];
    if (hasIngestorPkg) pkgs.push('-e', ingestorDir);
    let inst = runStep(uv, ['pip', 'install', '--python', pyBin, ...pkgs], { env, quiet });
    if (inst.status !== 0 && hasIngestorPkg) {
      inst = runStep(uv, ['pip', 'install', '--python', pyBin, 'pymupdf', 'pillow'], { env, quiet });
    }
    if (inst.status !== 0) {
      throw new Error(`uv failed to install pymupdf/pillow into ${targetVenv}: ${inst.stderr || ''}\n${buildInstallHint()}`);
    }
  } else {
    const base = findBasePythonForVenv();
    if (!base) {
      throw new Error(`No suitable Python 3 interpreter found.\n${buildInstallHint()}`);
    }
    if (!fs.existsSync(pyBin)) {
      const mk = runStep(base.bin, [...base.prefixArgs, '-m', 'venv', targetVenv], { env, quiet });
      if (mk.status !== 0) {
        throw new Error(`Failed to create venv with ${base.executable}: ${mk.stderr || ''}\n${buildInstallHint()}`);
      }
    }
    runStep(pyBin, ['-m', 'pip', 'install', '--upgrade', 'pip'], { env, quiet: true });
    const pymupdfSpec = base.major === 3 && base.minor < 10 ? 'pymupdf<1.25' : 'pymupdf';
    const pkgs = [pymupdfSpec, 'pillow'];
    if (hasIngestorPkg) pkgs.push('-e', ingestorDir);
    let inst = runStep(pyBin, ['-m', 'pip', 'install', ...pkgs], { env, quiet });
    if (inst.status !== 0 && hasIngestorPkg) {
      inst = runStep(pyBin, ['-m', 'pip', 'install', pymupdfSpec, 'pillow'], { env, quiet });
    }
    if (inst.status !== 0) {
      throw new Error(`pip failed to install ${pymupdfSpec}/pillow into ${targetVenv}: ${inst.stderr || ''}\n${buildInstallHint()}`);
    }
  }

  clearPythonCache();
  const postCheck = probePython(pyBin, [], { requirePymupdf: true, env });
  if (!postCheck.ok) {
    throw new Error(`Python venv created at ${targetVenv} but verification failed (${postCheck.error}).\n${buildInstallHint()}`);
  }
  return {
    venvDir: targetVenv,
    python: postCheck.executable,
    pythonVersion: postCheck.version,
    pymupdfVersion: postCheck.pymupdfVersion,
    method
  };
}

function diagnoseEnvironment() {
  const working = findWorkingPython();
  const uvPath = findUvBinary();
  const base = findBasePythonForVenv();
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  const pVenv = persistentVenvDir();
  const bVenv = path.join(defaultIngestorDir(), '.venv');

  return {
    ok: Boolean(working && nodeMajor >= 18),
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.versions.node,
    nodeOk: nodeMajor >= 18,
    pythonReady: Boolean(working),
    pythonPath: working ? working.executable : null,
    pythonVersion: working ? working.version : null,
    pymupdfVersion: working ? working.pymupdfVersion : null,
    pilVersion: working ? working.pilVersion : null,
    uvPath,
    basePython: base ? { executable: base.executable, version: base.version } : null,
    persistentVenv: pVenv,
    bundledVenv: bVenv,
    hint: working ? null : buildInstallHint()
  };
}

module.exports = {
  clearPythonCache,
  extendedEnv,
  venvPythonPath,
  persistentVenvDir,
  defaultIngestorDir,
  buildInstallHint,
  probePython,
  findWorkingPython,
  findUvBinary,
  findBasePythonForVenv,
  setupPythonVenv,
  diagnoseEnvironment
};
