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
import { DxfCamController } from './ui/DxfCamController.js';
import { NestingController } from './ui/NestingController.js';
import { GeneratorController } from './ui/GeneratorController.js';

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

function downloadTextFile(filename, content, mimeType = 'text/plain') {
    const blob = new Blob([content], { type: `${mimeType};charset=utf-8` });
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
    const headerStatusEl = document.getElementById('header-status');

    const setHeaderStatus = (msg) => {
        if (headerStatusEl) headerStatusEl.textContent = msg;
    };

    // ==================== VISUALIZER CORE ====================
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
    let dxfCamController = null;
    let nestingController = null;
    let generatorController = null;

    function loadAndRenderGCode(gcodeText, fileName) {
        state.gcode.rawText = gcodeText;
        if (typeof fileName === 'string') {
            state.gcode.fileName = fileName;
        }
        if (textarea.value !== gcodeText) {
            textarea.value = gcodeText;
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

        if (state.gcode.fileName) {
            setHeaderStatus(`G-Code: ${state.gcode.fileName} (${parsed.totalLines} lines)`);
        }
    }

    function exportGCodeFile(rawGcode, fileName, airThresholdOverride) {
        const parsed = parseGCodeText(rawGcode, {
            airThreshold: airThresholdOverride ?? state.panel.airThreshold,
            knifeHeight: state.knife.height,
            knifeTipWidth: state.knife.tipWidth,
            knifeMaxWidth: state.knife.maxWidth,
        });
        const includePlcMiniature = state.export.includePlcMiniature;
        const exportedContent = buildExportGCode(rawGcode, parsed.segments, {
            includePlcMiniature,
        });
        const exportName = getExportFileName(fileName, includePlcMiniature);
        downloadTextFile(exportName, exportedContent);
        sidebar.showToast(`Exported: ${exportName}`);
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
        onSharedConfigChange: (kind) => {
            if (kind === 'knife') {
                state.postProcessor.knifeHeight = state.knife.height;
                state.postProcessor.knifeWidthTop = state.knife.maxWidth;
                state.postProcessor.knifeWidthBottom = state.knife.tipWidth;
            }
            dxfCamController?.syncFromSharedState();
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

    // Export G-Code button & PLC miniature toggle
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
            sidebar.showToast('Load or paste G-code first.');
            return;
        }
        const includePlcMiniature = state.export.includePlcMiniature;
        const exportedContent = buildExportGCode(rawText, state.gcode.lastParsed.segments, {
            includePlcMiniature,
        });
        const exportName = getExportFileName(state.gcode.fileName, includePlcMiniature);
        downloadTextFile(exportName, exportedContent);
        sidebar.showToast(`Exported: ${exportName}`);
    });

    // ==================== WORKSPACE SWITCHER ====================
    const workspaceTabs = document.querySelectorAll('#workspace-tabs .workspace-tab');
    const workspaceSections = {
        visualizer: document.getElementById('workspace-visualizer'),
        'dxf-cam': document.getElementById('workspace-dxf-cam'),
        nesting: document.getElementById('workspace-nesting'),
        generator: document.getElementById('workspace-generator'),
    };

    function switchWorkspace(target) {
        if (!workspaceSections[target]) return;
        const prev = state.activeWorkspace;
        state.activeWorkspace = target;

        workspaceTabs.forEach((btn) => {
            btn.classList.toggle('active', btn.dataset.workspace === target);
        });
        Object.entries(workspaceSections).forEach(([key, sec]) => {
            sec.classList.toggle('active', key === target);
        });

        if (prev === 'generator' && target !== 'generator') {
            generatorController?.onDeactivate();
        }

        if (target === 'visualizer') {
            requestAnimationFrame(() => sceneManager.handleResize());
        } else if (target === 'dxf-cam') {
            dxfCamController?.onActivate();
        } else if (target === 'nesting') {
            nestingController?.onActivate();
        } else if (target === 'generator') {
            generatorController?.onActivate();
        }
    }

    workspaceTabs.forEach((btn) => {
        btn.addEventListener('click', () => switchWorkspace(btn.dataset.workspace));
    });

    // ==================== WORKSPACE 2: DXF CAM EDITOR ====================
    dxfCamController = new DxfCamController({
        state,
        onGeneratePreview: (gcode, fileName) => {
            switchWorkspace('visualizer');
            loadAndRenderGCode(gcode, fileName);
            sidebar.showToast(`Generated ${fileName} — previewing in 3D`);
        },
        onDownloadNc: (gcode, fileName) => {
            exportGCodeFile(gcode, fileName);
        },
        onSendToNesting: (curves, name, globalDepth) => {
            nestingController.setSourcePart(curves, name, globalDepth);
            switchWorkspace('nesting');
            setHeaderStatus(`Nesting: ${name}`);
            sidebar.showToast(`Sent ${name} to Sheet Nesting`);
        },
        onStockTopChange: () => {
            sidebar.syncInputsFromState();
            if (textarea.value.trim()) {
                loadAndRenderGCode(textarea.value);
            }
        },
        onKnifeDimensionsChange: () => {
            sidebar.syncInputsFromState();
            if (textarea.value.trim()) {
                loadAndRenderGCode(textarea.value);
            }
        },
        onToast: (msg) => sidebar.showToast(msg),
    });

    // ==================== WORKSPACE 3: SHEET NESTING ====================
    nestingController = new NestingController({
        state,
        getSourcePart: (preferred) => {
            if (preferred === 'dxf-cam' || (preferred === 'auto' && state.dxfCam.model?.curves?.length)) {
                if (state.dxfCam.model?.curves?.length) {
                    return {
                        curves: state.dxfCam.model.curves,
                        name: state.dxfCam.fileName || 'dxf-part.dxf',
                        globalDepth: state.dxfCam.globalDepth,
                    };
                }
            }
            if (preferred === 'generator' || preferred === 'auto') {
                const shapeData = state.generator.lastShapeData;
                if (shapeData?.contour) {
                    return {
                        curves: [shapeData.contour],
                        name: `shape-${shapeData.tab}.dxf`,
                        globalDepth: state.generator.cutDepth,
                    };
                }
            }
            return null;
        },
        onPreviewNc: (gcode, fileName) => {
            switchWorkspace('visualizer');
            loadAndRenderGCode(gcode, fileName);
            sidebar.showToast(`Nested ${fileName} — previewing in 3D`);
        },
        onDownloadNc: (gcode, fileName) => {
            exportGCodeFile(gcode, fileName);
        },
        onToast: (msg) => sidebar.showToast(msg),
    });

    // ==================== WORKSPACE 4: SHAPE GENERATOR ====================
    generatorController = new GeneratorController({
        state,
        onPreviewNc: (gcode, fileName, stockTopZ) => {
            if (typeof stockTopZ === 'number' && stockTopZ > 0) {
                state.panel.airThreshold = stockTopZ;
                sidebar.syncInputsFromState();
                dxfCamController.syncFromSharedState();
            }
            switchWorkspace('visualizer');
            loadAndRenderGCode(gcode, fileName);
            sidebar.showToast(`Generated ${fileName} — previewing in 3D`);
        },
        onDownloadNc: (gcode, fileName, stockTopZ) => {
            exportGCodeFile(gcode, fileName, stockTopZ);
        },
        onDownloadTextFile: downloadTextFile,
        onSendToDxfCam: (model, fileName, opts) => {
            if (opts?.stockTopZ) {
                state.panel.airThreshold = opts.stockTopZ;
                sidebar.syncInputsFromState();
            }
            if (opts?.globalDepth !== undefined) {
                state.dxfCam.globalDepth = opts.globalDepth;
            }
            dxfCamController.loadContourModel(model, fileName, {
                offsetX: opts?.offsetX || 0,
                offsetY: opts?.offsetY || 0,
            });
            switchWorkspace('dxf-cam');
            setHeaderStatus(`DXF CAM: ${fileName}`);
            sidebar.showToast(`Sent ${fileName} to DXF CAM Editor`);
        },
        onSendToNesting: (curves, name, cutDepth, stockTopZ) => {
            if (typeof stockTopZ === 'number' && stockTopZ > 0) {
                state.panel.airThreshold = stockTopZ;
                sidebar.syncInputsFromState();
                dxfCamController.syncFromSharedState();
            }
            nestingController.setSourcePart(curves, name, cutDepth);
            switchWorkspace('nesting');
            setHeaderStatus(`Nesting: ${name}`);
            sidebar.showToast(`Sent ${name} to Sheet Nesting`);
        },
        onToast: (msg) => sidebar.showToast(msg),
    });

    sceneManager.start();
}

initApp();
