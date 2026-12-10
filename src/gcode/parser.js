/**
 * Pure G-code parser for TwinCAT Tangential Knife toolpaths.
 * Converts raw G-code text + machine/knife options into a structured model
 * ready for 3D rendering and UI statistics, with zero DOM or Three.js dependencies.
 */
import {
    MOVE_CATEGORIES,
    classifyMove,
    computeContactLength,
    isAirMove,
} from './classifier.js';

const MOTION_REGEX = /\bG0?([0-3])\b/;
const X_REGEX = /X([-+]?[0-9]*\.?[0-9]+)/;
const Y_REGEX = /Y([-+]?[0-9]*\.?[0-9]+)/;
const Z_REGEX = /Z([-+]?[0-9]*\.?[0-9]+)/;
const Q_REGEX = /Q1=([-+]?[0-9]*\.?[0-9]+)/;
const F_REGEX = /F([-+]?[0-9]*\.?[0-9]+)/;
const I_REGEX = /I([-+]?[0-9]*\.?[0-9]+)/;
const J_REGEX = /J([-+]?[0-9]*\.?[0-9]+)/;

/**
 * Computes polyline positions (flat array [x0,y0,z0, x1,y1,z1, ...]) for a G02/G03 arc.
 */
export function sampleArcPositions({ prevX, prevY, prevZ, curX, curY, curZ, I, J, motionMode, segments = 20 }) {
    const centerX = prevX + I;
    const centerY = prevY + J;
    const radius = Math.hypot(I, J);
    const startAngle = Math.atan2(prevY - centerY, prevX - centerX);
    let endAngle = Math.atan2(curY - centerY, curX - centerX);
    const isClockwise = motionMode === 'G02';

    if (isClockwise && endAngle >= startAngle) endAngle -= 2 * Math.PI;
    if (!isClockwise && endAngle <= startAngle) endAngle += 2 * Math.PI;

    const positions = [];
    for (let s = 0; s <= segments; s++) {
        const alpha = s / segments;
        const angle = startAngle + alpha * (endAngle - startAngle);
        positions.push(
            centerX + Math.cos(angle) * radius,
            centerY + Math.sin(angle) * radius,
            prevZ + alpha * (curZ - prevZ)
        );
    }
    return positions;
}

/**
 * Parses G-code text into a structured representation.
 *
 * @param {string} gcode - Raw G-code string
 * @param {object} [options]
 * @param {number} [options.airThreshold=16] - Panel height / Z cutoff
 * @param {number} [options.knifeHeight=25]
 * @param {number} [options.knifeTipWidth=1]
 * @param {number} [options.knifeMaxWidth=6]
 */
export function parseGCodeText(gcode, options = {}) {
    const airThreshold = options.airThreshold ?? 16;
    const knifeHeight = options.knifeHeight ?? 25;
    const knifeTipWidth = options.knifeTipWidth ?? 1;
    const knifeMaxWidth = options.knifeMaxWidth ?? 6;

    const contactLength = computeContactLength({
        materialThickness: airThreshold,
        knifeHeight,
        knifeTipWidth,
        knifeMaxWidth,
    });

    const lines = gcode.split('\n');
    const totalLines = lines.length;

    const feedSets = {};
    for (const cat of MOVE_CATEGORIES) {
        feedSets[cat] = new Set();
    }

    const segments = [];
    const qVectors = [];
    const qRotations = [];

    let curX = 0;
    let curY = 0;
    let curZ = 0;
    let curQ = 0;
    let curF = 1000;
    let motionMode = 'G01';

    let minF = Infinity;
    let maxF = -Infinity;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    let pointsCount = 0;
    let rotations = 0;

    for (let i = 0; i < lines.length; i++) {
        const originalLine = lines[i].trim();
        const line = originalLine.toUpperCase();
        if (line === '' || line.startsWith('(') || line.startsWith(';')) continue;

        const motionMatch = line.match(MOTION_REGEX);
        if (motionMatch) {
            motionMode = `G0${motionMatch[1]}`;
        }

        const prevX = curX;
        const prevY = curY;
        const prevZ = curZ;
        const prevQ = curQ;

        const xMatch = line.match(X_REGEX);
        const yMatch = line.match(Y_REGEX);
        const zMatch = line.match(Z_REGEX);
        const qMatch = line.match(Q_REGEX);
        const fMatch = line.match(F_REGEX);
        const iMatch = line.match(I_REGEX);
        const jMatch = line.match(J_REGEX);

        if (xMatch) curX = parseFloat(xMatch[1]);
        if (yMatch) curY = parseFloat(yMatch[1]);
        if (zMatch) curZ = parseFloat(zMatch[1]);
        if (fMatch) curF = parseFloat(fMatch[1]);

        const isQLine = !!qMatch && !xMatch && !yMatch && isAirMove(curZ, curZ, airThreshold);

        if (isQLine) {
            feedSets.Q.add(`${curF}|${curZ}`);
        }

        if (qMatch) {
            curQ = parseFloat(qMatch[1]);
            rotations++;

            const arrowCategory = classifyMove({
                prevX,
                prevY,
                prevZ,
                curX,
                curY,
                curZ,
                motionMode,
                isQLine,
                airThreshold,
                contactLength,
            });
            const arrowGroupKey = `${arrowCategory}_${curF}_${curZ}`;
            const rad = (curQ + 90) * (Math.PI / 180);

            qVectors.push({
                lineIndex: i,
                origin: [curX, curY, curZ],
                dir: [Math.cos(rad), Math.sin(rad), 0],
                angleDeg: curQ,
                groupKey: arrowGroupKey,
            });

            if (prevQ !== curQ && Math.max(prevZ, curZ) > airThreshold) {
                const radStart = (prevQ + 90) * (Math.PI / 180);
                const radEnd = (curQ + 90) * (Math.PI / 180);
                qRotations.push({
                    lineIndex: i,
                    center: [curX, curY, curZ],
                    radStart,
                    radEnd,
                    prevQ,
                    curQ,
                    groupKey: arrowGroupKey,
                });
            }
        }

        minX = Math.min(minX, curX);
        maxX = Math.max(maxX, curX);
        minY = Math.min(minY, curY);
        maxY = Math.max(maxY, curY);
        minZ = Math.min(minZ, curZ);
        maxZ = Math.max(maxZ, curZ);

        const changedX = prevX !== curX;
        const changedY = prevY !== curY;
        const changedZ = prevZ !== curZ;
        const hasMovement = changedX || changedY || changedZ;

        const category = classifyMove({
            prevX,
            prevY,
            prevZ,
            curX,
            curY,
            curZ,
            motionMode,
            isQLine,
            airThreshold,
            contactLength,
        });

        if (motionMode !== 'G00') {
            minF = Math.min(minF, curF);
            maxF = Math.max(maxF, curF);
            if (!isQLine && hasMovement) {
                feedSets[category].add(`${curF}|${curZ}`);
            }
        } else if (hasMovement) {
            feedSets.AIR.add(`${curF}|${curZ}`);
        }

        const groupKey = `${category}_${curF}_${curZ}`;

        if (hasMovement) {
            let positions;
            if (motionMode === 'G02' || motionMode === 'G03') {
                const I = iMatch ? parseFloat(iMatch[1]) : 0;
                const J = jMatch ? parseFloat(jMatch[1]) : 0;
                positions = sampleArcPositions({
                    prevX,
                    prevY,
                    prevZ,
                    curX,
                    curY,
                    curZ,
                    I,
                    J,
                    motionMode,
                });
            } else {
                positions = [prevX, prevY, prevZ, curX, curY, curZ];
            }

            segments.push({
                lineIndex: i,
                category,
                groupKey,
                feed: curF,
                z: curZ,
                motionMode,
                positions,
            });
            pointsCount++;
        }
    }

    if (minF === Infinity) {
        minF = 0;
        maxF = 1000;
        feedSets.FEED_XY.add('1000|0');
    }

    // Build sorted feedGroups metadata per category
    const feedGroups = [];
    for (const category of MOVE_CATEGORIES) {
        const set = feedSets[category];
        if (set.size === 0) continue;

        const sorted = Array.from(set).sort((a, b) => {
            const [fA, zA] = a.split('|').map(Number);
            const [fB, zB] = b.split('|').map(Number);
            if (fA !== fB) return fA - fB;
            return zA - zB;
        });

        const items = sorted.map((val) => {
            const [fVal, zVal] = val.split('|');
            return {
                category,
                feed: fVal,
                z: zVal,
                groupKey: `${category}_${fVal}_${zVal}`,
                label: `F${fVal}-Z${zVal}`,
            };
        });

        feedGroups.push({ category, items });
    }

    const hasBounds = minX !== Infinity;
    const bounds = hasBounds
        ? {
              minX,
              maxX,
              minY,
              maxY,
              minZ,
              maxZ,
              center: [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2],
              defaultDistance: Math.max(maxX - minX, maxY - minY, 50) * 1.5,
          }
        : null;

    return {
        lines,
        totalLines,
        contactLength,
        segments,
        qVectors,
        qRotations,
        feedGroups,
        bounds,
        stats: {
            pointsCount,
            rotations,
            minF,
            maxF,
            minX: hasBounds ? minX : 0,
            maxX: hasBounds ? maxX : 0,
            minY: hasBounds ? minY : 0,
            maxY: hasBounds ? maxY : 0,
            minZ: hasBounds ? minZ : 0,
            maxZ: hasBounds ? maxZ : 0,
        },
    };
}
