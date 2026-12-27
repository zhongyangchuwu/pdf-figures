  // Benchmark observer; weak keys are native runtime objects, not geometry joins.
  var zfEvents = [];
  var zfSequence = 0;
  var zfBatch;
  var zfLayouts = new WeakMap();
  var zfMatchedLayouts = new WeakMap();
  var zfRegions = new WeakMap();
  var zfSelections = new WeakMap();
  var zfRenderTrace = new WeakMap();
  var zfImageDecisions = new WeakMap();

  function zfEmit(type, data = {}) {
    zfEvents.push({ schemaVersion: 1, sequence: ++zfSequence, batchId: zfBatch ?? null,
      timestampMs: Date.now(), type, ...data });
  }

  function zfObserve(hook, observe) {
    try {
      return observe();
    } catch (error) {
      zfEmit("trace-error", { hook, error: String(error) });
    }
  }

  function zfAttachment(attachment) {
    return { attachmentKey: attachment.key, libraryID: attachment.libraryID };
  }

  function zfStartBatch(action) {
    zfBatch = zfSequence + 1;
    zfEmit("batch-start", { action });
  }

  function zfFinishBatch(action) {
    zfEmit("batch-finish", { action });
    zfBatch = undefined;
  }

  function zfPdfRect(page, [left, bottom, right, top]) {
    const [x, y] = page.viewBox;
    return [left + x, bottom + y, right + x, top + y];
  }

  function zfRegion(page, element, localRect, text) {
    const layout = zfLayouts.get(page);
    const index = layout.indices.get(element);
    if (index === undefined) throw new Error("region is not a native page element");
    const region = { id: `${page.pageIndex}:${index}`, pageIndex: page.pageIndex,
      rect: zfPdfRect(page, localRect), detectorType: element.type, score: element.score };
    if (text !== undefined) region.text = text;
    layout.regions.push(region);
    return region;
  }

  function zfSubject(page, element, localRect) {
    zfRegions.set(element, zfRegion(page, element, localRect));
  }

  function zfTextRegion(page, element, localRect, nativeRegion) {
    zfRegions.set(nativeRegion, zfRegion(page, element, localRect, nativeRegion.text));
  }

  function zfCopyRegion(nativeSource, nativeDestination) {
    const region = zfRegions.get(nativeSource);
    if (!region) throw new Error("missing native region provenance");
    zfRegions.set(nativeDestination, region);
  }

  function zfSelection(kind, subject, caption, footnote) {
    const subjectRegion = zfRegions.get(subject);
    const captionRegion = caption ? zfRegions.get(caption) : null;
    const footnoteRegion = footnote ? zfRegions.get(footnote) : null;
    if (!subjectRegion || captionRegion === undefined || footnoteRegion === undefined) {
      throw new Error("selected region is missing native provenance");
    }
    return { kind, subject: subjectRegion, caption: captionRegion, footnote: footnoteRegion };
  }

  function zfSelected(candidate, kind, subject, caption, footnote) {
    zfSelections.set(candidate, zfSelection(kind, subject, caption, footnote));
  }

  function zfRejected(page, reason, kind, subject, caption, footnote) {
    zfLayouts.get(page).localRejections.push({ reason,
      ...zfSelection(kind, subject, caption, footnote) });
  }

  function zfBox(pageIndex, rect) {
    return { pageIndex, rect: [...rect] };
  }

  function zfBeginLayout(page) {
    zfLayouts.set(page, { indices: new Map(page.elements.map((element, index) => [element, index])),
      localRejections: [], regions: [] });
  }

  function zfEndLayout(page, matches) {
    const { localRejections, regions } = zfLayouts.get(page);
    zfMatchedLayouts.set(matches, { localRejections, regions });
  }

  function zfUseMatches(tracePage, matches) {
    const layout = zfMatchedLayouts.get(matches);
    if (!layout) throw new Error("missing native layout observation");
    tracePage.detectionRan = true;
    tracePage.regions = layout.regions;
    tracePage.localRejections = layout.localRejections;
  }

  function zfPlan(tracePage, candidates) {
    const seen = new Set();
    tracePage.decisions = candidates.map((candidate) => {
      const selection = zfSelections.get(candidate);
      if (!selection) throw new Error("native candidate lacks selection provenance");
      const fingerprint = getFigureResultFingerprint(candidate);
      const duplicate = seen.has(fingerprint);
      seen.add(fingerprint);
      return { ...selection, comment: candidate.comment, tag: candidate.tag,
        detectedCrop: zfBox(candidate.pageIndex, candidate.rect), renderCrop: null,
        raster: null, result: null, status: duplicate ? "duplicate" : "selected",
        nativeId: getFigureResultID(candidate) };
    });
  }

  function zfRenderPlan(tracePage, renderCandidates) {
    if (renderCandidates.length !== tracePage.decisions.length) {
      throw new Error("native render plan and selected candidates differ in length");
    }
    renderCandidates.forEach(({ detectedCandidate, renderRect }, index) => {
      const decision = tracePage.decisions[index];
      if (decision.nativeId !== getFigureResultID(detectedCandidate)) {
        throw new Error("native render plan reordered candidate identity");
      }
      decision.renderCrop = zfBox(tracePage.pageIndex, renderRect);
    });
  }

  function zfRendered(tracePage, images) {
    const raster = zfRenderTrace.get(images);
    if (!images.length && !tracePage.decisions.length) return;
    if (raster?.length !== tracePage.decisions.length || images.length !== raster.length) {
      throw new Error("native raster results and render plan differ in length");
    }
    raster.forEach((region, index) => {
      const decision = tracePage.decisions[index];
      decision.raster = region;
      zfImageDecisions.set(images[index], decision);
    });
  }

  function zfWritten(result, image) {
    const decision = zfImageDecisions.get(image);
    if (!decision) return; // Other product workflows can also write PNGs.
    if (decision.nativeId !== result.id || decision.status === "duplicate") {
      throw new Error("storage wrote a PNG buffer under a different candidate identity");
    }
    decision.writtenImage = { resultId: result.id, imageFile: result.imageFile, byteLength: image.byteLength };
  }

  function zfStored(tracePage, stored, reusable) {
    const pageResults = stored.results.filter(({ pageIndex }) => pageIndex === tracePage.pageIndex);
    const byID = new Map(pageResults.map((result) => [result.id, result]));
    for (const decision of tracePage.decisions) {
      if (decision.status === "duplicate") continue;
      const result = byID.get(decision.nativeId);
      if (!result) {
        decision.status = "not-persisted";
        continue;
      }
      byID.delete(decision.nativeId);
      const { id, imagePath, imageFile, rect, pageIndex, kind, tag, comment } = result;
      decision.result = { id, imagePath, imageFile, rect: [...rect], pageIndex, kind, tag, comment };
      if (decision.writtenImage && decision.writtenImage.imageFile !== imageFile) {
        throw new Error("committed PNG file differs from native image write");
      }
      decision.status = reusable ? "cached" : (decision.writtenImage ? "committed" : "cached-after-render");
    }
    tracePage.unboundResultIds = [...byID.keys()];
  }
