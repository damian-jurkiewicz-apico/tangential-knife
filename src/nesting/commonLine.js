/**
 * Common-line straight-edge deduplication & continuous collinear merging,
 * plus G1-continuous Tangent Circle / Ellipse Wave ("fala naprzemienna") builder.
 * Zero DOM or Three.js dependencies.
 */
import { computePrimitiveLength, reversePrimitive, dist2D } from '../dxf/contourModel.js';

const TWO_PI = Math.PI * 2;

function canonicalLineParams(start, end) {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return null;

    let ux = dx / len;
    let uy = dy / len;
    // Canonical half-plane: uy > 0, or uy ~ 0 and ux > 0
    if (uy < -1e-7 || (Math.abs(uy) <= 1e-7 && ux < 0)) {
        ux = -ux;
        uy = -uy;
    }

    // Normal (-uy, ux) -> signed perpendicular offset from origin
    const offset = -uy * start.x + ux * start.y;
    const t1 = ux * start.x + uy * start.y;
    const t2 = ux * end.x + uy * end.y;

    return {
        ux,
        uy,
        offset,
        tMin: Math.min(t1, t2),
        tMax: Math.max(t1, t2),
    };
}

function pointOnCanonicalLine(ux, uy, offset, t) {
    // x = ux * t - uy * offset, y = uy * t + ux * offset
    return {
        x: ux * t - uy * offset,
        y: uy * t + ux * offset,
    };
}

function areSameArc(a, b, tol = 0.05) {
    if (Math.abs(a.targetZ - b.targetZ) > 0.01) return false;
    if (Math.abs(a.radius - b.radius) > tol) return false;
    if (dist2D(a.center, b.center) > tol) return false;
    if (a.isFullCircle && b.isFullCircle) return true;
    const sameOrder = dist2D(a.start, b.start) <= tol && dist2D(a.end, b.end) <= tol && a.clockwise === b.clockwise;
    const revOrder = dist2D(a.start, b.end) <= tol && dist2D(a.end, b.start) <= tol && a.clockwise !== b.clockwise;
    return sameOrder || revOrder;
}

/**
 * Chains a flat pool of line/arc segments into continuous contours, preferring smooth
 * straight continuation at junctions and nearest-neighbor contour ordering.
 */
function chainSegmentsForKnife(segments, joinTol = 0.08) {
    const remaining = segments.slice();
    const contours = [];
    let lastPos = { x: 0, y: 0 };

    while (remaining.length > 0) {
        // Pick start segment nearest to lastPos
        let startIdx = 0;
        let startRev = false;
        let bestStartDist = Infinity;

        for (let i = 0; i < remaining.length; i++) {
            const s = remaining[i];
            const dS = dist2D(lastPos, s.start);
            if (dS < bestStartDist) {
                bestStartDist = dS;
                startIdx = i;
                startRev = false;
            }
            const dE = dist2D(lastPos, s.end);
            if (dE < bestStartDist) {
                bestStartDist = dE;
                startIdx = i;
                startRev = true;
            }
        }

        const first = remaining.splice(startIdx, 1)[0];
        const chain = [startRev ? reversePrimitive(first) : first];

        // Extend forward greedily, preferring same Z and smoothest tangent continuation
        let extended = true;
        while (extended && remaining.length > 0) {
            extended = false;
            const prev = chain[chain.length - 1];
            const tail = prev.end;
            const prevDir =
                prev.type === 'line'
                    ? {
                          x: prev.end.x - prev.start.x,
                          y: prev.end.y - prev.start.y,
                      }
                    : null;
            const prevLen = prevDir ? Math.hypot(prevDir.x, prevDir.y) : 0;

            let bestIdx = -1;
            let bestRev = false;
            let bestScore = -Infinity;

            for (let i = 0; i < remaining.length; i++) {
                const cand = remaining[i];
                if (Math.abs((cand.targetZ ?? 0) - (prev.targetZ ?? 0)) > 0.01) continue;

                const checkCandidate = (rev) => {
                    const cStart = rev ? cand.end : cand.start;
                    const cEnd = rev ? cand.start : cand.end;
                    const gap = dist2D(tail, cStart);
                    if (gap > joinTol) return;

                    let score = -gap;
                    if (prevLen > 1e-6 && cand.type === 'line') {
                        const cdx = cEnd.x - cStart.x;
                        const cdy = cEnd.y - cStart.y;
                        const cLen = Math.hypot(cdx, cdy);
                        if (cLen > 1e-6) {
                            const dot = (prevDir.x * cdx + prevDir.y * cdy) / (prevLen * cLen);
                            score += dot * 10; // strongly prefer collinear / shallow turns!
                        }
                    }
                    if (score > bestScore) {
                        bestScore = score;
                        bestIdx = i;
                        bestRev = rev;
                    }
                };

                checkCandidate(false);
                checkCandidate(true);
            }

            if (bestIdx !== -1) {
                const chosen = remaining.splice(bestIdx, 1)[0];
                chain.push(bestRev ? reversePrimitive(chosen) : chosen);
                extended = true;
            }
        }

        lastPos = chain[chain.length - 1].end;
        const closed = dist2D(chain[0].start, lastPos) <= joinTol;
        contours.push({
            id: `common-contour-${contours.length + 1}`,
            name: `Common-Line Path ${contours.length + 1}`,
            closed,
            segments: chain,
        });
    }

    return contours;
}

/**
 * Deduplicates shared straight edges (and identical overlapping arcs) across nested parts,
 * merges touching collinear segments into continuous cuts, and re-chains for minimal lifts.
 *
 * @param {Array<{ segments: Array }>} preparedContours
 * @param {object} [options]
 * @returns {{
 *   contours: Array,
 *   stats: {
 *     originalSegmentCount: number,
 *     optimizedSegmentCount: number,
 *     savedSegments: number,
 *     originalCutLength: number,
 *     optimizedCutLength: number,
 *     savedCutLength: number
 *   }
 * }}
 */
export function deduplicateCommonLines(preparedContours, options = {}) {
    const angleTol = options.angleTol ?? 1e-3;
    const offsetTol = options.offsetTol ?? 0.08;
    const zTol = options.zTol ?? 0.01;
    const mergeGapTol = options.mergeGapTol ?? 0.08;

    let originalSegmentCount = 0;
    let originalCutLength = 0;

    // Collinear groups: { ux, uy, offset, targetZ, cutDepth, intervals: [{ tMin, tMax }] }
    const lineGroups = [];
    const uniqueArcs = [];

    for (const contour of preparedContours || []) {
        for (const seg of contour.segments || []) {
            const len = computePrimitiveLength(seg);
            if (len < 1e-5) continue;
            originalSegmentCount++;
            originalCutLength += len;

            if (seg.type === 'arc') {
                const duplicate = uniqueArcs.some((existing) => areSameArc(existing, seg, offsetTol));
                if (!duplicate) {
                    uniqueArcs.push(seg);
                }
                continue;
            }

            const params = canonicalLineParams(seg.start, seg.end);
            if (!params) continue;

            let matched = null;
            for (const grp of lineGroups) {
                if (Math.abs(grp.targetZ - seg.targetZ) > zTol) continue;
                const cross = Math.abs(grp.ux * params.uy - grp.uy * params.ux);
                if (cross > angleTol) continue;
                if (Math.abs(grp.offset - params.offset) > offsetTol) continue;
                matched = grp;
                break;
            }

            if (matched) {
                matched.intervals.push({ tMin: params.tMin, tMax: params.tMax });
            } else {
                lineGroups.push({
                    ux: params.ux,
                    uy: params.uy,
                    offset: params.offset,
                    targetZ: seg.targetZ,
                    cutDepth: seg.cutDepth,
                    intervals: [{ tMin: params.tMin, tMax: params.tMax }],
                });
            }
        }
    }

    // Union overlapping/touching collinear intervals
    const mergedLines = [];
    for (const grp of lineGroups) {
        grp.intervals.sort((a, b) => a.tMin - b.tMin);
        const merged = [];
        for (const iv of grp.intervals) {
            if (merged.length === 0 || iv.tMin > merged[merged.length - 1].tMax + mergeGapTol) {
                merged.push({ tMin: iv.tMin, tMax: iv.tMax });
            } else {
                merged[merged.length - 1].tMax = Math.max(merged[merged.length - 1].tMax, iv.tMax);
            }
        }

        for (const iv of merged) {
            if (iv.tMax - iv.tMin < 1e-4) continue;
            const start = pointOnCanonicalLine(grp.ux, grp.uy, grp.offset, iv.tMin);
            const end = pointOnCanonicalLine(grp.ux, grp.uy, grp.offset, iv.tMax);
            mergedLines.push({
                type: 'line',
                start,
                end,
                targetZ: grp.targetZ,
                cutDepth: grp.cutDepth,
                length: iv.tMax - iv.tMin,
            });
        }
    }

    const allUniqueSegments = [...mergedLines, ...uniqueArcs];
    const optimizedSegmentCount = allUniqueSegments.length;
    const optimizedCutLength = allUniqueSegments.reduce((s, seg) => s + computePrimitiveLength(seg), 0);

    const contours = chainSegmentsForKnife(allUniqueSegments);

    return {
        contours,
        stats: {
            originalSegmentCount,
            optimizedSegmentCount,
            savedSegments: Math.max(0, originalSegmentCount - optimizedSegmentCount),
            originalCutLength,
            optimizedCutLength,
            savedCutLength: Math.max(0, originalCutLength - optimizedCutLength),
        },
    };
}

/**
 * Samples a half-ellipse into smooth line segments for G1-continuous ellipse waves.
 */
function sampleHalfEllipse(cx, cy, rx, ry, startAngle, endAngle, clockwise, targetZ, cutDepth, steps = 28) {
    const sign = clockwise ? -1 : 1;
    let sweep = Math.abs(endAngle - startAngle);
    if (sweep < 1e-6) sweep = Math.PI;
    const pts = [];
    for (let i = 0; i <= steps; i++) {
        const a = startAngle + sign * sweep * (i / steps);
        pts.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) });
    }
    const segs = [];
    for (let i = 0; i < pts.length - 1; i++) {
        segs.push({
            type: 'line',
            start: pts[i],
            end: pts[i + 1],
            targetZ,
            cutDepth,
            length: dist2D(pts[i], pts[i + 1]),
        });
    }
    return segs;
}

function makeSemiArc(cx, cy, r, startAngle, endAngle, clockwise, targetZ, cutDepth) {
    return {
        type: 'arc',
        start: { x: cx + r * Math.cos(startAngle), y: cy + r * Math.sin(startAngle) },
        end: { x: cx + r * Math.cos(endAngle), y: cy + r * Math.sin(endAngle) },
        center: { x: cx, y: cy },
        radius: r,
        startAngle,
        endAngle,
        clockwise,
        sweep: Math.PI,
        isFullCircle: false,
        targetZ,
        cutDepth,
        length: Math.PI * r,
    };
}

/**
 * Builds G1-continuous alternating figure-8 wave contours for rows (axis='x') or columns (axis='y')
 * of tangent circles or ellipses.
 *
 * Every transition between adjacent circles/ellipses has EXACT 0° tangent discontinuity,
 * allowing the tangential knife to cut an entire row of N circles with ONE plunge and ZERO lifts!
 *
 * @param {Array<Array<{ cx: number, cy: number }>>} linesOfCenters - Grouped rows or columns of tangent centers
 * @param {{ kind: 'circle' | 'ellipse', rx: number, ry: number }} shapeInfo
 * @param {{ axis: 'x' | 'y', targetZ: number, cutDepth: number }} opts
 */
export function buildTangentWaveContours(linesOfCenters, shapeInfo, { axis = 'x', targetZ = 0, cutDepth = 16 }) {
    const contours = [];
    const { kind, rx, ry } = shapeInfo;

    linesOfCenters.forEach((lineCenters, lineIdx) => {
        if (!lineCenters || lineCenters.length === 0) return;
        const segments = [];

        if (axis === 'x') {
            // Sort left -> right
            const sorted = lineCenters.slice().sort((a, b) => a.cx - b.cx);

            // Pass 1: Forward wave (Left -> Right)
            // Even i: Bottom half (CCW, pi -> 2*pi, ends moving UP +Y)
            // Odd  i: Top half    (CW,  pi -> 0,    starts moving UP +Y, ends moving DOWN -Y)
            for (let i = 0; i < sorted.length; i++) {
                const { cx, cy } = sorted[i];
                const isEven = i % 2 === 0;
                if (kind === 'circle') {
                    segments.push(
                        isEven
                            ? makeSemiArc(cx, cy, rx, Math.PI, TWO_PI, false, targetZ, cutDepth)
                            : makeSemiArc(cx, cy, rx, Math.PI, 0, true, targetZ, cutDepth)
                    );
                } else {
                    segments.push(
                        ...(isEven
                            ? sampleHalfEllipse(cx, cy, rx, ry, Math.PI, TWO_PI, false, targetZ, cutDepth)
                            : sampleHalfEllipse(cx, cy, rx, ry, Math.PI, 0, true, targetZ, cutDepth))
                    );
                }
            }

            // Pass 2: Return wave (Right -> Left), seamlessly closing every circle with 0° tangent error!
            // Even i: Top half    (CCW, 0 -> pi)
            // Odd  i: Bottom half (CW,  0 -> -pi)
            for (let i = sorted.length - 1; i >= 0; i--) {
                const { cx, cy } = sorted[i];
                const isEven = i % 2 === 0;
                if (kind === 'circle') {
                    segments.push(
                        isEven
                            ? makeSemiArc(cx, cy, rx, 0, Math.PI, false, targetZ, cutDepth)
                            : makeSemiArc(cx, cy, rx, 0, -Math.PI, true, targetZ, cutDepth)
                    );
                } else {
                    segments.push(
                        ...(isEven
                            ? sampleHalfEllipse(cx, cy, rx, ry, 0, Math.PI, false, targetZ, cutDepth)
                            : sampleHalfEllipse(cx, cy, rx, ry, 0, -Math.PI, true, targetZ, cutDepth))
                    );
                }
            }
        } else {
            // Axis Y: Sort bottom -> top
            const sorted = lineCenters.slice().sort((a, b) => a.cy - b.cy);

            // Pass 1: Forward wave (Bottom -> Top)
            // Even i: Right half (CCW, -pi/2 -> +pi/2, ends moving LEFT -X)
            // Odd  i: Left half  (CW,  -pi/2 -> -3pi/2, starts moving LEFT -X, ends moving RIGHT +X)
            for (let i = 0; i < sorted.length; i++) {
                const { cx, cy } = sorted[i];
                const isEven = i % 2 === 0;
                if (kind === 'circle') {
                    segments.push(
                        isEven
                            ? makeSemiArc(cx, cy, rx, -Math.PI / 2, Math.PI / 2, false, targetZ, cutDepth)
                            : makeSemiArc(cx, cy, rx, -Math.PI / 2, (-3 * Math.PI) / 2, true, targetZ, cutDepth)
                    );
                } else {
                    segments.push(
                        ...(isEven
                            ? sampleHalfEllipse(cx, cy, rx, ry, -Math.PI / 2, Math.PI / 2, false, targetZ, cutDepth)
                            : sampleHalfEllipse(cx, cy, rx, ry, -Math.PI / 2, (-3 * Math.PI) / 2, true, targetZ, cutDepth))
                    );
                }
            }

            // Pass 2: Return wave (Top -> Bottom)
            // Even i: Left half  (CCW, +pi/2 -> 3pi/2)
            // Odd  i: Right half (CW,  +pi/2 -> -pi/2)
            for (let i = sorted.length - 1; i >= 0; i--) {
                const { cx, cy } = sorted[i];
                const isEven = i % 2 === 0;
                if (kind === 'circle') {
                    segments.push(
                        isEven
                            ? makeSemiArc(cx, cy, rx, Math.PI / 2, (3 * Math.PI) / 2, false, targetZ, cutDepth)
                            : makeSemiArc(cx, cy, rx, Math.PI / 2, -Math.PI / 2, true, targetZ, cutDepth)
                    );
                } else {
                    segments.push(
                        ...(isEven
                            ? sampleHalfEllipse(cx, cy, rx, ry, Math.PI / 2, (3 * Math.PI) / 2, false, targetZ, cutDepth)
                            : sampleHalfEllipse(cx, cy, rx, ry, Math.PI / 2, -Math.PI / 2, true, targetZ, cutDepth))
                    );
                }
            }
        }

        contours.push({
            id: `wave-${axis}-${lineIdx + 1}`,
            name: `Tangent Wave ${axis.toUpperCase()}-${lineIdx + 1} (${lineCenters.length} ${kind}s)`,
            closed: true,
            isWave: true,
            segments,
        });
    });

    return contours;
}
