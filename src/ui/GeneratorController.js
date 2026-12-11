/**
 * Controller for the Parametric Shape Generator workspace.
 * Migrates all features from `generator.html` into the unified dark-theme suite
 * and adds direct `.nc` G-code generation (using the shared Vergano CPS postprocessor)
 * plus one-click transfer into the DXF CAM Editor and 3D G-Code Visualizer.
 */
import {
    generateShapeData,
    buildShapeSvg,
    buildShapeDxf,
} from '../generator/shapes.js';
import { GENERATOR_PRESETS } from '../generator/presets.js';
import {
    cutDepthToTargetZ,
    prepareContoursForPostProcessor,
} from '../dxf/contourModel.js';
import { generateGCodeFromContours } from '../gcode/postProcessor.js';
import { GeneratorPreviewScene } from '../scene/GeneratorPreviewScene.js';

export class GeneratorController {
    constructor({
        state,
        onPreviewNc,
        onDownloadNc,
        onDownloadTextFile,
        onSendToDxfCam,
        onSendToNesting,
        onToast,
    }) {
        this.state = state;
        this.onPreviewNc = onPreviewNc;
        this.onDownloadNc = onDownloadNc;
        this.onDownloadTextFile = onDownloadTextFile;
        this.onSendToDxfCam = onSendToDxfCam;
        this.onSendToNesting = onSendToNesting;
        this.onToast = onToast;

        this.inputs = {
            dia: document.getElementById('gen-dia'),
            points: document.getElementById('gen-points'),
            inner: document.getElementById('gen-inner'),
            corner: document.getElementById('gen-corner'),
            polyStretchToggle: document.getElementById('gen-poly-stretch-toggle'),
            polyStretch: document.getElementById('gen-poly-stretch'),

            rectW: document.getElementById('gen-rect-w'),
            rectH: document.getElementById('gen-rect-h'),
            rectSkew: document.getElementById('gen-rect-skew'),
            rectCorner: document.getElementById('gen-rect-corner'),
            rectC1Toggle: document.getElementById('gen-rect-c1-toggle'),
            rectC1: document.getElementById('gen-rect-c1'),
            rectC2Toggle: document.getElementById('gen-rect-c2-toggle'),
            rectC2: document.getElementById('gen-rect-c2'),
            rectC3Toggle: document.getElementById('gen-rect-c3-toggle'),
            rectC3: document.getElementById('gen-rect-c3'),
            rectC4Toggle: document.getElementById('gen-rect-c4-toggle'),
            rectC4: document.getElementById('gen-rect-c4'),

            ellA: document.getElementById('gen-ell-a'),
            ellB: document.getElementById('gen-ell-b'),
            ellModeToggle: document.getElementById('gen-ell-mode-toggle'),
            ellStretchToggle: document.getElementById('gen-ell-stretch-toggle'),
            ellStretch: document.getElementById('gen-ell-stretch'),

            pixelToggle: document.getElementById('gen-pixel-toggle'),
            pixelSize: document.getElementById('gen-pixel-size'),
            thick: document.getElementById('gen-thick'),
            cutDepth: document.getElementById('gen-cut-depth'),
            marginX: document.getElementById('gen-margin-x'),
            marginY: document.getElementById('gen-margin-y'),
        };

        this.preview3D = new GeneratorPreviewScene(
            document.getElementById('gen-preview-3d'),
            document.getElementById('gen-canvas-3d')
        );

        this._bindTabs();
        this._bindInputs();
        this._bindExports();

        this._refreshToggles();
        this._renderPresets();
        this.update();
    }

    onActivate() {
        this.preview3D.setActive(true);
        this._updateTargetZReadout();
        requestAnimationFrame(() => this.preview3D.resize());
    }

    onDeactivate() {
        this.preview3D.setActive(false);
    }

    _readParamsFromInputs() {
        const p = this.state.generator.params;
        p.dia = parseFloat(this.inputs.dia.value);
        p.points = parseInt(this.inputs.points.value, 10);
        p.inner = parseInt(this.inputs.inner.value, 10);
        p.corner = parseFloat(this.inputs.corner.value);
        p.polyStretchToggle = this.inputs.polyStretchToggle.checked;
        p.polyStretch = parseFloat(this.inputs.polyStretch.value);

        p.rectW = parseFloat(this.inputs.rectW.value);
        p.rectH = parseFloat(this.inputs.rectH.value);
        p.rectSkew = parseFloat(this.inputs.rectSkew.value);
        p.rectCorner = parseFloat(this.inputs.rectCorner.value);
        p.rectC1Toggle = this.inputs.rectC1Toggle.checked;
        p.rectC1 = parseFloat(this.inputs.rectC1.value);
        p.rectC2Toggle = this.inputs.rectC2Toggle.checked;
        p.rectC2 = parseFloat(this.inputs.rectC2.value);
        p.rectC3Toggle = this.inputs.rectC3Toggle.checked;
        p.rectC3 = parseFloat(this.inputs.rectC3.value);
        p.rectC4Toggle = this.inputs.rectC4Toggle.checked;
        p.rectC4 = parseFloat(this.inputs.rectC4.value);

        p.ellA = parseFloat(this.inputs.ellA.value);
        p.ellB = parseFloat(this.inputs.ellB.value);
        p.ellModeToggle = this.inputs.ellModeToggle.checked;
        p.ellStretchToggle = this.inputs.ellStretchToggle.checked;
        p.ellStretch = parseFloat(this.inputs.ellStretch.value);

        p.pixelToggle = this.inputs.pixelToggle.checked;
        p.pixelSize = parseFloat(this.inputs.pixelSize.value);
        p.thick = parseFloat(this.inputs.thick.value);
        p.marginX = parseFloat(this.inputs.marginX.value) || 0;
        p.marginY = parseFloat(this.inputs.marginY.value) || 0;

        this.state.generator.cutDepth = Math.max(0, parseFloat(this.inputs.cutDepth.value) || 0);
        return p;
    }

    _syncValueBadges() {
        const p = this.state.generator.params;
        document.getElementById('gen-val-dia').textContent = p.dia;
        document.getElementById('gen-val-points').textContent = p.points;
        document.getElementById('gen-val-inner').textContent = `${p.inner}%`;
        document.getElementById('gen-val-corner').textContent = p.corner;
        document.getElementById('gen-val-poly-stretch').textContent = p.polyStretch;

        document.getElementById('gen-val-rect-w').textContent = p.rectW;
        document.getElementById('gen-val-rect-h').textContent = p.rectH;
        document.getElementById('gen-val-rect-skew').textContent = p.rectSkew;
        document.getElementById('gen-val-rect-corner').textContent = p.rectCorner;
        document.getElementById('gen-val-rect-c1').textContent = p.rectC1;
        document.getElementById('gen-val-rect-c2').textContent = p.rectC2;
        document.getElementById('gen-val-rect-c3').textContent = p.rectC3;
        document.getElementById('gen-val-rect-c4').textContent = p.rectC4;

        document.getElementById('gen-val-ell-a').textContent = p.ellA;
        document.getElementById('gen-val-ell-b').textContent = p.ellB;
        document.getElementById('gen-val-ell-stretch').textContent = p.ellStretch;

        document.getElementById('gen-val-pixel-size').textContent = p.pixelSize;
        document.getElementById('gen-val-thick').textContent = p.thick;
        this._updateTargetZReadout();
    }

    _updateTargetZReadout() {
        const thick = this.state.generator.params.thick;
        const cutDepth = this.state.generator.cutDepth;
        const targetZ = cutDepthToTargetZ(cutDepth, thick);
        const el = document.getElementById('gen-target-z-val');
        if (el) el.textContent = `Z = ${targetZ.toFixed(3)} mm`;
    }

    _refreshToggles() {
        const polyStretchChecked = this.inputs.polyStretchToggle.checked;
        document.getElementById('gen-poly-stretch-wrap').style.display = polyStretchChecked ? 'block' : 'none';
        if (polyStretchChecked) {
            this.inputs.points.min = '4';
            this.inputs.points.step = '2';
            const val = parseInt(this.inputs.points.value, 10);
            if (val % 2 !== 0) this.inputs.points.value = String(val + 1);
        } else {
            this.inputs.points.min = '3';
            this.inputs.points.step = '1';
        }

        document.getElementById('gen-rect-c1-wrap').style.display = this.inputs.rectC1Toggle.checked ? 'block' : 'none';
        document.getElementById('gen-rect-c2-wrap').style.display = this.inputs.rectC2Toggle.checked ? 'block' : 'none';
        document.getElementById('gen-rect-c3-wrap').style.display = this.inputs.rectC3Toggle.checked ? 'block' : 'none';
        document.getElementById('gen-rect-c4-wrap').style.display = this.inputs.rectC4Toggle.checked ? 'block' : 'none';
        document.getElementById('gen-ell-b-wrap').style.display = this.inputs.ellModeToggle.checked ? 'block' : 'none';
        document.getElementById('gen-ell-stretch-wrap').style.display = this.inputs.ellStretchToggle.checked
            ? 'block'
            : 'none';
        document.getElementById('gen-pixel-wrap').style.display = this.inputs.pixelToggle.checked ? 'block' : 'none';
    }

    _bindTabs() {
        const tabBtns = document.querySelectorAll('#gen-shape-tabs .mode-btn');
        tabBtns.forEach((btn) => {
            btn.addEventListener('click', () => {
                const tabId = btn.dataset.genTab;
                this.state.generator.params.tab = tabId;
                tabBtns.forEach((b) => b.classList.toggle('active', b === btn));
                document.querySelectorAll('.gen-tab-pane').forEach((pane) => {
                    pane.classList.toggle('active', pane.id === `gen-tab-${tabId}`);
                });
                this._renderPresets();
                this.update();
            });
        });
    }

    _bindInputs() {
        const toggleKeys = [
            'polyStretchToggle',
            'rectC1Toggle',
            'rectC2Toggle',
            'rectC3Toggle',
            'rectC4Toggle',
            'ellModeToggle',
            'ellStretchToggle',
            'pixelToggle',
        ];
        toggleKeys.forEach((key) => {
            this.inputs[key].addEventListener('change', () => {
                this._refreshToggles();
                this.update();
            });
        });

        // Keep cutDepth tracking thickness automatically if user was at through-cut
        this.inputs.thick.addEventListener('input', () => {
            const prevThick = this.state.generator.params.thick;
            const nextThick = parseFloat(this.inputs.thick.value);
            if (Math.abs(this.state.generator.cutDepth - prevThick) < 1e-4) {
                this.inputs.cutDepth.value = String(nextThick);
            }
            this.update();
        });

        Object.entries(this.inputs).forEach(([key, input]) => {
            if (key === 'thick' || toggleKeys.includes(key)) return;
            input.addEventListener('input', () => this.update());
        });
    }

    _renderPresets() {
        const grid = document.getElementById('gen-presets-grid');
        if (!grid) return;
        const tab = this.state.generator.params.tab;
        const list = GENERATOR_PRESETS[tab] || [];
        grid.innerHTML = '';

        for (const preset of list) {
            const card = document.createElement('div');
            card.className = 'preset-card';
            card.dataset.presetName = preset.name;

            const previewData = generateShapeData(tab, {
                ...this.state.generator.params,
                ...preset.params,
            });
            const thumbSvg = buildShapeSvg(previewData, {
                pad: 14,
                fill: 'rgba(14, 99, 156, 0.55)',
                stroke: '#4ec9b0',
                strokeWidth: Math.max(2, previewData.bLimit / 75),
            });

            card.innerHTML = `
                <div class="preset-thumb">${thumbSvg}</div>
                <div class="preset-name">${preset.name}</div>
                <div class="preset-desc">${preset.desc}</div>
            `;

            card.addEventListener('click', () => this.applyPreset(preset.params));
            grid.appendChild(card);
        }
    }

    applyPreset(params) {
        for (const [key, val] of Object.entries(params)) {
            const input = this.inputs[key];
            if (!input) continue;
            if (input.type === 'checkbox') input.checked = Boolean(val);
            else input.value = String(val);
        }
        this._refreshToggles();
        this.update();
    }

    update() {
        const params = this._readParamsFromInputs();
        this._syncValueBadges();

        const data = generateShapeData(params.tab, params);
        this.state.generator.lastShapeData = data;

        // 2D SVG preview
        const preview2D = document.getElementById('gen-preview-2d');
        if (preview2D) {
            preview2D.innerHTML = buildShapeSvg(data, {
                pad: Math.max(12, data.bLimit * 0.08),
                fill: 'rgba(14, 99, 156, 0.45)',
                stroke: '#4ec9b0',
                strokeWidth: Math.max(1.2, data.bLimit / 140),
            });
        }

        const dimsEl = document.getElementById('gen-dims-label');
        if (dimsEl) {
            dimsEl.textContent = `${data.bounds.width.toFixed(1)} × ${data.bounds.height.toFixed(1)} mm`;
        }
        const segsEl = document.getElementById('gen-segs-label');
        if (segsEl) {
            const arcCount = data.primitives.filter((pr) => pr.type === 'arc').length;
            const lineCount = data.primitives.length - arcCount;
            segsEl.textContent = `${data.primitives.length} segs (${lineCount}L / ${arcCount}A)`;
        }

        this.preview3D.updateShape(data);
    }

    buildGCode() {
        const data = this.state.generator.lastShapeData || generateShapeData(this.state.generator.params.tab, this.state.generator.params);
        if (!data || data.contour.segments.length === 0) {
            this.onToast?.('Unable to generate empty shape.');
            return null;
        }

        const stockTopZ = this.state.generator.params.thick;
        const cutDepth = this.state.generator.cutDepth;
        const marginX = this.state.generator.params.marginX;
        const marginY = this.state.generator.params.marginY;

        // Shift shape into positive panel coordinates starting at (marginX, marginY)
        const offsetX = Math.round((marginX - data.bounds.minX) * 1000) / 1000;
        const offsetY = Math.round((marginY - data.bounds.minY) * 1000) / 1000;

        const prepared = prepareContoursForPostProcessor([data.contour], {
            stockTopZ,
            globalDepth: cutDepth,
            offsetX,
            offsetY,
        });

        const shapeName = `shape-${data.tab}`;
        const res = generateGCodeFromContours(prepared, {
            params: {
                ...this.state.postProcessor,
                knifeHeight: this.state.knife.height,
                knifeWidthTop: this.state.knife.maxWidth,
                knifeWidthBottom: this.state.knife.tipWidth,
            },
            stockTopZ,
            programName: shapeName,
            author: 'Tangential Knife Generator',
        });

        return {
            gcode: res.gcode,
            fileName: `${shapeName}.nc`,
            stockTopZ,
            meta: res,
        };
    }

    _bindExports() {
        document.getElementById('gen-preview-nc-btn').addEventListener('click', () => {
            const res = this.buildGCode();
            if (!res) return;
            this.onPreviewNc?.(res.gcode, res.fileName, res.stockTopZ);
        });

        document.getElementById('gen-download-nc-btn').addEventListener('click', () => {
            const res = this.buildGCode();
            if (!res) return;
            this.onDownloadNc?.(res.gcode, res.fileName, res.stockTopZ);
        });

        document.getElementById('gen-send-dxf-cam-btn').addEventListener('click', () => {
            const data = this.state.generator.lastShapeData;
            if (!data) return;
            const offsetX = Math.round((this.state.generator.params.marginX - data.bounds.minX) * 100) / 100;
            const offsetY = Math.round((this.state.generator.params.marginY - data.bounds.minY) * 100) / 100;
            const model = {
                units: 'mm',
                layers: ['0'],
                ignoredEntities: {},
                curves: [structuredClone(data.contour)],
                totalSegments: data.contour.segments.length,
                bounds: { ...data.bounds },
            };
            this.onSendToDxfCam?.(model, `shape-${data.tab}.dxf`, {
                offsetX,
                offsetY,
                stockTopZ: this.state.generator.params.thick,
                globalDepth: this.state.generator.cutDepth,
            });
        });

        document.getElementById('gen-send-nesting-btn')?.addEventListener('click', () => {
            const data = this.state.generator.lastShapeData;
            if (!data) return;
            this.onSendToNesting?.(
                [structuredClone(data.contour)],
                `shape-${data.tab}.dxf`,
                this.state.generator.cutDepth,
                this.state.generator.params.thick
            );
        });

        document.getElementById('gen-download-dxf-btn').addEventListener('click', () => {
            const data = this.state.generator.lastShapeData;
            if (!data) return;
            const dxf = buildShapeDxf(data);
            this.onDownloadTextFile?.(`shape-${data.tab}.dxf`, dxf, 'application/dxf');
            this.onToast?.(`Downloaded shape-${data.tab}.dxf`);
        });

        document.getElementById('gen-download-svg-btn').addEventListener('click', () => {
            const data = this.state.generator.lastShapeData;
            if (!data) return;
            const svg = buildShapeSvg(data, { fill: '#005c91', stroke: 'none', strokeWidth: 0 });
            this.onDownloadTextFile?.(`shape-${data.tab}.svg`, svg, 'image/svg+xml');
            this.onToast?.(`Downloaded shape-${data.tab}.svg`);
        });
    }
}
