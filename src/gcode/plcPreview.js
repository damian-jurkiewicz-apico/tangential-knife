/**
 * Pure 1-bit monochrome bitmap (256x512) & HEX header generator for TwinCAT PLC preview.
 * Renders ONLY FEED_XY (blue cutting contour) segments into a 16384-byte BMP pixel payload:
 * - Resolution: X = 256 px, Y = 512 px
 * - Colors (standard 1-bit BMP palette 0=Black, 1=White): white background (1), black contour (0)
 * - Row order: BMP bottom-to-top, MSB-first per byte, 32 bytes/row (4-byte aligned, zero padding)
 * - HEX encoding: 512 lines x 64 uppercase HEX chars (1 line = 1 BMP scanline = 32 bytes)
 *
 * Zero DOM or Three.js dependencies.
 */

export const PLC_PREVIEW_WIDTH = 256;
export const PLC_PREVIEW_HEIGHT = 512;
export const PLC_PREVIEW_BYTES_PER_ROW = PLC_PREVIEW_WIDTH / 8; // 32 bytes (multiple of 4)
export const PLC_PREVIEW_TOTAL_BYTES = PLC_PREVIEW_BYTES_PER_ROW * PLC_PREVIEW_HEIGHT; // 16384 bytes
export const PLC_PREVIEW_HEX_LINE_BYTES = 32; // 64 hex chars per line -> 512 lines total
export const PLC_PREVIEW_HEX_LINES = PLC_PREVIEW_TOTAL_BYTES / PLC_PREVIEW_HEX_LINE_BYTES; // 512

export const PLC_HEADER_BEGIN = '(PLC_PREVIEW_BEGIN 256x512 1BPP HEX)';
export const PLC_HEADER_END = '(PLC_PREVIEW_END)';

/**
 * Clears a pixel bit to 0 (black contour on white background).
 */
function clearPixel(bytes, x, y, width, height) {
    if (x < 0 || x >= width || y < 0 || y >= height) return;
    const bytesPerRow = width >> 3;
    const byteIndex = y * bytesPerRow + (x >> 3);
    const bitMask = 0x80 >> (x & 7);
    bytes[byteIndex] &= ~bitMask;
}

function drawLineBresenham(bytes, x0, y0, x1, y1, width, height) {
    let cx = x0;
    let cy = y0;
    const dx = Math.abs(x1 - x0);
    const dy = Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx - dy;

    while (true) {
        clearPixel(bytes, cx, cy, width, height);
        if (cx === x1 && cy === y1) break;
        const e2 = 2 * err;
        if (e2 > -dy) {
            err -= dy;
            cx += sx;
        }
        if (e2 < dx) {
            err += dx;
            cy += sy;
        }
    }
}

/**
 * Encodes a Uint8Array into uppercase HEX lines of `bytesPerLine * 2` characters each.
 */
export function bytesToHexLines(bytes, bytesPerLine = PLC_PREVIEW_HEX_LINE_BYTES) {
    const lines = [];
    for (let offset = 0; offset < bytes.length; offset += bytesPerLine) {
        let line = '';
        const end = Math.min(offset + bytesPerLine, bytes.length);
        for (let i = offset; i < end; i++) {
            line += bytes[i].toString(16).toUpperCase().padStart(2, '0');
        }
        lines.push(line);
    }
    return lines;
}

/**
 * Generates a 256x512 1-bit bitmap (16384 bytes, BMP bottom-to-top row order,
 * white background = 1, black contour = 0) containing only FEED_XY segments.
 */
export function generatePlcBitmap(segments, options = {}) {
    const width = options.width ?? PLC_PREVIEW_WIDTH;
    const height = options.height ?? PLC_PREVIEW_HEIGHT;
    const padding = options.padding ?? 12;

    // White background: all bits set to 1 (0xFF)
    const bytes = new Uint8Array((width >> 3) * height);
    bytes.fill(0xff);

    const feedSegments = (segments || []).filter((seg) => seg.category === 'FEED_XY');

    if (feedSegments.length === 0) {
        return {
            width,
            height,
            bytes,
            hexLines: bytesToHexLines(bytes),
            segmentCount: 0,
        };
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const seg of feedSegments) {
        const pos = seg.positions;
        for (let i = 0; i < pos.length; i += 3) {
            const x = pos[i];
            const y = pos[i + 1];
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
        }
    }

    const spanX = Math.max(maxX - minX, 1e-6);
    const spanY = Math.max(maxY - minY, 1e-6);

    const usableW = Math.max(1, width - 1 - 2 * padding);
    const usableH = Math.max(1, height - 1 - 2 * padding);
    const scale = Math.min(usableW / spanX, usableH / spanY);

    const offsetX = padding + (usableW - (maxX - minX) * scale) / 2;
    const offsetY = padding + (usableH - (maxY - minY) * scale) / 2;

    const toPx = (x) => Math.round(offsetX + (x - minX) * scale);
    const toPy = (y) => Math.round(offsetY + (y - minY) * scale);

    for (const seg of feedSegments) {
        const pos = seg.positions;
        for (let i = 0; i + 5 < pos.length; i += 3) {
            const x0 = toPx(pos[i]);
            const y0 = toPy(pos[i + 1]);
            const x1 = toPx(pos[i + 3]);
            const y1 = toPy(pos[i + 4]);
            drawLineBresenham(bytes, x0, y0, x1, y1, width, height);
        }
    }

    return {
        width,
        height,
        bytes,
        hexLines: bytesToHexLines(bytes),
        segmentCount: feedSegments.length,
    };
}

/**
 * Formats the 512 HEX lines into a TwinCAT G-code comment header block.
 */
export function formatPlcHeader(hexLines) {
    const commentLines = hexLines.map((line) => `(${line})`);
    return [PLC_HEADER_BEGIN, ...commentLines, PLC_HEADER_END].join('\n');
}

/**
 * Strips any previously embedded PLC preview header block from G-code text.
 */
export function stripPlcHeader(gcodeText) {
    const normalized = gcodeText.replace(/\r\n/g, '\n');
    const regex = /\(PLC_PREVIEW_BEGIN[^\n]*\)\n[\s\S]*?\(PLC_PREVIEW_END\)\n?/;
    return normalized.replace(regex, '');
}

/**
 * Returns the exported G-code text, optionally enriched with the 1-bit 256x512 HEX preview header.
 * When `options.includePlcMiniature` is false, any existing PLC preview header is stripped.
 */
export function buildExportGCode(gcodeText, segments, options = {}) {
    const includePlcMiniature = options.includePlcMiniature ?? true;
    const body = stripPlcHeader(gcodeText || '');
    if (!includePlcMiniature) {
        return body;
    }
    const bitmap = generatePlcBitmap(segments);
    const header = formatPlcHeader(bitmap.hexLines);
    return `${header}\n${body}`;
}
