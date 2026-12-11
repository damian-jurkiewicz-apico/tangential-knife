/**
 * Centralized application state for Tangential Knife Suite
 * (G-Code Visualizer + DXF CAM Editor + Parametric Shape Generator).
 */
import { createDefaultPostProcessorParams } from '../gcode/postProcessor.js';
import { createDefaultGeneratorParams } from '../generator/shapes.js';
import { createDefaultNestingOptions } from '../nesting/nestingEngine.js';

export function createAppState() {
    const pp = createDefaultPostProcessorParams();

    return {
        activeWorkspace: 'visualizer', // 'visualizer' | 'dxf-cam' | 'generator'
        panel: {
            width: 1220,
            length: 2440,
            airThreshold: 16, // Also serves as Material Thickness / Stock Top Z
        },
        knife: {
            height: pp.knifeHeight,
            tipWidth: pp.knifeWidthBottom,
            maxWidth: pp.knifeWidthTop,
            mode: 'both', // 'both' | 'orientation' | 'rotation'
        },
        visual: {
            feedThickness: 2,
            airThickness: 2,
            shortThickness: 3,
            arrowSize: 8,
            vectorLength: 55,
            vectorThickness: 3,
            vectorHead: 10,
            arcRadius: 30,
            arcThickness: 3,
            arcHead: 10,
        },
        gcode: {
            rawText: '',
            fileName: '',
            lines: [],
            totalLines: 0,
            lastParsed: null,
            selectedLineText: '',
            selectedLineIndex: -1,
        },
        range: {
            minLine: 0,
            maxLine: 0,
        },
        export: {
            includePlcMiniature: true,
        },
        postProcessor: pp,
        dxfCam: {
            fileName: '',
            rawText: '',
            model: null, // Result of buildContourModel()
            selectionMode: 'curve', // 'curve' | 'segment'
            globalDepth: 16, // Cutting depth in mm from top of material (16 on 16mm stock => Z=0)
            offsetX: 0,
            offsetY: 0,
            selectedCurveId: null,
            selectedSegmentId: null,
            hoveredCurveId: null,
            hoveredSegmentId: null,
            expandedCurveIds: new Set(),
        },
        generator: {
            params: createDefaultGeneratorParams(),
            cutDepth: 16,
            lastShapeData: null,
        },
        nesting: {
            sourceName: '',
            sourceCurves: [],
            options: createDefaultNestingOptions(),
            lastResult: null,
        },
    };
}
