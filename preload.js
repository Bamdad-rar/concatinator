const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  chooseRootDir: () => ipcRenderer.invoke('chooseRootDir'),
  readTree: (root, options) => ipcRenderer.invoke('readTree', { root, options }),
  chooseOutputFile: () => ipcRenderer.invoke('chooseOutputFile'),
  concatToFile: (paths, output, options) => ipcRenderer.invoke('concatToFile', { paths, output, options }),
  concatToClipboard: (paths, options) => ipcRenderer.invoke('concatToClipboard', { paths, options }),
  onConcatProgress: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on('concat:progress', handler);
    return () => ipcRenderer.removeListener('concat:progress', handler);
  }
});
