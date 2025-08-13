const btnChooseRoot = document.getElementById('btnChooseRoot');
const rootPathSpan = document.getElementById('rootPath');
const treeContainer = document.getElementById('tree');
const selectionInfo = document.getElementById('selectionInfo');
const btnConcat = document.getElementById('btnConcat');
const btnCopy = document.getElementById('btnCopy');
const headerFormatInput = document.getElementById('headerFormat');
const newlineBetweenInput = document.getElementById('newlineBetween');
const extFilterInput = document.getElementById('extFilter');
const skipBinaryInput = document.getElementById('skipBinary');
const logEl = document.getElementById('log');

let rootPath = null;
let fullTree = null;           // Unfiltered tree from main
const selected = new Set();    // Contains paths (files or dirs)

// ---------- Utility: extensions ----------
function parseExtensions(str) {
  return (str || '')
    .split(/[,\s]+/)
    .map(s => s.trim())
    .filter(Boolean);
}
function normalizeExts(list) {
  if (!list || list.length === 0) return null; // null means "no filter"
  return new Set(list.map(e => (e.startsWith('.') ? e.toLowerCase() : '.' + e.toLowerCase())));
}
function extFromPath(p) {
  const lastSlash = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  const name = lastSlash >= 0 ? p.slice(lastSlash + 1) : p;
  const i = name.lastIndexOf('.');
  if (i <= 0) return ''; // dotfile or no ext
  return name.slice(i).toLowerCase();
}

// ---------- Filter the tree in-memory ----------
function filterTreeByExtensions(node, extSet) {
  if (!node) return null;
  if (!extSet) {
    // No filter -> return a shallow clone to keep structure consistent
    return node.type === 'dir'
      ? { ...node, children: (node.children || []).map(c => filterTreeByExtensions(c, extSet)) }
      : { ...node };
  }

  if (node.type === 'file') {
    const ext = extFromPath(node.path);
    return extSet.has(ext) ? { ...node } : null;
  }

  if (node.type === 'dir') {
    const children = (node.children || [])
      .map(child => filterTreeByExtensions(child, extSet))
      .filter(Boolean);
    if (children.length === 0) {
      // Drop empty directories unless this is the root (keep the root shell)
      if (node.path === rootPath) return { ...node, children };
      return null;
    }
    return { ...node, children };
  }

  return null;
}

// ---------- Rendering ----------
function renderTreeNode(node) {
  const li = document.createElement('li');

  const row = document.createElement('div');
  row.className = 'tree-item';

  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.dataset.path = node.path;
  checkbox.checked = selected.has(node.path);

  const hasChildren = node.type === 'dir' && node.children && node.children.length > 0;

  const toggle = document.createElement('span');
  toggle.className = 'toggle';
  toggle.textContent = hasChildren ? '▸' : '';
  if (!hasChildren) toggle.classList.add('empty');

  const name = document.createElement('span');
  name.textContent = node.name;
  name.className = `name ${node.type}`;

  row.appendChild(checkbox);
  row.appendChild(toggle);
  row.appendChild(name);
  li.appendChild(row);

  let childrenUl = null;
  let expanded = false;

  if (hasChildren) {
    childrenUl = document.createElement('ul');
    node.children.forEach(child => {
      const childLi = renderTreeNode(child);
      if (childLi) childrenUl.appendChild(childLi);
    });
    childrenUl.style.display = 'none';
    li.appendChild(childrenUl);
  }

  const toggleExpand = () => {
    if (!childrenUl) return;
    expanded = !expanded;
    childrenUl.style.display = expanded ? 'block' : 'none';
    toggle.textContent = expanded ? '▾' : '▸';
  };

  toggle.addEventListener('click', toggleExpand);
  name.addEventListener('dblclick', toggleExpand);

  // Checkbox behavior
  checkbox.addEventListener('change', () => {
    const p = checkbox.dataset.path;
    if (checkbox.checked) selected.add(p);
    else selected.delete(p);

    // Propagate selection to visible descendants (if dir)
    if (childrenUl) {
      const boxes = childrenUl.querySelectorAll('input[type="checkbox"]');
      boxes.forEach(b => {
        b.checked = checkbox.checked;
        const bp = b.dataset.path;
        if (checkbox.checked) selected.add(bp);
        else selected.delete(bp);
      });
    }

    updateSelectionInfo();
  });

  return li;
}

function renderTree(rootNode) {
  treeContainer.innerHTML = '';
  if (!rootNode) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = 'No matching files for the current filter.';
    treeContainer.appendChild(p);
    return;
  }
  const ul = document.createElement('ul');
  ul.appendChild(renderTreeNode(rootNode));
  treeContainer.appendChild(ul);
}

function renderFilteredTree() {
  const extSet = normalizeExts(parseExtensions(extFilterInput.value));
  const filtered = fullTree ? filterTreeByExtensions(fullTree, extSet) : null;
  renderTree(filtered);
}

// ---------- UI helpers ----------
function updateSelectionInfo() {
  const count = selected.size;
  selectionInfo.textContent = count === 0
    ? 'No items selected'
    : `${count} item(s) selected`;
  const disabled = count === 0;
  btnConcat.disabled = disabled;
  btnCopy.disabled = disabled;
}

function log(msg) {
  logEl.textContent += msg + '\n';
  logEl.scrollTop = logEl.scrollHeight;
}

function getOptions() {
  return {
    headerFormat: headerFormatInput.value || '=== {path} ===',
    newlineBetween: !!newlineBetweenInput.checked,
    includeExtensions: parseExtensions(extFilterInput.value),
    skipBinary: !!skipBinaryInput.checked
  };
}

// ---------- Events ----------
btnChooseRoot.addEventListener('click', async () => {
  const chosen = await window.api.chooseRootDir();
  if (!chosen) return;
  rootPath = chosen;
  rootPathSpan.textContent = rootPath;
  log(`Loading tree for ${rootPath} ...`);

  const options = {
    includeHidden: true,
    followSymlinks: false
  };

  try {
    const tree = await window.api.readTree(rootPath, options);
    fullTree = tree;
    // Keep your prior selections, but they may be hidden by the filter
    renderFilteredTree();
    updateSelectionInfo();
    log(`Tree loaded.`);
  } catch (err) {
    console.error(err);
    log(`Error loading tree: ${err.message}`);
  }
});

// Re-filter tree live as the user edits extensions
extFilterInput.addEventListener('input', () => {
  renderFilteredTree();
});

btnConcat.addEventListener('click', async () => {
  if (selected.size === 0) return;
  const output = await window.api.chooseOutputFile();
  if (!output) return;

  const options = getOptions();
  log(`Concatenating ${selected.size} selection(s) ...`);
  try {
    const res = await window.api.concatToFile(Array.from(selected), output, options);
    log(`Done. Wrote ${res.count} file(s) to: ${res.outputPath}`);
  } catch (err) {
    console.error(err);
    log(`Error: ${err.message}`);
  }
});

btnCopy.addEventListener('click', async () => {
  if (selected.size === 0) return;
  const options = getOptions();
  log(`Concatenating ${selected.size} selection(s) to clipboard ...`);
  try {
    const res = await window.api.concatToClipboard(Array.from(selected), options);
    const kb = Math.round(res.bytes / 102.4) / 10;
    log(`Copied ${res.count} file(s) to clipboard (~${kb} KB).`);
  } catch (err) {
    console.error(err);
    log(`Error: ${err.message}`);
  }
});

// Live progress (for file-save streaming)
window.api.onConcatProgress(({ index, total, currentFile }) => {
  log(`Processing [${index}/${total}]: ${currentFile}`);
});
