/**
 * Pure ASCII DXF parser for 2D CAM geometry.
 * Supports LINE, ARC, CIRCLE, LWPOLYLINE (with bulge arcs), POLYLINE/VERTEX,
 * ELLIPSE, and SPLINE entities. Zero DOM or Three.js dependencies.
 */

const TWO_PI = Math.PI * 2;
const DEG_TO_RAD = Math.PI / 180;

const INSUNITS_MAP = {
    0: 'unitless',
    1: 'in',
    2: 'ft',
    4: 'mm',
    5: 'cm',
    6: 'm',
};

function normalizeAngle(rad) {
    let a = rad % TWO_PI;
    if (a < 0) a += TWO_PI;
    return a;
}

/**
 * Converts a DXF LWPOLYLINE/POLYLINE bulge edge (p1 -> p2) into a circular arc primitive.
 * bulge = tan(includedAngle / 4); positive = CCW, negative = CW.
 */
export function bulgeToArc(p1, p2, bulge) {
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const chord = Math.hypot(dx, dy);
    if (chord < 1e-9 || Math.abs(bulge) < 1e-9) {
        return null;
    }

    const theta = 4 * Math.atan(bulge); // signed included angle
    const absTheta = Math.abs(theta);
    const sinHalf = Math.sin(absTheta / 2);
    if (sinHalf < 1e-12) return null;

    const radius = chord / (2 * sinHalf);
    const mx = (p1.x + p2.x) / 2;
    const my = (p1.y + p2.y) / 2;

    // Left normal to chord
    const nx = -dy / chord;
    const ny = dx / chord;

    // Signed distance from midpoint to center along left normal: (chord/2) * cot(theta/2)
    const cotHalf = (1 - bulge * bulge) / (2 * bulge);
    const dist = (chord / 2) * cotHalf;

    const cx = mx + nx * dist;
    const cy = my + ny * dist;

    const startAngle = Math.atan2(p1.y - cy, p1.x - cx);
    const endAngle = Math.atan2(p2.y - cy, p2.x - cx);
    const clockwise = bulge < 0;

    return {
        type: 'arc',
        start: { x: p1.x, y: p1.y },
        end: { x: p2.x, y: p2.y },
        center: { x: cx, y: cy },
        radius,
        startAngle,
        endAngle,
        clockwise,
        sweep: absTheta,
        isFullCircle: false,
    };
}

/**
 * Evaluates a B-spline (rational or non-rational) via Cox-de Boor recursion.
 */
function evaluateBSpline(degree, knots, controlPoints, weights, t) {
    const n = controlPoints.length - 1;
    // Clamp t inside knot domain
    const tMin = knots[degree];
    const tMax = knots[n + 1];
    const u = Math.min(Math.max(t, tMin), tMax);

    // Find knot span k such that knots[k] <= u < knots[k+1]
    let k = degree;
    if (u >= tMax) {
        k = n;
    } else {
        for (let i = degree; i <= n; i++) {
            if (u >= knots[i] && u < knots[i + 1]) {
                k = i;
                break;
            }
        }
    }

    // De Boor in homogeneous coordinates
    const d = [];
    for (let j = 0; j <= degree; j++) {
        const idx = Math.max(0, Math.min(n, k - degree + j));
        const cp = controlPoints[idx];
        const w = weights && weights[idx] !== undefined ? weights[idx] : 1;
        d.push({ x: cp.x * w, y: cp.y * w, w });
    }

    for (let r = 1; r <= degree; r++) {
        for (let j = degree; j >= r; j--) {
            const idx = k - degree + j;
            const denom = knots[idx + degree - r + 1] - knots[idx];
            const alpha = Math.abs(denom) < 1e-12 ? 0 : (u - knots[idx]) / denom;
            d[j] = {
                x: (1 - alpha) * d[j - 1].x + alpha * d[j].x,
                y: (1 - alpha) * d[j - 1].y + alpha * d[j].y,
                w: (1 - alpha) * d[j - 1].w + alpha * d[j].w,
            };
        }
    }

    const res = d[degree];
    const invW = Math.abs(res.w) > 1e-12 ? 1 / res.w : 1;
    return { x: res.x * invW, y: res.y * invW };
}

function buildSplinePrimitives(entity, samplesPerSpan = 16) {
    const pts = entity.controlPoints || [];
    if (pts.length < 2) return [];

    const degree = Math.min(entity.degree || 3, pts.length - 1);
    let knots = entity.knots || [];
    const expectedKnots = pts.length + degree + 1;

    // Synthesize clamped uniform knots if missing/invalid
    if (knots.length !== expectedKnots) {
        knots = [];
        for (let i = 0; i < expectedKnots; i++) {
            if (i <= degree) knots.push(0);
            else if (i >= pts.length) knots.push(1);
            else knots.push((i - degree) / (pts.length - degree));
        }
    }

    const tMin = knots[degree];
    const tMax = knots[pts.length];
    const totalSteps = Math.max(12, (pts.length - degree) * samplesPerSpan);
    const sampled = [];

    for (let i = 0; i <= totalSteps; i++) {
        const t = tMin + (tMax - tMin) * (i / totalSteps);
        sampled.push(evaluateBSpline(degree, knots, pts, entity.weights, t));
    }

    const primitives = [];
    for (let i = 0; i < sampled.length - 1; i++) {
        const a = sampled[i];
        const b = sampled[i + 1];
        if (Math.hypot(b.x - a.x, b.y - a.y) > 1e-6) {
            primitives.push({
                type: 'line',
                start: a,
                end: b,
            });
        }
    }
    return primitives;
}

function buildEllipsePrimitives(entity, segments = 64) {
    const cx = entity.cx ?? 0;
    const cy = entity.cy ?? 0;
    const mx = entity.majorX ?? 1;
    const my = entity.majorY ?? 0;
    const ratio = entity.ratio ?? 1;
    const startParam = entity.startParam ?? 0;
    let endParam = entity.endParam ?? TWO_PI;

    if (endParam <= startParam + 1e-9) {
        endParam += TWO_PI;
    }

    const sweep = endParam - startParam;
    const a = Math.hypot(mx, my);
    const b = a * ratio;
    const rot = Math.atan2(my, mx);
    const cosR = Math.cos(rot);
    const sinR = Math.sin(rot);

    // If it's a true circle (ratio ~ 1), emit exact arc!
    if (Math.abs(ratio - 1) < 1e-5 && a > 1e-6) {
        const isFull = Math.abs(sweep - TWO_PI) < 1e-4;
        const startAngle = rot + startParam;
        const endAngle = rot + endParam;
        const sx = cx + a * Math.cos(startAngle);
        const sy = cy + a * Math.sin(startAngle);
        const ex = isFull ? sx : cx + a * Math.cos(endAngle);
        const ey = isFull ? sy : cy + a * Math.sin(endAngle);
        return [
            {
                type: 'arc',
                start: { x: sx, y: sy },
                end: { x: ex, y: ey },
                center: { x: cx, y: cy },
                radius: a,
                startAngle,
                endAngle,
                clockwise: false,
                sweep: isFull ? TWO_PI : sweep,
                isFullCircle: isFull,
            },
        ];
    }

    const steps = Math.max(12, Math.ceil((sweep / TWO_PI) * segments));
    const sampled = [];
    for (let i = 0; i <= steps; i++) {
        const u = startParam + sweep * (i / steps);
        const lx = a * Math.cos(u);
        const ly = b * Math.sin(u);
        sampled.push({
            x: cx + lx * cosR - ly * sinR,
            y: cy + lx * sinR + ly * cosR,
        });
    }

    const primitives = [];
    for (let i = 0; i < sampled.length - 1; i++) {
        if (Math.hypot(sampled[i + 1].x - sampled[i].x, sampled[i + 1].y - sampled[i].y) > 1e-6) {
            primitives.push({
                type: 'line',
                start: sampled[i],
                end: sampled[i + 1],
            });
        }
    }
    return primitives;
}

function buildPolylinePrimitives(vertices, closed) {
    if (!vertices || vertices.length < 2) return [];
    const primitives = [];
    const edgeCount = closed ? vertices.length : vertices.length - 1;

    for (let i = 0; i < edgeCount; i++) {
        const v1 = vertices[i];
        const v2 = vertices[(i + 1) % vertices.length];
        const dist = Math.hypot(v2.x - v1.x, v2.y - v1.y);
        if (dist < 1e-7) continue;

        const bulge = v1.bulge || 0;
        if (Math.abs(bulge) > 1e-9) {
            const arc = bulgeToArc(v1, v2, bulge);
            if (arc) {
                primitives.push(arc);
                continue;
            }
        }
        primitives.push({
            type: 'line',
            start: { x: v1.x, y: v1.y },
            end: { x: v2.x, y: v2.y },
        });
    }
    return primitives;
}

/**
 * Tokenizes ASCII DXF text into `{ code: number, value: string }` pairs.
 */
function tokenizeDxf(text) {
    const rawLines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const pairs = [];
    for (let i = 0; i + 1 < rawLines.length; i += 2) {
        const codeStr = rawLines[i].trim();
        if (codeStr === '') continue;
        const code = parseInt(codeStr, 10);
        if (Number.isNaN(code)) continue;
        const value = rawLines[i + 1].trim();
        pairs.push({ code, value });
    }
    return pairs;
}

/**
 * Parses ASCII DXF text into normalized entity records.
 *
 * @param {string} dxfText
 * @returns {{
 *   units: string,
 *   insunitsCode: number,
 *   entities: Array<{ kind: string, layer: string, closed: boolean, primitives: Array }>,
 *   ignoredEntities: Record<string, number>,
 *   layers: string[]
 * }}
 */
export function parseDxfText(dxfText) {
    const pairs = tokenizeDxf(dxfText || '');

    let insunitsCode = 4; // default mm
    const entities = [];
    const ignoredEntities = {};
    const layersSet = new Set();

    let section = null;
    let i = 0;

    while (i < pairs.length) {
        const { code, value } = pairs[i];

        if (code === 0 && value === 'SECTION') {
            i++;
            if (i < pairs.length && pairs[i].code === 2) {
                section = pairs[i].value.toUpperCase();
            }
            i++;
            continue;
        }

        if (code === 0 && value === 'ENDSEC') {
            section = null;
            i++;
            continue;
        }

        if (section === 'HEADER') {
            if (code === 9 && value === '$INSUNITS') {
                if (i + 1 < pairs.length && pairs[i + 1].code === 70) {
                    insunitsCode = parseInt(pairs[i + 1].value, 10) || 0;
                    i += 2;
                    continue;
                }
            }
            i++;
            continue;
        }

        if (section === 'ENTITIES' && code === 0) {
            const entityType = value.toUpperCase();
            i++;

            // Collect raw group pairs until next code 0
            const groupPairs = [];
            while (i < pairs.length && pairs[i].code !== 0) {
                groupPairs.push(pairs[i]);
                i++;
            }

            if (entityType === 'POLYLINE') {
                // Collect subsequent VERTEX records until SEQEND
                let layer = '0';
                let flag = 0;
                for (const gp of groupPairs) {
                    if (gp.code === 8) layer = gp.value;
                    if (gp.code === 70) flag = parseInt(gp.value, 10) || 0;
                }
                const vertices = [];
                while (i < pairs.length) {
                    if (pairs[i].code === 0) {
                        const subType = pairs[i].value.toUpperCase();
                        i++;
                        const subPairs = [];
                        while (i < pairs.length && pairs[i].code !== 0) {
                            subPairs.push(pairs[i]);
                            i++;
                        }
                        if (subType === 'VERTEX') {
                            let vx = 0;
                            let vy = 0;
                            let bulge = 0;
                            for (const sp of subPairs) {
                                if (sp.code === 10) vx = parseFloat(sp.value) || 0;
                                else if (sp.code === 20) vy = parseFloat(sp.value) || 0;
                                else if (sp.code === 42) bulge = parseFloat(sp.value) || 0;
                            }
                            vertices.push({ x: vx, y: vy, bulge });
                        } else if (subType === 'SEQEND') {
                            break;
                        } else {
                            // Unexpected entity before SEQEND — step back
                            i -= subPairs.length + 1;
                            break;
                        }
                    } else {
                        i++;
                    }
                }
                const closed = (flag & 1) !== 0;
                const primitives = buildPolylinePrimitives(vertices, closed);
                if (primitives.length > 0) {
                    layersSet.add(layer);
                    entities.push({ kind: 'POLYLINE', layer, closed, primitives });
                }
                continue;
            }

            let layer = '0';
            for (const gp of groupPairs) {
                if (gp.code === 8) {
                    layer = gp.value;
                    break;
                }
            }

            if (entityType === 'LINE') {
                let x1 = 0, y1 = 0, x2 = 0, y2 = 0;
                for (const gp of groupPairs) {
                    if (gp.code === 10) x1 = parseFloat(gp.value) || 0;
                    else if (gp.code === 20) y1 = parseFloat(gp.value) || 0;
                    else if (gp.code === 11) x2 = parseFloat(gp.value) || 0;
                    else if (gp.code === 21) y2 = parseFloat(gp.value) || 0;
                }
                if (Math.hypot(x2 - x1, y2 - y1) > 1e-7) {
                    layersSet.add(layer);
                    entities.push({
                        kind: 'LINE',
                        layer,
                        closed: false,
                        primitives: [{ type: 'line', start: { x: x1, y: y1 }, end: { x: x2, y: y2 } }],
                    });
                }
            } else if (entityType === 'ARC') {
                let cx = 0, cy = 0, r = 0, startDeg = 0, endDeg = 0, ez = 1;
                for (const gp of groupPairs) {
                    if (gp.code === 10) cx = parseFloat(gp.value) || 0;
                    else if (gp.code === 20) cy = parseFloat(gp.value) || 0;
                    else if (gp.code === 40) r = parseFloat(gp.value) || 0;
                    else if (gp.code === 50) startDeg = parseFloat(gp.value) || 0;
                    else if (gp.code === 51) endDeg = parseFloat(gp.value) || 0;
                    else if (gp.code === 230) ez = parseFloat(gp.value);
                }
                if (r > 1e-7) {
                    let startAngle = startDeg * DEG_TO_RAD;
                    let endAngle = endDeg * DEG_TO_RAD;
                    let sweep = normalizeAngle(endAngle - startAngle);
                    if (sweep < 1e-7) sweep = TWO_PI;

                    let clockwise = false;
                    // Handle OCS extrusion z < 0 (mirrors across Y axis)
                    if (ez < 0) {
                        cx = -cx;
                        startAngle = Math.PI - startAngle;
                        endAngle = Math.PI - endAngle;
                        clockwise = true;
                    }

                    const sx = cx + r * Math.cos(startAngle);
                    const sy = cy + r * Math.sin(startAngle);
                    const ex = cx + r * Math.cos(endAngle);
                    const ey = cy + r * Math.sin(endAngle);

                    layersSet.add(layer);
                    entities.push({
                        kind: 'ARC',
                        layer,
                        closed: false,
                        primitives: [
                            {
                                type: 'arc',
                                start: { x: sx, y: sy },
                                end: { x: ex, y: ey },
                                center: { x: cx, y: cy },
                                radius: r,
                                startAngle,
                                endAngle,
                                clockwise,
                                sweep,
                                isFullCircle: false,
                            },
                        ],
                    });
                }
            } else if (entityType === 'CIRCLE') {
                let cx = 0, cy = 0, r = 0, ez = 1;
                for (const gp of groupPairs) {
                    if (gp.code === 10) cx = parseFloat(gp.value) || 0;
                    else if (gp.code === 20) cy = parseFloat(gp.value) || 0;
                    else if (gp.code === 40) r = parseFloat(gp.value) || 0;
                    else if (gp.code === 230) ez = parseFloat(gp.value);
                }
                if (r > 1e-7) {
                    if (ez < 0) cx = -cx;
                    const startPt = { x: cx + r, y: cy };
                    layersSet.add(layer);
                    entities.push({
                        kind: 'CIRCLE',
                        layer,
                        closed: true,
                        primitives: [
                            {
                                type: 'arc',
                                start: startPt,
                                end: { x: startPt.x, y: startPt.y },
                                center: { x: cx, y: cy },
                                radius: r,
                                startAngle: 0,
                                endAngle: TWO_PI,
                                clockwise: false,
                                sweep: TWO_PI,
                                isFullCircle: true,
                            },
                        ],
                    });
                }
            } else if (entityType === 'LWPOLYLINE') {
                let flag = 0;
                const vertices = [];
                let currentVertex = null;
                for (const gp of groupPairs) {
                    if (gp.code === 70) {
                        flag = parseInt(gp.value, 10) || 0;
                    } else if (gp.code === 10) {
                        if (currentVertex) vertices.push(currentVertex);
                        currentVertex = { x: parseFloat(gp.value) || 0, y: 0, bulge: 0 };
                    } else if (gp.code === 20 && currentVertex) {
                        currentVertex.y = parseFloat(gp.value) || 0;
                    } else if (gp.code === 42 && currentVertex) {
                        currentVertex.bulge = parseFloat(gp.value) || 0;
                    }
                }
                if (currentVertex) vertices.push(currentVertex);

                const closed = (flag & 1) !== 0;
                const primitives = buildPolylinePrimitives(vertices, closed);
                if (primitives.length > 0) {
                    layersSet.add(layer);
                    entities.push({ kind: 'LWPOLYLINE', layer, closed, primitives });
                }
            } else if (entityType === 'ELLIPSE') {
                const ell = { cx: 0, cy: 0, majorX: 1, majorY: 0, ratio: 1, startParam: 0, endParam: TWO_PI };
                for (const gp of groupPairs) {
                    if (gp.code === 10) ell.cx = parseFloat(gp.value) || 0;
                    else if (gp.code === 20) ell.cy = parseFloat(gp.value) || 0;
                    else if (gp.code === 11) ell.majorX = parseFloat(gp.value) || 0;
                    else if (gp.code === 21) ell.majorY = parseFloat(gp.value) || 0;
                    else if (gp.code === 40) ell.ratio = parseFloat(gp.value) || 1;
                    else if (gp.code === 41) ell.startParam = parseFloat(gp.value) || 0;
                    else if (gp.code === 42) ell.endParam = parseFloat(gp.value) || TWO_PI;
                }
                const primitives = buildEllipsePrimitives(ell);
                if (primitives.length > 0) {
                    const isClosed = Math.abs((ell.endParam - ell.startParam) - TWO_PI) < 1e-3;
                    layersSet.add(layer);
                    entities.push({ kind: 'ELLIPSE', layer, closed: isClosed, primitives });
                }
            } else if (entityType === 'SPLINE') {
                const sp = { degree: 3, knots: [], controlPoints: [], weights: [], flag: 0 };
                let currentCp = null;
                for (const gp of groupPairs) {
                    if (gp.code === 70) sp.flag = parseInt(gp.value, 10) || 0;
                    else if (gp.code === 71) sp.degree = parseInt(gp.value, 10) || 3;
                    else if (gp.code === 40) sp.knots.push(parseFloat(gp.value) || 0);
                    else if (gp.code === 41) sp.weights.push(parseFloat(gp.value) || 1);
                    else if (gp.code === 10) {
                        if (currentCp) sp.controlPoints.push(currentCp);
                        currentCp = { x: parseFloat(gp.value) || 0, y: 0 };
                    } else if (gp.code === 20 && currentCp) {
                        currentCp.y = parseFloat(gp.value) || 0;
                    }
                }
                if (currentCp) sp.controlPoints.push(currentCp);
                const primitives = buildSplinePrimitives(sp);
                if (primitives.length > 0) {
                    const closed = (sp.flag & 1) !== 0;
                    layersSet.add(layer);
                    entities.push({ kind: 'SPLINE', layer, closed, primitives });
                }
            } else {
                ignoredEntities[entityType] = (ignoredEntities[entityType] || 0) + 1;
            }
            continue;
        }

        i++;
    }

    return {
        units: INSUNITS_MAP[insunitsCode] || 'mm',
        insunitsCode,
        entities,
        ignoredEntities,
        layers: Array.from(layersSet),
    };
}
