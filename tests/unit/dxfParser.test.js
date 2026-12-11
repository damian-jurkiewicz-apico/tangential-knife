import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { parseDxfText, bulgeToArc } from '../../src/dxf/parser.js';
import {
    buildContourModel,
    reverseCurve,
    resolveSegmentCutDepth,
    resolveSegmentDepthSource,
    cutDepthToTargetZ,
    prepareContoursForPostProcessor,
} from '../../src/dxf/contourModel.js';

const sketchPath = resolve(__dirname, '../../Sketch1.dxf');
const sketchDxf = readFileSync(sketchPath, 'utf-8');

describe('DXF parser & contour model', () => {
    it('parses Sketch1.dxf into closed LWPOLYLINE (with bulge fillet arc) and CIRCLE', () => {
        const parsed = parseDxfText(sketchDxf);
        expect(parsed.units).toBe('mm');
        expect(parsed.ignoredEntities.POINT).toBe(2);
        expect(parsed.entities).toHaveLength(2);

        const model = buildContourModel(parsed);
        expect(model.curves).toHaveLength(2);
        expect(model.totalSegments).toBe(6); // 5 polyline segments + 1 full circle

        // Curve 1: LWPOLYLINE with 4 lines + 1 fillet arc (R=20 at center (80, 180))
        const poly = model.curves[0];
        expect(poly.closed).toBe(true);
        expect(poly.segments).toHaveLength(5);

        const arcSeg = poly.segments[2];
        expect(arcSeg.type).toBe('arc');
        expect(arcSeg.center.x).toBeCloseTo(80, 3);
        expect(arcSeg.center.y).toBeCloseTo(180, 3);
        expect(arcSeg.radius).toBeCloseTo(20, 3);
        expect(arcSeg.clockwise).toBe(false);
        expect(arcSeg.sweep).toBeCloseTo(Math.PI / 2, 3);

        // Curve 2: CIRCLE
        const circle = model.curves[1];
        expect(circle.closed).toBe(true);
        expect(circle.segments).toHaveLength(1);
        expect(circle.segments[0].isFullCircle).toBe(true);
        expect(circle.segments[0].center.x).toBeCloseTo(45.3565, 3);
        expect(circle.segments[0].center.y).toBeCloseTo(110.1058, 3);
        expect(circle.segments[0].radius).toBeCloseTo(15.6034, 3);

        // Bounding box [0..100, 0..200]
        expect(model.bounds.minX).toBeCloseTo(0, 3);
        expect(model.bounds.maxX).toBeCloseTo(100, 3);
        expect(model.bounds.minY).toBeCloseTo(0, 3);
        expect(model.bounds.maxY).toBeCloseTo(200, 3);
    });

    it('converts negative (CW) and positive (CCW) LWPOLYLINE bulges accurately', () => {
        const ccw = bulgeToArc({ x: 10, y: 0 }, { x: 0, y: 10 }, Math.tan(Math.PI / 8));
        expect(ccw.clockwise).toBe(false);
        expect(ccw.center.x).toBeCloseTo(0, 4);
        expect(ccw.center.y).toBeCloseTo(0, 4);
        expect(ccw.radius).toBeCloseTo(10, 4);

        const cw = bulgeToArc({ x: 0, y: 10 }, { x: 10, y: 0 }, -Math.tan(Math.PI / 8));
        expect(cw.clockwise).toBe(true);
        expect(cw.center.x).toBeCloseTo(0, 4);
        expect(cw.center.y).toBeCloseTo(0, 4);
        expect(cw.radius).toBeCloseTo(10, 4);
    });

    it('chains loose unordered and reversed LINE entities into a single closed contour', () => {
        const dxf = [
            '0', 'SECTION', '2', 'ENTITIES',
            // Bottom edge (0,0) -> (50,0)
            '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '50', '21', '0',
            // Top edge reversed: (0,30) -> (50,30)
            '0', 'LINE', '8', '0', '10', '0', '20', '30', '11', '50', '21', '30',
            // Right edge (50,0) -> (50,30)
            '0', 'LINE', '8', '0', '10', '50', '20', '0', '11', '50', '21', '30',
            // Left edge (0,30) -> (0,0)
            '0', 'LINE', '8', '0', '10', '0', '20', '30', '11', '0', '21', '0',
            '0', 'ENDSEC', '0', 'EOF',
        ].join('\n');

        const parsed = parseDxfText(dxf);
        const model = buildContourModel(parsed);
        expect(model.curves).toHaveLength(1);
        expect(model.curves[0].closed).toBe(true);
        expect(model.curves[0].segments).toHaveLength(4);
    });

    it('resolves global, per-curve, and per-segment cutting depths and converts to target Z', () => {
        const model = buildContourModel(parseDxfText(sketchDxf));
        const poly = model.curves[0];
        const circle = model.curves[1];

        const stockTopZ = 16;
        const globalDepth = 16;

        // Default: global depth -> Z = 0
        expect(resolveSegmentCutDepth(poly, poly.segments[0], globalDepth)).toBe(16);
        expect(resolveSegmentDepthSource(poly, poly.segments[0])).toBe('global');
        expect(cutDepthToTargetZ(16, stockTopZ)).toBe(0);

        // Per-curve override: circle half depth (8 mm -> Z = 8)
        circle.depthOverride = 8;
        expect(resolveSegmentCutDepth(circle, circle.segments[0], globalDepth)).toBe(8);
        expect(resolveSegmentDepthSource(circle, circle.segments[0])).toBe('curve');
        expect(cutDepthToTargetZ(8, stockTopZ)).toBe(8);

        // Per-segment override on multi-segment polyline
        poly.depthOverride = 12; // curve default Z=4
        poly.segments[1].depthOverride = 6; // single segment override Z=10
        expect(resolveSegmentCutDepth(poly, poly.segments[0], globalDepth)).toBe(12);
        expect(resolveSegmentCutDepth(poly, poly.segments[1], globalDepth)).toBe(6);
        expect(resolveSegmentDepthSource(poly, poly.segments[1])).toBe('segment');

        const prepared = prepareContoursForPostProcessor(model.curves, {
            stockTopZ,
            globalDepth,
            offsetX: 40,
            offsetY: 50,
        });
        expect(prepared).toHaveLength(2);
        expect(prepared[0].segments[0].targetZ).toBe(4);
        expect(prepared[0].segments[1].targetZ).toBe(10);
        expect(prepared[0].segments[0].start.x).toBeCloseTo(40, 3);
        expect(prepared[0].segments[0].start.y).toBeCloseTo(50, 3);
        expect(prepared[1].segments[0].targetZ).toBe(8);
    });

    it('reverses curve direction including arc CW/CCW orientation', () => {
        const model = buildContourModel(parseDxfText(sketchDxf));
        const poly = model.curves[0];
        const origStart = { ...poly.segments[0].start };
        const origArcClockwise = poly.segments[2].clockwise;

        reverseCurve(poly);
        expect(poly.segments[poly.segments.length - 1].end.x).toBeCloseTo(origStart.x, 4);
        expect(poly.segments[poly.segments.length - 1].end.y).toBeCloseTo(origStart.y, 4);
        const reversedArc = poly.segments.find((s) => s.type === 'arc');
        expect(reversedArc.clockwise).toBe(!origArcClockwise);
    });
});
