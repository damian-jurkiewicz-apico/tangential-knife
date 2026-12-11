import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
    createDefaultPostProcessorParams,
    getDynamicParameter,
    calculateDynamicFeed,
    calculateDynamicArcFeed,
    generateGCodeFromContours,
} from '../../src/gcode/postProcessor.js';
import { parseDxfText } from '../../src/dxf/parser.js';
import { buildContourModel, prepareContoursForPostProcessor } from '../../src/dxf/contourModel.js';
import { parseGCodeText } from '../../src/gcode/parser.js';
import { generatePlcBitmap } from '../../src/gcode/plcPreview.js';

const sketchDxf = readFileSync(resolve(__dirname, '../../Sketch1.dxf'), 'utf-8');
const lesaNc = readFileSync(resolve(__dirname, '../../Lesa2-BackPanel.nc'), 'utf-8');

describe('postProcessor (tangential-blade-vergano.cps faithful port)', () => {
    it('reproduces exact trapezoidal blade engagement feedrate from Lesa2-BackPanel.nc (F4448.23 at 9mm engagement)', () => {
        const props = createDefaultPostProcessorParams();
        const feed = calculateDynamicFeed(0, props, 9);
        expect(feed).toBe(4448.23);

        const liftAngle = getDynamicParameter(0, props.liftAtCornerTop, props.liftAtCornerBottom, props, 9);
        expect(liftAngle).toBeGreaterThan(30);
        expect(liftAngle).toBeLessThan(60);
    });

    it('applies 2-stage arc feedrate modulation (depth + radius)', () => {
        const props = createDefaultPostProcessorParams();
        const feedLarge = calculateDynamicArcFeed(0, 40, props, 16); // >= safeArcRadius (30)
        const feedMid = calculateDynamicArcFeed(0, 20, props, 16); // midway between 10 and 30
        const feedTight = calculateDynamicArcFeed(0, 5, props, 16); // <= difficultArcRadius (10)

        expect(feedLarge).toBeGreaterThan(feedMid);
        expect(feedMid).toBeGreaterThan(feedTight);
        expect(feedTight).toBeGreaterThan(0);
    });

    it('matches Lesa2-BackPanel.nc outer contour blocks line-for-line', () => {
        const rectContour = {
            id: 'outer',
            segments: [
                { type: 'line', start: { x: 40, y: 40 }, end: { x: 40, y: 2036 }, targetZ: 0 },
                { type: 'line', start: { x: 40, y: 2036 }, end: { x: 1036, y: 2036 }, targetZ: 0 },
                { type: 'line', start: { x: 1036, y: 2036 }, end: { x: 1036, y: 40 }, targetZ: 0 },
                { type: 'line', start: { x: 1036, y: 40 }, end: { x: 40, y: 40 }, targetZ: 0 },
            ],
        };

        const res = generateGCodeFromContours([rectContour], {
            stockTopZ: 9,
            retractZ: 13,
            programName: 'Lesa2-BackPanel',
            author: 'Damian Jurkiewicz',
            creationDate: '2026-12-10 09:00',
        });

        const generatedLines = res.gcode.split('\n');
        const referenceLines = lesaNc.replace(/\r\n/g, '\n').split('\n').slice(0, 20);

        // First 20 lines (header + N0..N16) must match Lesa2-BackPanel.nc identically!
        expect(generatedLines.slice(0, 20)).toEqual(referenceLines);
        expect(generatedLines[generatedLines.length - 1]).toBe('M02');
    });

    it('generates valid TwinCAT .nc from Sketch1.dxf with G03 arcs, split full circle, and parses cleanly in Visualizer', () => {
        const model = buildContourModel(parseDxfText(sketchDxf));
        const prepared = prepareContoursForPostProcessor(model.curves, {
            stockTopZ: 16,
            globalDepth: 16,
            offsetX: 40,
            offsetY: 40,
        });

        const res = generateGCodeFromContours(prepared, {
            stockTopZ: 16,
            programName: 'Sketch1',
        });

        expect(res.contourCount).toBe(2);
        expect(res.gcode).toContain('(Sketch1)');
        expect(res.gcode).toContain('N0 G01 Z20 F600');
        expect(res.gcode).toContain('G03'); // Fillet arc + 2 circle half-arcs
        expect(res.gcode).toContain('Q1=');
        expect(res.gcode.endsWith('M02')).toBe(true);

        // Round-trip through Visualizer parser & PLC preview generator
        const parsed = parseGCodeText(res.gcode, { airThreshold: 16 });
        expect(parsed.segments.length).toBeGreaterThan(8);
        expect(parsed.stats.rotations).toBeGreaterThan(0);
        expect(parsed.stats.minZ).toBe(0);
        expect(parsed.stats.maxZ).toBe(20);

        const plc = generatePlcBitmap(parsed.segments);
        expect(plc.segmentCount).toBeGreaterThan(0);
    });

    it('respects per-curve and per-segment cutting depth overrides in generated Z and dynamic feedrate', () => {
        const model = buildContourModel(parseDxfText(sketchDxf));
        // Polyline segment 0 at full depth (16mm -> Z=0), segment 1 at partial depth (6mm -> Z=10)
        model.curves[0].segments[1].depthOverride = 6;
        // Circle at half depth (8mm -> Z=8)
        model.curves[1].depthOverride = 8;

        const prepared = prepareContoursForPostProcessor(model.curves, {
            stockTopZ: 16,
            globalDepth: 16,
        });

        const res = generateGCodeFromContours(prepared, { stockTopZ: 16 });
        expect(res.gcode).toContain('Z0');
        expect(res.gcode).toContain('Z10');
        expect(res.gcode).toContain('Z8');
    });

    it('linearizes arcs when enableArcLinearization is enabled within min/max radius range', () => {
        const arcContour = {
            id: 'arc-test',
            segments: [
                {
                    type: 'arc',
                    start: { x: 10, y: 0 },
                    end: { x: 0, y: 10 },
                    center: { x: 0, y: 0 },
                    radius: 10,
                    startAngle: 0,
                    endAngle: Math.PI / 2,
                    clockwise: false,
                    sweep: Math.PI / 2,
                    isFullCircle: false,
                    targetZ: 0,
                },
            ],
        };

        const normal = generateGCodeFromContours([arcContour], {
            stockTopZ: 16,
            params: { enableArcLinearization: false },
        });
        expect(normal.gcode).toContain('G03');

        const linearized = generateGCodeFromContours([arcContour], {
            stockTopZ: 16,
            params: {
                enableArcLinearization: true,
                minArcRadiusRange: 5,
                maxArcRadiusRange: 15,
                linearizationTolerance: 0.1,
            },
        });
        expect(linearized.gcode).not.toContain('G03');
        expect(linearized.gcode.split('\n').length).toBeGreaterThan(10);
    });

    it('collapses tiny arcs below dynamic minLinearRadius into a single straight segment', () => {
        const tinyArcContour = {
            id: 'tiny-arc',
            segments: [
                {
                    type: 'arc',
                    start: { x: 0.5, y: 0 },
                    end: { x: 0, y: 0.5 },
                    center: { x: 0, y: 0 },
                    radius: 0.5,
                    startAngle: 0,
                    endAngle: Math.PI / 2,
                    clockwise: false,
                    sweep: Math.PI / 2,
                    isFullCircle: false,
                    targetZ: 0,
                },
            ],
        };

        const res = generateGCodeFromContours([tinyArcContour], {
            stockTopZ: 16,
            params: { minLinearRadiusTop: 1.0, minLinearRadiusBottom: 6.0 },
        });
        expect(res.gcode).not.toContain('G02');
        expect(res.gcode).not.toContain('G03');
    });
});
