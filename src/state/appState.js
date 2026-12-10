/**
 * Centralized application state for G-Code Visualizer.
 */
export function createAppState() {
    return {
        panel: {
            width: 1220,
            length: 2440,
            airThreshold: 16,
        },
        knife: {
            height: 25.0,
            tipWidth: 1.0,
            maxWidth: 6.0,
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
    };
}
