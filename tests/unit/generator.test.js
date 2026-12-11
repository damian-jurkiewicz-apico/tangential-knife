import { describe, it, expect } from 'vitest';
import {
    createDefaultGeneratorParams,
    generateShapeData,
    buildShapeSvg,
    buildShapeDxf,
} from '../../src/generator/shapes.js';
import { GENERATOR_PRESETS } from '../../src/generator/presets.js';
import { parseDxfText } from '../../src/dxf/parser.js';
import { buildContourModel, prepareContoursForPostProcessor } from '../../src/dxf/contourModel.js';
import { generateGCodeFromContours } from '../../src/gcode/postProcessor.js';
import { parseGCodeText } from '../../src/gcode/parser.js';

describe('pure shape generator (migrated from generator.html)', () => {
    it('generates valid contours, SVG, and DXF for all 18 classic presets', () => {
        for (const [tab, presets] of Object.entries(GENERATOR_PRESETS)) {
            expect(presets).toHaveLength(6);
            for (const preset of presets) {
                const data = generateShapeData(tab, preset.params);
                expect(data.primitives.length).toBeGreaterThan(0);
                expect(data.svgPath).toContain('M ');
                expect(data.svgPath.endsWith('Z')).toBe(true);
                expect(data.bounds.width).toBeGreaterThan(10);
                expect(data.bounds.height).toBeGreaterThan(10);

                const svg = buildShapeSvg(data);
                expect(svg).toContain('<svg');
                expect(svg).toContain('<path');

                const dxf = buildShapeDxf(data);
                const parsed = parseDxfText(dxf);
                const model = buildContourModel(parsed);
                expect(model.curves.length).toBeGreaterThanOrEqual(1);
            }
        }
    });

    it('preserves exact circular arcs for rounded polygons, perfect circles, and pills', () => {
        const roundedPoly = generateShapeData('poly', { dia: 120, points: 6, inner: 100, corner: 15 });
        const polyArcs = roundedPoly.primitives.filter((p) => p.type === 'arc');
        expect(polyArcs.length).toBeGreaterThanOrEqual(6);

        const circle = generateShapeData('ellipse', { ellA: 200, ellModeToggle: false, ellStretchToggle: false });
        expect(circle.primitives).toHaveLength(1);
        expect(circle.primitives[0].isFullCircle).toBe(true);
        expect(circle.primitives[0].radius).toBeCloseTo(100, 4);

        const pill = generateShapeData('ellipse', {
            ellA: 100,
            ellModeToggle: false,
            ellStretchToggle: true,
            ellStretch: 150,
        });
        expect(pill.primitives).toHaveLength(4);
        expect(pill.primitives.filter((p) => p.type === 'arc')).toHaveLength(2);
        expect(pill.primitives.filter((p) => p.type === 'line')).toHaveLength(2);
    });

    it('supports pure JS Pixelated Mode without DOM dependencies', () => {
        const data = generateShapeData('poly', {
            ...createDefaultGeneratorParams(),
            dia: 120,
            points: 6,
            pixelToggle: true,
            pixelSize: 10,
        });
        expect(data.primitives.length).toBeGreaterThanOrEqual(4);
        expect(data.primitives.every((p) => p.type === 'line')).toBe(true);
        // Every pixel edge must be strictly horizontal or vertical
        for (const seg of data.primitives) {
            const dx = Math.abs(seg.end.x - seg.start.x);
            const dy = Math.abs(seg.end.y - seg.start.y);
            expect(dx < 1e-6 || dy < 1e-6).toBe(true);
        }
    });

    it('generates direct TwinCAT .nc G-code from generated shapes that visualizes cleanly', () => {
        const data = generateShapeData('rect', {
            rectW: 200,
            rectH: 100,
            rectSkew: 15,
            rectCorner: 15,
            thick: 16,
        });
        const prepared = prepareContoursForPostProcessor([data.contour], {
            stockTopZ: 16,
            globalDepth: 16,
            offsetX: 40 - data.bounds.minX,
            offsetY: 40 - data.bounds.minY,
        });

        const res = generateGCodeFromContours(prepared, {
            stockTopZ: 16,
            programName: 'shape-rect',
        });

        expect(res.gcode).toContain('(shape-rect)');
        expect(res.gcode).toContain('M02');
        expect(res.gcode).toMatch(/G0[23]/);

        const parsed = parseGCodeText(res.gcode, { airThreshold: 16 });
        expect(parsed.stats.minX).toBeGreaterThanOrEqual(0);
        expect(parsed.stats.minY).toBeGreaterThanOrEqual(0);
        expect(parsed.stats.minZ).toBe(0);
    });
});
