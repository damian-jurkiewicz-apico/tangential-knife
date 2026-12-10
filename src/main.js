import './styles/main.css';
import { createAppState } from './state/appState.js';
import { parseGCodeText } from './gcode/parser.js';
import { SceneManager } from './scene/SceneManager.js';
import { PanelMesh } from './scene/PanelMesh.js';
import { ToolpathBuilder } from './scene/ToolpathBuilder.js';
import { InteractionManager } from './scene/InteractionManager.js';
import { FeedFilterUI } from './ui/FeedFilterUI.js';
import { RangeSlider } from './ui/RangeSlider.js';
import { FileLoader } from './ui/FileLoader.js';
import { SidebarController } from './ui/SidebarController.js';

function initApp() {
    const state = createAppState();

    const wrapper = document.getElementById('canvas-wrapper');
    const canvas = document.getElementById('canvas3d');
    const textarea = document.getElementById('gcode-text');

    const sceneManager = new SceneManager(wrapper, canvas);
    const panelMesh = new PanelMesh(sceneManager.scene);
    const toolpathBuilder = new ToolpathBuilder(sceneManager, state);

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

    function loadAndRenderGCode(gcodeText) {
        state.gcode.rawText = gcodeText;
        const parsed = parseGCodeText(gcodeText, {
            airThreshold: state.panel.airThreshold,
            knifeHeight: state.knife.height,
            knifeTipWidth: state.knife.tipWidth,
            knifeMaxWidth: state.knife.maxWidth,
        });

        state.gcode.lines = parsed.lines;
        state.gcode.totalLines = parsed.totalLines;

        interactionManager?.resetHover();
        sidebar.resetSelectedLine();

        feedFilterUI.render(parsed.feedGroups);
        toolpathBuilder.build(parsed);
        rangeSlider.setTotalLines(parsed.totalLines);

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

    sceneManager.start();
}

initApp();
