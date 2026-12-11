/**
 * Interactive 2D HTML5 Canvas renderer for the Nesting workspace.
 * Renders the full panel sheet, margins, placed parts, common-line / tangent wave
 * cutting paths, scrap cutoff trim lines, and clean remnant panel overlay.
 */
import { samplePrimitivePoints } from '../dxf/contourModel.js';

export class NestingCanvas {
    constructor({ canvas, wrapper, coordsEl, state }) {
        this.canvas = canvas;
        this.wrapper = wrapper;
        this.coordsEl = coordsEl;
        this.state = state;
        this.ctx = canvas.getContext('2d');

        this.scale = 0.25;
        this.panX = 60;
        this.panY = 600;
        this.viewWidth = 600;
        this.viewHeight = 500;

        this._isDragging = false;
        this._dragStart = { x: 0, y: 0 };
        this._panStart = { x: 0, y: 0 };

        this._bindEvents();
        this.resize();
    }

    resize() {
        const rect = this.wrapper.getBoundingClientRect();
        const w = Math.max(100, Math.floor(rect.width || this.wrapper.clientWidth || 600));
        const h = Math.max(100, Math.floor(rect.height || this.wrapper.clientHeight || 400));
        const dpr = window.devicePixelRatio || 1;
        this.canvas.width = Math.floor(w * dpr);
        this.canvas.height = Math.floor(h * dpr);
        this.canvas.style.width = `${w}px`;
        this.canvas.style.height = `${h}px`;
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this.viewWidth = w;
        this.viewHeight = h;
        this.render();
    }

    worldToScreen(wx, wy) {
        return {
            x: this.panX + wx * this.scale,
            y: this.panY - wy * this.scale,
        };
    }

    screenToWorld(sx, sy) {
        return {
            x: (sx - this.panX) / this.scale,
            y: (this.panY - sy) / this.scale,
        };
    }

    fitSheet() {
        this.resize();
        const pw = this.state.panel.width || 1220;
        const pl = this.state.panel.length || 2440;
        const pad = 48;
        const availW = Math.max(100, this.viewWidth - pad * 2);
        const availH = Math.max(100, this.viewHeight - pad * 2);
        this.scale = Math.min(availW / pw, availH / pl);
        this.panX = this.viewWidth / 2 - (pw / 2) * this.scale;
        this.panY = this.viewHeight / 2 + (pl / 2) * this.scale;
        this.render();
    }

    zoomBy(factor, anchorX = this.viewWidth / 2, anchorY = this.viewHeight / 2) {
        const before = this.screenToWorld(anchorX, anchorY);
        this.scale = Math.max(0.03, Math.min(60, this.scale * factor));
        this.panX = anchorX - before.x * this.scale;
        this.panY = anchorY + before.y * this.scale;
        this.render();
    }

    _bindEvents() {
        window.addEventListener('resize', () => {
            if (this.state.activeWorkspace === 'nesting') {
                this.resize();
            }
        });

        this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

        this.canvas.addEventListener(
            'wheel',
            (e) => {
                e.preventDefault();
                const rect = this.canvas.getBoundingClientRect();
                const sx = e.clientX - rect.left;
                const sy = e.clientY - rect.top;
                this.zoomBy(e.deltaY < 0 ? 1.16 : 1 / 1.16, sx, sy);
            },
            { passive: false }
        );

        this.canvas.addEventListener('mousedown', (e) => {
            const rect = this.canvas.getBoundingClientRect();
            this._isDragging = true;
            this._dragStart = { x: e.clientX - rect.left, y: e.clientY - rect.top };
            this._panStart = { x: this.panX, y: this.panY };
            this.canvas.style.cursor = 'grabbing';
        });

        window.addEventListener('mousemove', (e) => {
            if (this.state.activeWorkspace !== 'nesting') return;
            const rect = this.canvas.getBoundingClientRect();
            const sx = e.clientX - rect.left;
            const sy = e.clientY - rect.top;

            if (this._isDragging) {
                this.panX = this._panStart.x + (sx - this._dragStart.x);
                this.panY = this._panStart.y + (sy - this._dragStart.y);
                this.render();
                return;
            }

            if (this.coordsEl && sx >= 0 && sy >= 0 && sx <= rect.width && sy <= rect.height) {
                const w = this.screenToWorld(sx, sy);
                this.coordsEl.textContent = `X: ${w.x.toFixed(1)}  Y: ${w.y.toFixed(1)} mm`;
            }
        });

        window.addEventListener('mouseup', () => {
            if (!this._isDragging) return;
            this._isDragging = false;
            this.canvas.style.cursor = 'grab';
        });
    }

    render() {
        const ctx = this.ctx;
        if (!ctx) return;

        const w = this.viewWidth;
        const h = this.viewHeight;
        ctx.fillStyle = '#141416';
        ctx.fillRect(0, 0, w, h);

        const pw = this.state.panel.width || 1220;
        const pl = this.state.panel.length || 2440;
        const opts = this.state.nesting.options;
        const result = this.state.nesting.lastResult;

        // Draw sheet background
        const tl = this.worldToScreen(0, pl);
        const br = this.worldToScreen(pw, 0);
        ctx.save();
        ctx.fillStyle = '#1d1e22';
        ctx.fillRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
        ctx.strokeStyle = '#52525b';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(tl.x, tl.y, br.x - tl.x, br.y - tl.y);
        ctx.restore();

        // Draw usable margin frame
        const mx = Math.max(0, opts.marginX || 0);
        const my = Math.max(0, opts.marginY || 0);
        if (mx > 0 || my > 0) {
            const mtl = this.worldToScreen(mx, pl - my);
            const mbr = this.worldToScreen(pw - mx, my);
            ctx.save();
            ctx.strokeStyle = 'rgba(78, 201, 176, 0.28)';
            ctx.setLineDash([5, 5]);
            ctx.lineWidth = 1;
            ctx.strokeRect(mtl.x, mtl.y, mbr.x - mtl.x, mbr.y - mtl.y);
            ctx.restore();
        }

        // Sheet dimension label
        ctx.save();
        ctx.fillStyle = '#888';
        ctx.font = '11px monospace';
        ctx.textAlign = 'left';
        ctx.fillText(`Panel ${pw} × ${pl} mm`, tl.x + 4, tl.y - 6);
        ctx.restore();

        if (!result || result.placements.length === 0) {
            ctx.fillStyle = '#777';
            ctx.font = '14px Segoe UI, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(
                'Select a source part (DXF CAM or Shape Generator) and click Run Nesting',
                w / 2,
                h / 2
            );
            return;
        }

        // Highlight clean remnant area if scrap cutoff is active
        if (result.scrapCutLines.length > 0) {
            const lastCut = result.scrapCutLines[result.scrapCutLines.length - 1];
            ctx.save();
            ctx.fillStyle = 'rgba(34, 197, 94, 0.08)';
            if (lastCut.axis === 'y') {
                const rTL = this.worldToScreen(lastCut.pos, pl);
                const rBR = this.worldToScreen(pw, 0);
                ctx.fillRect(rTL.x, rTL.y, rBR.x - rTL.x, rBR.y - rTL.y);
            } else {
                const rTL = this.worldToScreen(0, pl);
                const rBR = this.worldToScreen(pw, lastCut.pos);
                ctx.fillRect(rTL.x, rTL.y, rBR.x - rTL.x, rBR.y - rTL.y);
            }
            ctx.restore();
        }

        // Fill each placed part silhouette softly (alternating tint by rotation to highlight puzzle interlocking!)
        for (let i = 0; i < result.placements.length; i++) {
            const p = result.placements[i];
            if (!p.poly || p.poly.length < 3) continue;

            // Footprint overlay in Footprint mode
            if (result.mode === 'footprint') {
                const ftl = this.worldToScreen(p.bounds.minX, p.bounds.maxY);
                const fbr = this.worldToScreen(p.bounds.maxX, p.bounds.minY);
                ctx.save();
                ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)';
                ctx.setLineDash([3, 3]);
                ctx.lineWidth = 1;
                ctx.strokeRect(ftl.x, ftl.y, fbr.x - ftl.x, fbr.y - ftl.y);
                ctx.restore();
            }

            ctx.save();
            const flipped = Math.abs(p.angleDeg % 360) >= 135 && Math.abs(p.angleDeg % 360) <= 225;
            ctx.fillStyle = flipped
                ? 'rgba(78, 201, 176, 0.22)'
                : 'rgba(14, 99, 156, 0.28)';

            ctx.beginPath();
            const first = this.worldToScreen(p.poly[0].x, p.poly[0].y);
            ctx.moveTo(first.x, first.y);
            for (let k = 1; k < p.poly.length; k++) {
                const pt = this.worldToScreen(p.poly[k].x, p.poly[k].y);
                ctx.lineTo(pt.x, pt.y);
            }
            ctx.closePath();
            ctx.fill();
            ctx.restore();
        }

        // Draw actual generated cutting contours (shows deduplicated common-lines & tangent waves!)
        for (const contour of result.outputContours) {
            if (contour.isScrapCutoff) continue;

            const isWave = Boolean(contour.isWave);
            const segs = contour.segments || [];
            const halfSegCount = Math.floor(segs.length / 2);

            segs.forEach((seg, sIdx) => {
                const pts = samplePrimitivePoints(seg, 24);
                if (pts.length < 2) return;

                ctx.save();
                if (isWave) {
                    ctx.strokeStyle = sIdx < halfSegCount ? '#38bdf8' : '#f472b6';
                    ctx.lineWidth = 2.2;
                } else if (result.mode === 'common-line') {
                    ctx.strokeStyle = '#4ec9b0';
                    ctx.lineWidth = 1.8;
                } else {
                    ctx.strokeStyle = seg.targetZ <= 0.001 ? '#38bdf8' : '#f59e0b';
                    ctx.lineWidth = 1.6;
                }

                ctx.beginPath();
                const s0 = this.worldToScreen(pts[0].x, pts[0].y);
                ctx.moveTo(s0.x, s0.y);
                for (let k = 1; k < pts.length; k++) {
                    const sk = this.worldToScreen(pts[k].x, pts[k].y);
                    ctx.lineTo(sk.x, sk.y);
                }
                ctx.stroke();

                // Draw direction arrowhead on tangent waves
                if (isWave && pts.length >= 4) {
                    const mid = Math.floor(pts.length / 2);
                    const pA = this.worldToScreen(pts[mid - 1].x, pts[mid - 1].y);
                    const pB = this.worldToScreen(pts[mid].x, pts[mid].y);
                    const dx = pB.x - pA.x;
                    const dy = pB.y - pA.y;
                    if (Math.hypot(dx, dy) > 1.5) {
                        const ang = Math.atan2(dy, dx);
                        const head = 6;
                        ctx.fillStyle = ctx.strokeStyle;
                        ctx.beginPath();
                        ctx.moveTo(pB.x, pB.y);
                        ctx.lineTo(pB.x - head * Math.cos(ang - 0.5), pB.y - head * Math.sin(ang - 0.5));
                        ctx.lineTo(pB.x - head * Math.cos(ang + 0.5), pB.y - head * Math.sin(ang + 0.5));
                        ctx.closePath();
                        ctx.fill();
                    }
                }
                ctx.restore();
            });
        }

        // Draw Scrap Cutoff trim lines prominently
        for (const cut of result.scrapCutLines) {
            const p1 = this.worldToScreen(cut.x1, cut.y1);
            const p2 = this.worldToScreen(cut.x2, cut.y2);
            ctx.save();
            ctx.strokeStyle = '#ef4444';
            ctx.lineWidth = 2.4;
            ctx.setLineDash([8, 5]);
            ctx.beginPath();
            ctx.moveTo(p1.x, p1.y);
            ctx.lineTo(p2.x, p2.y);
            ctx.stroke();

            ctx.setLineDash([]);
            ctx.fillStyle = '#fca5a5';
            ctx.font = 'bold 11px monospace';
            const label =
                cut.axis === 'y'
                    ? `Scrap Cutoff X=${cut.pos.toFixed(1)}mm`
                    : `Scrap Cutoff Y=${cut.pos.toFixed(1)}mm`;
            ctx.fillText(label, (p1.x + p2.x) / 2 - 60, (p1.y + p2.y) / 2 - 6);
            ctx.restore();
        }
    }
}
