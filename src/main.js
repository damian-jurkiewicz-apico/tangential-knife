import './styles/main.css';
import { createAppState } from './state/appState.js';
import { parseGCodeText } from './gcode/parser.js';
import { generatePlcBitmap, buildExportGCode } from './gcode/plcPreview.js';
import { SceneManager } from './scene/SceneManager.js';
import { PanelMesh } from './scene/PanelMesh.js';
import { ToolpathBuilder } from './scene/ToolpathBuilder.js';
import { InteractionManager } from './scene/InteractionManager.js';
import { FeedFilterUI } from './ui/FeedFilterUI.js';
import { RangeSlider } from './ui/RangeSlider.js';
import { FileLoader } from './ui/FileLoader.js';
import { SidebarController } from './ui/SidebarController.js';
import { PlcPreviewWidget } from './ui/PlcPreviewWidget.js';

function getExportFileName(sourceName, includePlcMiniature = true) {
    if (!sourceName) {
        return includePlcMiniature ? 'toolpath-plc.nc' : 'toolpath.nc';
    }
    const dotIdx = sourceName.lastIndexOf('.');
    const rawBase = dotIdx > 0 ? sourceName.slice(0, dotIdx) : sourceName;
    const ext = dotIdx > 0 ? sourceName.slice(dotIdx) : '.nc';
    const cleanBase = rawBase.replace(/-plc$/i, '');
    return includePlcMiniature ? `${cleanBase}-plc${ext}` : `${cleanBase}${ext}`;
}

function downloadTextFile(filename, content) {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function initApp() {
    const state = createAppState();

    const wrapper = document.getElementById('canvas-wrapper');
    const canvas = document.getElementById('canvas3d');
    const textarea = document.getElementById('gcode-text');

    const sceneManager = new SceneManager(wrapper, canvas);
    const panelMesh = new PanelMesh(sceneManager.scene);
    const toolpathBuilder = new ToolpathBuilder(sceneManager, state);

    const plcPreviewWidget = new PlcPreviewWidget({
        canvas: document.getElementById('plc-preview-canvas'),
        metaEl: document.getElementById('plc-preview-meta'),
    });

    const rangeSlider = new RangeSlider({
        startInput: document.getElementById('range-start'),
        endInput: document.getElementById('range-end'),
        highlightEl: document.getElementById('slider-highlight'),
        startValEl: document.getElementById('slider-start-val'),
        endValEl: document.getElementById('slider-end-val'),
        totalValEl: document.getElementById('slider-total-val'),
        onRangeChange: (minLine, maxLine) => {
            state.range.minLine = minLine;
            state.range.maxLine = maxLine;
            toolpathBuilder.filterByLineRange(minLine, maxLine);
        },
    });

    const feedFilterUI = new FeedFilterUI(document.getElementById('feedrate-checkboxes'), {
        onToggleGroup: (groupKey, visible) => {
            toolpathBuilder.setGroupVisibility(groupKey, visible);
            rangeSlider.update();
        },
    });

    let interactionManager = null;

    function loadAndRenderGCode(gcodeText, fileName) {
        state.gcode.rawText = gcodeText;
        if (typeof fileName === 'string') {
            state.gcode.fileName = fileName;
        }

        const parsed = parseGCodeText(gcodeText, {
            airThreshold: state.panel.airThreshold,
            knifeHeight: state.knife.height,
            knifeTipWidth: state.knife.tipWidth,
            knifeMaxWidth: state.knife.maxWidth,
        });

        state.gcode.lastParsed = parsed;
        state.gcode.lines = parsed.lines;
        state.gcode.totalLines = parsed.totalLines;

        interactionManager?.resetHover();
        sidebar.resetSelectedLine();

        feedFilterUI.render(parsed.feedGroups);
        toolpathBuilder.build(parsed);
        rangeSlider.setTotalLines(parsed.totalLines);

        const plcBitmap = generatePlcBitmap(parsed.segments);
        plcPreviewWidget.render(plcBitmap);

        if (parsed.bounds) {
            sceneManager.frameBounds(parsed.bounds, 'top');
            sidebar.updateStats(parsed.stats);
        }
    }

    const sidebar = new SidebarController({
        state,
        sceneManager,
        panelMesh,
        toolpathBuilder,
        onReparse: () => {
            if (textarea.value.trim()) {
                loadAndRenderGCode(textarea.value);
            }
        },
    });

    interactionManager = new InteractionManager(sceneManager, toolpathBuilder, {
        onSelectLine: (lineIndex) => {
            sidebar.displaySelectedLine(lineIndex, { autoCopy: true });
        },
    });

    new FileLoader({
        loadBtn: document.getElementById('load-file-btn'),
        reloadBtn: document.getElementById('reload-file-btn'),
        fileInput: document.getElementById('file-input-fallback'),
        textarea,
        parseTextBtn: document.getElementById('parse-text-btn'),
        onLoadGCode: loadAndRenderGCode,
        onToast: (msg) => sidebar.showToast(msg),
    });

    const exportBtn = document.getElementById('export-gcode-btn');
    const exportPlcToggle = document.getElementById('export-plc-toggle');
    if (exportPlcToggle) {
        state.export.includePlcMiniature = exportPlcToggle.checked;
        exportPlcToggle.addEventListener('change', () => {
            state.export.includePlcMiniature = exportPlcToggle.checked;
        });
    }

    exportBtn.addEventListener('click', () => {
        const rawText = state.gcode.rawText || textarea.value;
        if (!rawText.trim() || !state.gcode.lastParsed) {
            sidebar.showToast('Najpierw wczytaj lub wklej G-code.');
            return;
        }
        const includePlcMiniature = state.export.includePlcMiniature;
        const exportedContent = buildExportGCode(rawText, state.gcode.lastParsed.segments, {
            includePlcMiniature,
        });
        const exportName = getExportFileName(state.gcode.fileName, includePlcMiniature);
        downloadTextFile(exportName, exportedContent);
        sidebar.showToast(`Wyeksportowano: ${exportName}`);
    });

    sceneManager.start();
}

initApp();
