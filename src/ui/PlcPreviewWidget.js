/**
 * Renders the 128x128 1-bit PLC bitmap live inside the bottom-right preview widget.
 * Decodes directly from the exact 2048-byte BMP pixel buffer (bottom-to-top rows, MSB-first).
 */
export class PlcPreviewWidget {
    constructor({ canvas, metaEl }) {
        this.canvas = canvas;
        this.metaEl = metaEl;
        this.ctx = canvas.getContext('2d');
        this.clear();
    }

    clear() {
        const { width, height } = this.canvas;
        this.ctx.fillStyle = '#ffffff';
        this.ctx.fillRect(0, 0, width, height);
        if (this.metaEl) {
            this.metaEl.innerText = 'No FEED_XY';
        }
    }

    /**
     * @param {{ width: number, height: number, bytes: Uint8Array, segmentCount: number }} bitmap
     */
    render(bitmap) {
        if (!bitmap || !bitmap.bytes) {
            this.clear();
            return;
        }

        const { width, height, bytes, segmentCount } = bitmap;
        if (this.canvas.width !== width) this.canvas.width = width;
        if (this.canvas.height !== height) this.canvas.height = height;

        const imageData = this.ctx.createImageData(width, height);
        const data = imageData.data;
        const bytesPerRow = width >> 3;

        // BMP rows are stored bottom-to-top (py=0 is bottom, py=height-1 is top).
        // Canvas ImageData rows are top-to-bottom (canvasY=0 is top).
        for (let py = 0; py < height; py++) {
            const canvasY = height - 1 - py;
            const rowByteOffset = py * bytesPerRow;
            const rowPixelOffset = canvasY * width * 4;

            for (let px = 0; px < width; px++) {
                const byteVal = bytes[rowByteOffset + (px >> 3)];
                const isSet = (byteVal & (0x80 >> (px & 7))) !== 0;
                const val = isSet ? 255 : 0;

                const idx = rowPixelOffset + px * 4;
                data[idx] = val;
                data[idx + 1] = val;
                data[idx + 2] = val;
                data[idx + 3] = 255;
            }
        }

        this.ctx.putImageData(imageData, 0, 0);

        if (this.metaEl) {
            this.metaEl.innerText =
                segmentCount > 0
                    ? `FEED_XY: ${segmentCount} seg • ${bytes.length} B`
                    : 'No FEED_XY';
        }
    }
}
