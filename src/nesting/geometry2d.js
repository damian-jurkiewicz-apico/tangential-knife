/**
 * Pure 2D computational geometry primitives for CNC tangential-knife nesting.
 * Supports exact curve/arc transformations, concave polygon overlap/clearance tests,
 * binary-search tight sliding, and circle/ellipse detection.
 * Zero DOM or Three.js dependencies.
 */
import { samplePrimitivePoints, computeCurvesBounds } from '../dxf/contourModel.js';

const TWO_PI = Math.PI * 2;

export function rotatePoint(x, y, cosA, sinA, pivotX = 0, pivotY = 0) {
    const rx = x - pivotX;
    const ry = y - pivotY;
    return {
        x: pivotX + rx * cosA - ry * sinA,
        y: pivotY + rx * sinA + ry * cosA,
    };
}

/**
 * Rotates and translates a single line or arc primitive without losing exact arc geometry.
 */
export function transformPrimitive(prim, { dx = 0, dy = 0, angleRad = 0, pivotX = 0, pivotY = 0 }) {
    const cosA = Math.cos(angleRad);
    const sinA = Math.sin(angleRad);

    const s = rotatePoint(prim.start.x, prim.start.y, cosA, sinA, pivotX, pivotY);
    const e = rotatePoint(prim.end.x, prim.end.y, cosA, sinA, pivotX, pivotY);

    if (prim.type === 'arc') {
        const c = rotatePoint(prim.center.x, prim.center.y, cosA, sinA, pivotX, pivotY);
        return {
            ...prim,
            start: { x: s.x + dx, y: s.y + dy },
            end: { x: e.x + dx, y: e.y + dy },
            center: { x: c.x + dx, y: c.y + dy },
            startAngle: prim.startAngle + angleRad,
            endAngle: prim.endAngle + angleRad,
        };
    }

    return {
        ...prim,
        start: { x: s.x + dx, y: s.y + dy },
        end: { x: e.x + dx, y: e.y + dy },
    };
}

/**
 * Clones and transforms an entire part's curves (preserving per-curve and per-segment depthOverrides!).
 */
export function transformCurves(curves, transform, instanceIndex = 0) {
    return curves.map((curve, cIdx) => {
        const newCurveId = `inst-${instanceIndex + 1}-${curve.id || `c${cIdx + 1}`}`;
        const segments = curve.segments.map((seg, sIdx) => ({
            ...transformPrimitive(seg, transform),
            id: `${newCurveId}-seg-${sIdx + 1}`,
            curveId: newCurveId,
            index: sIdx,
        }));
        return {
            ...curve,
            id: newCurveId,
            instanceIndex,
            segments,
        };
    });
}

/**
 * Computes signed area of a 2D polygon ring (positive = CCW).
 */
export function polygonSignedArea(poly) {
    if (!poly || poly.length < 3) return 0;
    let sum = 0;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        sum += poly[j].x * poly[i].y - poly[i].x * poly[j].y;
    }
    return sum / 2;
}

/**
 * Samples a single curve into a closed/open 2D vertex ring.
 */
export function sampleCurveToPolygon(curve, arcSteps = 24) {
    const pts = [];
    for (const seg of curve.segments) {
        if (seg.enabled === false) continue;
        const sampled = samplePrimitivePoints(seg, arcSteps);
        for (let i = 0; i < sampled.length - 1; i++) {
            const p = sampled[i];
            if (pts.length === 0 || Math.hypot(p.x - pts[pts.length - 1].x, p.y - pts[pts.length - 1].y) > 1e-5) {
                pts.push(p);
            }
        }
    }
    // Remove duplicate closing point
    if (pts.length > 2 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < 1e-5) {
        pts.pop();
    }
    return pts;
}

/**
 * Extracts the outer silhouette polygon (and bounding box) representing a part for collision testing.
 */
export function extractPartOuterPolygon(curves, arcSteps = 24) {
    const enabledCurves = (curves || []).filter((c) => c.enabled !== false && c.segments.length > 0);
    if (enabledCurves.length === 0) return [];

    let bestPoly = [];
    let bestMetric = -1;

    for (const curve of enabledCurves) {
        const poly = sampleCurveToPolygon(curve, arcSteps);
        if (poly.length < 2) continue;
        const area = Math.abs(polygonSignedArea(poly));
        const b = computePolygonBounds(poly);
        const metric = area > 1e-3 ? area : b.width * b.height + b.width + b.height;
        if (metric > bestMetric) {
            bestMetric = metric;
            bestPoly = poly;
        }
    }

    return bestPoly;
}

export function computePolygonBounds(poly) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of poly) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
    }
    if (minX === Infinity) {
        return { minX: 0, maxX: 0, minY: 0, maxY: 0, width: 0, height: 0, centerX: 0, centerY: 0 };
    }
    return {
        minX,
        maxX,
        minY,
        maxY,
        width: maxX - minX,
        height: maxY - minY,
        centerX: (minX + maxX) / 2,
        centerY: (minY + maxY) / 2,
    };
}

export function transformPolygon(poly, { dx = 0, dy = 0, angleRad = 0, pivotX = 0, pivotY = 0 }) {
    const cosA = Math.cos(angleRad);
    const sinA = Math.sin(angleRad);
    return poly.map((p) => {
        const r = rotatePoint(p.x, p.y, cosA, sinA, pivotX, pivotY);
        return { x: r.x + dx, y: r.y + dy };
    });
}

export function translatePolygon(poly, dx, dy) {
    return poly.map((p) => ({ x: p.x + dx, y: p.y + dy }));
}

export function pointInPolygon(px, py, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const xi = poly[i].x;
        const yi = poly[i].y;
        const xj = poly[j].x;
        const yj = poly[j].y;
        const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
        if (intersect) inside = !inside;
    }
    return inside;
}

function orientation(ax, ay, bx, by, cx, cy) {
    return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function segmentsProperlyIntersect(a1, a2, b1, b2, eps = 1e-6) {
    // Fast bbox check
    if (
        Math.max(a1.x, a2.x) < Math.min(b1.x, b2.x) - eps ||
        Math.max(b1.x, b2.x) < Math.min(a1.x, a2.x) - eps ||
        Math.max(a1.y, a2.y) < Math.min(b1.y, b2.y) - eps ||
        Math.max(b1.y, b2.y) < Math.min(a1.y, a2.y) - eps
    ) {
        return false;
    }
    const o1 = orientation(a1.x, a1.y, a2.x, a2.y, b1.x, b1.y);
    const o2 = orientation(a1.x, a1.y, a2.x, a2.y, b2.x, b2.y);
    const o3 = orientation(b1.x, b1.y, b2.x, b2.y, a1.x, a1.y);
    const o4 = orientation(b1.x, b1.y, b2.x, b2.y, a2.x, a2.y);

    // Strictly crossing (touching at boundary is allowed when spacing == 0!)
    return ((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) &&
           ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps));
}

function pointToSegmentDistSq(px, py, a, b) {
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const lenSq = vx * vx + vy * vy;
    if (lenSq < 1e-12) {
        const dx = px - a.x;
        const dy = py - a.y;
        return dx * dx + dy * dy;
    }
    const t = Math.max(0, Math.min(1, ((px - a.x) * vx + (py - a.y) * vy) / lenSq));
    const projX = a.x + t * vx;
    const projY = a.y + t * vy;
    const dx = px - projX;
    const dy = py - projY;
    return dx * dx + dy * dy;
}

function segmentToSegmentDistSq(a1, a2, b1, b2) {
    if (segmentsProperlyIntersect(a1, a2, b1, b2, 0)) return 0;
    return Math.min(
        pointToSegmentDistSq(a1.x, a1.y, b1, b2),
        pointToSegmentDistSq(a2.x, a2.y, b1, b2),
        pointToSegmentDistSq(b1.x, b1.y, a1, a2),
        pointToSegmentDistSq(b2.x, b2.y, a1, a2)
    );
}

/**
 * Checks whether a point is strictly inside a polygon (not merely on its boundary).
 */
function pointStrictlyInsidePolygon(px, py, poly, eps = 1e-4) {
    // Reject points lying on any boundary edge
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        if (pointToSegmentDistSq(px, py, poly[j], poly[i]) <= eps * eps) {
            return false;
        }
    }
    return pointInPolygon(px, py, poly);
}

/**
 * Returns true if two simple polygons overlap (strict interior overlap) OR violate minimum `spacing`.
 * Supports concave polygons (stars, L-shapes, shields, etc.) and exact zero-spacing boundary touching!
 */
export function polygonsConflict(polyA, boundsA, polyB, boundsB, spacing = 0) {
    const pad = Math.max(0, spacing) - 1e-4;
    // Fast AABB rejection
    if (
        boundsA.maxX + pad < boundsB.minX ||
        boundsB.maxX + pad < boundsA.minX ||
        boundsA.maxY + pad < boundsB.minY ||
        boundsB.maxY + pad < boundsA.minY
    ) {
        return false;
    }

    const nA = polyA.length;
    const nB = polyB.length;
    if (nA < 3 || nB < 3) return false;

    const spacingSq = spacing > 1e-5 ? (spacing - 1e-3) * (spacing - 1e-3) : 0;

    // 1. Edge-edge intersection (and spacing clearance when spacing > 0)
    for (let i = 0; i < nA; i++) {
        const a1 = polyA[i];
        const a2 = polyA[(i + 1) % nA];
        for (let j = 0; j < nB; j++) {
            const b1 = polyB[j];
            const b2 = polyB[(j + 1) % nB];
            if (segmentsProperlyIntersect(a1, a2, b1, b2, 1e-5)) {
                return true;
            }
            if (spacingSq > 0) {
                if (segmentToSegmentDistSq(a1, a2, b1, b2) < spacingSq) {
                    return true;
                }
            }
        }
    }

    // 2. Interior containment / midpoint checks (catches identical or nested polygons)
    for (let i = 0; i < nA; i++) {
        const a1 = polyA[i];
        const a2 = polyA[(i + 1) % nA];
        if (pointStrictlyInsidePolygon(a1.x, a1.y, polyB)) return true;
        if (pointStrictlyInsidePolygon((a1.x + a2.x) / 2, (a1.y + a2.y) / 2, polyB)) return true;
    }
    for (let j = 0; j < nB; j++) {
        const b1 = polyB[j];
        const b2 = polyB[(j + 1) % nB];
        if (pointStrictlyInsidePolygon(b1.x, b1.y, polyA)) return true;
        if (pointStrictlyInsidePolygon((b1.x + b2.x) / 2, (b1.y + b2.y) / 2, polyA)) return true;
    }

    // Check centroids as well (handles exact coincident polygons where all vertices/edge midpoints lie on edges!)
    const cAx = (boundsA.minX + boundsA.maxX) / 2;
    const cAy = (boundsA.minY + boundsA.maxY) / 2;
    if (pointStrictlyInsidePolygon(cAx, cAy, polyA) && pointStrictlyInsidePolygon(cAx, cAy, polyB)) {
        return true;
    }

    return false;
}

/**
 * Slides `movingPoly` along direction `(dirX, dirY)` (unit vector) from an overlapping/base position `tMin`
 * up to a collision-free position `tMax`, returning the tightest conflict-free offset `t`.
 */
export function findTightSlideOffset(fixedItems, movingPoly, dirX, dirY, tMin, tMax, spacing = 0, iterations = 18) {
    const hasConflictAt = (t) => {
        const dx = dirX * t;
        const dy = dirY * t;
        const shifted = translatePolygon(movingPoly, dx, dy);
        const bounds = computePolygonBounds(shifted);
        for (const item of fixedItems) {
            if (polygonsConflict(item.poly, item.bounds, shifted, bounds, spacing)) {
                return true;
            }
        }
        return false;
    };

    // Ensure upper bound is conflict-free
    let hi = tMax;
    let lo = tMin;
    let safety = 0;
    while (hasConflictAt(hi) && safety < 8) {
        hi = hi + Math.max(Math.abs(hi - lo), 10);
        safety++;
    }
    if (hasConflictAt(hi)) return hi;

    if (!hasConflictAt(lo)) return lo;

    for (let i = 0; i < iterations; i++) {
        const mid = (lo + hi) / 2;
        if (hasConflictAt(mid)) {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    return hi;
}

/**
 * Detects whether a part consists of a single closed Circle or axis-aligned Ellipse.
 * Used to unlock hexagonal flower packing and G1-continuous Tangent Circle/Ellipse Wave cutting!
 *
 * @returns {{ kind: 'circle' | 'ellipse', cx: number, cy: number, rx: number, ry: number, curve: object } | null}
 */
export function detectCircleOrEllipsePart(curves) {
    const enabled = (curves || []).filter((c) => c.enabled !== false && c.segments.length > 0);
    if (enabled.length !== 1) return null;

    const curve = enabled[0];
    if (!curve.closed) return null;

    // Case 1: Single full circle arc or multiple concentric arcs of equal radius totaling 360 deg
    if (curve.segments.every((s) => s.type === 'arc')) {
        const first = curve.segments[0];
        let totalSweep = 0;
        let sameCircle = true;
        for (const seg of curve.segments) {
            if (
                Math.abs(seg.center.x - first.center.x) > 0.05 ||
                Math.abs(seg.center.y - first.center.y) > 0.05 ||
                Math.abs(seg.radius - first.radius) > 0.05
            ) {
                sameCircle = false;
                break;
            }
            totalSweep += seg.isFullCircle ? TWO_PI : Math.abs(seg.sweep || 0);
        }
        if (sameCircle && Math.abs(totalSweep - TWO_PI) < 0.05 && first.radius > 0.5) {
            return {
                kind: 'circle',
                cx: first.center.x,
                cy: first.center.y,
                rx: first.radius,
                ry: first.radius,
                curve,
            };
        }
    }

    // Case 2: Smooth polyline approximating a circle or axis-aligned ellipse (e.g. from DXF ELLIPSE or Shape Generator)
    if (curve.segments.length >= 24) {
        const poly = sampleCurveToPolygon(curve, 16);
        const bounds = computePolygonBounds(poly);
        const rx = bounds.width / 2;
        const ry = bounds.height / 2;
        if (rx < 1 || ry < 1) return null;
        const cx = bounds.centerX;
        const cy = bounds.centerY;

        let maxErr = 0;
        for (const p of poly) {
            const nx = (p.x - cx) / rx;
            const ny = (p.y - cy) / ry;
            const err = Math.abs(nx * nx + ny * ny - 1);
            if (err > maxErr) maxErr = err;
        }
        if (maxErr < 0.03) {
            const isCircle = Math.abs(rx - ry) / Math.max(rx, ry) < 0.01;
            return {
                kind: isCircle ? 'circle' : 'ellipse',
                cx,
                cy,
                rx,
                ry,
                curve,
            };
        }
    }

    return null;
}

/**
 * Computes exact bounds of transformed curves.
 */
export function getPartBounds(curves) {
    return computeCurvesBounds((curves || []).filter((c) => c.enabled !== false));
}
