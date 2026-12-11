/**
 * Pure parametric 2D shape generator (Polygons, Parallelograms, Ellipses, Pixel Mode).
 * Migrated from `generator.html` with true arc preservation for CNC tangential cutting
 * and pure JS ray-casting pixelation (ZERO DOM or Three.js dependencies).
 */
import { computePrimitiveLength, samplePrimitivePoints } from '../dxf/contourModel.js';

const TWO_PI = Math.PI * 2;
const RAD_TO_DEG = 180 / Math.PI;

export function createDefaultGeneratorParams() {
    return {
        tab: 'poly',
        // Polygons
        dia: 100,
        points: 6,
        inner: 100,
        corner: 16,
        polyStretchToggle: false,
        polyStretch: 50,
        // Parallelograms
        rectW: 150,
        rectH: 100,
        rectSkew: 20,
        rectCorner: 10,
        rectC1Toggle: false,
        rectC1: 0,
        rectC2Toggle: false,
        rectC2: 0,
        rectC3Toggle: false,
        rectC3: 0,
        rectC4Toggle: false,
        rectC4: 0,
        // Ellipses
        ellA: 150,
        ellB: 100,
        ellModeToggle: false,
        ellStretchToggle: false,
        ellStretch: 50,
        // Global
        thick: 16,
        pixelToggle: false,
        pixelSize: 8,
        marginX: 40,
        marginY: 40,
    };
}

/**
 * Pure ray-casting point-in-polygon check (replaces Canvas Path2D.isPointInPath for Node/Vitest purity).
 */
function pointInPolygon(px, py, poly) {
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

/**
 * Converts a closed list of CAD Y-up primitives into dense polygon points for 3D extrusion / hit-test.
 */
function primitivesToPolygonPoints(primitives) {
    const pts = [];
    for (const prim of primitives) {
        const sampled = samplePrimitivePoints(prim, 32);
        for (let i = 0; i < sampled.length - 1; i++) {
            pts.push(sampled[i]);
        }
    }
    return pts;
}

/**
 * Converts CAD Y-up primitives into an SVG path string (SVG Y-down: svgY = -cadY).
 */
function primitivesToSvgPath(primitives) {
    if (!primitives || primitives.length === 0) return '';
    let d = '';
    for (let i = 0; i < primitives.length; i++) {
        const p = primitives[i];
        const sx = p.start.x;
        const sy = -p.start.y;
        const ex = p.end.x;
        const ey = -p.end.y;

        if (i === 0) {
            d += `M ${sx.toFixed(4)} ${sy.toFixed(4)} `;
        }

        if (p.type === 'arc') {
            if (p.isFullCircle) {
                const cx = p.center.x;
                const cy = -p.center.y;
                const r = p.radius;
                d = `M ${(cx + r).toFixed(4)} ${cy.toFixed(4)} ` +
                    `A ${r.toFixed(4)} ${r.toFixed(4)} 0 1 0 ${(cx - r).toFixed(4)} ${cy.toFixed(4)} ` +
                    `A ${r.toFixed(4)} ${r.toFixed(4)} 0 1 0 ${(cx + r).toFixed(4)} ${cy.toFixed(4)} `;
                break;
            }
            const largeArc = Math.abs(p.sweep) > Math.PI ? 1 : 0;
            // In CAD Y-up: CCW -> SVG Y-down CW (sweepFlag=0); CAD CW -> SVG sweepFlag=1
            const sweepFlag = p.clockwise ? 1 : 0;
            d += `A ${p.radius.toFixed(4)} ${p.radius.toFixed(4)} 0 ${largeArc} ${sweepFlag} ${ex.toFixed(4)} ${ey.toFixed(4)} `;
        } else {
            d += `L ${ex.toFixed(4)} ${ey.toFixed(4)} `;
        }
    }
    d += 'Z';
    return d;
}

/**
 * Pixelates a CAD Y-up polygon onto a grid of `pixelSize` mm and extracts the largest outer contour.
 */
function pixelatePolygon(polygonPoints, bLimit, pixelSize) {
    const pSize = Math.max(1, pixelSize);
    const solidCells = new Set();
    const gridMin = Math.floor(-bLimit / pSize) - 2;
    const gridMax = Math.ceil(bLimit / pSize) + 2;

    for (let x = gridMin; x <= gridMax; x++) {
        for (let y = gridMin; y <= gridMax; y++) {
            if (pointInPolygon((x + 0.5) * pSize, (y + 0.5) * pSize, polygonPoints)) {
                solidCells.add(`${x},${y}`);
            }
        }
    }

    const edges = [];
    for (const cell of solidCells) {
        const [x, y] = cell.split(',').map(Number);
        // Counter-clockwise boundary edges in CAD Y-up
        if (!solidCells.has(`${x},${y - 1}`)) edges.push({ x1: x, y1: y, x2: x + 1, y2: y });
        if (!solidCells.has(`${x + 1},${y}`)) edges.push({ x1: x + 1, y1: y, x2: x + 1, y2: y + 1 });
        if (!solidCells.has(`${x},${y + 1}`)) edges.push({ x1: x + 1, y1: y + 1, x2: x, y2: y + 1 });
        if (!solidCells.has(`${x - 1},${y}`)) edges.push({ x1: x, y1: y + 1, x2: x, y2: y });
    }

    const loops = [];
    while (edges.length > 0) {
        const current = edges.pop();
        const loop = [
            { x: current.x1, y: current.y1 },
            { x: current.x2, y: current.y2 },
        ];
        let sanity = 20000;
        while (sanity-- > 0) {
            const tail = loop[loop.length - 1];
            const nextIdx = edges.findIndex((e) => e.x1 === tail.x && e.y1 === tail.y);
            if (nextIdx !== -1) {
                const nextEdge = edges.splice(nextIdx, 1)[0];
                if (nextEdge.x2 === loop[0].x && nextEdge.y2 === loop[0].y) break;
                loop.push({ x: nextEdge.x2, y: nextEdge.y2 });
            } else {
                break;
            }
        }
        loops.push(loop);
    }

    if (loops.length === 0) return [];
    if (loops.length > 1) loops.sort((a, b) => b.length - a.length);

    // Simplify collinear consecutive pixel edges so straight pixel sides are single clean cuts!
    const rawLoop = loops[0];
    const simplified = [];
    for (let i = 0; i < rawLoop.length; i++) {
        const prev = rawLoop[(i - 1 + rawLoop.length) % rawLoop.length];
        const curr = rawLoop[i];
        const next = rawLoop[(i + 1) % rawLoop.length];
        const cross = (curr.x - prev.x) * (next.y - curr.y) - (curr.y - prev.y) * (next.x - curr.x);
        if (Math.abs(cross) > 1e-9) {
            simplified.push({ x: curr.x * pSize, y: curr.y * pSize });
        }
    }

    const pts = simplified.length >= 3 ? simplified : rawLoop.map((v) => ({ x: v.x * pSize, y: v.y * pSize }));
    const primitives = [];
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        if (Math.hypot(b.x - a.x, b.y - a.y) > 1e-6) {
            primitives.push({ type: 'line', start: a, end: b });
        }
    }
    return primitives;
}

/**
 * Generates exact geometric primitives, SVG path, polygon points, and CAM contour
 * for the given shape tab and parameters. All CAD coordinates are Y-up (mm).
 */
export function generateShapeData(tab, rawParams = {}) {
    const p = { ...createDefaultGeneratorParams(), ...rawParams };
    const activeTab = tab || p.tab || 'poly';

    let primitives = [];
    let bLimit = 0;

    if (activeTab === 'ellipse' && !p.ellModeToggle) {
        // Exact Circle or Pill (2 semicircles + 2 straight lines)
        const r = p.ellA / 2;
        const stretch = p.ellStretchToggle ? p.ellStretch : 0;
        bLimit = p.ellA + stretch;

        if (stretch <= 0) {
            primitives.push({
                type: 'arc',
                start: { x: r, y: 0 },
                end: { x: r, y: 0 },
                center: { x: 0, y: 0 },
                radius: r,
                startAngle: 0,
                endAngle: TWO_PI,
                clockwise: false,
                sweep: TWO_PI,
                isFullCircle: true,
            });
        } else {
            const hs = stretch / 2;
            // Right semicircle: bottom -> top (CCW, -pi/2 -> +pi/2)
            primitives.push({
                type: 'arc',
                start: { x: hs, y: -r },
                end: { x: hs, y: r },
                center: { x: hs, y: 0 },
                radius: r,
                startAngle: -Math.PI / 2,
                endAngle: Math.PI / 2,
                clockwise: false,
                sweep: Math.PI,
                isFullCircle: false,
            });
            // Top straight line: right -> left
            primitives.push({
                type: 'line',
                start: { x: hs, y: r },
                end: { x: -hs, y: r },
            });
            // Left semicircle: top -> bottom (CCW, +pi/2 -> 3*pi/2)
            primitives.push({
                type: 'arc',
                start: { x: -hs, y: r },
                end: { x: -hs, y: -r },
                center: { x: -hs, y: 0 },
                radius: r,
                startAngle: Math.PI / 2,
                endAngle: (3 * Math.PI) / 2,
                clockwise: false,
                sweep: Math.PI,
                isFullCircle: false,
            });
            // Bottom straight line: left -> right
            primitives.push({
                type: 'line',
                start: { x: -hs, y: -r },
                end: { x: hs, y: -r },
            });
        }
    } else {
        // Build raw control vertices in SVG Y-down space first (to preserve exact generator.html math),
        // then convert each edge + fillet arc into exact CAD Y-up primitives!
        let rawPoints = [];

        if (activeTab === 'poly') {
            const inRadius = (p.dia / 2) * ((p.inner * 0.95) / 100);
            const stretch = p.polyStretchToggle ? p.polyStretch : 0;
            bLimit = p.dia + stretch;
            const angleStep = Math.PI / p.points;
            for (let i = 0; i < 2 * p.points; i++) {
                const r = i % 2 === 0 ? p.dia / 2 : inRadius;
                const a = -Math.PI / 2 + i * angleStep;
                const x = Math.cos(a) * r;
                const y = Math.sin(a) * r;
                if (stretch > 0) {
                    if (Math.abs(x) < 1e-5) {
                        if (y < 0) {
                            rawPoints.push({ x: x - stretch / 2, y, r: p.corner }, { x: x + stretch / 2, y, r: p.corner });
                        } else {
                            rawPoints.push({ x: x + stretch / 2, y, r: p.corner }, { x: x - stretch / 2, y, r: p.corner });
                        }
                    } else if (x > 0) {
                        rawPoints.push({ x: x + stretch / 2, y, r: p.corner });
                    } else {
                        rawPoints.push({ x: x - stretch / 2, y, r: p.corner });
                    }
                } else {
                    rawPoints.push({ x, y, r: p.corner });
                }
            }
        } else if (activeTab === 'rect') {
            const r1 = p.rectC1Toggle ? p.rectC1 : p.rectCorner;
            const r2 = p.rectC2Toggle ? p.rectC2 : p.rectCorner;
            const r3 = p.rectC3Toggle ? p.rectC3 : p.rectCorner;
            const r4 = p.rectC4Toggle ? p.rectC4 : p.rectCorner;
            bLimit = Math.max(p.rectW, p.rectH) * 1.5;
            const skewOffset = (p.rectH / 2) * Math.tan((p.rectSkew * Math.PI) / 180);
            rawPoints = [
                { x: p.rectW / 2 + skewOffset, y: -p.rectH / 2, r: r1 },
                { x: p.rectW / 2 - skewOffset, y: p.rectH / 2, r: r2 },
                { x: -p.rectW / 2 - skewOffset, y: p.rectH / 2, r: r3 },
                { x: -p.rectW / 2 + skewOffset, y: -p.rectH / 2, r: r4 },
            ];
        } else if (activeTab === 'ellipse') {
            const rx = p.ellA / 2;
            const ry = p.ellModeToggle ? p.ellB / 2 : rx;
            const stretch = p.ellStretchToggle ? p.ellStretch : 0;
            bLimit = Math.max(rx, ry) * 2 + stretch;
            const segments = 64;
            if (stretch > 0) {
                for (let i = 0; i <= segments / 2; i++) {
                    const a = -Math.PI / 2 + (i / (segments / 2)) * Math.PI;
                    rawPoints.push({ x: stretch / 2 + rx * Math.cos(a), y: ry * Math.sin(a), r: 0 });
                }
                for (let i = 0; i <= segments / 2; i++) {
                    const a = Math.PI / 2 + (i / (segments / 2)) * Math.PI;
                    rawPoints.push({ x: -stretch / 2 + rx * Math.cos(a), y: ry * Math.sin(a), r: 0 });
                }
            } else {
                for (let i = 0; i < segments; i++) {
                    const a = -Math.PI / 2 + (i / segments) * TWO_PI;
                    rawPoints.push({ x: rx * Math.cos(a), y: ry * Math.sin(a), r: 0 });
                }
            }
        }

        const len = rawPoints.length;
        let lastPt = null;
        let firstPt = null;

        for (let i = 0; i < len; i++) {
            const p0 = rawPoints[(i - 1 + len) % len];
            const p1 = rawPoints[i];
            const p2 = rawPoints[(i + 1) % len];

            const dx1 = p0.x - p1.x;
            const dy1 = p0.y - p1.y;
            const dx2 = p2.x - p1.x;
            const dy2 = p2.y - p1.y;
            const len1 = Math.hypot(dx1, dy1);
            const len2 = Math.hypot(dx2, dy2);
            if (len1 < 0.001 || len2 < 0.001) continue;

            const a1 = Math.atan2(dy1, dx1);
            const a2 = Math.atan2(dy2, dx2);
            let angle = Math.abs(a1 - a2);
            if (angle > Math.PI) angle = TWO_PI - angle;

            const ptRadius = p1.r !== undefined ? p1.r : 0;
            let r_actual = 0;
            let d = 0;
            if (ptRadius > 0 && angle > 1e-4 && angle < Math.PI - 1e-4) {
                d = ptRadius / Math.tan(angle / 2);
                d = Math.min(d, len1 / 2.05, len2 / 2.05);
                r_actual = d * Math.tan(angle / 2);
                if (Number.isNaN(r_actual) || r_actual < 0.001) {
                    r_actual = 0;
                    d = 0;
                }
            }

            const t1x = p1.x + (dx1 / len1) * (r_actual > 0 ? d : 0);
            const t1y = p1.y + (dy1 / len1) * (r_actual > 0 ? d : 0);
            const t2x = p1.x + (dx2 / len2) * (r_actual > 0 ? d : 0);
            const t2y = p1.y + (dy2 / len2) * (r_actual > 0 ? d : 0);

            // Convert to CAD Y-up by negating Y
            const cadT1 = { x: t1x, y: -t1y };
            const cadT2 = { x: t2x, y: -t2y };

            if (lastPt) {
                if (Math.hypot(cadT1.x - lastPt.x, cadT1.y - lastPt.y) > 1e-5) {
                    primitives.push({ type: 'line', start: lastPt, end: cadT1 });
                }
            } else {
                firstPt = cadT1;
            }

            if (r_actual > 0) {
                const nx = -dy1 / len1;
                const ny = dx1 / len1;
                const cx1 = t1x + nx * r_actual;
                const cy1 = t1y + ny * r_actual;
                const cx2 = t1x - nx * r_actual;
                const cy2 = t1y - ny * r_actual;
                const dist1 = Math.hypot(t2x - cx1, t2y - cy1);
                const dist2 = Math.hypot(t2x - cx2, t2y - cy2);
                const arcCx = Math.abs(dist1 - r_actual) < Math.abs(dist2 - r_actual) ? cx1 : cx2;
                const arcCy = Math.abs(dist1 - r_actual) < Math.abs(dist2 - r_actual) ? cy1 : cy2;

                // Flip Y to CAD space
                const cadCenter = { x: arcCx, y: -arcCy };
                const ang1 = Math.atan2(cadT1.y - cadCenter.y, cadT1.x - cadCenter.x);
                const ang2 = Math.atan2(cadT2.y - cadCenter.y, cadT2.x - cadCenter.x);
                let delta = ang2 - ang1;
                while (delta > Math.PI) delta -= TWO_PI;
                while (delta < -Math.PI) delta += TWO_PI;

                primitives.push({
                    type: 'arc',
                    start: cadT1,
                    end: cadT2,
                    center: cadCenter,
                    radius: r_actual,
                    startAngle: ang1,
                    endAngle: ang2,
                    clockwise: delta < 0,
                    sweep: Math.abs(delta),
                    isFullCircle: false,
                });
                lastPt = cadT2;
            } else {
                lastPt = cadT2;
            }
        }

        if (lastPt && firstPt && Math.hypot(firstPt.x - lastPt.x, firstPt.y - lastPt.y) > 1e-5) {
            primitives.push({ type: 'line', start: lastPt, end: firstPt });
        }
    }

    // Apply pixelation if requested (pure JS, zero DOM!)
    if (p.pixelToggle && primitives.length > 0) {
        const polyPts = primitivesToPolygonPoints(primitives);
        const pixPrims = pixelatePolygon(polyPts, bLimit, p.pixelSize);
        if (pixPrims.length > 0) {
            primitives = pixPrims;
        }
    }

    const polygonPoints = primitivesToPolygonPoints(primitives);
    const svgPath = primitivesToSvgPath(primitives);

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const pt of polygonPoints) {
        if (pt.x < minX) minX = pt.x;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y < minY) minY = pt.y;
        if (pt.y > maxY) maxY = pt.y;
    }
    const bounds =
        minX === Infinity
            ? { minX: 0, maxX: 0, minY: 0, maxY: 0, width: 0, height: 0, centerX: 0, centerY: 0 }
            : {
                  minX,
                  maxX,
                  minY,
                  maxY,
                  width: maxX - minX,
                  height: maxY - minY,
                  centerX: (minX + maxX) / 2,
                  centerY: (minY + maxY) / 2,
              };

    // Build CAM contour compatible with contourModel & postProcessor
    let totalLength = 0;
    const segments = primitives.map((prim, idx) => {
        const length = computePrimitiveLength(prim);
        totalLength += length;
        return {
            id: `curve-1-seg-${idx + 1}`,
            curveId: 'curve-1',
            index: idx,
            ...prim,
            length,
            depthOverride: null,
            enabled: true,
        };
    });

    const contour = {
        id: 'curve-1',
        index: 0,
        name: `Generated ${activeTab === 'poly' ? 'Polygon' : activeTab === 'rect' ? 'Parallelogram' : 'Ellipse'}`,
        kind: primitives.length === 1 && primitives[0].isFullCircle ? 'CIRCLE' : 'CHAIN',
        layer: '0',
        closed: true,
        enabled: true,
        depthOverride: null,
        totalLength,
        segments,
    };

    return {
        tab: activeTab,
        svgPath,
        primitives,
        polygonPoints,
        bounds,
        bLimit: Math.max(bLimit, bounds.width, bounds.height, 20),
        thick: p.thick,
        contour,
    };
}

/**
 * Generates a standalone SVG string for download or preview.
 */
export function buildShapeSvg(shapeData, options = {}) {
    const pad = options.pad ?? 20;
    const fill = options.fill ?? '#0e639c';
    const stroke = options.stroke ?? '#4ec9b0';
    const strokeWidth = options.strokeWidth ?? 1.5;

    const minX = shapeData.bounds.minX - pad;
    const minY = -shapeData.bounds.maxY - pad;
    const width = Math.max(10, shapeData.bounds.width + pad * 2);
    const height = Math.max(10, shapeData.bounds.height + pad * 2);

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${minX.toFixed(2)} ${minY.toFixed(
        2
    )} ${width.toFixed(2)} ${height.toFixed(2)}"><path d="${shapeData.svgPath}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}" /></svg>`;
}

/**
 * Generates a clean ASCII DXF string preserving true LINE, ARC, and CIRCLE entities.
 */
export function buildShapeDxf(shapeData) {
    let dxf = '0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n4\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n';

    for (const prim of shapeData.primitives) {
        if (prim.type === 'arc') {
            if (prim.isFullCircle) {
                dxf +=
                    `0\nCIRCLE\n8\n0\n` +
                    `10\n${prim.center.x.toFixed(4)}\n` +
                    `20\n${prim.center.y.toFixed(4)}\n` +
                    `30\n0.0\n` +
                    `40\n${prim.radius.toFixed(4)}\n`;
            } else {
                // DXF ARC is always CCW from startAngle -> endAngle
                let startDeg = (prim.clockwise ? prim.endAngle : prim.startAngle) * RAD_TO_DEG;
                let endDeg = (prim.clockwise ? prim.startAngle : prim.endAngle) * RAD_TO_DEG;
                startDeg = ((startDeg % 360) + 360) % 360;
                endDeg = ((endDeg % 360) + 360) % 360;
                dxf +=
                    `0\nARC\n8\n0\n` +
                    `10\n${prim.center.x.toFixed(4)}\n` +
                    `20\n${prim.center.y.toFixed(4)}\n` +
                    `30\n0.0\n` +
                    `40\n${prim.radius.toFixed(4)}\n` +
                    `50\n${startDeg.toFixed(4)}\n` +
                    `51\n${endDeg.toFixed(4)}\n`;
            }
        } else {
            dxf +=
                `0\nLINE\n8\n0\n` +
                `10\n${prim.start.x.toFixed(4)}\n` +
                `20\n${prim.start.y.toFixed(4)}\n` +
                `30\n0.0\n` +
                `11\n${prim.end.x.toFixed(4)}\n` +
                `21\n${prim.end.y.toFixed(4)}\n` +
                `31\n0.0\n`;
        }
    }

    dxf += '0\nENDSEC\n0\nEOF\n';
    return dxf;
}
