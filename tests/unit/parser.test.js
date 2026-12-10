import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { parseGCodeText, sampleArcPositions } from '../../src/gcode/parser.js';
import { computeContactLength, classifyMove } from '../../src/gcode/classifier.js';

const samplePath = resolve(__dirname, '../../Lesa2-BackPanel.nc');
const sampleGCode = readFileSync(samplePath, 'utf-8');

describe('classifier', () => {
    it('computes blade contact length correctly', () => {
        // effectiveDepth = min(16, 25) = 16
        // contactLength = 1 + ((6 - 1) / 25) * 16 = 4.2
        const len = computeContactLength({
            materialThickness: 16,
            knifeHeight: 25,
            knifeTipWidth: 1,
            knifeMaxWidth: 6,
        });
        expect(len).toBeCloseTo(4.2, 5);
    });

    it('clamps effectiveDepth to knifeHeight when material is thicker', () => {
        const len = computeContactLength({
            materialThickness: 40,
            knifeHeight: 25,
            knifeTipWidth: 1,
            knifeMaxWidth: 6,
        });
        expect(len).toBeCloseTo(6.0, 5);
    });

    it('classifies PLUNGE, LIFT, AIR, SHORT_SEGMENTS, FEED_XY, and Q moves', () => {
        const base = {
            prevX: 0,
            prevY: 0,
            prevZ: 0,
            curX: 0,
            curY: 0,
            curZ: 0,
            motionMode: 'G01',
            isQLine: false,
            airThreshold: 16,
            contactLength: 4.2,
        };

        expect(classifyMove({ ...base, isQLine: true })).toBe('Q');
        expect(classifyMove({ ...base, prevZ: 13, curZ: 0 })).toBe('PLUNGE');
        expect(classifyMove({ ...base, prevZ: 0, curZ: 13 })).toBe('LIFT');
        expect(classifyMove({ ...base, prevZ: 20, curZ: 20, curX: 50 })).toBe('AIR');
        expect(classifyMove({ ...base, motionMode: 'G00', curX: 50 })).toBe('AIR');
        expect(classifyMove({ ...base, curX: 2 })).toBe('SHORT_SEGMENTS');
        expect(classifyMove({ ...base, curX: 10 })).toBe('FEED_XY');
    });
});

describe('parseGCodeText on Lesa2-BackPanel.nc', () => {
    it('parses Lesa2-BackPanel.nc with default parameters', () => {
        const result = parseGCodeText(sampleGCode);

        expect(result.totalLines).toBe(sampleGCode.split('\n').length);
        expect(result.stats.rotations).toBe(18);
        expect(result.stats.pointsCount).toBeGreaterThan(50);
        expect(result.stats.minX).toBe(0);
        expect(result.stats.maxX).toBeCloseTo(1036, 2);
        expect(result.stats.minY).toBe(0);
        expect(result.stats.maxY).toBeCloseTo(2036, 2);
        expect(result.stats.minZ).toBe(0);
        expect(result.stats.maxZ).toBe(13);
        expect(result.stats.minF).toBe(400);
        expect(result.stats.maxF).toBe(72000);

        expect(result.qVectors).toHaveLength(18);
        expect(result.bounds).not.toBeNull();

        const categories = result.feedGroups.map((g) => g.category);
        expect(categories).toContain('FEED_XY');
        expect(categories).toContain('PLUNGE');
        expect(categories).toContain('LIFT');
    });

    it('detects Q rotation arcs and AIR moves when airThreshold is below Z13', () => {
        const result = parseGCodeText(sampleGCode, { airThreshold: 10 });

        const categories = result.feedGroups.map((g) => g.category);
        expect(categories).toContain('AIR');
        expect(categories).toContain('Q');
        expect(result.qRotations.length).toBeGreaterThan(0);
    });

    it('flags short segments when knife contact length exceeds small square edges (10.9mm)', () => {
        const result = parseGCodeText(sampleGCode, {
            airThreshold: 25,
            knifeHeight: 25,
            knifeTipWidth: 5,
            knifeMaxWidth: 15,
        });

        const shortSegs = result.segments.filter((s) => s.category === 'SHORT_SEGMENTS');
        expect(shortSegs.length).toBeGreaterThan(0);
    });
});

describe('G02/G03 arc sampling', () => {
    it('samples a 90-degree clockwise G02 arc', () => {
        const positions = sampleArcPositions({
            prevX: 0,
            prevY: 10,
            prevZ: 0,
            curX: 10,
            curY: 0,
            curZ: 0,
            I: 0,
            J: -10,
            motionMode: 'G02',
            segments: 4,
        });
        // 5 points * 3 coords = 15 values
        expect(positions).toHaveLength(15);
        expect(positions[0]).toBeCloseTo(0, 4);
        expect(positions[1]).toBeCloseTo(10, 4);
        expect(positions[12]).toBeCloseTo(10, 4);
        expect(positions[13]).toBeCloseTo(0, 4);
    });
});
