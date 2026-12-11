/**
 * Controller for the Sheet Nesting workspace.
 * Supports Footprint Grid, Puzzle (Rotations + Spacing), Common-Line / Tangent Wave (Zero Spacing),
 * Axis Priority (X / Y / Compact Cluster), and Scrap Cutoff ("Remnant Trim").
 */
import { parseDxfText } from '../dxf/parser.js';
import { buildContourModel } from '../dxf/contourModel.js';
import { runNesting } from '../nesting/nestingEngine.js';
import { generateGCodeFromContours } from '../gcode/postProcessor.js';
import { NestingCanvas } from './NestingCanvas.js';

export class NestingController {
    constructor({
        state,
        getSourcePart,
        onPreviewNc,
        onDownloadNc,
        onToast,
    }) {
        this.state = state;
        this.getSourcePart = getSourcePart;
        this.onPreviewNc = onPreviewNc;
        this.onDownloadNc = onDownloadNc;
        this.onToast = onToast;

        this.canvas = new NestingCanvas({
            canvas: document.getElementById('nest-canvas'),
            wrapper: document.getElementById('nest-canvas-wrapper'),
            coordsEl: document.getElementById('nest-coords-readout'),
            state,
        });

        this._bindSourceControls();
        this._bindModeAndOptionControls();
        this._bindCanvasToolbar();
        this._bindOutputActions();

        this._syncUiFromState();
    }

    onActivate() {
        // Auto-import current part if none loaded yet
        if (!this.state.nesting.sourceCurves || this.state.nesting.sourceCurves.length === 0) {
            const auto = this.getSourcePart?.('auto');
            if (auto && auto.curves.length > 0) {
                this.setSourcePart(auto.curves, auto.name, auto.globalDepth);
            }
        }
        this._syncUiFromState();
        requestAnimationFrame(() => {
            this.canvas.fitSheet();
        });
    }

    setSourcePart(curves, name, globalDepth) {
        this.state.nesting.sourceCurves = structuredClone(curves);
        this.state.nesting.sourceName = name || 'Part';
        if (globalDepth !== undefined) {
            this.state.nesting.options.globalDepth = globalDepth;
        }
        this._updateSourceSummary();
        this.runAndRender({ fit: true });
    }

    _updateSourceSummary() {
        const el = document.getElementById('nest-source-meta');
        if (!el) return;
        const curves = this.state.nesting.sourceCurves;
        if (!curves || curves.length === 0) {
            el.textContent = 'No source part selected. Pull from DXF CAM, Shape Generator, or load a .dxf file.';
            return;
        }
        const segCount = curves.reduce((s, c) => s + c.segments.length, 0);
        el.innerHTML = `Active Part: <strong>${this.state.nesting.sourceName}</strong> (${curves.length} curve${
            curves.length === 1 ? '' : 's'
        }, ${segCount} segs)`;
    }

    _syncUiFromState() {
        const opts = this.state.nesting.options;
        document.querySelectorAll('#nest-mode-selector .mode-btn').forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.nestMode === opts.mode);
        });

        const spacingInput = document.getElementById('nest-spacing');
        const spacingHint = document.getElementById('nest-spacing-hint');
        if (opts.mode === 'common-line') {
            spacingInput.value = '0';
            spacingInput.disabled = true;
            if (spacingHint) {
                spacingHint.textContent =
                    'Zero spacing active: shared straight edges are deduplicated and tangent circles/ellipses cut as a continuous wave.';
            }
        } else {
            spacingInput.disabled = false;
            spacingInput.value = String(opts.spacing);
            if (spacingHint) {
                spacingHint.textContent =
                    opts.mode === 'footprint'
                        ? 'Simple bounding-box grid using each part footprint + spacing.'
                        : 'Polygon-aware interlocking with rotations (e.g. flipped triangles, hex circles) + spacing.';
            }
        }

        document.getElementById('nest-rotation-step').value = String(opts.rotationStepDeg);
        document.getElementById('nest-fill-sheet').checked = Boolean(opts.fillSheet);
        document.getElementById('nest-target-count-row').style.display = opts.fillSheet ? 'none' : 'flex';
        document.getElementById('nest-target-count').value = String(opts.targetCount);
        document.getElementById('nest-margin-x').value = String(opts.marginX);
        document.getElementById('nest-margin-y').value = String(opts.marginY);

        document.getElementById('nest-prio-x').checked = opts.axisPriority === 'x';
        document.getElementById('nest-prio-y').checked = opts.axisPriority === 'y';
        const axisBadge = document.getElementById('nest-axis-mode-label');
        if (axisBadge) {
            axisBadge.textContent =
                opts.axisPriority === 'x'
                    ? 'Row-by-Row (X Axis Priority)'
                    : opts.axisPriority === 'y'
                    ? 'Column-by-Column (Y Axis Priority)'
                    : 'Compact Cluster (Both Off — Flower / Tight Group)';
        }

        document.getElementById('nest-scrap-toggle').checked = Boolean(opts.enableScrapCutoff);
        document.getElementById('nest-scrap-controls').style.display = opts.enableScrapCutoff ? 'flex' : 'none';
        document.getElementById('nest-scrap-offset').value = String(opts.scrapCutoffOffset);
        document.getElementById('nest-scrap-mode').value = opts.scrapCutoffMode;

        this._updateSourceSummary();
    }

    _bindSourceControls() {
        document.getElementById('nest-use-dxf-btn').addEventListener('click', () => {
            const part = this.getSourcePart?.('dxf-cam');
            if (!part || part.curves.length === 0) {
                this.onToast?.('Load a DXF in DXF CAM Editor first.');
                return;
            }
            this.setSourcePart(part.curves, part.name, part.globalDepth);
            this.onToast?.(`Loaded part from DXF CAM: ${part.name}`);
        });

        document.getElementById('nest-use-gen-btn').addEventListener('click', () => {
            const part = this.getSourcePart?.('generator');
            if (!part || part.curves.length === 0) {
                this.onToast?.('Generate a shape first.');
                return;
            }
            this.setSourcePart(part.curves, part.name, part.globalDepth);
            this.onToast?.(`Loaded part from Generator: ${part.name}`);
        });

        const loadBtn = document.getElementById('nest-load-dxf-btn');
        const fileInput = document.getElementById('nest-dxf-file-input');
        loadBtn.addEventListener('click', async () => {
            try {
                if ('showOpenFilePicker' in window) {
                    const [handle] = await window.showOpenFilePicker({
                        types: [{ description: 'DXF Drawings', accept: { 'application/dxf': ['.dxf'], 'text/plain': ['.dxf'] } }],
                        multiple: false,
                    });
                    if (handle) {
                        const file = await handle.getFile();
                        const model = buildContourModel(parseDxfText(await file.text()));
                        this.setSourcePart(model.curves, file.name, this.state.panel.airThreshold);
                        this.onToast?.(`Loaded ${file.name} for nesting.`);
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
            }
        });

        fileInput.addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            const model = buildContourModel(parseDxfText(await file.text()));
            this.setSourcePart(model.curves, file.name, this.state.panel.airThreshold);
            this.onToast?.(`Loaded ${file.name} for nesting.`);
            fileInput.value = '';
        });
    }

    _bindModeAndOptionControls() {
        const opts = this.state.nesting.options;

        document.querySelectorAll('#nest-mode-selector .mode-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                opts.mode = btn.dataset.nestMode;
                this._syncUiFromState();
                this.runAndRender();
            });
        });

        document.getElementById('nest-spacing').addEventListener('input', (e) => {
            const v = parseFloat(e.target.value);
            if (Number.isNaN(v) || v < 0) return;
            opts.spacing = v;
            this.runAndRender();
        });

        document.getElementById('nest-rotation-step').addEventListener('change', (e) => {
            opts.rotationStepDeg = parseInt(e.target.value, 10) || 0;
            this.runAndRender();
        });

        document.getElementById('nest-fill-sheet').addEventListener('change', (e) => {
            opts.fillSheet = e.target.checked;
            this._syncUiFromState();
            this.runAndRender();
        });

        document.getElementById('nest-target-count').addEventListener('input', (e) => {
            const v = parseInt(e.target.value, 10);
            if (Number.isNaN(v) || v < 1) return;
            opts.targetCount = v;
            this.runAndRender();
        });

        document.getElementById('nest-margin-x').addEventListener('input', (e) => {
            const v = parseFloat(e.target.value);
            if (Number.isNaN(v) || v < 0) return;
            opts.marginX = v;
            this.runAndRender();
        });

        document.getElementById('nest-margin-y').addEventListener('input', (e) => {
            const v = parseFloat(e.target.value);
            if (Number.isNaN(v) || v < 0) return;
            opts.marginY = v;
            this.runAndRender();
        });

        // Axis priority toggles: mutually exclusive when ON, both OFF => Compact Cluster ('none')
        const prioX = document.getElementById('nest-prio-x');
        const prioY = document.getElementById('nest-prio-y');

        prioX.addEventListener('change', () => {
            if (prioX.checked) {
                opts.axisPriority = 'x';
            } else {
                opts.axisPriority = prioY.checked ? 'y' : 'none';
            }
            this._syncUiFromState();
            this.runAndRender();
        });

        prioY.addEventListener('change', () => {
            if (prioY.checked) {
                opts.axisPriority = 'y';
            } else {
                opts.axisPriority = prioX.checked ? 'x' : 'none';
            }
            this._syncUiFromState();
            this.runAndRender();
        });

        // Scrap cutoff controls
        document.getElementById('nest-scrap-toggle').addEventListener('change', (e) => {
            opts.enableScrapCutoff = e.target.checked;
            this._syncUiFromState();
            this.runAndRender();
        });

        document.getElementById('nest-scrap-offset').addEventListener('input', (e) => {
            const v = parseFloat(e.target.value);
            if (Number.isNaN(v) || v < 0) return;
            opts.scrapCutoffOffset = v;
            this.runAndRender();
        });

        document.getElementById('nest-scrap-mode').addEventListener('change', (e) => {
            opts.scrapCutoffMode = e.target.value;
            this.runAndRender();
        });

        document.getElementById('nest-run-btn').addEventListener('click', () => {
            this.runAndRender({ fit: true });
        });
    }

    _bindCanvasToolbar() {
        document.getElementById('nest-fit-view-btn').addEventListener('click', () => this.canvas.fitSheet());
        document.getElementById('nest-zoom-in-btn').addEventListener('click', () => this.canvas.zoomBy(1.25));
        document.getElementById('nest-zoom-out-btn').addEventListener('click', () => this.canvas.zoomBy(1 / 1.25));
    }

    _bindOutputActions() {
        document.getElementById('nest-preview-nc-btn').addEventListener('click', () => {
            const res = this.buildGCode();
            if (!res) return;
            this.onPreviewNc?.(res.gcode, res.fileName);
        });

        document.getElementById('nest-download-nc-btn').addEventListener('click', () => {
            const res = this.buildGCode();
            if (!res) return;
            this.onDownloadNc?.(res.gcode, res.fileName);
        });
    }

    runAndRender({ fit = false } = {}) {
        const curves = this.state.nesting.sourceCurves;
        if (!curves || curves.length === 0) {
            this.state.nesting.lastResult = null;
            this._updateStats(null);
            this.canvas.render();
            return;
        }

        const sheet = {
            width: this.state.panel.width || 1220,
            length: this.state.panel.length || 2440,
            stockTopZ: this.state.panel.airThreshold || 16,
        };

        const result = runNesting(curves, sheet, {
            ...this.state.nesting.options,
            globalDepth: this.state.nesting.options.globalDepth ?? sheet.stockTopZ,
        });

        this.state.nesting.lastResult = result;
        this._updateStats(result);
        if (fit) {
            this.canvas.fitSheet();
        } else {
            this.canvas.render();
        }
    }

    _updateStats(result) {
        const set = (id, text) => {
            const el = document.getElementById(id);
            if (el) el.textContent = text;
        };

        if (!result || result.stats.placedCount === 0) {
            set('nest-stat-count', '0');
            set('nest-stat-util', '0.0%');
            set('nest-stat-used', '0 × 0 mm');
            set('nest-stat-remnant', `${this.state.panel.width} × ${this.state.panel.length} mm`);
            set('nest-stat-saved', '-');
            set('nest-stat-opt', 'None');
            return;
        }

        const st = result.stats;
        set('nest-stat-count', String(st.placedCount));
        set('nest-stat-util', `${st.utilizationPercent.toFixed(1)}%`);
        set('nest-stat-used', `${st.usedWidth.toFixed(1)} × ${st.usedHeight.toFixed(1)} mm`);
        set('nest-stat-remnant', `${st.remnantWidth.toFixed(1)} × ${st.remnantLength.toFixed(1)} mm`);

        if (result.waveActive) {
            set('nest-stat-opt', 'Tangent Wave (G1 Continuous)');
            set('nest-stat-saved', `${st.savedSegments} lifts eliminated`);
        } else if (result.mode === 'common-line') {
            set('nest-stat-opt', 'Common-Line Deduplication');
            set('nest-stat-saved', `${st.savedCutLength.toFixed(1)} mm (${st.savedSegments} segs)`);
        } else if (result.mode === 'puzzle') {
            set('nest-stat-opt', 'Interlocking / True-Shape');
            set('nest-stat-saved', `${(st.optimizedCutLength / 1000).toFixed(2)} m total`);
        } else {
            set('nest-stat-opt', 'Bounding-Box Footprint');
            set('nest-stat-saved', `${(st.optimizedCutLength / 1000).toFixed(2)} m total`);
        }
    }

    buildGCode() {
        if (!this.state.nesting.lastResult) {
            this.runAndRender();
        }
        const result = this.state.nesting.lastResult;
        if (!result || result.outputContours.length === 0) {
            this.onToast?.('No nested parts to generate G-code.');
            return null;
        }

        const stockTopZ = this.state.panel.airThreshold;
        const baseName = (this.state.nesting.sourceName || 'nested-sheet').replace(/\.[^.]+$/, '');
        const programName = `${baseName}-nest-${result.stats.placedCount}x`;

        const res = generateGCodeFromContours(result.outputContours, {
            params: {
                ...this.state.postProcessor,
                knifeHeight: this.state.knife.height,
                knifeWidthTop: this.state.knife.maxWidth,
                knifeWidthBottom: this.state.knife.tipWidth,
            },
            stockTopZ,
            programName,
            author: 'Tangential Knife Nesting',
        });

        return {
            gcode: res.gcode,
            fileName: `${programName}.nc`,
            meta: res,
        };
    }
}
