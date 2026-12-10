import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { parseGCodeText } from '../../src/gcode/parser.js';
import {
    PLC_PREVIEW_WIDTH,
    PLC_PREVIEW_HEIGHT,
    PLC_PREVIEW_TOTAL_BYTES,
    PLC_PREVIEW_HEX_LINES,
    PLC_HEADER_BEGIN,
    PLC_HEADER_END,
    generatePlcBitmap,
    buildExportGCode,
} from '../../src/gcode/plcPreview.js';

const sampleGCode = readFileSync(resolve(__dirname, '../../Lesa2-BackPanel.nc'), 'utf-8');

describe('plcPreview (256x512 1-bit BMP HEX header, white bg / black contour)', () => {
    it('generates a 16384-byte 1-bit bitmap and 512x64 HEX lines from Lesa2-BackPanel.nc', () => {
        const parsed = parseGCodeText(sampleGCode, { airThreshold: 10 });
        const bitmap = generatePlcBitmap(parsed.segments);

        expect(bitmap.width).toBe(PLC_PREVIEW_WIDTH);
        expect(bitmap.height).toBe(PLC_PREVIEW_HEIGHT);
        expect(bitmap.width).toBe(256);
        expect(bitmap.height).toBe(512);
        expect(bitmap.bytes).toBeInstanceOf(Uint8Array);
        expect(bitmap.bytes.length).toBe(PLC_PREVIEW_TOTAL_BYTES);
        expect(bitmap.bytes.length).toBe(16384);
        expect(bitmap.hexLines).toHaveLength(PLC_PREVIEW_HEX_LINES);
        expect(bitmap.hexLines).toHaveLength(512);
        expect(bitmap.segmentCount).toBeGreaterThan(0);

        for (const line of bitmap.hexLines) {
            expect(line).toMatch(/^[0-9A-F]{64}$/);
        }

        // White background (0xFF) with black contour pixels (bytes !== 0xFF)
        const contourBytes = bitmap.bytes.filter((b) => b !== 0xff).length;
        const whiteBytes = bitmap.bytes.filter((b) => b === 0xff).length;
        expect(contourBytes).toBeGreaterThan(100);
        expect(whiteBytes).toBeGreaterThan(10000);
    });

    it('renders ONLY FEED_XY segments and leaves white background (0xFF) when none exist', () => {
        const nonFeedSegments = [
            { category: 'AIR', positions: [0, 0, 20, 100, 100, 20] },
            { category: 'PLUNGE', positions: [100, 100, 20, 100, 100, 0] },
            { category: 'LIFT', positions: [100, 100, 0, 100, 100, 20] },
            { category: 'SHORT_SEGMENTS', positions: [0, 0, 0, 2, 2, 0] },
            { category: 'Q', positions: [0, 0, 20, 0, 0, 20] },
        ];

        const bitmap = generatePlcBitmap(nonFeedSegments);
        expect(bitmap.segmentCount).toBe(0);
        expect(bitmap.bytes.every((b) => b === 0xff)).toBe(true);
    });

    it('exports G-code with valid TwinCAT comment header, is idempotent, and re-parses identically', () => {
        const parsedBefore = parseGCodeText(sampleGCode, { airThreshold: 10 });
        const exported = buildExportGCode(sampleGCode, parsedBefore.segments);

        const lines = exported.split('\n');
        expect(lines[0]).toBe(PLC_HEADER_BEGIN);
        expect(lines[513]).toBe(PLC_HEADER_END);

        for (let i = 1; i <= 512; i++) {
            expect(lines[i]).toMatch(/^\([0-9A-F]{64}\)$/);
        }

        // Original G-code follows immediately after PLC_HEADER_END
        expect(exported).toContain('(Lesa2-BackPanel)');
        expect(exported).toContain('M02');

        // Re-exporting does not duplicate the header
        const reExported = buildExportGCode(exported, parsedBefore.segments);
        const beginCount = (reExported.match(/PLC_PREVIEW_BEGIN/g) || []).length;
        expect(beginCount).toBe(1);

        // Re-parsing exported G-code preserves exact stats (header comments ignored)
        const parsedAfter = parseGCodeText(exported, { airThreshold: 10 });
        expect(parsedAfter.stats).toEqual(parsedBefore.stats);
        expect(parsedAfter.segments.length).toBe(parsedBefore.segments.length);
    });

    it('exports G-code without PLC miniature when includePlcMiniature is false and strips existing header', () => {
        const parsed = parseGCodeText(sampleGCode, { airThreshold: 10 });
        const withHeader = buildExportGCode(sampleGCode, parsed.segments, { includePlcMiniature: true });
        expect(withHeader).toContain(PLC_HEADER_BEGIN);

        const withoutHeader = buildExportGCode(sampleGCode, parsed.segments, { includePlcMiniature: false });
        expect(withoutHeader).not.toContain('PLC_PREVIEW_BEGIN');
        expect(withoutHeader).not.toContain('PLC_PREVIEW_END');
        expect(withoutHeader).toContain('(Lesa2-BackPanel)');
        expect(withoutHeader).toContain('M02');

        // Also strips header if input already contained a PLC miniature
        const strippedFromEnriched = buildExportGCode(withHeader, parsed.segments, { includePlcMiniature: false });
        expect(strippedFromEnriched).not.toContain('PLC_PREVIEW_BEGIN');
        expect(strippedFromEnriched).not.toContain('PLC_PREVIEW_END');
        expect(strippedFromEnriched).toBe(withoutHeader);
    });
});
