/**
 * Pure move classification and color/category metadata for tangential knife G-code.
 * No DOM or Three.js dependencies.
 */

export const MOVE_CATEGORIES = [
    'FEED_XY',
    'SHORT_SEGMENTS',
    'PLUNGE',
    'LIFT',
    'AIR',
    'Q',
];

export const CATEGORY_COLORS = {
    PLUNGE: 0xff3333,
    LIFT: 0x33ff33,
    AIR: 0xffa500,
    FEED_XY: 0x3399ff,
    SHORT_SEGMENTS: 0xff0000,
    Q: 0xaa33aa,
};

export function getCategoryHexColor(category) {
    return CATEGORY_COLORS[category] ?? 0xaa33aa;
}

export function getCategoryCssColor(category) {
    const hex = getCategoryHexColor(category).toString(16).padStart(6, '0');
    return `#${hex}`;
}

export function getCategoryLabel(category) {
    return category === 'SHORT_SEGMENTS'
        ? 'Move Type - FEED_XY (Too Short):'
        : `Move Type - ${category}:`;
}

export function isAirMove(zStart, zEnd, airThreshold) {
    return Math.max(zStart, zEnd) > airThreshold;
}

/**
 * Computes effective blade contact length in the material based on
 * panel thickness (airThreshold) and knife geometry.
 */
export function computeContactLength({ materialThickness, knifeHeight, knifeTipWidth, knifeMaxWidth }) {
    const effectiveDepth = Math.min(materialThickness, knifeHeight);
    return knifeTipWidth + ((knifeMaxWidth - knifeTipWidth) / knifeHeight) * effectiveDepth;
}

/**
 * Classifies a single G-code move into one of MOVE_CATEGORIES.
 */
export function classifyMove({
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
}) {
    if (isQLine) return 'Q';

    const changedX = prevX !== curX;
    const changedY = prevY !== curY;
    const changedZ = prevZ !== curZ;
    const hasMovement = changedX || changedY || changedZ;

    if (!hasMovement) return 'FEED_XY';
    if (changedZ && curZ < prevZ) return 'PLUNGE';
    if (changedZ && curZ > prevZ) return 'LIFT';
    if (isAirMove(prevZ, curZ, airThreshold) || motionMode === 'G00') return 'AIR';

    const segmentLen = Math.hypot(curX - prevX, curY - prevY);
    return segmentLen < contactLength ? 'SHORT_SEGMENTS' : 'FEED_XY';
}
