/**
 * Interactive 2D HTML5 Canvas viewer/editor for DXF curves and segments.
 * Supports smooth zoom/pan, panel footprint preview, depth color coding,
 * hover highlighting, and click-to-select in Curve or Segment mode.
 */
import {
    samplePrimitivePoints,
    distancePointToSegment,
    resolveSegmentCutDepth,
    cutDepthToTargetZ,
} from '../dxf/contourModel.js';

export class DxfCanvasEditor {
    constructor({ canvas, wrapper, coordsEl, state, onSelect, onHover }) {
        this.canvas = canvas;
        this.wrapper = wrapper;
        this.coordsEl = coordsEl;
        this.state = state;
        this.onSelect = onSelect;
        this.onHover = onHover;
        this.ctx = canvas.getContext('2d');

        // View transform: screenX = panX + worldX * scale, screenY = panY - worldY * scale (CAD Y-up!)
        this.scale = 1.5;
        this.panX = 80;
        this.panY = 500;

        this._isDragging = false;
        this._dragMoved = false;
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

    fitView() {
        this.resize();
        const model = this.state.dxfCam.model;
        const offX = this.state.dxfCam.offsetX || 0;
        const offY = this.state.dxfCam.offsetY || 0;

        let minX, maxX, minY, maxY;
        if (model && model.curves.length > 0) {
            minX = model.bounds.minX + offX;
            maxX = model.bounds.maxX + offX;
            minY = model.bounds.minY + offY;
            maxY = model.bounds.maxY + offY;
        } else {
            minX = 0;
            maxX = this.state.panel.width || 1220;
            minY = 0;
            maxY = this.state.panel.length || 2440;
        }

        const spanX = Math.max(maxX - minX, 20);
        const spanY = Math.max(maxY - minY, 20);
        const pad = 60;
        const availW = Math.max(100, this.viewWidth - pad * 2);
        const availH = Math.max(100, this.viewHeight - pad * 2);

        this.scale = Math.min(availW / spanX, availH / spanY);
        const cx = (minX + maxX) / 2;
        const cy = (minY + maxY) / 2;
        this.panX = this.viewWidth / 2 - cx * this.scale;
        this.panY = this.viewHeight / 2 + cy * this.scale;
        this.render();
    }

    zoomBy(factor, anchorX = this.viewWidth / 2, anchorY = this.viewHeight / 2) {
        const before = this.screenToWorld(anchorX, anchorY);
        this.scale = Math.max(0.05, Math.min(100, this.scale * factor));
        this.panX = anchorX - before.x * this.scale;
        this.panY = anchorY + before.y * this.scale;
        this.render();
    }

    _hitTest(screenX, screenY) {
        const model = this.state.dxfCam.model;
        if (!model || model.curves.length === 0) return null;

        const world = this.screenToWorld(screenX, screenY);
        const offX = this.state.dxfCam.offsetX || 0;
        const offY = this.state.dxfCam.offsetY || 0;
        const localX = world.x - offX;
        const localY = world.y - offY;

        const thresholdWorld = Math.max(8 / this.scale, 1.0);
        let best = null;
        let bestDist = thresholdWorld;

        for (const curve of model.curves) {
            for (const seg of curve.segments) {
                const d = distancePointToSegment(localX, localY, seg);
                if (d < bestDist) {
                    bestDist = d;
                    best = { curveId: curve.id, segmentId: seg.id };
                }
            }
        }
        return best;
    }

    _bindEvents() {
        window.addEventListener('resize', () => {
            if (this.state.activeWorkspace === 'dxf-cam') {
                this.resize();
            }
        });

        this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

        this.canvas.addEventListener('wheel', (e) => {
            e.preventDefault();
            const rect = this.canvas.getBoundingClientRect();
            const sx = e.clientX - rect.left;
            const sy = e.clientY - rect.top;
            const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
            this.zoomBy(factor, sx, sy);
        }, { passive: false });

        this.canvas.addEventListener('mousedown', (e) => {
            const rect = this.canvas.getBoundingClientRect();
            this._isDragging = true;
            this._dragMoved = false;
            this._dragStart = { x: e.clientX - rect.left, y: e.clientY - rect.top };
            this._panStart = { x: this.panX, y: this.panY };
        });

        window.addEventListener('mousemove', (e) => {
            if (this.state.activeWorkspace !== 'dxf-cam') return;
            const rect = this.canvas.getBoundingClientRect();
            const sx = e.clientX - rect.left;
            const sy = e.clientY - rect.top;

            if (this._isDragging) {
                const dx = sx - this._dragStart.x;
                const dy = sy - this._dragStart.y;
                if (Math.hypot(dx, dy) > 4) {
                    this._dragMoved = true;
                    this.panX = this._panStart.x + dx;
                    this.panY = this._panStart.y + dy;
                    this.render();
                }
                return;
            }

            if (sx >= 0 && sy >= 0 && sx <= rect.width && sy <= rect.height) {
                const world = this.screenToWorld(sx, sy);
                if (this.coordsEl) {
                    this.coordsEl.textContent = `X: ${world.x.toFixed(1)}  Y: ${world.y.toFixed(1)} mm`;
                }
                const hit = this._hitTest(sx, sy);
                const prevCurve = this.state.dxfCam.hoveredCurveId;
                const prevSeg = this.state.dxfCam.hoveredSegmentId;
                const nextCurve = hit ? hit.curveId : null;
                const nextSeg = hit ? hit.segmentId : null;
                if (prevCurve !== nextCurve || prevSeg !== nextSeg) {
                    this.state.dxfCam.hoveredCurveId = nextCurve;
                    this.state.dxfCam.hoveredSegmentId = nextSeg;
                    this.canvas.style.cursor = hit ? 'pointer' : 'crosshair';
                    this.onHover?.(hit);
                    this.render();
                }
            }
        });

        window.addEventListener('mouseup', (e) => {
            if (!this._isDragging) return;
            const wasDrag = this._dragMoved;
            this._isDragging = false;
            this._dragMoved = false;

            if (!wasDrag && e.button === 0 && this.state.activeWorkspace === 'dxf-cam') {
                const rect = this.canvas.getBoundingClientRect();
                const sx = e.clientX - rect.left;
                const sy = e.clientY - rect.top;
                if (sx >= 0 && sy >= 0 && sx <= rect.width && sy <= rect.height) {
                    const hit = this._hitTest(sx, sy);
                    this.onSelect?.(hit);
                }
            }
        });
    }

    _drawGridAndPanel() {
        const ctx = this.ctx;
        const w = this.viewWidth;
        const h = this.viewHeight;

        ctx.fillStyle = '#141416';
        ctx.fillRect(0, 0, w, h);

        // Adaptive grid spacing in mm
        const rawStep = 60 / this.scale;
        const mag = Math.pow(10, Math.floor(Math.log10(Math.max(rawStep, 1e-3))));
        let step = mag;
        if (rawStep / mag > 5) step = mag * 10;
        else if (rawStep / mag > 2) step = mag * 5;
        else if (rawStep / mag > 1) step = mag * 2;

        const topLeft = this.screenToWorld(0, 0);
        const bottomRight = this.screenToWorld(w, h);
        const startX = Math.floor(topLeft.x / step) * step;
        const endX = Math.ceil(bottomRight.x / step) * step;
        const startY = Math.floor(bottomRight.y / step) * step;
        const endY = Math.ceil(topLeft.y / step) * step;

        ctx.strokeStyle = '#1f1f24';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let gx = startX; gx <= endX; gx += step) {
            const sx = this.worldToScreen(gx, 0).x;
            ctx.moveTo(sx, 0);
            ctx.lineTo(sx, h);
        }
        for (let gy = startY; gy <= endY; gy += step) {
            const sy = this.worldToScreen(0, gy).y;
            ctx.moveTo(0, sy);
            ctx.lineTo(w, sy);
        }
        ctx.stroke();

        // Workpiece Panel Footprint
        const pw = this.state.panel.width || 1220;
        const pl = this.state.panel.length || 2440;
        const p0 = this.worldToScreen(0, pl);
        const p1 = this.worldToScreen(pw, 0);
        ctx.save();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.025)';
        ctx.fillRect(p0.x, p0.y, p1.x - p0.x, p1.y - p0.y);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
        ctx.setLineDash([6, 4]);
        ctx.lineWidth = 1;
        ctx.strokeRect(p0.x, p0.y, p1.x - p0.x, p1.y - p0.y);
        ctx.restore();

        // Origin X/Y Axes
        const origin = this.worldToScreen(0, 0);
        ctx.lineWidth = 1.5;
        // X axis (red)
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.5)';
        ctx.beginPath();
        ctx.moveTo(origin.x, origin.y);
        ctx.lineTo(origin.x + 40, origin.y);
        ctx.stroke();
        // Y axis (green)
        ctx.strokeStyle = 'rgba(34, 197, 94, 0.5)';
        ctx.beginPath();
        ctx.moveTo(origin.x, origin.y);
        ctx.lineTo(origin.x, origin.y - 40);
        ctx.stroke();
    }

    _getSegmentColor(curve, seg, isSelected, isHovered) {
        if (!curve.enabled || seg.enabled === false) return '#555555';
        if (isSelected) return '#4ec9b0';
        if (isHovered) return '#93c5fd';

        const stockTop = this.state.panel.airThreshold;
        const depth = resolveSegmentCutDepth(curve, seg, this.state.dxfCam.globalDepth);
        const targetZ = cutDepthToTargetZ(depth, stockTop);

        if (targetZ <= 0.001) return '#38bdf8'; // Through-cut
        return '#f59e0b'; // Partial / custom depth
    }

    render() {
        const ctx = this.ctx;
        if (!ctx) return;

        this._drawGridAndPanel();

        const model = this.state.dxfCam.model;
        if (!model || model.curves.length === 0) {
            ctx.fillStyle = '#666';
            ctx.font = '14px Segoe UI, sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText(
                'Load a .dxf file (e.g. Sketch1.dxf) or send a shape from Generator',
                this.viewWidth / 2,
                this.viewHeight / 2
            );
            return;
        }

        const offX = this.state.dxfCam.offsetX || 0;
        const offY = this.state.dxfCam.offsetY || 0;
        const mode = this.state.dxfCam.selectionMode;
        const selCurveId = this.state.dxfCam.selectedCurveId;
        const selSegId = this.state.dxfCam.selectedSegmentId;
        const hovCurveId = this.state.dxfCam.hoveredCurveId;
        const hovSegId = this.state.dxfCam.hoveredSegmentId;

        for (const curve of model.curves) {
            for (const seg of curve.segments) {
                const isSelected =
                    mode === 'curve' ? curve.id === selCurveId : seg.id === selSegId;
                const isHovered =
                    mode === 'curve' ? curve.id === hovCurveId : seg.id === hovSegId;

                const color = this._getSegmentColor(curve, seg, isSelected, isHovered);
                const pts = samplePrimitivePoints(seg, 32);
                if (pts.length < 2) continue;

                ctx.save();
                ctx.strokeStyle = color;
                ctx.lineWidth = isSelected ? 4 : isHovered ? 3 : 2;
                ctx.lineCap = 'round';
                ctx.lineJoin = 'round';
                if (!curve.enabled || seg.enabled === false) {
                    ctx.setLineDash([5, 5]);
                }

                ctx.beginPath();
                const first = this.worldToScreen(pts[0].x + offX, pts[0].y + offY);
                ctx.moveTo(first.x, first.y);
                for (let i = 1; i < pts.length; i++) {
                    const p = this.worldToScreen(pts[i].x + offX, pts[i].y + offY);
                    ctx.lineTo(p.x, p.y);
                }
                ctx.stroke();

                // Draw subtle midpoint direction arrow
                const midIdx = Math.floor(pts.length / 2);
                const pA = this.worldToScreen(pts[Math.max(0, midIdx - 1)].x + offX, pts[Math.max(0, midIdx - 1)].y + offY);
                const pB = this.worldToScreen(pts[midIdx].x + offX, pts[midIdx].y + offY);
                const adx = pB.x - pA.x;
                const ady = pB.y - pA.y;
                if (Math.hypot(adx, ady) > 2) {
                    const ang = Math.atan2(ady, adx);
                    const headLen = isSelected ? 9 : 6;
                    ctx.fillStyle = color;
                    ctx.beginPath();
                    ctx.moveTo(pB.x, pB.y);
                    ctx.lineTo(
                        pB.x - headLen * Math.cos(ang - Math.PI / 6),
                        pB.y - headLen * Math.sin(ang - Math.PI / 6)
                    );
                    ctx.lineTo(
                        pB.x - headLen * Math.cos(ang + Math.PI / 6),
                        pB.y - headLen * Math.sin(ang + Math.PI / 6)
                    );
                    ctx.closePath();
                    ctx.fill();
                }

                // Draw endpoint vertices in segment mode for clarity
                if (mode === 'segment' && (isSelected || curve.id === selCurveId)) {
                    const sPt = this.worldToScreen(seg.start.x + offX, seg.start.y + offY);
                    ctx.fillStyle = isSelected ? '#ffffff' : '#888';
                    ctx.beginPath();
                    ctx.arc(sPt.x, sPt.y, isSelected ? 4 : 2.5, 0, Math.PI * 2);
                    ctx.fill();
                }

                ctx.restore();
            }

            // Draw contour start marker
            if (curve.segments.length > 0 && curve.enabled) {
                const start = curve.segments[0].start;
                const sp = this.worldToScreen(start.x + offX, start.y + offY);
                ctx.save();
                ctx.fillStyle = curve.id === selCurveId ? '#4ec9b0' : '#22c55e';
                ctx.beginPath();
                ctx.arc(sp.x, sp.y, 4, 0, Math.PI * 2);
                ctx.fill();
                ctx.restore();
            }
        }
    }
}
