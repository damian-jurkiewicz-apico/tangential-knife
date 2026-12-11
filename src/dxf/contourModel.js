/**
 * Pure DXF contour chaining, geometry sampling, and cutting depth model.
 * Converts parsed DXF entities into editable multi-segment Curves (Contours)
 * supporting global depth, per-curve depth, and per-segment depth overrides.
 * Zero DOM or Three.js dependencies.
 */

const TWO_PI = Math.PI * 2;

export function dist2D(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
}

export function computePrimitiveLength(prim) {
    if (prim.type === 'arc') {
        const sweep = prim.isFullCircle ? TWO_PI : Math.abs(prim.sweep ?? 0);
        return prim.radius * sweep;
    }
    return dist2D(prim.start, prim.end);
}

export function reversePrimitive(prim) {
    if (prim.type === 'arc') {
        return {
            ...prim,
            start: { ...prim.end },
            end: { ...prim.start },
            startAngle: prim.endAngle,
            endAngle: prim.startAngle,
            clockwise: !prim.clockwise,
        };
    }
    return {
        ...prim,
        start: { ...prim.end },
        end: { ...prim.start },
    };
}

/**
 * Samples points along a primitive (line or arc) for 2D canvas rendering / hit-testing / bounds.
 */
export function samplePrimitivePoints(prim, arcSteps = 24) {
    if (prim.type !== 'arc') {
        return [
            { x: prim.start.x, y: prim.start.y },
            { x: prim.end.x, y: prim.end.y },
        ];
    }

    const sweep = prim.isFullCircle ? TWO_PI : Math.abs(prim.sweep ?? 0);
    const steps = Math.max(8, Math.ceil((sweep / TWO_PI) * Math.max(arcSteps, 32)));
    const sign = prim.clockwise ? -1 : 1;
    const pts = [];

    for (let i = 0; i <= steps; i++) {
        const a = prim.startAngle + sign * sweep * (i / steps);
        pts.push({
            x: prim.center.x + prim.radius * Math.cos(a),
            y: prim.center.y + prim.radius * Math.sin(a),
        });
    }
    return pts;
}

/**
 * Chains loose LINE and ARC primitives endpoint-to-endpoint into continuous contours.
 */
function chainLoosePrimitives(items, tolerance = 0.05) {
    // Group loose primitives by layer so distinct layers stay separate
    const byLayer = new Map();
    for (const item of items) {
        if (!byLayer.has(item.layer)) byLayer.set(item.layer, []);
        byLayer.get(item.layer).push({ ...item.primitive });
    }

    const chainedGroups = [];

    for (const [layer, pool] of byLayer.entries()) {
        const remaining = pool.slice();
        while (remaining.length > 0) {
            const chain = [remaining.shift()];

            // Extend forward from chain tail
            let extended = true;
            while (extended && remaining.length > 0) {
                extended = false;
                const tail = chain[chain.length - 1].end;
                let bestIdx = -1;
                let bestRev = false;
                let bestDist = tolerance;

                for (let i = 0; i < remaining.length; i++) {
                    const p = remaining[i];
                    const dStart = dist2D(tail, p.start);
                    if (dStart <= bestDist) {
                        bestDist = dStart;
                        bestIdx = i;
                        bestRev = false;
                    }
                    const dEnd = dist2D(tail, p.end);
                    if (dEnd <= bestDist) {
                        bestDist = dEnd;
                        bestIdx = i;
                        bestRev = true;
                    }
                }

                if (bestIdx !== -1) {
                    const next = remaining.splice(bestIdx, 1)[0];
                    chain.push(bestRev ? reversePrimitive(next) : next);
                    extended = true;
                }
            }

            // Extend backward from chain head
            extended = true;
            while (extended && remaining.length > 0) {
                extended = false;
                const head = chain[0].start;
                let bestIdx = -1;
                let bestRev = false;
                let bestDist = tolerance;

                for (let i = 0; i < remaining.length; i++) {
                    const p = remaining[i];
                    const dEnd = dist2D(head, p.end);
                    if (dEnd <= bestDist) {
                        bestDist = dEnd;
                        bestIdx = i;
                        bestRev = false;
                    }
                    const dStart = dist2D(head, p.start);
                    if (dStart <= bestDist) {
                        bestDist = dStart;
                        bestIdx = i;
                        bestRev = true;
                    }
                }

                if (bestIdx !== -1) {
                    const prev = remaining.splice(bestIdx, 1)[0];
                    chain.unshift(bestRev ? reversePrimitive(prev) : prev);
                    extended = true;
                }
            }

            const closed =
                chain.length >= 1 &&
                dist2D(chain[0].start, chain[chain.length - 1].end) <= tolerance;

            chainedGroups.push({
                kind: chain.length === 1 ? (chain[0].type === 'arc' ? 'ARC' : 'LINE') : 'CHAIN',
                layer,
                closed,
                primitives: chain,
            });
        }
    }

    return chainedGroups;
}

/**
 * Computes axis-aligned bounding box of a list of curves.
 */
export function computeCurvesBounds(curves) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (const curve of curves) {
        for (const seg of curve.segments) {
            const pts = samplePrimitivePoints(seg, 32);
            for (const p of pts) {
                if (p.x < minX) minX = p.x;
                if (p.x > maxX) maxX = p.x;
                if (p.y < minY) minY = p.y;
                if (p.y > maxY) maxY = p.y;
            }
        }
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

/**
 * Builds the editable Contour Model from a parsed DXF result.
 * Multi-segment entities (LWPOLYLINE, POLYLINE, SPLINE, ELLIPSE, CIRCLE) stay grouped,
 * while loose LINE and ARC entities are chained into continuous contours.
 */
export function buildContourModel(parsedDxf, options = {}) {
    const chainTolerance = options.chainTolerance ?? 0.05;
    const rawGroups = [];
    const looseItems = [];

    for (const ent of parsedDxf.entities || []) {
        if ((ent.kind === 'LINE' || ent.kind === 'ARC') && ent.primitives.length === 1) {
            looseItems.push({ layer: ent.layer, primitive: ent.primitives[0] });
        } else if (ent.primitives.length > 0) {
            rawGroups.push(ent);
        }
    }

    if (looseItems.length > 0) {
        const chained = chainLoosePrimitives(looseItems, chainTolerance);
        rawGroups.push(...chained);
    }

    const curves = rawGroups.map((grp, idx) => {
        const curveId = `curve-${idx + 1}`;
        let totalLength = 0;
        const segments = grp.primitives.map((prim, sIdx) => {
            const length = computePrimitiveLength(prim);
            totalLength += length;
            return {
                id: `${curveId}-seg-${sIdx + 1}`,
                curveId,
                index: sIdx,
                ...prim,
                length,
                depthOverride: null,
                enabled: true,
            };
        });

        const labelKind =
            grp.kind === 'CIRCLE'
                ? 'Circle'
                : grp.kind === 'LWPOLYLINE' || grp.kind === 'POLYLINE'
                ? 'Polyline'
                : grp.kind === 'CHAIN'
                ? 'Contour'
                : grp.kind === 'ELLIPSE'
                ? 'Ellipse'
                : grp.kind === 'SPLINE'
                ? 'Spline'
                : grp.kind === 'ARC'
                ? 'Arc'
                : 'Line';

        return {
            id: curveId,
            index: idx,
            name: `${labelKind} ${idx + 1}`,
            kind: grp.kind,
            layer: grp.layer || '0',
            closed: Boolean(grp.closed),
            enabled: true,
            depthOverride: null,
            totalLength,
            segments,
        };
    });

    const bounds = computeCurvesBounds(curves);
    const totalSegments = curves.reduce((sum, c) => sum + c.segments.length, 0);

    return {
        units: parsedDxf.units || 'mm',
        layers: parsedDxf.layers || ['0'],
        ignoredEntities: parsedDxf.ignoredEntities || {},
        curves,
        totalSegments,
        bounds,
    };
}

/**
 * Reverses a curve's cutting direction (segment order + individual segment orientations).
 */
export function reverseCurve(curve) {
    const reversedSegments = curve.segments
        .slice()
        .reverse()
        .map((seg, idx) => ({
            ...reversePrimitive(seg),
            id: `${curve.id}-seg-${idx + 1}`,
            curveId: curve.id,
            index: idx,
            length: seg.length,
            depthOverride: seg.depthOverride,
            enabled: seg.enabled,
        }));
    curve.segments = reversedSegments;
    return curve;
}

/**
 * Resolves the effective cutting depth (mm from top of material) for a segment.
 * Precedence: segment.depthOverride -> curve.depthOverride -> globalDepth.
 */
export function resolveSegmentCutDepth(curve, segment, globalDepth) {
    if (segment && segment.depthOverride !== null && segment.depthOverride !== undefined) {
        return Math.max(0, Number(segment.depthOverride));
    }
    if (curve && curve.depthOverride !== null && curve.depthOverride !== undefined) {
        return Math.max(0, Number(curve.depthOverride));
    }
    return Math.max(0, Number(globalDepth) || 0);
}

/**
 * Resolves the depth source label ('segment' | 'curve' | 'global').
 */
export function resolveSegmentDepthSource(curve, segment) {
    if (segment && segment.depthOverride !== null && segment.depthOverride !== undefined) {
        return 'segment';
    }
    if (curve && curve.depthOverride !== null && curve.depthOverride !== undefined) {
        return 'curve';
    }
    return 'global';
}

/**
 * Converts a cut depth (measured downward from stockTopZ) into machine Z coordinate.
 * Example: stockTopZ = 16, cutDepth = 16 -> targetZ = 0 (through-cut to table).
 * Example: stockTopZ = 16, cutDepth = 8  -> targetZ = 8 (half-depth cut).
 */
export function cutDepthToTargetZ(cutDepth, stockTopZ) {
    const z = stockTopZ - cutDepth;
    return Math.abs(z) < 1e-9 ? 0 : Math.round(z * 1000) / 1000;
}

/**
 * Applies a uniform offset (offsetX, offsetY) to a list of curves and returns
 * postprocessor-ready contour payloads with resolved targetZ per segment.
 */
export function prepareContoursForPostProcessor(curves, { stockTopZ, globalDepth, offsetX = 0, offsetY = 0 }) {
    const prepared = [];

    for (const curve of curves) {
        if (!curve.enabled) continue;
        const activeSegments = [];

        for (const seg of curve.segments) {
            if (seg.enabled === false) continue;
            const cutDepth = resolveSegmentCutDepth(curve, seg, globalDepth);
            const targetZ = cutDepthToTargetZ(cutDepth, stockTopZ);

            if (seg.type === 'arc') {
                activeSegments.push({
                    type: 'arc',
                    start: { x: seg.start.x + offsetX, y: seg.start.y + offsetY },
                    end: { x: seg.end.x + offsetX, y: seg.end.y + offsetY },
                    center: { x: seg.center.x + offsetX, y: seg.center.y + offsetY },
                    radius: seg.radius,
                    startAngle: seg.startAngle,
                    endAngle: seg.endAngle,
                    clockwise: seg.clockwise,
                    sweep: seg.sweep,
                    isFullCircle: Boolean(seg.isFullCircle),
                    cutDepth,
                    targetZ,
                });
            } else {
                activeSegments.push({
                    type: 'line',
                    start: { x: seg.start.x + offsetX, y: seg.start.y + offsetY },
                    end: { x: seg.end.x + offsetX, y: seg.end.y + offsetY },
                    cutDepth,
                    targetZ,
                });
            }
        }

        if (activeSegments.length > 0) {
            prepared.push({
                id: curve.id,
                name: curve.name,
                closed: curve.closed,
                segments: activeSegments,
            });
        }
    }

    return prepared;
}

/**
 * Computes minimum distance from point (px, py) to a segment (line or arc).
 * Useful for 2D canvas hit-testing.
 */
export function distancePointToSegment(px, py, seg) {
    if (seg.type === 'line') {
        const vx = seg.end.x - seg.start.x;
        const vy = seg.end.y - seg.start.y;
        const lenSq = vx * vx + vy * vy;
        if (lenSq < 1e-12) return Math.hypot(px - seg.start.x, py - seg.start.y);
        const t = Math.max(0, Math.min(1, ((px - seg.start.x) * vx + (py - seg.start.y) * vy) / lenSq));
        return Math.hypot(px - (seg.start.x + t * vx), py - (seg.start.y + t * vy));
    }

    // Arc: sample polyline for robust hit-testing
    const pts = samplePrimitivePoints(seg, 32);
    let minD = Infinity;
    for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const vx = b.x - a.x;
        const vy = b.y - a.y;
        const lenSq = vx * vx + vy * vy;
        let d;
        if (lenSq < 1e-12) {
            d = Math.hypot(px - a.x, py - a.y);
        } else {
            const t = Math.max(0, Math.min(1, ((px - a.x) * vx + (py - a.y) * vy) / lenSq));
            d = Math.hypot(px - (a.x + t * vx), py - (a.y + t * vy));
        }
        if (d < minD) minD = d;
    }
    return minD;
}
