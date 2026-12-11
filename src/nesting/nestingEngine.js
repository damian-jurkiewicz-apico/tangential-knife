/**
 * Multi-mode 2D CNC Nesting Engine for Tangential Knife cutting.
 *
 * Modes:
 *  1. 'footprint'   — Fast axis-aligned bounding-box grid packing (+ spacing)
 *  2. 'puzzle'      — Polygon-aware interlocking strip & compact cluster packing with rotations (+ spacing)
 *  3. 'common-line' — Zero-spacing shared-edge deduplication + G1-continuous Tangent Circle/Ellipse Wave
 *
 * Axis Priority:
 *  - 'x'    — Fill row by row along X (leaves clean full-width remnant sheet)
 *  - 'y'    — Fill column by column along Y (leaves clean full-length remnant sheet)
 *  - 'none' — Compact cluster ("flower" / tight group with minimal perimeter)
 *
 * Also supports Scrap Cutoff ("Remnant Trim") full-width/full-length cut lines.
 * Zero DOM or Three.js dependencies.
 */
import {
    prepareContoursForPostProcessor,
    resolveSegmentCutDepth,
    cutDepthToTargetZ,
    computePrimitiveLength,
} from '../dxf/contourModel.js';
import {
    extractPartOuterPolygon,
    computePolygonBounds,
    polygonSignedArea,
    transformPolygon,
    translatePolygon,
    transformCurves,
    polygonsConflict,
    findTightSlideOffset,
    detectCircleOrEllipsePart,
} from './geometry2d.js';
import { deduplicateCommonLines, buildTangentWaveContours } from './commonLine.js';

const DEG_TO_RAD = Math.PI / 180;

export function createDefaultNestingOptions() {
    return {
        mode: 'puzzle', // 'footprint' | 'puzzle' | 'common-line'
        spacing: 5, // mm (forced to 0 in 'common-line')
        axisPriority: 'x', // 'x' | 'y' | 'none'
        rotationStepDeg: 180, // 0 | 180 | 90 | 45
        fillSheet: true,
        targetCount: 12,
        marginX: 15,
        marginY: 15,
        enableScrapCutoff: false,
        scrapCutoffOffset: 10,
        scrapCutoffMode: 'final', // 'final' | 'per-line'
    };
}

/**
 * Prepares a rotated variant of the part polygon shifted so its AABB min corner is at (0, 0).
 */
function buildRotatedVariant(basePoly, pivotX, pivotY, angleDeg) {
    const angleRad = angleDeg * DEG_TO_RAD;
    const rotated = transformPolygon(basePoly, { angleRad, pivotX, pivotY });
    const rawBounds = computePolygonBounds(rotated);
    const shiftX = -rawBounds.minX;
    const shiftY = -rawBounds.minY;
    const normPoly = translatePolygon(rotated, shiftX, shiftY);
    const bounds = computePolygonBounds(normPoly);

    return {
        angleDeg,
        angleRad,
        poly: normPoly,
        bounds,
        width: bounds.width,
        height: bounds.height,
        localShiftX: shiftX,
        localShiftY: shiftY,
    };
}

function makePlacementRecord(variant, worldMinX, worldMinY, lineIndex = 0) {
    return {
        x: worldMinX,
        y: worldMinY,
        width: variant.width,
        height: variant.height,
        angleDeg: variant.angleDeg,
        angleRad: variant.angleRad,
        localShiftX: variant.localShiftX,
        localShiftY: variant.localShiftY,
        lineIndex,
        poly: translatePolygon(variant.poly, worldMinX, worldMinY),
        bounds: {
            minX: worldMinX,
            maxX: worldMinX + variant.width,
            minY: worldMinY,
            maxY: worldMinY + variant.height,
        },
    };
}

function evaluateLayoutBounds(placements) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of placements) {
        if (p.bounds.minX < minX) minX = p.bounds.minX;
        if (p.bounds.maxX > maxX) maxX = p.bounds.maxX;
        if (p.bounds.minY < minY) minY = p.bounds.minY;
        if (p.bounds.maxY > maxY) maxY = p.bounds.maxY;
    }
    if (minX === Infinity) {
        return { minX: 0, maxX: 0, minY: 0, maxY: 0, width: 0, height: 0 };
    }
    return { minX, maxX, minY, maxY, width: maxX - minX, height: maxY - minY };
}

function scoreLayout(placements, axisPriority) {
    if (placements.length === 0) return -Infinity;
    const b = evaluateLayoutBounds(placements);
    // Primary objective: maximize number of placed parts.
    // Secondary objective: minimize used span along secondary axis (or minimal bounding area in compact mode).
    const secondaryPenalty =
        axisPriority === 'x'
            ? b.maxY * 1e-3 + b.maxX * 1e-6
            : axisPriority === 'y'
            ? b.maxX * 1e-3 + b.maxY * 1e-6
            : (b.width * b.height) * 1e-6 + (b.width + b.height) * 1e-4;
    return placements.length * 10000 - secondaryPenalty;
}

/**
 * Mode 1: Simple Footprint Grid Packing.
 */
function runFootprintNesting({ basePoly, pivotX, pivotY, usableW, usableH, marginX, marginY, spacing, axisPriority, rotationStepDeg, maxCount }) {
    const candidateAngles = rotationStepDeg === 0 || rotationStepDeg === 180 ? [0] : [0, 90];
    let bestPlacements = [];
    let bestScore = -Infinity;

    for (const angleDeg of candidateAngles) {
        const variant = buildRotatedVariant(basePoly, pivotX, pivotY, angleDeg);
        if (variant.width > usableW + 1e-4 || variant.height > usableH + 1e-4) continue;

        const pitchX = variant.width + spacing;
        const pitchY = variant.height + spacing;
        const maxCols = Math.max(0, Math.floor((usableW + spacing + 1e-6) / pitchX));
        const maxRows = Math.max(0, Math.floor((usableH + spacing + 1e-6) / pitchY));
        const totalCap = maxCols * maxRows;
        const limit = Math.min(totalCap, maxCount);
        if (limit === 0) continue;

        const placements = [];
        if (axisPriority === 'y') {
            for (let c = 0; c < maxCols && placements.length < limit; c++) {
                for (let r = 0; r < maxRows && placements.length < limit; r++) {
                    placements.push(makePlacementRecord(variant, marginX + c * pitchX, marginY + r * pitchY, c));
                }
            }
        } else if (axisPriority === 'none' && Number.isFinite(maxCount) && maxCount < totalCap) {
            // Compact square-like block for finite quantity
            const idealCols = Math.max(1, Math.min(maxCols, Math.ceil(Math.sqrt((limit * pitchY) / pitchX))));
            for (let r = 0; r < maxRows && placements.length < limit; r++) {
                for (let c = 0; c < idealCols && placements.length < limit; c++) {
                    placements.push(makePlacementRecord(variant, marginX + c * pitchX, marginY + r * pitchY, r));
                }
            }
        } else {
            for (let r = 0; r < maxRows && placements.length < limit; r++) {
                for (let c = 0; c < maxCols && placements.length < limit; c++) {
                    placements.push(makePlacementRecord(variant, marginX + c * pitchX, marginY + r * pitchY, r));
                }
            }
        }

        const sc = scoreLayout(placements, axisPriority);
        if (sc > bestScore) {
            bestScore = sc;
            bestPlacements = placements;
        }
    }

    return bestPlacements;
}

/**
 * Specialized hexagonal close-packing for circles:
 * - Compact cluster ('none'): greedy centroid-nearest hex lattice ("flower" cluster for 6-7 circles!)
 * - Axis X/Y ('x'/'y'): staggered hex rows/columns saving 13.4% material!
 */
function runCircleHexNesting({ basePoly, pivotX, pivotY, circleInfo, usableW, usableH, marginX, marginY, spacing, axisPriority, maxCount }) {
    const r = circleInfo.rx;
    const d = 2 * r + spacing;
    const hexStep = (d * Math.sqrt(3)) / 2;
    const variant = buildRotatedVariant(basePoly, pivotX, pivotY, 0);

    if (2 * r > usableW + 1e-4 || 2 * r > usableH + 1e-4) return [];

    if (axisPriority === 'none') {
        // Generate generous hex lattice centered around (0,0), pick most compact cluster
        const maxRings = Math.min(35, Math.ceil(Math.max(usableW, usableH) / Math.max(d, 1)) + 2);
        const lattice = [];
        for (let q = -maxRings; q <= maxRings; q++) {
            for (let s = -maxRings; s <= maxRings; s++) {
                const cx = d * (q + s * 0.5);
                const cy = hexStep * s;
                lattice.push({ cx, cy, distSq: cx * cx + cy * cy });
            }
        }
        lattice.sort((a, b) => a.distSq - b.distSq);

        // Greedily select lattice points that keep cluster within (usableW, usableH) & minimize distance to centroid
        const selected = [];
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        let sumX = 0, sumY = 0;

        // Start from center (0, 0)
        const pool = lattice.slice();
        while (selected.length < maxCount && pool.length > 0) {
            const centX = selected.length > 0 ? sumX / selected.length : 0;
            const centY = selected.length > 0 ? sumY / selected.length : 0;

            let bestIdx = -1;
            let bestMetric = Infinity;

            const searchLimit = Math.min(pool.length, 400);
            for (let i = 0; i < searchLimit; i++) {
                const cand = pool[i];
                const nMinX = Math.min(minX, cand.cx - r);
                const nMaxX = Math.max(maxX, cand.cx + r);
                const nMinY = Math.min(minY, cand.cy - r);
                const nMaxY = Math.max(maxY, cand.cy + r);
                if (nMaxX - nMinX > usableW + 1e-4 || nMaxY - nMinY > usableH + 1e-4) continue;

                const distC = Math.hypot(cand.cx - centX, cand.cy - centY);
                const area = (nMaxX - nMinX) * (nMaxY - nMinY);
                const metric = distC + area * 1e-4;
                if (metric < bestMetric) {
                    bestMetric = metric;
                    bestIdx = i;
                }
            }

            if (bestIdx === -1) break;
            const chosen = pool.splice(bestIdx, 1)[0];
            selected.push(chosen);
            minX = Math.min(minX, chosen.cx - r);
            maxX = Math.max(maxX, chosen.cx + r);
            minY = Math.min(minY, chosen.cy - r);
            maxY = Math.max(maxY, chosen.cy + r);
            sumX += chosen.cx;
            sumY += chosen.cy;
        }

        if (selected.length === 0) return [];
        const shiftX = marginX - minX;
        const shiftY = marginY - minY;
        return selected.map((pt) =>
            makePlacementRecord(variant, pt.cx + shiftX - r, pt.cy + shiftY - r, 0)
        );
    }

    // Staggered hexagonal rows (X) or columns (Y)
    const placements = [];
    if (axisPriority === 'x') {
        let row = 0;
        while (placements.length < maxCount) {
            const cy = marginY + r + row * hexStep;
            if (cy + r > marginY + usableH + 1e-4) break;
            const xOff = row % 2 === 1 ? d / 2 : 0;
            let col = 0;
            while (placements.length < maxCount) {
                const cx = marginX + r + xOff + col * d;
                if (cx + r > marginX + usableW + 1e-4) break;
                placements.push(makePlacementRecord(variant, cx - r, cy - r, row));
                col++;
            }
            row++;
        }
    } else {
        let col = 0;
        while (placements.length < maxCount) {
            const cx = marginX + r + col * hexStep;
            if (cx + r > marginX + usableW + 1e-4) break;
            const yOff = col % 2 === 1 ? d / 2 : 0;
            let row = 0;
            while (placements.length < maxCount) {
                const cy = marginY + r + yOff + row * d;
                if (cy + r > marginY + usableH + 1e-4) break;
                placements.push(makePlacementRecord(variant, cx - r, cy - r, col));
                row++;
            }
            col++;
        }
    }

    return placements;
}

/**
 * Paired Interlocking Strip Solver (for Mode 2 Puzzle & Mode 3 Common-Line on arbitrary polygons).
 * Discovers alternating flipped pairs (e.g. ▲ ▼ ▲ ▼) and exact tight row/column pitch via binary-search sliding!
 */
function runInterlockingStripNesting({
    basePoly,
    pivotX,
    pivotY,
    usableW,
    usableH,
    marginX,
    marginY,
    spacing,
    axisPriority,
    rotationStepDeg,
    maxCount,
}) {
    const primaryAngles = [];
    if (rotationStepDeg === 0) {
        primaryAngles.push(0);
    } else if (rotationStepDeg === 180) {
        primaryAngles.push(0, 90);
    } else {
        const step = Math.max(15, rotationStepDeg);
        for (let a = 0; a < 180; a += step) {
            primaryAngles.push(a);
        }
    }

    const pairsToTry = [];
    for (const a1 of primaryAngles) {
        pairsToTry.push([a1, a1]);
        if (rotationStepDeg > 0) {
            pairsToTry.push([a1, (a1 + 180) % 360]);
        }
    }

    let bestPlacements = [];
    let bestScore = -Infinity;

    for (const [degA, degB] of pairsToTry) {
        const varA = buildRotatedVariant(basePoly, pivotX, pivotY, degA);
        const varB = buildRotatedVariant(basePoly, pivotX, pivotY, degB);

        if (axisPriority === 'x' || axisPriority === 'none') {
            const stripH = Math.max(varA.height, varB.height);
            if (varA.width > usableW + 1e-4 || stripH > usableH + 1e-4) continue;

            // Slide B along +X against A
            const fixedA = [{ poly: varA.poly, bounds: varA.bounds }];
            const bOffsetX = findTightSlideOffset(fixedA, varB.poly, 1, 0, 0, varA.width + spacing, spacing, 16);

            // Slide next A2 along +X against [A, B]
            const polyB = translatePolygon(varB.poly, bOffsetX, 0);
            const boundsB = computePolygonBounds(polyB);
            const fixedAB = [
                { poly: varA.poly, bounds: varA.bounds },
                { poly: polyB, bounds: boundsB },
            ];
            const pairPitchX = findTightSlideOffset(
                fixedAB,
                varA.poly,
                1,
                0,
                Math.max(bOffsetX, 0.1),
                bOffsetX + varB.width + spacing,
                spacing,
                16
            );

            // Build prototype 1st row within usableW
            const rowProto = [];
            let k = 0;
            while (true) {
                const ax = k * pairPitchX;
                if (ax + varA.width > usableW + 1e-4) break;
                rowProto.push({ variant: varA, rx: ax, ry: 0 });
                const bx = ax + bOffsetX;
                if (bx + varB.width <= usableW + 1e-4) {
                    rowProto.push({ variant: varB, rx: bx, ry: 0 });
                }
                k++;
                if (rowProto.length >= maxCount || k > 500) break;
            }
            if (rowProto.length === 0) continue;

            // Test both unshifted rows (stagger=0) and honeycomb-staggered rows (stagger=bOffsetX/2 or pairPitchX/2)
            const staggerOptions = [0];
            if (bOffsetX > 1) staggerOptions.push(bOffsetX / 2);
            if (pairPitchX > 1 && Math.abs(pairPitchX / 2 - bOffsetX / 2) > 1) staggerOptions.push(pairPitchX / 2);

            const sampleCount = Math.min(rowProto.length, 4);
            const row0Fixed = rowProto.slice(0, sampleCount).map((item) => {
                const p = translatePolygon(item.variant.poly, item.rx, item.ry);
                return { poly: p, bounds: computePolygonBounds(p) };
            });

            let unshiftedRequiredY = stripH + spacing;
            for (const staggerX of staggerOptions) {
                const oddRowProto =
                    staggerX === 0
                        ? rowProto
                        : rowProto
                              .map((item) => ({ ...item, rx: item.rx + staggerX }))
                              .filter((item) => item.rx + item.variant.width <= usableW + 1e-4);
                if (oddRowProto.length === 0) continue;

                let requiredY = 0;
                const oddSample = Math.min(oddRowProto.length, 4);
                for (let m = 0; m < oddSample; m++) {
                    const item = oddRowProto[m];
                    const movedPoly = translatePolygon(item.variant.poly, item.rx, 0);
                    const tY = findTightSlideOffset(row0Fixed, movedPoly, 0, 1, 0, stripH + spacing, spacing, 14);
                    if (tY > requiredY) requiredY = tY;
                }
                if (staggerX === 0) {
                    unshiftedRequiredY = requiredY;
                }
                const rowPitchY = Math.max(requiredY, staggerX !== 0 ? unshiftedRequiredY / 2 : 0, 1e-3);

                // Fill sheet row by row (alternating even/odd stagger)
                const placements = [];
                let rowIdx = 0;
                while (placements.length < maxCount) {
                    const yBase = marginY + rowIdx * rowPitchY;
                    if (yBase + stripH > marginY + usableH + 1e-4) break;
                    const activeRow = rowIdx % 2 === 1 ? oddRowProto : rowProto;

                    for (const item of activeRow) {
                        if (placements.length >= maxCount) break;
                        placements.push(makePlacementRecord(item.variant, marginX + item.rx, yBase + item.ry, rowIdx));
                    }
                    rowIdx++;
                    if (rowIdx > 500) break;
                }

                const sc = scoreLayout(placements, axisPriority);
                if (sc > bestScore) {
                    bestScore = sc;
                    bestPlacements = placements;
                }
            }
        } else {
            // Axis Priority === 'y' (column by column)
            const stripW = Math.max(varA.width, varB.width);
            if (stripW > usableW + 1e-4 || varA.height > usableH + 1e-4) continue;

            const fixedA = [{ poly: varA.poly, bounds: varA.bounds }];
            const bOffsetY = findTightSlideOffset(fixedA, varB.poly, 0, 1, 0, varA.height + spacing, spacing, 16);

            const polyB = translatePolygon(varB.poly, 0, bOffsetY);
            const boundsB = computePolygonBounds(polyB);
            const fixedAB = [
                { poly: varA.poly, bounds: varA.bounds },
                { poly: polyB, bounds: boundsB },
            ];
            const pairPitchY = findTightSlideOffset(
                fixedAB,
                varA.poly,
                0,
                1,
                Math.max(bOffsetY, 0.1),
                bOffsetY + varB.height + spacing,
                spacing,
                16
            );

            const colProto = [];
            let k = 0;
            while (true) {
                const ay = k * pairPitchY;
                if (ay + varA.height > usableH + 1e-4) break;
                colProto.push({ variant: varA, rx: 0, ry: ay });
                const by = ay + bOffsetY;
                if (by + varB.height <= usableH + 1e-4) {
                    colProto.push({ variant: varB, rx: 0, ry: by });
                }
                k++;
                if (colProto.length >= maxCount || k > 500) break;
            }
            if (colProto.length === 0) continue;

            const staggerOptions = [0];
            if (bOffsetY > 1) staggerOptions.push(bOffsetY / 2);
            if (pairPitchY > 1 && Math.abs(pairPitchY / 2 - bOffsetY / 2) > 1) staggerOptions.push(pairPitchY / 2);

            const sampleCount = Math.min(colProto.length, 4);
            const col0Fixed = colProto.slice(0, sampleCount).map((item) => {
                const p = translatePolygon(item.variant.poly, item.rx, item.ry);
                return { poly: p, bounds: computePolygonBounds(p) };
            });

            let unshiftedRequiredX = stripW + spacing;
            for (const staggerY of staggerOptions) {
                const oddColProto =
                    staggerY === 0
                        ? colProto
                        : colProto
                              .map((item) => ({ ...item, ry: item.ry + staggerY }))
                              .filter((item) => item.ry + item.variant.height <= usableH + 1e-4);
                if (oddColProto.length === 0) continue;

                let requiredX = 0;
                const oddSample = Math.min(oddColProto.length, 4);
                for (let m = 0; m < oddSample; m++) {
                    const item = oddColProto[m];
                    const movedPoly = translatePolygon(item.variant.poly, 0, item.ry);
                    const tX = findTightSlideOffset(col0Fixed, movedPoly, 1, 0, 0, stripW + spacing, spacing, 14);
                    if (tX > requiredX) requiredX = tX;
                }
                if (staggerY === 0) {
                    unshiftedRequiredX = requiredX;
                }
                const colPitchX = Math.max(requiredX, staggerY !== 0 ? unshiftedRequiredX / 2 : 0, 1e-3);

                const placements = [];
                let colIdx = 0;
                while (placements.length < maxCount) {
                    const xBase = marginX + colIdx * colPitchX;
                    if (xBase + stripW > marginX + usableW + 1e-4) break;
                    const activeCol = colIdx % 2 === 1 ? oddColProto : colProto;

                    for (const item of activeCol) {
                        if (placements.length >= maxCount) break;
                        placements.push(makePlacementRecord(item.variant, xBase + item.rx, marginY + item.ry, colIdx));
                    }
                    colIdx++;
                    if (colIdx > 500) break;
                }

                const sc = scoreLayout(placements, axisPriority);
                if (sc > bestScore) {
                    bestScore = sc;
                    bestPlacements = placements;
                }
            }
        }
    }

    return bestPlacements;
}

/**
 * True-shape Compact Cluster Solver (when BOTH X and Y axis priorities are OFF) for general polygons.
 * Slides each new shape radially inward toward the cluster centroid to form a tight puzzle clump.
 */
function runCompactClusterNesting({
    basePoly,
    pivotX,
    pivotY,
    usableW,
    usableH,
    marginX,
    marginY,
    spacing,
    rotationStepDeg,
    maxCount,
}) {
    const angles =
        rotationStepDeg === 0
            ? [0]
            : rotationStepDeg === 180
            ? [0, 180]
            : rotationStepDeg === 90
            ? [0, 90, 180, 270]
            : [0, 45, 90, 135, 180, 225, 270, 315];

    const variants = angles.map((deg) => buildRotatedVariant(basePoly, pivotX, pivotY, deg));
    const v0 = variants[0];
    if (v0.width > usableW + 1e-4 || v0.height > usableH + 1e-4) return [];

    // Cap radial cluster search at 36 parts for responsiveness; for full-sheet high counts fall back/compare with strip
    const clusterTarget = Math.min(maxCount, 36);
    const placed = [makePlacementRecord(v0, 0, 0, 0)];
    const radialDirs = [];
    const dirCount = 16;
    for (let i = 0; i < dirCount; i++) {
        const a = (i / dirCount) * Math.PI * 2;
        radialDirs.push({ x: Math.cos(a), y: Math.sin(a) });
    }

    for (let step = 1; step < clusterTarget; step++) {
        const curBounds = evaluateLayoutBounds(placed);
        const cx = (curBounds.minX + curBounds.maxX) / 2;
        const cy = (curBounds.minY + curBounds.maxY) / 2;
        const maxSpan = Math.hypot(curBounds.width, curBounds.height) + Math.max(v0.width, v0.height) + spacing * 2;

        let bestCand = null;
        let bestMetric = Infinity;

        for (const variant of variants) {
            // Center variant at cluster centroid before sliding outward along radial dir
            const baseX = cx - variant.width / 2;
            const baseY = cy - variant.height / 2;
            const centeredPoly = translatePolygon(variant.poly, baseX, baseY);

            for (const dir of radialDirs) {
                const t = findTightSlideOffset(placed, centeredPoly, dir.x, dir.y, 0, maxSpan, spacing, 14);
                const wx = baseX + dir.x * t;
                const wy = baseY + dir.y * t;

                const nMinX = Math.min(curBounds.minX, wx);
                const nMaxX = Math.max(curBounds.maxX, wx + variant.width);
                const nMinY = Math.min(curBounds.minY, wy);
                const nMaxY = Math.max(curBounds.maxY, wy + variant.height);
                const nW = nMaxX - nMinX;
                const nH = nMaxY - nMinY;

                if (nW > usableW + 1e-4 || nH > usableH + 1e-4) continue;

                const metric = nW * nH + (nW + nH) * 20 + t * 5;
                if (metric < bestMetric) {
                    bestMetric = metric;
                    bestCand = { variant, wx, wy };
                }
            }
        }

        if (!bestCand) break;
        placed.push(makePlacementRecord(bestCand.variant, bestCand.wx, bestCand.wy, 0));
    }

    // Shift cluster so its min corner sits cleanly at (marginX, marginY)
    const finalB = evaluateLayoutBounds(placed);
    const shiftX = marginX - finalB.minX;
    const shiftY = marginY - finalB.minY;

    return placed.map((p) => {
        const variant = variants.find((v) => v.angleDeg === p.angleDeg) || v0;
        return makePlacementRecord(variant, p.x + shiftX, p.y + shiftY, 0);
    });
}

/**
 * Tangent Row / Column layout for Circles or Ellipses in Common-Line Wave mode.
 */
function runTangentCircleEllipseLineLayout({ basePoly, pivotX, pivotY, circleInfo, usableW, usableH, marginX, marginY, axisPriority, maxCount }) {
    const rx = circleInfo.rx;
    const ry = circleInfo.ry;
    const dx = 2 * rx;
    const dy = 2 * ry;
    const variant = buildRotatedVariant(basePoly, pivotX, pivotY, 0);

    if (dx > usableW + 1e-4 || dy > usableH + 1e-4) {
        return { placements: [], linesOfCenters: [] };
    }

    const placements = [];
    const linesOfCenters = [];

    if (axisPriority === 'y') {
        const cols = Math.floor((usableW + 1e-6) / dx);
        const rows = Math.floor((usableH + 1e-6) / dy);
        for (let c = 0; c < cols && placements.length < maxCount; c++) {
            const colCenters = [];
            for (let r = 0; r < rows && placements.length < maxCount; r++) {
                const wx = marginX + c * dx;
                const wy = marginY + r * dy;
                placements.push(makePlacementRecord(variant, wx, wy, c));
                colCenters.push({ cx: wx + rx, cy: wy + ry });
            }
            if (colCenters.length > 0) linesOfCenters.push(colCenters);
        }
    } else {
        const cols = Math.floor((usableW + 1e-6) / dx);
        const rows = Math.floor((usableH + 1e-6) / dy);
        for (let r = 0; r < rows && placements.length < maxCount; r++) {
            const rowCenters = [];
            for (let c = 0; c < cols && placements.length < maxCount; c++) {
                const wx = marginX + c * dx;
                const wy = marginY + r * dy;
                placements.push(makePlacementRecord(variant, wx, wy, r));
                rowCenters.push({ cx: wx + rx, cy: wy + ry });
            }
            if (rowCenters.length > 0) linesOfCenters.push(rowCenters);
        }
    }

    return { placements, linesOfCenters };
}

/**
 * Builds Scrap Cutoff ("Remnant Trim") full-width or full-length straight cut lines.
 */
function buildScrapCutoffContours({ placements, sheet, axisPriority, offset, cutoffMode, stockTopZ }) {
    if (!placements || placements.length === 0) return { contours: [], lines: [] };
    const off = Math.max(0, Number(offset) || 0);
    const cutLines = [];
    const cutContours = [];

    const cutVertical = axisPriority === 'y';

    if (cutoffMode === 'per-line') {
        // Group placements by lineIndex and emit a cutoff after each distinct filled row/col
        const byLine = new Map();
        for (const p of placements) {
            const idx = p.lineIndex ?? 0;
            if (!byLine.has(idx)) byLine.set(idx, { maxX: -Infinity, maxY: -Infinity });
            const entry = byLine.get(idx);
            if (p.bounds.maxX > entry.maxX) entry.maxX = p.bounds.maxX;
            if (p.bounds.maxY > entry.maxY) entry.maxY = p.bounds.maxY;
        }

        const sortedIndices = Array.from(byLine.keys()).sort((a, b) => a - b);
        for (const idx of sortedIndices) {
            const b = byLine.get(idx);
            if (cutVertical) {
                const cutX = b.maxX + off;
                if (cutX < sheet.width - 0.5) {
                    cutLines.push({ x1: cutX, y1: 0, x2: cutX, y2: sheet.length, axis: 'y', pos: cutX });
                }
            } else {
                const cutY = b.maxY + off;
                if (cutY < sheet.length - 0.5) {
                    cutLines.push({ x1: 0, y1: cutY, x2: sheet.width, y2: cutY, axis: 'x', pos: cutY });
                }
            }
        }
    } else {
        const used = evaluateLayoutBounds(placements);
        if (cutVertical) {
            const cutX = used.maxX + off;
            if (cutX < sheet.width - 0.5) {
                cutLines.push({ x1: cutX, y1: 0, x2: cutX, y2: sheet.length, axis: 'y', pos: cutX });
            }
        } else {
            const cutY = used.maxY + off;
            if (cutY < sheet.length - 0.5) {
                cutLines.push({ x1: 0, y1: cutY, x2: sheet.width, y2: cutY, axis: 'x', pos: cutY });
            }
        }
    }

    // Deduplicate cutoff lines that are too close to each other
    const uniqueLines = [];
    for (const l of cutLines) {
        if (!uniqueLines.some((u) => Math.abs(u.pos - l.pos) < 0.5)) {
            uniqueLines.push(l);
        }
    }

    uniqueLines.forEach((l, i) => {
        const start = { x: l.x1, y: l.y1 };
        const end = { x: l.x2, y: l.y2 };
        cutContours.push({
            id: `scrap-cutoff-${i + 1}`,
            name: `Scrap Cutoff ${i + 1}`,
            closed: false,
            isScrapCutoff: true,
            segments: [
                {
                    type: 'line',
                    start,
                    end,
                    cutDepth: stockTopZ,
                    targetZ: 0,
                    length: Math.hypot(end.x - start.x, end.y - start.y),
                },
            ],
        });
    });

    return { contours: cutContours, lines: uniqueLines };
}

/**
 * Main Nesting Entry Point.
 *
 * @param {Array} sourceCurves - Curves from DXF CAM or Shape Generator (with depthOverrides preserved)
 * @param {{ width: number, length: number, stockTopZ?: number }} sheet
 * @param {object} [options] - Merged with createDefaultNestingOptions()
 */
export function runNesting(sourceCurves, sheet, options = {}) {
    const opts = { ...createDefaultNestingOptions(), ...options };
    const enabledCurves = (sourceCurves || []).filter((c) => c.enabled !== false && c.segments.length > 0);

    const stockTopZ = sheet.stockTopZ ?? 16;
    const globalDepth = opts.globalDepth ?? stockTopZ;

    if (enabledCurves.length === 0) {
        return {
            placements: [],
            outputContours: [],
            scrapCutLines: [],
            mode: opts.mode,
            axisPriority: opts.axisPriority,
            waveActive: false,
            stats: {
                placedCount: 0,
                utilizationPercent: 0,
                usedWidth: 0,
                usedHeight: 0,
                remnantWidth: sheet.width,
                remnantLength: sheet.length,
                originalCutLength: 0,
                optimizedCutLength: 0,
                savedCutLength: 0,
                savedSegments: 0,
            },
        };
    }

    const basePoly = extractPartOuterPolygon(enabledCurves, 28);
    const baseBounds = computePolygonBounds(basePoly);
    const pivotX = baseBounds.centerX;
    const pivotY = baseBounds.centerY;
    const partArea = Math.abs(polygonSignedArea(basePoly)) || baseBounds.width * baseBounds.height;

    const marginX = Math.max(0, Number(opts.marginX) || 0);
    const marginY = Math.max(0, Number(opts.marginY) || 0);
    const usableW = Math.max(0, sheet.width - marginX * 2);
    const usableH = Math.max(0, sheet.length - marginY * 2);
    const maxCount = opts.fillSheet ? Infinity : Math.max(1, Math.floor(Number(opts.targetCount) || 1));

    const effectiveSpacing = opts.mode === 'common-line' ? 0 : Math.max(0, Number(opts.spacing) || 0);
    const circleInfo = detectCircleOrEllipsePart(enabledCurves);

    let placements = [];
    let waveLinesOfCenters = null;
    let waveActive = false;

    if (opts.mode === 'footprint') {
        placements = runFootprintNesting({
            basePoly,
            pivotX,
            pivotY,
            usableW,
            usableH,
            marginX,
            marginY,
            spacing: effectiveSpacing,
            axisPriority: opts.axisPriority,
            rotationStepDeg: opts.rotationStepDeg,
            maxCount,
        });
    } else if (opts.mode === 'common-line' && circleInfo && opts.axisPriority !== 'none') {
        // Tangent circle/ellipse row or column wave!
        const res = runTangentCircleEllipseLineLayout({
            basePoly,
            pivotX,
            pivotY,
            circleInfo,
            usableW,
            usableH,
            marginX,
            marginY,
            axisPriority: opts.axisPriority,
            maxCount,
        });
        placements = res.placements;
        waveLinesOfCenters = res.linesOfCenters;
        waveActive = placements.length >= 2;
    } else {
        // Mode 2 ('puzzle') OR Mode 3 ('common-line' on polygons / compact circle flower)
        if (circleInfo && circleInfo.kind === 'circle') {
            placements = runCircleHexNesting({
                basePoly,
                pivotX,
                pivotY,
                circleInfo,
                usableW,
                usableH,
                marginX,
                marginY,
                spacing: effectiveSpacing,
                axisPriority: opts.axisPriority,
                maxCount,
            });
        } else if (opts.axisPriority === 'none') {
            const clusterPlacements = runCompactClusterNesting({
                basePoly,
                pivotX,
                pivotY,
                usableW,
                usableH,
                marginX,
                marginY,
                spacing: effectiveSpacing,
                rotationStepDeg: opts.rotationStepDeg,
                maxCount,
            });
            const stripPlacements = runInterlockingStripNesting({
                basePoly,
                pivotX,
                pivotY,
                usableW,
                usableH,
                marginX,
                marginY,
                spacing: effectiveSpacing,
                axisPriority: 'none',
                rotationStepDeg: opts.rotationStepDeg,
                maxCount,
            });
            placements =
                scoreLayout(clusterPlacements, 'none') >= scoreLayout(stripPlacements, 'none')
                    ? clusterPlacements
                    : stripPlacements;
        } else {
            placements = runInterlockingStripNesting({
                basePoly,
                pivotX,
                pivotY,
                usableW,
                usableH,
                marginX,
                marginY,
                spacing: effectiveSpacing,
                axisPriority: opts.axisPriority,
                rotationStepDeg: opts.rotationStepDeg,
                maxCount,
            });
        }
    }

    // Build output contours ready for tangential-blade-vergano postprocessor!
    let outputContours = [];
    let originalCutLength = 0;
    let optimizedCutLength = 0;
    let savedCutLength = 0;
    let savedSegments = 0;

    if (waveActive && waveLinesOfCenters) {
        const firstCurve = enabledCurves[0];
        const cutDepth = resolveSegmentCutDepth(firstCurve, firstCurve.segments[0], globalDepth);
        const targetZ = cutDepthToTargetZ(cutDepth, stockTopZ);

        outputContours = buildTangentWaveContours(waveLinesOfCenters, circleInfo, {
            axis: opts.axisPriority,
            targetZ,
            cutDepth,
        });

        const totalLen = outputContours.reduce(
            (sum, c) => sum + c.segments.reduce((s2, seg) => s2 + computePrimitiveLength(seg), 0),
            0
        );
        originalCutLength = totalLen;
        optimizedCutLength = totalLen;
        // Wave eliminates lifts between adjacent circles in each row/column!
        savedSegments = Math.max(0, placements.length - waveLinesOfCenters.length);
    } else {
        const allPrepared = [];
        placements.forEach((p, idx) => {
            const dx = p.x + p.localShiftX - pivotX;
            const dy = p.y + p.localShiftY - pivotY;
            const transformed = transformCurves(
                enabledCurves,
                { dx, dy, angleRad: p.angleRad, pivotX, pivotY },
                idx
            );
            const prepared = prepareContoursForPostProcessor(transformed, {
                stockTopZ,
                globalDepth,
                offsetX: 0,
                offsetY: 0,
            });
            allPrepared.push(...prepared);
        });

        if (opts.mode === 'common-line' && allPrepared.length > 0) {
            const deduped = deduplicateCommonLines(allPrepared);
            outputContours = deduped.contours;
            originalCutLength = deduped.stats.originalCutLength;
            optimizedCutLength = deduped.stats.optimizedCutLength;
            savedCutLength = deduped.stats.savedCutLength;
            savedSegments = deduped.stats.savedSegments;
        } else {
            outputContours = allPrepared;
            originalCutLength = allPrepared.reduce(
                (sum, c) => sum + c.segments.reduce((s2, seg) => s2 + computePrimitiveLength(seg), 0),
                0
            );
            optimizedCutLength = originalCutLength;
        }
    }

    // Optional Scrap Cutoff ("Remnant Trim")
    let scrapCutLines = [];
    if (opts.enableScrapCutoff && placements.length > 0) {
        const cutoff = buildScrapCutoffContours({
            placements,
            sheet,
            axisPriority: opts.axisPriority,
            offset: opts.scrapCutoffOffset,
            cutoffMode: opts.scrapCutoffMode,
            stockTopZ,
        });
        scrapCutLines = cutoff.lines;
        outputContours.push(...cutoff.contours);
    }

    // Statistics & clean remnant calculation
    const usedBounds = evaluateLayoutBounds(placements);
    const sheetArea = Math.max(1, sheet.width * sheet.length);
    const utilizationPercent = Math.min(100, ((placements.length * partArea) / sheetArea) * 100);

    let remnantWidth = sheet.width;
    let remnantLength = sheet.length;
    if (placements.length > 0) {
        const cutOffPad = opts.enableScrapCutoff ? Math.max(0, Number(opts.scrapCutoffOffset) || 0) : 0;
        if (opts.axisPriority === 'y') {
            remnantWidth = Math.max(0, sheet.width - (usedBounds.maxX + cutOffPad));
            remnantLength = sheet.length;
        } else {
            remnantWidth = sheet.width;
            remnantLength = Math.max(0, sheet.length - (usedBounds.maxY + cutOffPad));
        }
    }

    return {
        placements,
        outputContours,
        scrapCutLines,
        mode: opts.mode,
        axisPriority: opts.axisPriority,
        waveActive,
        usedBounds,
        stats: {
            placedCount: placements.length,
            utilizationPercent,
            usedWidth: usedBounds.width,
            usedHeight: usedBounds.height,
            remnantWidth,
            remnantLength,
            originalCutLength,
            optimizedCutLength,
            savedCutLength,
            savedSegments,
            scrapCutoffCount: scrapCutLines.length,
        },
    };
}
