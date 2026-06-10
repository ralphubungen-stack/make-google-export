// =============================================================================
// MAKE + GOOGLE EXPORT — Figma Plugin (Main Thread / Sandbox)
// =============================================================================
//
// This file runs in the Figma plugin sandbox. It has access to the Figma API
// but NOT to browser APIs (no fetch, no DOM, no localStorage, no btoa).
//
// Communication with the UI (ui.html) happens exclusively via:
//   - figma.ui.postMessage(msg)  → send to UI
//   - figma.ui.onmessage = fn    → receive from UI
//
// The plugin UI calls parent.postMessage({ pluginMessage: ... }, '*') to send
// messages back into this sandbox.
// =============================================================================

figma.showUI(__html__, {
  width: 420,
  height: 620,
  title: 'MAKE + GOOGLE EXPORT',
});

// =============================================================================
// HELPERS
// =============================================================================

function getSelectedFrames() {
  return figma.currentPage.selection.filter(node => node.type === 'FRAME');
}

function sendSelectionUpdate() {
  const frames = getSelectedFrames();
  figma.ui.postMessage({
    type: 'SELECTION_UPDATE',
    frames: frames.map(f => ({
      id:     f.id,
      name:   f.name,
      width:  Math.round(f.width),
      height: Math.round(f.height),
    })),
    fileName: figma.root.name,
  });
}

/**
 * Read persisted preferences from clientStorage and forward them to the UI.
 *
 * exportScale — 1 or 2 (defaults to 1 if never saved)
 * folderId    — Drive folder ID for this Figma file (null if never exported)
 *
 * clientStorage is scoped to the plugin, so keys are shared across all files.
 * folderIds is stored as a plain object keyed by Figma root name so each file
 * maps to its own Drive folder without colliding.
 */
async function loadAndSendPrefs() {
  const [exportScale, folderIds] = await Promise.all([
    figma.clientStorage.getAsync('exportScale'),
    figma.clientStorage.getAsync('folderIds'),
  ]);
  figma.ui.postMessage({
    type:        'PREFS_LOADED',
    exportScale: exportScale !== null && exportScale !== undefined ? exportScale : 1,
    folderId:    (folderIds && folderIds[figma.root.name]) ? folderIds[figma.root.name] : null,
  });
}

// =============================================================================
// STARTUP
// =============================================================================

sendSelectionUpdate();
loadAndSendPrefs();

// =============================================================================
// SELECTION CHANGE LISTENER
// =============================================================================

figma.on('selectionchange', sendSelectionUpdate);

// =============================================================================
// MESSAGE HANDLER — requests from the UI
// =============================================================================

figma.ui.onmessage = async (msg) => {

  // ---------------------------------------------------------------------------
  // EXPORT_FRAMES
  // Exports each requested frame as a PNG and posts the raw bytes back to the
  // UI one frame at a time.
  //
  // Scale priority (highest wins):
  //   1. Frame's own exportSettings[0].constraint (designer-configured in Figma)
  //   2. msg.scale — the UI checkbox value (1 or 2, defaults to 1)
  // ---------------------------------------------------------------------------
  if (msg.type === 'EXPORT_FRAMES') {
    const { frameIds, scale = 1 } = msg;

    for (let i = 0; i < frameIds.length; i++) {
      const node = figma.getNodeById(frameIds[i]);

      if (!node || node.type !== 'FRAME') {
        figma.ui.postMessage({
          type:  'EXPORT_SKIP',
          index: i,
          total: frameIds.length,
        });
        continue;
      }

      figma.ui.postMessage({
        type:      'EXPORT_PROGRESS',
        index:     i,
        total:     frameIds.length,
        frameName: node.name,
      });

      try {
        // Use the frame's own export settings if configured, otherwise fall
        // back to the scale value from the UI checkbox.
        let constraint = { type: 'SCALE', value: scale };
        if (node.exportSettings && node.exportSettings.length > 0 && node.exportSettings[0].constraint) {
          constraint = node.exportSettings[0].constraint;
        }

        const bytes = await node.exportAsync({ format: 'PNG', constraint });

        figma.ui.postMessage({
          type:      'FRAME_EXPORTED',
          index:     i,
          total:     frameIds.length,
          frameId:   node.id,
          frameName: node.name,
          width:     Math.round(node.width),
          height:    Math.round(node.height),
          bytes,
        });

      } catch (err) {
        figma.ui.postMessage({
          type:      'EXPORT_ERROR',
          frameName: node.name,
          error:     String(err),
        });
        return;
      }
    }

    figma.ui.postMessage({ type: 'EXPORT_COMPLETE' });
  }

  // ---------------------------------------------------------------------------
  // SAVE_PREFS
  // Persist exportScale and/or folderId to clientStorage.
  // folderId is namespaced by Figma file name — each file keeps its own folder.
  // ---------------------------------------------------------------------------
  if (msg.type === 'SAVE_PREFS') {
    const tasks = [];

    if (msg.exportScale !== undefined) {
      tasks.push(figma.clientStorage.setAsync('exportScale', msg.exportScale));
    }

    if (msg.folderId !== undefined) {
      const rawFolderIds = await figma.clientStorage.getAsync('folderIds');
      const existing = rawFolderIds !== null && rawFolderIds !== undefined ? rawFolderIds : {};
      existing[figma.root.name] = msg.folderId;
      tasks.push(figma.clientStorage.setAsync('folderIds', existing));
    }

    if (tasks.length) await Promise.all(tasks);
  }

  // ---------------------------------------------------------------------------
  // UI_READY
  // The UI sends this once its onmessage handler is registered. We respond with
  // the current selection and persisted prefs to avoid a startup race condition.
  // ---------------------------------------------------------------------------
  if (msg.type === 'UI_READY') {
    sendSelectionUpdate();
    loadAndSendPrefs();
  }

  // ---------------------------------------------------------------------------
  // CLOSE
  // ---------------------------------------------------------------------------
  if (msg.type === 'CLOSE') {
    figma.closePlugin();
  }
};
