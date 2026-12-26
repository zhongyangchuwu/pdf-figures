/* global Zotero, Services, IOUtils, PathUtils, Ci */
const root = "/run";
const pluginID = "zoterofigure@polygon.org";
const nativeMenuID = "zoterofigure-item-menu";

function startup() {
  // The existing main window may already have fired its load event.
  Zotero.uiReadyPromise.then(() => {
    const window = Zotero.getMainWindow();
    if (window) onMainWindowLoad({ window });
  }).catch(error => Zotero.logError(error));
}
function shutdown() {}
function install() {}
function uninstall() {}

let started = false;
function onMainWindowLoad({ window }) {
  if (started) return;
  started = true;
  // Zotero's startup cannot wait for asynchronous UI initialization here.
  window.setTimeout(async () => {
    try {
      await run(window);
      await write("complete.json", { status: "complete" });
    } catch (error) {
      Zotero.logError(error);
      await write("failure.json", { status: "failure", message: String(error), stack: error?.stack });
    } finally {
      Services.startup.quit(Ci.nsIAppStartup.eAttemptQuit);
    }
  }, 0);
}

async function write(file, value) {
  await IOUtils.writeUTF8(PathUtils.join(root, file), JSON.stringify(value, null, 2) + "\n");
}

async function until(win, fn, message, seconds = 30) {
  const deadline = win.performance.now() + 1000 * seconds;
  while (win.performance.now() < deadline) {
    const result = fn();
    if (result) return result;
    await new Promise(resolve => win.setTimeout(resolve, 100));
  }
  throw new Error(message);
}

// Observe the native progress sink without changing a menu action, result, or timer.
// The benchmark uses the bundled en-US strings from Zotero Figure 1.0.9.
function observeBatch(win, events) {
  const NativeProgress = Zotero.ProgressWindow;
  Zotero.ProgressWindow = function (...args) {
    const progress = Reflect.construct(NativeProgress, args);
    let figure = false;
    const headline = progress.changeHeadline;
    progress.changeHeadline = function (text, ...rest) {
      figure = text === "PDF Figure";
      return headline.call(this, text, ...rest);
    };
    const setText = progress.ItemProgress.prototype.setText;
    progress.ItemProgress.prototype.setText = function (text, ...rest) {
      if (figure) {
        const prior = events.at(-1);
        if (!prior || prior.text !== text) events.push({ ms: win.performance.now(), text });
      }
      return setText.call(this, text, ...rest);
    };
    return progress;
  };
  return () => { Zotero.ProgressWindow = NativeProgress; };
}

function terminal(text = "") {
  // Do not confuse the native per-item 100% notification with batch completion.
  text = text.replace(/[\u2066-\u2069]/g, "");
  const total = /^Finished\s+([\d,]+) PDFs, failed\s+([\d,]+), found\s+([\d,]+) results/u.exec(text);
  if (total) {
    const [succeeded, failed, results] = total.slice(1).map(n => Number(n.replaceAll(",", "")));
    return { status: failed ? "incomplete" : "ok", succeeded, failed, results };
  }
  if (/^(None of the selected|Error|Layout analysis cancelled|A PDF Figure batch is already running)/i.test(text)) {
    return { status: "failure" };
  }
  return null;
}

async function run(win) {
  const plan = await IOUtils.readJSON(PathUtils.join(root, "plan.json"));
  await Zotero.uiReadyPromise;
  if (Zotero.version !== "9.0.3" || Zotero.DataDirectory.dir !== "/run/data") {
    throw new Error("Unexpected Zotero version or data directory");
  }
  const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
  const addon = await AddonManager.getAddonByID(pluginID);
  if (!addon?.isActive || addon.version !== "1.0.9") throw new Error("Expected official plugin did not activate");
  const pane = Zotero.getActiveZoteroPane();
  const command = await until(win, () => win.document.getElementById(nativeMenuID)?.firstElementChild?.firstElementChild,
    "Native Zotero Figure item menu did not load");
  if (command.localName !== "menuitem" || !/^Analyze/.test(command.getAttribute("label"))) {
    throw new Error(`Unexpected first native menu command: ${command.getAttribute("label")}`);
  }
  const trace = Zotero.ZoteroFigure?.api?.benchmarkTrace;
  if (plan.trace !== (typeof trace?.drain === "function")) throw new Error("Unexpected trace instrumentation status");

  const libraryID = Zotero.Libraries.userLibraryID;
  const documents = [];
  for (const doc of plan.documents) {
    const item = await Zotero.Attachments.importFromFile({ file: `/run/input/${doc.staged}`, libraryID, contentType: "application/pdf", title: doc.staged });
    documents.push({ id: doc.id, sha256: doc.sha256, page_count: doc.page_count, libraryID, attachmentKey: item.key, itemID: item.id });
  }
  await write("imports.json", { zoteroVersion: Zotero.version, pluginVersion: addon.version, documents });
  const itemIDs = documents.map(doc => doc.itemID);
  await pane.itemsView.selectItems(itemIDs);
  const selected = pane.getSelectedItems(true);
  if (selected.length !== itemIDs.length || selected.some((id, i) => id !== itemIDs[i])) {
    throw new Error(`Native selection does not preserve requested order: ${selected.join(",")}`);
  }

  for (const phase of ["first", "cached-png-reanalysis"]) {
    const events = [];
    const restore = observeBatch(win, events);
    await write(`${phase}.start.json`, { documents: documents.map(d => d.id) });
    trace?.drain();
    const startedAt = win.performance.now();
    try {
      command.doCommand();
      const result = await until(win, () => {
        const last = events.at(-1);
        const state = terminal(last?.text);
        return state && { ...state, finishedAt: last.ms, text: last.text };
      }, `Native PDF Figure batch did not emit a terminal status in ${phase}`, plan.phaseDeadlineSeconds);
      await savePhase(phase, documents, trace, events, startedAt, result);
      // Per-document native failures may coexist with useful outputs from other PDFs.
      // Preserve the second observation without masking the incomplete first phase.
      if (result.status === "failure" || result.succeeded + result.failed !== documents.length) {
        throw new Error(`Native batch ended without all documents in ${phase}: ${result.text}`);
      }
    } catch (error) {
      if (!(await IOUtils.exists(PathUtils.join(root, `${phase}.json`)))) {
        await savePhase(phase, documents, trace, events, startedAt, {
          status: "failure", finishedAt: win.performance.now(), text: String(error),
        });
      }
      throw error;
    } finally {
      restore();
    }
  }
}

async function savePhase(phase, documents, trace, events, startedAt, result) {
  const batch = { phase, startedAt, elapsedMs: result.finishedAt - startedAt, ...result, events };
  if (trace) await write(`${phase}.trace.json`, trace.drain());
  const outputs = [];
  const phaseDir = PathUtils.join(root, "outputs", phase);
  await IOUtils.makeDirectory(phaseDir, { createAncestors: true });
  for (const doc of documents) {
    const source = PathUtils.join(root, "data", "zotero-figure", "results", String(doc.libraryID), doc.attachmentKey);
    const manifest = PathUtils.join(source, "manifest.json");
    const dest = PathUtils.join(phaseDir, doc.id);
    const available = await IOUtils.exists(manifest);
    if (available) await IOUtils.copy(source, dest, { recursive: true, noOverwrite: true });
    outputs.push({ ...doc, manifest: available ? `outputs/${phase}/${doc.id}/manifest.json` : null });
  }
  await write(`${phase}.json`, { ...batch, outputs });
}
