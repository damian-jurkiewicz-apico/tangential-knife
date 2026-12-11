/**
 * Binds sidebar controls, camera buttons, rotation pad, knife mode selector,
 * advanced visual sliders, selected line display, stats display, and toast notifications.
 */
export class SidebarController {
    constructor({ state, sceneManager, panelMesh, toolpathBuilder, onReparse, onSharedConfigChange }) {
        this.state = state;
        this.sceneManager = sceneManager;
        this.panelMesh = panelMesh;
        this.toolpathBuilder = toolpathBuilder;
        this.onReparse = onReparse;
        this.onSharedConfigChange = onSharedConfigChange;
        this.toastTimeout = null;

        this._bindCameraControls();
        this._bindPanelAndKnifeInputs();
        this._bindKnifeModeSelector();
        this._bindAdvancedSliders();
        this._bindSelectedLineCopy();
    }

    syncInputsFromState() {
        document.getElementById('panel-width').value = String(this.state.panel.width);
        document.getElementById('panel-length').value = String(this.state.panel.length);
        document.getElementById('air-threshold').value = String(this.state.panel.airThreshold);
        document.getElementById('knife-height').value = String(this.state.knife.height);
        document.getElementById('knife-tip-width').value = String(this.state.knife.tipWidth);
        document.getElementById('knife-max-width').value = String(this.state.knife.maxWidth);

        this.panelMesh.update({
            width: this.state.panel.width,
            length: this.state.panel.length,
            height: this.state.panel.airThreshold,
        });
    }

    showToast(msg) {
        const toast = document.getElementById('toast');
        if (!toast) return;
        toast.innerText = msg;
        toast.classList.add('toast-visible');
        clearTimeout(this.toastTimeout);
        this.toastTimeout = setTimeout(() => {
            toast.classList.remove('toast-visible');
        }, 2000);
    }

    updateStats(stats) {
        document.getElementById('stat-points').innerText = stats.pointsCount;
        document.getElementById('stat-rotations').innerText = stats.rotations;
        document.getElementById('stat-f').innerText = `${stats.minF.toFixed(0)} / ${stats.maxF.toFixed(0)}`;
        document.getElementById('stat-x').innerText = `${stats.minX.toFixed(1)} / ${stats.maxX.toFixed(1)}`;
        document.getElementById('stat-y').innerText = `${stats.minY.toFixed(1)} / ${stats.maxY.toFixed(1)}`;
        document.getElementById('stat-z').innerText = `${stats.minZ.toFixed(1)} / ${stats.maxZ.toFixed(1)}`;
    }

    resetSelectedLine() {
        this.state.gcode.selectedLineText = '';
        this.state.gcode.selectedLineIndex = -1;
        document.getElementById('selected-line-num').innerText = '-';
        document.getElementById('selected-line-text').innerText = 'Click path in 3D...';
    }

    displaySelectedLine(lineIndex, { autoCopy = false } = {}) {
        const lines = this.state.gcode.lines;
        if (lineIndex < 0 || lineIndex >= lines.length) return;

        const lineContent = lines[lineIndex].trim();
        this.state.gcode.selectedLineIndex = lineIndex;
        this.state.gcode.selectedLineText = lineContent;

        document.getElementById('selected-line-num').innerText = lineIndex + 1;
        document.getElementById('selected-line-text').innerText = lineContent || '(Empty line)';

        if (autoCopy && lineContent && navigator.clipboard) {
            navigator.clipboard
                .writeText(lineContent)
                .then(() => this.showToast(`Copied line: ${lineContent}`))
                .catch(() => this.showToast('Line selected — use Copy Line to copy it.'));
        }
    }

    _bindCameraControls() {
        document.querySelectorAll('[data-view]').forEach((btn) => {
            btn.addEventListener('click', () => {
                this.sceneManager.setView(btn.dataset.view);
            });
        });

        document.querySelectorAll('[data-rotate-x]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const dx = parseFloat(btn.dataset.rotateX) || 0;
                const dy = parseFloat(btn.dataset.rotateY) || 0;
                this.sceneManager.rotateCamera(dx, dy);
            });
        });
    }

    _syncPanelState() {
        this.state.panel.width = parseFloat(document.getElementById('panel-width').value) || 1220;
        this.state.panel.length = parseFloat(document.getElementById('panel-length').value) || 2440;
        this.state.panel.airThreshold = parseFloat(document.getElementById('air-threshold').value) || 16;

        this.panelMesh.update({
            width: this.state.panel.width,
            length: this.state.panel.length,
            height: this.state.panel.airThreshold,
        });
    }

    _syncKnifeState() {
        this.state.knife.height = parseFloat(document.getElementById('knife-height').value) || 25;
        this.state.knife.tipWidth = parseFloat(document.getElementById('knife-tip-width').value) || 1;
        this.state.knife.maxWidth = parseFloat(document.getElementById('knife-max-width').value) || 6;
    }

    _bindPanelAndKnifeInputs() {
        const panelWidthInput = document.getElementById('panel-width');
        const panelLengthInput = document.getElementById('panel-length');
        const airThresholdInput = document.getElementById('air-threshold');

        panelWidthInput.addEventListener('input', () => this._syncPanelState());
        panelLengthInput.addEventListener('input', () => this._syncPanelState());

        airThresholdInput.addEventListener('input', () => {
            this._syncPanelState();
            this.onSharedConfigChange?.('panel');
            this.onReparse();
        });

        ['knife-height', 'knife-tip-width', 'knife-max-width'].forEach((id) => {
            document.getElementById(id).addEventListener('input', () => {
                this._syncKnifeState();
                this.onSharedConfigChange?.('knife');
                this.onReparse();
            });
        });

        this._syncPanelState();
        this._syncKnifeState();
    }

    _bindKnifeModeSelector() {
        const buttons = document.querySelectorAll('#knife-mode-selector .mode-btn');
        buttons.forEach((btn) => {
            btn.addEventListener('click', () => {
                buttons.forEach((b) => b.classList.remove('active'));
                btn.classList.add('active');
                this.toolpathBuilder.setKnifeMode(btn.dataset.mode);
            });
        });
    }

    _bindSlider(id, onChange) {
        const el = document.getElementById(id);
        const label = document.getElementById(`${id}-val`);
        const unit = el.dataset.unit || '';
        el.addEventListener('input', () => {
            const v = parseFloat(el.value);
            label.innerText = v + unit;
            onChange(v);
        });
    }

    _bindAdvancedSliders() {
        this._bindSlider('feed-thickness-slider', (v) => this.toolpathBuilder.setFeedThickness(v));
        this._bindSlider('air-thickness-slider', (v) => this.toolpathBuilder.setAirThickness(v));
        this._bindSlider('short-thickness-slider', (v) => this.toolpathBuilder.setShortThickness(v));
        this._bindSlider('arrow-size-slider', (v) => this.toolpathBuilder.setArrowSize(v));

        this._bindSlider('vector-length-slider', (v) => this.toolpathBuilder.setVectorLength(v));
        this._bindSlider('vector-thickness-slider', (v) => this.toolpathBuilder.setVectorThickness(v));
        this._bindSlider('vector-head-slider', (v) => this.toolpathBuilder.setVectorHeadSize(v));

        this._bindSlider('arc-radius-slider', (v) => this.toolpathBuilder.setArcRadius(v));
        this._bindSlider('arc-thickness-slider', (v) => this.toolpathBuilder.setArcThickness(v));
        this._bindSlider('arc-head-slider', (v) => this.toolpathBuilder.setArcHeadSize(v));
    }

    _bindSelectedLineCopy() {
        const copyBtn = document.getElementById('copy-line-btn');
        copyBtn.addEventListener('click', () => {
            const text = this.state.gcode.selectedLineText;
            if (!text || !navigator.clipboard) return;
            navigator.clipboard.writeText(text).then(() => {
                const originalText = copyBtn.innerText;
                copyBtn.innerText = 'Copied!';
                copyBtn.style.background = '#2d8a4e';
                setTimeout(() => {
                    copyBtn.innerText = originalText;
                    copyBtn.style.background = '#333';
                }, 1200);
                this.showToast('Copied line!');
            });
        });
    }
}
