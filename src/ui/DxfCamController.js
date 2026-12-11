/**
 * Controller for the DXF CAM Editor workspace.
 * Manages DXF loading, contour/segment depth assignment (Whole Curve vs Single Segment toggle),
 * workpiece XY placement, CPS postprocessor parameters, and direct .nc generation/preview.
 */
import { parseDxfText } from '../dxf/parser.js';
import {
    buildContourModel,
    reverseCurve,
    resolveSegmentCutDepth,
    resolveSegmentDepthSource,
    cutDepthToTargetZ,
    prepareContoursForPostProcessor,
} from '../dxf/contourModel.js';
import { generateGCodeFromContours } from '../gcode/postProcessor.js';
import { DxfCanvasEditor } from './DxfCanvasEditor.js';
import { PostProcessorPanel } from './PostProcessorPanel.js';

export class DxfCamController {
    constructor({
        state,
        onGeneratePreview,
        onDownloadNc,
        onSendToNesting,
        onStockTopChange,
        onKnifeDimensionsChange,
        onToast,
    }) {
        this.state = state;
        this.onGeneratePreview = onGeneratePreview;
        this.onDownloadNc = onDownloadNc;
        this.onSendToNesting = onSendToNesting;
        this.onStockTopChange = onStockTopChange;
        this.onKnifeDimensionsChange = onKnifeDimensionsChange;
        this.onToast = onToast;

        this.fileHandle = null;

        this.canvasEditor = new DxfCanvasEditor({
            canvas: document.getElementById('dxf-canvas'),
            wrapper: document.getElementById('dxf-canvas-wrapper'),
            coordsEl: document.getElementById('dxf-coords-readout'),
            state,
            onSelect: (hit) => this._handleCanvasSelect(hit),
        });

        this.ppPanel = new PostProcessorPanel({
            container: document.getElementById('dxf-pp-container'),
            resetBtn: document.getElementById('dxf-pp-reset-btn'),
            state,
            onKnifeDimensionsChange: () => this.onKnifeDimensionsChange?.(),
        });

        this._bindFileLoader();
        this._bindDepthAndModeControls();
        this._bindOffsetControls();
        this._bindCanvasToolbar();
        this._bindGenerateActions();

        this.syncFromSharedState();
    }

    onActivate() {
        this.syncFromSharedState();
        requestAnimationFrame(() => {
            this.canvasEditor.resize();
            if (this.state.dxfCam.model) {
                this.canvasEditor.fitView();
            }
        });
    }

    syncFromSharedState() {
        const stockTop = this.state.panel.airThreshold;
        const stockInput = document.getElementById('dxf-stock-top');
        if (stockInput) stockInput.value = String(stockTop);

        const clearanceInput = document.getElementById('dxf-retract-clearance');
        if (clearanceInput) clearanceInput.value = String(this.state.postProcessor.retractClearance);

        const globalDepthInput = document.getElementById('dxf-global-depth');
        if (globalDepthInput) globalDepthInput.value = String(this.state.dxfCam.globalDepth);

        this.ppPanel.syncFromState();
        this._updateCalculatedHeightReadouts();
        this._renderSelectionInspector();
        this._renderCurveList();
        this.canvasEditor.render();
    }

    /**
     * Loads a raw ASCII DXF string into the DXF CAM Editor.
     */
    loadDxfText(dxfText, fileName = 'drawing.dxf') {
        const parsed = parseDxfText(dxfText);
        const model = buildContourModel(parsed);
        this.state.dxfCam.rawText = dxfText;
        this.loadContourModel(model, fileName);
    }

    /**
     * Loads an already-built contour model (e.g. sent directly from Shape Generator).
     */
    loadContourModel(model, fileName = 'shape.dxf', { offsetX = 0, offsetY = 0 } = {}) {
        this.state.dxfCam.fileName = fileName;
        this.state.dxfCam.model = model;
        this.state.dxfCam.offsetX = offsetX;
        this.state.dxfCam.offsetY = offsetY;
        this.state.dxfCam.expandedCurveIds = new Set();

        const firstCurve = model.curves[0] || null;
        this.state.dxfCam.selectedCurveId = firstCurve ? firstCurve.id : null;
        this.state.dxfCam.selectedSegmentId = firstCurve?.segments[0]?.id || null;

        document.getElementById('dxf-offset-x').value = String(Math.round(offsetX * 100) / 100);
        document.getElementById('dxf-offset-y').value = String(Math.round(offsetY * 100) / 100);

        this._updateFileMeta();
        this._renderCurveList();
        this._renderSelectionInspector();

        if (this.state.activeWorkspace === 'dxf-cam') {
            this.canvasEditor.fitView();
        }
    }

    _updateFileMeta() {
        const metaEl = document.getElementById('dxf-file-meta');
        const model = this.state.dxfCam.model;
        if (!model) {
            metaEl.textContent = 'No DXF loaded. Load a .dxf file or send a shape from Generator.';
            return;
        }
        const b = model.bounds;
        const ignoredCount = Object.values(model.ignoredEntities || {}).reduce((a, v) => a + v, 0);
        const ignoredStr = ignoredCount > 0 ? ` | Ignored: ${ignoredCount}` : '';
        metaEl.innerHTML =
            `<strong>${this.state.dxfCam.fileName}</strong> (${model.units})<br>` +
            `Curves: <strong>${model.curves.length}</strong> | Segments: <strong>${model.totalSegments}</strong>${ignoredStr}<br>` +
            `Size: ${b.width.toFixed(1)} × ${b.height.toFixed(1)} mm`;
    }

    _updateCalculatedHeightReadouts() {
        const stockTop = this.state.panel.airThreshold;
        const clearance = this.state.postProcessor.retractClearance ?? 4;
        const retractZ = stockTop + clearance;
        const globalZ = cutDepthToTargetZ(this.state.dxfCam.globalDepth, stockTop);

        const retractEl = document.getElementById('dxf-retract-z-val');
        if (retractEl) retractEl.textContent = `Z = ${retractZ.toFixed(1)} mm`;

        const globalZEl = document.getElementById('dxf-global-z-val');
        if (globalZEl) globalZEl.textContent = `Z = ${globalZ.toFixed(3)} mm`;
    }

    _bindFileLoader() {
        const loadBtn = document.getElementById('dxf-load-btn');
        const reloadBtn = document.getElementById('dxf-reload-btn');
        const fileInput = document.getElementById('dxf-file-input');

        const readHandle = async (handle) => {
            try {
                const file = await handle.getFile();
                const text = await file.text();
                this.loadDxfText(text, file.name);
                return true;
            } catch (err) {
                console.error('DXF read error:', err);
                return false;
            }
        };

        loadBtn.addEventListener('click', async () => {
            try {
                if ('showOpenFilePicker' in window) {
                    [this.fileHandle] = await window.showOpenFilePicker({
                        types: [{ description: 'DXF Drawings', accept: { 'application/dxf': ['.dxf'], 'text/plain': ['.dxf'] } }],
                        multiple: false,
                    });
                    if (this.fileHandle) {
                        const ok = await readHandle(this.fileHandle);
                        if (ok) {
                            reloadBtn.style.display = 'block';
                            this.onToast?.(`Loaded DXF: ${this.state.dxfCam.fileName}`);
                        }
                    }
                } else {
                    fileInput.click();
                }
            } catch (err) {
                if (err.name === 'AbortError') return;
                if (err.name === 'SecurityError') {
                    fileInput.click();
                    return;
                }
                console.error(err);
                this.onToast?.('Failed to open DXF file.');
            }
        });

        fileInput.addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            const text = await file.text();
            this.loadDxfText(text, file.name);
            this.onToast?.(`Loaded DXF: ${file.name}`);
            fileInput.value = '';
        });

        reloadBtn.addEventListener('click', async () => {
            if (!this.fileHandle) return;
            const ok = await readHandle(this.fileHandle);
            if (ok) this.onToast?.('DXF reloaded.');
        });
    }

    _bindDepthAndModeControls() {
        const stockInput = document.getElementById('dxf-stock-top');
        const clearanceInput = document.getElementById('dxf-retract-clearance');
        const globalDepthInput = document.getElementById('dxf-global-depth');
        const throughBtn = document.getElementById('dxf-global-through-btn');
        const resetAllBtn = document.getElementById('dxf-reset-all-depths-btn');
        const modeBtns = document.querySelectorAll('#dxf-selection-mode .mode-btn');
        const modeHint = document.getElementById('dxf-mode-hint');

        stockInput.addEventListener('input', () => {
            const val = parseFloat(stockInput.value);
            if (Number.isNaN(val) || val <= 0) return;
            const wasThrough = Math.abs(this.state.dxfCam.globalDepth - this.state.panel.airThreshold) < 1e-4;
            this.state.panel.airThreshold = val;
            if (wasThrough) {
                this.state.dxfCam.globalDepth = val;
                globalDepthInput.value = String(val);
            }
            this._updateCalculatedHeightReadouts();
            this._renderSelectionInspector();
            this._renderCurveList();
            this.canvasEditor.render();
            this.onStockTopChange?.(val);
        });

        clearanceInput.addEventListener('input', () => {
            const val = parseFloat(clearanceInput.value);
            if (Number.isNaN(val) || val < 0) return;
            this.state.postProcessor.retractClearance = val;
            this._updateCalculatedHeightReadouts();
        });

        globalDepthInput.addEventListener('input', () => {
            const val = parseFloat(globalDepthInput.value);
            if (Number.isNaN(val) || val < 0) return;
            this.state.dxfCam.globalDepth = val;
            this._updateCalculatedHeightReadouts();
            this._renderSelectionInspector();
            this._renderCurveList();
            this.canvasEditor.render();
        });

        throughBtn.addEventListener('click', () => {
            this.state.dxfCam.globalDepth = this.state.panel.airThreshold;
            globalDepthInput.value = String(this.state.dxfCam.globalDepth);
            this._updateCalculatedHeightReadouts();
            this._renderSelectionInspector();
            this._renderCurveList();
            this.canvasEditor.render();
        });

        modeBtns.forEach((btn) => {
            btn.addEventListener('click', () => {
                const mode = btn.dataset.dxfMode;
                this.state.dxfCam.selectionMode = mode;
                modeBtns.forEach((b) => b.classList.toggle('active', b === btn));

                if (mode === 'segment') {
                    modeHint.textContent =
                        'Single Segment mode: click any individual line or arc segment to override its cut depth independently.';
                    // Expand currently selected curve so segments are immediately visible
                    if (this.state.dxfCam.selectedCurveId) {
                        this.state.dxfCam.expandedCurveIds.add(this.state.dxfCam.selectedCurveId);
                        const curve = this._findCurve(this.state.dxfCam.selectedCurveId);
                        if (curve && !this.state.dxfCam.selectedSegmentId && curve.segments[0]) {
                            this.state.dxfCam.selectedSegmentId = curve.segments[0].id;
                        }
                    }
                } else {
                    modeHint.textContent =
                        'Click a curve in the 2D canvas or list to assign depth to all of its segments.';
                }

                this._renderSelectionInspector();
                this._renderCurveList();
                this.canvasEditor.render();
            });
        });

        resetAllBtn.addEventListener('click', () => {
            const model = this.state.dxfCam.model;
            if (!model) return;
            for (const c of model.curves) {
                c.depthOverride = null;
                c.enabled = true;
                for (const s of c.segments) {
                    s.depthOverride = null;
                    s.enabled = true;
                }
            }
            this._renderSelectionInspector();
            this._renderCurveList();
            this.canvasEditor.render();
            this.onToast?.('All curves reset to global cut depth.');
        });
    }

    _bindOffsetControls() {
        const offXInput = document.getElementById('dxf-offset-x');
        const offYInput = document.getElementById('dxf-offset-y');
        const alignBtn = document.getElementById('dxf-align-margin-btn');
        const resetBtn = document.getElementById('dxf-reset-offset-btn');

        const updateOffset = () => {
            this.state.dxfCam.offsetX = parseFloat(offXInput.value) || 0;
            this.state.dxfCam.offsetY = parseFloat(offYInput.value) || 0;
            this.canvasEditor.render();
        };

        offXInput.addEventListener('input', updateOffset);
        offYInput.addEventListener('input', updateOffset);

        alignBtn.addEventListener('click', () => {
            const model = this.state.dxfCam.model;
            if (!model) return;
            const ox = Math.round((40 - model.bounds.minX) * 100) / 100;
            const oy = Math.round((40 - model.bounds.minY) * 100) / 100;
            this.state.dxfCam.offsetX = ox;
            this.state.dxfCam.offsetY = oy;
            offXInput.value = String(ox);
            offYInput.value = String(oy);
            this.canvasEditor.fitView();
        });

        resetBtn.addEventListener('click', () => {
            this.state.dxfCam.offsetX = 0;
            this.state.dxfCam.offsetY = 0;
            offXInput.value = '0';
            offYInput.value = '0';
            this.canvasEditor.fitView();
        });
    }

    _bindCanvasToolbar() {
        document.getElementById('dxf-fit-view-btn').addEventListener('click', () => {
            this.canvasEditor.fitView();
        });
        document.getElementById('dxf-zoom-in-btn').addEventListener('click', () => {
            this.canvasEditor.zoomBy(1.25);
        });
        document.getElementById('dxf-zoom-out-btn').addEventListener('click', () => {
            this.canvasEditor.zoomBy(1 / 1.25);
        });
    }

    _bindGenerateActions() {
        document.getElementById('dxf-generate-preview-btn').addEventListener('click', () => {
            const result = this.buildGCode();
            if (!result) return;
            this.onGeneratePreview?.(result.gcode, result.fileName);
        });

        document.getElementById('dxf-download-nc-btn').addEventListener('click', () => {
            const result = this.buildGCode();
            if (!result) return;
            this.onDownloadNc?.(result.gcode, result.fileName);
        });

        document.getElementById('dxf-send-nesting-btn')?.addEventListener('click', () => {
            const model = this.state.dxfCam.model;
            if (!model || model.curves.length === 0) {
                this.onToast?.('Load a DXF file first.');
                return;
            }
            this.onSendToNesting?.(
                model.curves,
                this.state.dxfCam.fileName || 'dxf-part.dxf',
                this.state.dxfCam.globalDepth
            );
        });
    }

    buildGCode() {
        const model = this.state.dxfCam.model;
        if (!model || model.curves.length === 0) {
            this.onToast?.('Load a DXF file first.');
            return null;
        }

        const stockTopZ = this.state.panel.airThreshold;
        const prepared = prepareContoursForPostProcessor(model.curves, {
            stockTopZ,
            globalDepth: this.state.dxfCam.globalDepth,
            offsetX: this.state.dxfCam.offsetX,
            offsetY: this.state.dxfCam.offsetY,
        });

        if (prepared.length === 0) {
            this.onToast?.('No enabled curves to generate.');
            return null;
        }

        const baseName = (this.state.dxfCam.fileName || 'dxf-program').replace(/\.dxf$/i, '');
        const res = generateGCodeFromContours(prepared, {
            params: {
                ...this.state.postProcessor,
                knifeHeight: this.state.knife.height,
                knifeWidthTop: this.state.knife.maxWidth,
                knifeWidthBottom: this.state.knife.tipWidth,
            },
            stockTopZ,
            programName: baseName,
            author: 'Tangential Knife CAM',
        });

        return {
            gcode: res.gcode,
            fileName: `${baseName}.nc`,
            meta: res,
        };
    }

    _findCurve(curveId) {
        return this.state.dxfCam.model?.curves.find((c) => c.id === curveId) || null;
    }

    _findSegment(curveId, segmentId) {
        const curve = this._findCurve(curveId);
        if (!curve) return null;
        return curve.segments.find((s) => s.id === segmentId) || null;
    }

    _handleCanvasSelect(hit) {
        if (!hit) {
            this.state.dxfCam.selectedCurveId = null;
            this.state.dxfCam.selectedSegmentId = null;
        } else {
            this.state.dxfCam.selectedCurveId = hit.curveId;
            this.state.dxfCam.selectedSegmentId = hit.segmentId;
            if (this.state.dxfCam.selectionMode === 'segment') {
                this.state.dxfCam.expandedCurveIds.add(hit.curveId);
            }
        }
        this._renderSelectionInspector();
        this._renderCurveList();
        this.canvasEditor.render();
    }

    _renderSelectionInspector() {
        const container = document.getElementById('dxf-selection-inspector');
        if (!container) return;

        const model = this.state.dxfCam.model;
        if (!model || !this.state.dxfCam.selectedCurveId) {
            container.innerHTML =
                '<div class="muted-label">Click a curve or segment on the canvas or list below to customize its cutting depth.</div>';
            return;
        }

        const mode = this.state.dxfCam.selectionMode;
        const stockTop = this.state.panel.airThreshold;
        const globalDepth = this.state.dxfCam.globalDepth;
        const curve = this._findCurve(this.state.dxfCam.selectedCurveId);
        if (!curve) return;

        if (mode === 'segment') {
            const seg = this._findSegment(curve.id, this.state.dxfCam.selectedSegmentId) || curve.segments[0];
            if (!seg) return;
            this.state.dxfCam.selectedSegmentId = seg.id;

            const effDepth = resolveSegmentCutDepth(curve, seg, globalDepth);
            const effZ = cutDepthToTargetZ(effDepth, stockTop);
            const source = resolveSegmentDepthSource(curve, seg);
            const extraInfo =
                seg.type === 'arc'
                    ? `ARC R=${seg.radius.toFixed(2)} mm`
                    : `LINE L=${seg.length.toFixed(2)} mm`;

            container.innerHTML = `
                <div class="cfg-card-title">${curve.name} → Segment #${seg.index + 1} (${extraInfo})</div>
                <div class="cfg-row">
                    <span class="muted-label">Depth Source:</span>
                    <span class="depth-pill ${source === 'segment' || source === 'curve' ? 'custom' : ''}">${source.toUpperCase()}</span>
                </div>
                <div class="cfg-row">
                    <label for="dxf-selected-depth">Segment Depth (from top):</label>
                    <input type="number" id="dxf-selected-depth" class="cfg-input" min="0" step="0.5" value="${effDepth}">
                </div>
                <div class="cfg-row">
                    <span class="muted-label">Resulting Z:</span>
                    <span class="accent-val" id="dxf-selected-z-val">Z = ${effZ.toFixed(3)} mm</span>
                </div>
                <div class="btn-row-2">
                    <button type="button" class="btn-chip" id="dxf-sel-through-btn">Through (Z=0)</button>
                    <button type="button" class="btn-chip" id="dxf-sel-reset-btn">Inherit Curve/Global</button>
                </div>
                <label class="checkbox-container" style="margin-top:4px; margin-bottom:0;">
                    <input type="checkbox" id="dxf-sel-enable-cb" ${seg.enabled !== false ? 'checked' : ''}>
                    <span>Include this segment in cut</span>
                </label>
            `;

            const depthInput = document.getElementById('dxf-selected-depth');
            depthInput.addEventListener('input', () => {
                const v = parseFloat(depthInput.value);
                if (Number.isNaN(v) || v < 0) return;
                seg.depthOverride = v;
                document.getElementById('dxf-selected-z-val').textContent = `Z = ${cutDepthToTargetZ(
                    v,
                    stockTop
                ).toFixed(3)} mm`;
                this._renderCurveList();
                this.canvasEditor.render();
            });

            document.getElementById('dxf-sel-through-btn').addEventListener('click', () => {
                seg.depthOverride = stockTop;
                this._renderSelectionInspector();
                this._renderCurveList();
                this.canvasEditor.render();
            });

            document.getElementById('dxf-sel-reset-btn').addEventListener('click', () => {
                seg.depthOverride = null;
                this._renderSelectionInspector();
                this._renderCurveList();
                this.canvasEditor.render();
            });

            document.getElementById('dxf-sel-enable-cb').addEventListener('change', (e) => {
                seg.enabled = e.target.checked;
                this._renderCurveList();
                this.canvasEditor.render();
            });
            return;
        }

        // Whole Curve (Contour) mode
        const segOverridesCount = curve.segments.filter(
            (s) => s.depthOverride !== null && s.depthOverride !== undefined
        ).length;
        const effDepth = curve.depthOverride ?? globalDepth;
        const effZ = cutDepthToTargetZ(effDepth, stockTop);
        const sourceLabel =
            segOverridesCount > 0 ? 'MIXED SEGMENTS' : curve.depthOverride !== null ? 'CURVE' : 'GLOBAL';

        container.innerHTML = `
            <div class="cfg-card-title">${curve.name} (${curve.segments.length} segs, ${curve.totalLength.toFixed(1)} mm)</div>
            <div class="cfg-row">
                <span class="muted-label">Depth Source:</span>
                <span class="depth-pill ${
                    segOverridesCount > 0 ? 'mixed' : curve.depthOverride !== null ? 'custom' : ''
                }">${sourceLabel}</span>
            </div>
            <div class="cfg-row">
                <label for="dxf-selected-depth">Curve Depth (from top):</label>
                <input type="number" id="dxf-selected-depth" class="cfg-input" min="0" step="0.5" value="${effDepth}">
            </div>
            <div class="cfg-row">
                <span class="muted-label">Resulting Z:</span>
                <span class="accent-val" id="dxf-selected-z-val">Z = ${effZ.toFixed(3)} mm</span>
            </div>
            <div class="btn-row-2">
                <button type="button" class="btn-chip" id="dxf-sel-through-btn">Through (Z=0)</button>
                <button type="button" class="btn-chip" id="dxf-sel-reset-btn">Use Global</button>
            </div>
            <div class="cfg-row" style="margin-top:2px;">
                <label class="checkbox-container" style="margin-bottom:0;">
                    <input type="checkbox" id="dxf-sel-enable-cb" ${curve.enabled ? 'checked' : ''}>
                    <span>Enable curve</span>
                </label>
                <button type="button" class="btn-chip" id="dxf-sel-reverse-btn">Reverse Dir</button>
            </div>
        `;

        const depthInput = document.getElementById('dxf-selected-depth');
        depthInput.addEventListener('input', () => {
            const v = parseFloat(depthInput.value);
            if (Number.isNaN(v) || v < 0) return;
            curve.depthOverride = v;
            // Applying depth to whole curve clears child segment overrides so the entire curve is uniform
            for (const s of curve.segments) s.depthOverride = null;
            document.getElementById('dxf-selected-z-val').textContent = `Z = ${cutDepthToTargetZ(
                v,
                stockTop
            ).toFixed(3)} mm`;
            this._renderCurveList();
            this.canvasEditor.render();
        });

        document.getElementById('dxf-sel-through-btn').addEventListener('click', () => {
            curve.depthOverride = stockTop;
            for (const s of curve.segments) s.depthOverride = null;
            this._renderSelectionInspector();
            this._renderCurveList();
            this.canvasEditor.render();
        });

        document.getElementById('dxf-sel-reset-btn').addEventListener('click', () => {
            curve.depthOverride = null;
            for (const s of curve.segments) s.depthOverride = null;
            this._renderSelectionInspector();
            this._renderCurveList();
            this.canvasEditor.render();
        });

        document.getElementById('dxf-sel-enable-cb').addEventListener('change', (e) => {
            curve.enabled = e.target.checked;
            this._renderCurveList();
            this.canvasEditor.render();
        });

        document.getElementById('dxf-sel-reverse-btn').addEventListener('click', () => {
            reverseCurve(curve);
            this._renderCurveList();
            this.canvasEditor.render();
            this.onToast?.(`Reversed direction of ${curve.name}.`);
        });
    }

    _renderCurveList() {
        const listEl = document.getElementById('dxf-curve-list');
        if (!listEl) return;

        const model = this.state.dxfCam.model;
        if (!model || model.curves.length === 0) {
            listEl.innerHTML = '<div class="muted-label">No curves loaded.</div>';
            return;
        }

        const stockTop = this.state.panel.airThreshold;
        const globalDepth = this.state.dxfCam.globalDepth;
        listEl.innerHTML = '';

        for (const curve of model.curves) {
            const item = document.createElement('div');
            const isExpanded = this.state.dxfCam.expandedCurveIds.has(curve.id);
            const isCurveSelected = this.state.dxfCam.selectedCurveId === curve.id;

            item.className = `curve-item${isCurveSelected ? ' selected' : ''}${curve.enabled ? '' : ' disabled'}`;
            item.dataset.curveId = curve.id;

            const hasSegOverrides = curve.segments.some(
                (s) => s.depthOverride !== null && s.depthOverride !== undefined
            );
            const curveDepth = curve.depthOverride ?? globalDepth;
            const curveZ = cutDepthToTargetZ(curveDepth, stockTop);

            const row = document.createElement('div');
            row.className = 'curve-row';

            const expandBtn = document.createElement('button');
            expandBtn.type = 'button';
            expandBtn.className = 'curve-expand-btn';
            expandBtn.textContent = isExpanded ? '▼' : '▶';
            expandBtn.title = 'Expand/collapse segments';
            expandBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (isExpanded) this.state.dxfCam.expandedCurveIds.delete(curve.id);
                else this.state.dxfCam.expandedCurveIds.add(curve.id);
                this._renderCurveList();
            });

            const enableCb = document.createElement('input');
            enableCb.type = 'checkbox';
            enableCb.checked = curve.enabled;
            enableCb.title = 'Include curve in toolpath';
            enableCb.addEventListener('click', (e) => e.stopPropagation());
            enableCb.addEventListener('change', () => {
                curve.enabled = enableCb.checked;
                this._renderSelectionInspector();
                this._renderCurveList();
                this.canvasEditor.render();
            });

            const nameSpan = document.createElement('span');
            nameSpan.className = 'curve-name';
            nameSpan.textContent = `${curve.name} (${curve.segments.length})`;

            const pill = document.createElement('span');
            pill.className = `depth-pill${
                hasSegOverrides ? ' mixed' : curve.depthOverride !== null ? 'custom' : ''
            }`;
            pill.textContent = hasSegOverrides ? 'MIXED' : `d${curveDepth} / Z${curveZ}`;

            row.appendChild(expandBtn);
            row.appendChild(enableCb);
            row.appendChild(nameSpan);
            row.appendChild(pill);

            row.addEventListener('click', () => {
                this.state.dxfCam.selectedCurveId = curve.id;
                if (!curve.segments.some((s) => s.id === this.state.dxfCam.selectedSegmentId)) {
                    this.state.dxfCam.selectedSegmentId = curve.segments[0]?.id || null;
                }
                this._renderSelectionInspector();
                this._renderCurveList();
                this.canvasEditor.render();
            });

            item.appendChild(row);

            if (isExpanded) {
                const segList = document.createElement('div');
                segList.className = 'segment-list';

                for (const seg of curve.segments) {
                    const segRow = document.createElement('div');
                    const isSegSelected =
                        this.state.dxfCam.selectionMode === 'segment' &&
                        this.state.dxfCam.selectedSegmentId === seg.id;
                    segRow.className = `segment-row${isSegSelected ? ' selected' : ''}`;
                    segRow.dataset.segmentId = seg.id;

                    const effD = resolveSegmentCutDepth(curve, seg, globalDepth);
                    const effZ = cutDepthToTargetZ(effD, stockTop);
                    const isCustom = seg.depthOverride !== null && seg.depthOverride !== undefined;

                    const desc =
                        seg.type === 'arc'
                            ? `#${seg.index + 1} Arc R${seg.radius.toFixed(1)}`
                            : `#${seg.index + 1} Line ${seg.length.toFixed(1)}mm`;

                    segRow.innerHTML = `
                        <span>${desc}</span>
                        <span class="depth-pill ${isCustom ? 'custom' : ''}">d${effD} / Z${effZ}</span>
                    `;

                    segRow.addEventListener('click', (e) => {
                        e.stopPropagation();
                        this.state.dxfCam.selectedCurveId = curve.id;
                        this.state.dxfCam.selectedSegmentId = seg.id;
                        // Automatically switch into segment mode if user clicks a specific child segment
                        if (this.state.dxfCam.selectionMode !== 'segment') {
                            this.state.dxfCam.selectionMode = 'segment';
                            document.querySelectorAll('#dxf-selection-mode .mode-btn').forEach((b) => {
                                b.classList.toggle('active', b.dataset.dxfMode === 'segment');
                            });
                        }
                        this._renderSelectionInspector();
                        this._renderCurveList();
                        this.canvasEditor.render();
                    });

                    segList.appendChild(segRow);
                }

                item.appendChild(segList);
            }

            listEl.appendChild(item);
        }
    }
}
