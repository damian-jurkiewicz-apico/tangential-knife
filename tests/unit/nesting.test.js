import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { runNesting } from '../../src/nesting/nestingEngine.js';
import { polygonsConflict } from '../../src/nesting/geometry2d.js';
import { generateShapeData } from '../../src/generator/shapes.js';
import { generateGCodeFromContours } from '../../src/gcode/postProcessor.js';
import { parseGCodeText } from '../../src/gcode/parser.js';
import { parseDxfText } from '../../src/dxf/parser.js';
import { buildContourModel } from '../../src/dxf/contourModel.js';

const sketchDxf = readFileSync(resolve(__dirname, '../../Sketch1.dxf'), 'utf-8');

function makeSquareCurve(size = 100) {
    return [
        {
            id: 'sq',
            name: 'Square',
            closed: true,
            enabled: true,
            depthOverride: null,
            segments: [
                { id: 's1', type: 'line', start: { x: 0, y: 0 }, end: { x: size, y: 0 }, depthOverride: null, enabled: true },
                { id: 's2', type: 'line', start: { x: size, y: 0 }, end: { x: size, y: size }, depthOverride: null, enabled: true },
                { id: 's3', type: 'line', start: { x: size, y: size }, end: { x: 0, y: size }, depthOverride: null, enabled: true },
                { id: 's4', type: 'line', start: { x: 0, y: size }, end: { x: 0, y: 0 }, depthOverride: null, enabled: true },
            ],
        },
    ];
}

function makeTriangleCurve(base = 100, height = 86.6025) {
    return [
        {
            id: 'tri',
            name: 'Triangle',
            closed: true,
            enabled: true,
            depthOverride: null,
            segments: [
                { id: 't1', type: 'line', start: { x: 0, y: 0 }, end: { x: base, y: 0 }, depthOverride: null, enabled: true },
                { id: 't2', type: 'line', start: { x: base, y: 0 }, end: { x: base / 2, y: height }, depthOverride: null, enabled: true },
                { id: 't3', type: 'line', start: { x: base / 2, y: height }, end: { x: 0, y: 0 }, depthOverride: null, enabled: true },
            ],
        },
    ];
}

describe('Nesting Engine — Footprint, Puzzle, Common-Line, Tangent Wave, Axis Priority & Scrap Cutoff', () => {
    it('Mode 1 (Footprint): packs squares cleanly with exact spacing and respects X vs Y axis priority', () => {
        const sq = makeSquareCurve(100);
        const sheet = { width: 500, length: 300, stockTopZ: 16 };

        const resX = runNesting(sq, sheet, {
            mode: 'footprint',
            spacing: 10,
            marginX: 10,
            marginY: 10,
            axisPriority: 'x',
            fillSheet: false,
            targetCount: 4,
        });
        expect(resX.stats.placedCount).toBe(4);
        // With X priority, all 4 fit in the first row (y == 10)
        expect(resX.placements.every((p) => Math.abs(p.y - 10) < 0.1)).toBe(true);

        const resY = runNesting(sq, sheet, {
            mode: 'footprint',
            spacing: 10,
            marginX: 10,
            marginY: 10,
            axisPriority: 'y',
            fillSheet: false,
            targetCount: 4,
        });
        expect(resY.stats.placedCount).toBe(4);
        // With Y priority, first 2 fill col 0 (x == 10), next 2 fill col 1 (x == 120)
        expect(resY.placements[0].x).toBeCloseTo(10, 1);
        expect(resY.placements[1].x).toBeCloseTo(10, 1);
        expect(resY.placements[2].x).toBeCloseTo(120, 1);
    });

    it('Mode 2 (Puzzle): interlocking flipped triangles fit significantly more parts than Footprint with zero overlap', () => {
        const tri = makeTriangleCurve(100, 86.6025);
        const sheet = { width: 500, length: 300, stockTopZ: 16 };

        const fp = runNesting(tri, sheet, {
            mode: 'footprint',
            spacing: 5,
            marginX: 10,
            marginY: 10,
            axisPriority: 'x',
            fillSheet: true,
        });

        const puzzle = runNesting(tri, sheet, {
            mode: 'puzzle',
            spacing: 5,
            rotationStepDeg: 180,
            marginX: 10,
            marginY: 10,
            axisPriority: 'x',
            fillSheet: true,
        });

        expect(puzzle.stats.placedCount).toBeGreaterThan(fp.stats.placedCount * 1.4);

        // Verify zero collisions with requested 5 mm spacing across all pairs
        for (let i = 0; i < puzzle.placements.length; i++) {
            for (let j = i + 1; j < puzzle.placements.length; j++) {
                const a = puzzle.placements[i];
                const b = puzzle.placements[j];
                expect(polygonsConflict(a.poly, a.bounds, b.poly, b.bounds, 4.5)).toBe(false);
            }
        }
    });

    it('Mode 3 (Common-Line on squares): 2 adjacent 100x100 squares cut 700mm instead of 800mm (saves shared edge)', () => {
        const sq = makeSquareCurve(100);
        const sheet = { width: 500, length: 300, stockTopZ: 16 };

        const res = runNesting(sq, sheet, {
            mode: 'common-line',
            marginX: 10,
            marginY: 10,
            axisPriority: 'x',
            fillSheet: false,
            targetCount: 2,
        });

        expect(res.stats.placedCount).toBe(2);
        expect(res.stats.originalCutLength).toBeCloseTo(800, 1);
        expect(res.stats.optimizedCutLength).toBeCloseTo(700, 1);
        expect(res.stats.savedCutLength).toBeCloseTo(100, 1);
    });

    it('Mode 3 (Common-Line on interlocking triangles): shares diagonal edges and reduces total cut length', () => {
        const tri = makeTriangleCurve(100, 86.6025);
        const sheet = { width: 400, length: 200, stockTopZ: 16 };

        const res = runNesting(tri, sheet, {
            mode: 'common-line',
            rotationStepDeg: 180,
            marginX: 10,
            marginY: 10,
            axisPriority: 'x',
            fillSheet: true,
        });

        expect(res.stats.placedCount).toBeGreaterThanOrEqual(8);
        expect(res.stats.savedCutLength).toBeGreaterThan(400);
    });

    it('Mode 3 (Tangent Circle Wave along X & Y): generates G1-continuous figure-8 wave with ZERO mid-row lifts in CPS G-code', () => {
        const circleData = generateShapeData('ellipse', {
            ellA: 100,
            ellModeToggle: false,
            ellStretchToggle: false,
        });
        const sheet = { width: 450, length: 140, stockTopZ: 16 };

        // 4 tangent circles of dia 100 fit in 1 row along X!
        const resX = runNesting([circleData.contour], sheet, {
            mode: 'common-line',
            marginX: 10,
            marginY: 10,
            axisPriority: 'x',
            fillSheet: true,
        });

        expect(resX.waveActive).toBe(true);
        expect(resX.stats.placedCount).toBe(4);
        // Entire 4-circle row is ONE single continuous contour of 8 semicircular arcs!
        expect(resX.outputContours).toHaveLength(1);
        expect(resX.outputContours[0].segments).toHaveLength(8);

        // Post-process through Vergano CPS and verify ZERO mid-row lifts!
        const gcodeRes = generateGCodeFromContours(resX.outputContours, {
            stockTopZ: 16,
            programName: 'circle-wave',
        });
        expect(gcodeRes.gcode).toContain('G02');
        expect(gcodeRes.gcode).toContain('G03');
        expect(gcodeRes.gcode).toContain('M02');

        const parsed = parseGCodeText(gcodeRes.gcode, { airThreshold: 16 });
        const plunges = parsed.segments.filter((s) => s.category === 'PLUNGE');
        const lifts = parsed.segments.filter((s) => s.category === 'LIFT');
        // Exact 1 plunge at start of the 4-circle row, and 2 lifts total (N0 initial safe-Z + final retract) — ZERO mid-row lifts!
        expect(plunges).toHaveLength(1);
        expect(lifts).toHaveLength(2);

        // Also test Axis Y vertical wave
        const resY = runNesting([circleData.contour], { width: 140, length: 450, stockTopZ: 16 }, {
            mode: 'common-line',
            marginX: 10,
            marginY: 10,
            axisPriority: 'y',
            fillSheet: true,
        });
        expect(resY.waveActive).toBe(true);
        expect(resY.stats.placedCount).toBe(4);
        expect(resY.outputContours).toHaveLength(1);
        expect(resY.outputContours[0].segments).toHaveLength(8);
    });

    it('Mode 3 (Tangent Ellipse Wave): detects ellipses and generates continuous G1 wave contours', () => {
        const ellipseData = generateShapeData('ellipse', {
            ellA: 120,
            ellB: 80,
            ellModeToggle: true,
            ellStretchToggle: false,
        });
        const res = runNesting([ellipseData.contour], { width: 400, length: 120, stockTopZ: 16 }, {
            mode: 'common-line',
            marginX: 10,
            marginY: 10,
            axisPriority: 'x',
            fillSheet: true,
        });
        expect(res.waveActive).toBe(true);
        expect(res.stats.placedCount).toBe(3);
        expect(res.outputContours).toHaveLength(1);
    });

    it('Compact Cluster (both X and Y off): packs 6 circles into a tight flower cluster with smaller bounding box than a row', () => {
        const circleData = generateShapeData('ellipse', {
            ellA: 100,
            ellModeToggle: false,
            ellStretchToggle: false,
        });
        const sheet = { width: 1220, length: 2440, stockTopZ: 16 };

        const cluster = runNesting([circleData.contour], sheet, {
            mode: 'puzzle',
            spacing: 0,
            marginX: 10,
            marginY: 10,
            axisPriority: 'none',
            fillSheet: false,
            targetCount: 6,
        });

        expect(cluster.stats.placedCount).toBe(6);
        // 6 circles in a single row would be 600mm wide; compact flower is <= 310mm in both X and Y!
        expect(cluster.stats.usedWidth).toBeLessThan(320);
        expect(cluster.stats.usedHeight).toBeLessThan(320);
    });

    it('Scrap Cutoff (Remnant Trim): appends full-width / full-length cut at exact offset and reports clean remnant size', () => {
        const sq = makeSquareCurve(100);
        const sheet = { width: 1220, length: 2440, stockTopZ: 16 };

        // 1 row across X: Y spans 15..115 -> cutoff at Y = 115 + 10 = 125 across full width 0..1220
        const resX = runNesting(sq, sheet, {
            mode: 'footprint',
            spacing: 5,
            marginX: 15,
            marginY: 15,
            axisPriority: 'x',
            fillSheet: false,
            targetCount: 11,
            enableScrapCutoff: true,
            scrapCutoffOffset: 10,
            scrapCutoffMode: 'final',
        });

        expect(resX.scrapCutLines).toHaveLength(1);
        const cut = resX.scrapCutLines[0];
        expect(cut.x1).toBe(0);
        expect(cut.x2).toBe(1220);
        expect(cut.y1).toBeCloseTo(125, 2);
        expect(cut.y2).toBeCloseTo(125, 2);

        // Cutoff contour is last in outputContours and at full through-cut Z=0
        const lastContour = resX.outputContours[resX.outputContours.length - 1];
        expect(lastContour.isScrapCutoff).toBe(true);
        expect(lastContour.segments[0].targetZ).toBe(0);

        // Clean remnant panel is 1220 x (2440 - 125) = 1220 x 2315 mm
        expect(resX.stats.remnantWidth).toBe(1220);
        expect(resX.stats.remnantLength).toBeCloseTo(2315, 2);

        // Y-axis priority -> vertical full-length scrap cutoff
        const resY = runNesting(sq, sheet, {
            mode: 'footprint',
            spacing: 5,
            marginX: 15,
            marginY: 15,
            axisPriority: 'y',
            fillSheet: false,
            targetCount: 5,
            enableScrapCutoff: true,
            scrapCutoffOffset: 12,
            scrapCutoffMode: 'final',
        });
        expect(resY.scrapCutLines).toHaveLength(1);
        expect(resY.scrapCutLines[0].y1).toBe(0);
        expect(resY.scrapCutLines[0].y2).toBe(2440);
        expect(resY.scrapCutLines[0].x1).toBeCloseTo(127, 2);
    });

    it('Preserves per-curve and per-segment cutting depth overrides from Sketch1.dxf across all nested copies', () => {
        const model = buildContourModel(parseDxfText(sketchDxf));
        model.curves[1].depthOverride = 8; // Circle at Z = 8 on 16mm stock

        const res = runNesting(model.curves, { width: 500, length: 500, stockTopZ: 16 }, {
            mode: 'footprint',
            spacing: 10,
            marginX: 10,
            marginY: 10,
            axisPriority: 'x',
            fillSheet: false,
            targetCount: 3,
            globalDepth: 16,
        });

        expect(res.stats.placedCount).toBe(3);
        const zValues = new Set(res.outputContours.flatMap((c) => c.segments.map((s) => s.targetZ)));
        expect(zValues.has(0)).toBe(true);
        expect(zValues.has(8)).toBe(true);
    });
});
