const { app, BrowserWindow, ipcMain, dialog, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 750,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  app.quit();
});

// --------- Helpers: Tree building ---------
async function buildTree(dir, options = {}) {
  const { includeHidden = true, followSymlinks = false, exclude = [] } = options;

  const isExcluded = (name) => exclude.some((re) => re.test(name));

  const toNode = async (fullPath, dirent) => {
    const name = dirent.name;

    if (!includeHidden && name.startsWith('.')) return null;
    if (isExcluded(name)) return null;

    // Skip symlinks unless explicitly allowed
    if (dirent.isSymbolicLink && dirent.isSymbolicLink()) {
      if (!followSymlinks) return null;
    }

    // Determine type
    const node = {
      name,
      path: fullPath,
      type: dirent.isDirectory() ? 'dir' : dirent.isFile() ? 'file' : 'other'
    };

    if (node.type === 'dir') {
      const children = await fsp.readdir(fullPath, { withFileTypes: true });
      const childNodes = await Promise.all(
        children.map((de) => toNode(path.join(fullPath, de.name), de))
      );
      node.children = childNodes.filter(Boolean).sort((a, b) => {
        if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
    }

    if (node.type === 'other') return null;
    return node;
  };

  const rootStat = await fsp.stat(dir);
  if (!rootStat.isDirectory()) throw new Error('Root must be a directory');

  const dirents = await fsp.readdir(dir, { withFileTypes: true });
  const children = await Promise.all(
    dirents.map((de) => toNode(path.join(dir, de.name), de))
  );

  return {
    name: path.basename(dir) || dir,
    path: dir,
    type: 'dir',
    children: children.filter(Boolean)
  };
}

// --------- Helpers: File collection and filters ---------
async function collectFiles(paths, options = {}) {
  const {
    followSymlinks = false,
    includeExtensions = [],   // e.g., ['py','js','sql'] or ['.py', '.js']
    skipBinary = false,
    maxSizeMB = null
  } = options;

  const extSet = Array.isArray(includeExtensions) && includeExtensions.length
    ? new Set(includeExtensions.map(e => (e.startsWith('.') ? e.toLowerCase() : '.' + e.toLowerCase())))
    : null;

  const maxSizeBytes = typeof maxSizeMB === 'number' && maxSizeMB > 0
    ? maxSizeMB * 1024 * 1024
    : null;

  const out = new Set();

  async function shouldInclude(filePath, stat) {
    if (extSet) {
      const ext = path.extname(filePath).toLowerCase();
      if (!extSet.has(ext)) return false;
    }
    if (maxSizeBytes && stat.size > maxSizeBytes) return false;

    if (skipBinary) {
      try {
        const isBin = await isProbablyBinary(filePath);
        if (isBin) return false;
      } catch {
        return false;
      }
    }
    return true;
  }

  async function walk(p) {
    let stat;
    try {
      stat = followSymlinks ? await fsp.stat(p) : await fsp.lstat(p);
    } catch {
      return;
    }
    if (stat.isSymbolicLink && stat.isSymbolicLink()) {
      if (!followSymlinks) return;
    }
    if (stat.isDirectory()) {
      const entries = await fsp.readdir(p, { withFileTypes: true });
      for (const de of entries) {
        await walk(path.join(p, de.name));
      }
    } else if (stat.isFile()) {
      if (await shouldInclude(p, stat)) out.add(p);
    }
  }

  for (const p of paths) {
    await walk(p);
  }

  return Array.from(out).sort((a, b) => a.localeCompare(b));
}

async function isProbablyBinary(filePath) {
  const fh = await fsp.open(filePath, 'r');
  try {
    const { buffer, bytesRead } = await fh.read({
      buffer: Buffer.alloc(8192),
      position: 0
    });
    if (bytesRead === 0) return false;
    let suspicious = 0;
    for (let i = 0; i < bytesRead; i++) {
      const c = buffer[i];
      if (c === 0) return true; // NUL byte
      if (c < 7 || (c > 13 && c < 32)) suspicious++;
    }
    return suspicious / bytesRead > 0.3;
  } finally {
    await fh.close();
  }
}

// --------- Helpers: Concatenation ---------
async function concatenateToFile(filePaths, outputPath, options = {}) {
  const {
    headerFormat = '=== {path} ===',
    newlineBetween = true
  } = options;

  await fsp.mkdir(path.dirname(outputPath), { recursive: true });

  const ws = fs.createWriteStream(outputPath);
  const total = filePaths.length;

  function headerFor(p) {
    return headerFormat.replace('{path}', p);
  }

  for (let i = 0; i < total; i++) {
    const p = filePaths[i];
    ws.write((i === 0 ? '' : '\n') + headerFor(p) + '\n');

    await new Promise((resolve, reject) => {
      const rs = fs.createReadStream(p);
      rs.on('error', reject);
      rs.on('end', resolve);
      rs.on('data', () => {
        mainWindow?.webContents.send('concat:progress', {
          index: i + 1,
          total,
          currentFile: p
        });
      });
      rs.pipe(ws, { end: false });
    });

    if (newlineBetween) ws.write('\n');
  }

  await new Promise((resolve, reject) => {
    ws.end(resolve);
    ws.on('error', reject);
  });

  return { outputPath, count: total };
}

async function concatenateToString(filePaths, options = {}) {
  const {
    headerFormat = '=== {path} ===',
    newlineBetween = true
  } = options;

  const parts = [];
  const total = filePaths.length;

  function headerFor(p) {
    return headerFormat.replace('{path}', p);
  }

  for (let i = 0; i < total; i++) {
    const p = filePaths[i];
    parts.push((i === 0 ? '' : '\n') + headerFor(p) + '\n');
    const text = await fsp.readFile(p, 'utf8');
    parts.push(text);
    if (newlineBetween) parts.push('\n');
  }

  return parts.join('');
}

// --------- IPC ---------
ipcMain.handle('chooseRootDir', async () => {
  const result = await dialog.showOpenDialog({
    title: 'Choose a root directory',
    properties: ['openDirectory'],
    defaultPath: app.getPath('home')
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

ipcMain.handle('readTree', async (_evt, { root, options }) => {
  return await buildTree(root, options);
});

ipcMain.handle('chooseOutputFile', async () => {
  const result = await dialog.showSaveDialog({
    title: 'Save concatenated output as...',
    defaultPath: path.join(app.getPath('desktop'), 'concatenated.txt')
  });
  if (result.canceled || !result.filePath) return null;
  return result.filePath;
});

ipcMain.handle('concatToFile', async (_evt, { paths, output, options }) => {
  const files = await collectFiles(paths, options);
  return await concatenateToFile(files, output, options);
});

ipcMain.handle('concatToClipboard', async (_evt, { paths, options }) => {
  const files = await collectFiles(paths, options);
  const text = await concatenateToString(files, options);
  clipboard.writeText(text);
  return {
    count: files.length,
    bytes: Buffer.byteLength(text, 'utf8')
  };
});
