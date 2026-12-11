/**
 * Pure JavaScript port of `tangential-blade-vergano.cps` (TwinCAT Q1= Tangential Rotary Blade).
 * Preserves ALL 20 postprocessor parameters + linearization tolerance + stock/retract heights.
 * Generates TwinCAT .nc G-code matching the exact format of `Lesa2-BackPanel.nc`.
 *
 * Zero DOM or Three.js dependencies.
 */

const KNIFE_OFFSET_RAD = -Math.PI / 2.0;
const TWO_PI = Math.PI * 2;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/**
 * Default values matching `tangential-blade-vergano.cps`.
 */
export function createDefaultPostProcessorParams() {
    return {
        // --- GENERAL SPEEDS ---
        plungeFeedrate: 400,
        liftFeedrate: 600,
        rotationFeedrate: 72000,
        highFeedrate: 7200,

        // --- ARC RADIUS MODULATION (2ND STAGE) ---
        safeArcRadius: 30.0,
        difficultArcRadius: 10.0,
        safeArcSpeedPercent: 90,
        difficultArcSpeedPercent: 33,

        // --- ARC LINEARIZATION RANGE ---
        enableArcLinearization: false,
        minArcRadiusRange: 1.0,
        maxArcRadiusRange: 5.0,
        linearizationTolerance: 0.05,

        // --- OPERATION AT TOP ---
        speedAtTop: 4800,
        arcFeedPercentTop: 90,
        liftAtCornerTop: 60,
        minLinearRadiusTop: 1.0,

        // --- OPERATION AT BOTTOM ---
        speedAtBottom: 3000,
        arcFeedPercentBottom: 50,
        liftAtCornerBottom: 30,
        minLinearRadiusBottom: 6.0,

        // --- KNIFE DIMENSIONS ---
        knifeHeight: 25.0,
        knifeWidthTop: 6.0,
        knifeWidthBottom: 1.0,

        // --- CAM HEIGHTS ---
        retractClearance: 4.0,
    };
}

/**
 * Declarative schema of all CPS parameter groups for UI generation & validation.
 */
export const POST_PROCESSOR_GROUPS = [
    {
        id: 'general-speeds',
        title: 'General Speeds',
        params: [
            {
                key: 'plungeFeedrate',
                title: 'Plunge Z Feedrate',
                description: 'Feedrate for lowering and plunging the blade along the Z axis (mm/min).',
                type: 'number',
                unit: 'mm/min',
                min: 1,
                step: 10,
            },
            {
                key: 'liftFeedrate',
                title: 'Lift Z Feedrate',
                description: 'Feedrate for lifting and retracting the blade along the Z axis (mm/min).',
                type: 'number',
                unit: 'mm/min',
                min: 1,
                step: 10,
            },
            {
                key: 'rotationFeedrate',
                title: 'Rotation Q Feedrate',
                description: 'Rotation speed of the Q1 axis when rotating in the air above a corner (deg/min).',
                type: 'number',
                unit: 'deg/min',
                min: 1,
                step: 1000,
            },
            {
                key: 'highFeedrate',
                title: 'XY Feedrate Above Material',
                description: 'Feedrate for rapid moves in the air between contours (mm/min).',
                type: 'number',
                unit: 'mm/min',
                min: 1,
                step: 100,
            },
        ],
    },
    {
        id: 'operation-top',
        title: 'Operation at Top',
        params: [
            {
                key: 'speedAtTop',
                title: 'Feed at Top',
                description: 'Cutting feedrate at top surface level (mm/min).',
                type: 'number',
                unit: 'mm/min',
                min: 1,
                step: 100,
            },
            {
                key: 'arcFeedPercentTop',
                title: 'Arc Base Feed Percent',
                description: 'Base percentage of the top feedrate for arcs before radius modulation (0-100%).',
                type: 'number',
                unit: '%',
                min: 1,
                max: 100,
                step: 1,
            },
            {
                key: 'liftAtCornerTop',
                title: 'Maximum Cutting Angle',
                description: 'When an angle is larger than this threshold, the Z axis will lift and rotate in the air.',
                type: 'number',
                unit: 'deg',
                min: 0,
                max: 180,
                step: 1,
            },
            {
                key: 'minLinearRadiusTop',
                title: 'Absolute Minimum Radius',
                description: 'Radii smaller than this threshold will be converted into a single segment. Set 0 to disable.',
                type: 'number',
                unit: 'mm',
                min: 0,
                step: 0.5,
            },
        ],
    },
    {
        id: 'operation-bottom',
        title: 'Operation at Bottom',
        params: [
            {
                key: 'speedAtBottom',
                title: 'Feed at Bottom',
                description: 'Cutting feedrate at full knife engagement (mm/min).',
                type: 'number',
                unit: 'mm/min',
                min: 1,
                step: 100,
            },
            {
                key: 'arcFeedPercentBottom',
                title: 'Arc Base Feed Percent',
                description: 'Base percentage of the bottom feedrate for arcs before radius modulation (0-100%).',
                type: 'number',
                unit: '%',
                min: 1,
                max: 100,
                step: 1,
            },
            {
                key: 'liftAtCornerBottom',
                title: 'Maximum Cutting Angle',
                description: 'When an angle is larger than this threshold, the Z axis will lift and rotate in the air.',
                type: 'number',
                unit: 'deg',
                min: 0,
                max: 180,
                step: 1,
            },
            {
                key: 'minLinearRadiusBottom',
                title: 'Absolute Minimum Radius',
                description: 'Radii smaller than this threshold will be converted into a single segment. Set 0 to disable.',
                type: 'number',
                unit: 'mm',
                min: 0,
                step: 0.5,
            },
        ],
    },
    {
        id: 'arc-modulation',
        title: 'Arc Radius Modulation (2nd Stage)',
        params: [
            {
                key: 'safeArcRadius',
                title: 'Safe Radius Dimension',
                description: 'Arcs with a radius equal to or larger than this will use the Safe Arc Speed.',
                type: 'number',
                unit: 'mm',
                min: 0,
                step: 1,
            },
            {
                key: 'difficultArcRadius',
                title: 'Difficult Radius Dimension',
                description: 'Arcs with a radius equal to or smaller than this will use the Difficult Arc Speed.',
                type: 'number',
                unit: 'mm',
                min: 0,
                step: 1,
            },
            {
                key: 'safeArcSpeedPercent',
                title: 'Safe Radius Speed',
                description: 'Percentage multiplier for arcs at or above the Safe Radius.',
                type: 'number',
                unit: '%',
                min: 1,
                max: 100,
                step: 1,
            },
            {
                key: 'difficultArcSpeedPercent',
                title: 'Difficult Radius Speed',
                description: 'Percentage multiplier for arcs at or below the Difficult Radius.',
                type: 'number',
                unit: '%',
                min: 1,
                max: 100,
                step: 1,
            },
        ],
    },
    {
        id: 'arc-linearization',
        title: 'Arc Linearization Range',
        params: [
            {
                key: 'enableArcLinearization',
                title: 'Enable Arc Linearization Range',
                description: 'If enabled, arcs within the min/max radius range will be converted into linear segments.',
                type: 'boolean',
            },
            {
                key: 'minArcRadiusRange',
                title: 'Minimum Radius for Linearization',
                description: 'Linearize arcs with radius equal or larger than this value.',
                type: 'number',
                unit: 'mm',
                min: 0,
                step: 0.5,
            },
            {
                key: 'maxArcRadiusRange',
                title: 'Maximum Radius for Linearization',
                description: 'Linearize arcs with radius equal or smaller than this value.',
                type: 'number',
                unit: 'mm',
                min: 0,
                step: 0.5,
            },
            {
                key: 'linearizationTolerance',
                title: 'Linearization Tolerance',
                description: 'Maximum chordal deviation when linearizing arcs into segments (mm).',
                type: 'number',
                unit: 'mm',
                min: 0.005,
                step: 0.01,
            },
        ],
    },
    {
        id: 'knife-dimensions',
        title: 'Knife Dimensions',
        params: [
            {
                key: 'knifeHeight',
                title: 'Knife Height',
                description: 'Total height of the cutting blade (mm).',
                type: 'number',
                unit: 'mm',
                min: 1,
                step: 0.5,
            },
            {
                key: 'knifeWidthTop',
                title: 'Knife Maximum Width',
                description: 'Width of the blade at its base (mm).',
                type: 'number',
                unit: 'mm',
                min: 0.1,
                step: 0.1,
            },
            {
                key: 'knifeWidthBottom',
                title: 'Knife Tip Width',
                description: 'Width of the blade at the tip (mm).',
                type: 'number',
                unit: 'mm',
                min: 0.1,
                step: 0.1,
            },
        ],
    },
];

/**
 * Formats numbers identically to Fusion 360 CPS createFormat().
 */
export function formatNumericValue(value, decimals, forceDecimal = false) {
    const factor = Math.pow(10, decimals);
    let rounded = Math.round(value * factor) / factor;
    if (Object.is(rounded, -0) || Math.abs(rounded) < 1e-12) {
        rounded = 0;
    }

    let str = rounded.toFixed(decimals);
    if (decimals > 0) {
        str = str.replace(/0+$/, '');
        if (str.endsWith('.')) {
            if (!forceDecimal) {
                str = str.slice(0, -1);
            }
        }
    } else if (forceDecimal) {
        str += '.';
    }
    return str;
}

function createModalVariable(prefix, decimals, forceDecimal = false) {
    let lastFormatted = null;
    return {
        format(value) {
            const formatted = prefix + formatNumericValue(value, decimals, forceDecimal);
            if (formatted === lastFormatted) return '';
            lastFormatted = formatted;
            return formatted;
        },
        reset() {
            lastFormatted = null;
        },
    };
}

function createReferenceVariable(prefix, decimals) {
    return {
        format(value) {
            return prefix + formatNumericValue(value, decimals, false);
        },
    };
}

function createModalGCode() {
    let last = null;
    return {
        format(code) {
            const formatted = 'G' + String(code).padStart(2, '0');
            if (formatted === last) return '';
            last = formatted;
            return formatted;
        },
        reset() {
            last = null;
        },
    };
}

/**
 * Trapezoidal blade-engagement area interpolation from `tangential-blade-vergano.cps`.
 */
export function getDynamicParameter(currentZ, topValue, bottomValue, props, stockTopZ) {
    let engagement = stockTopZ - currentZ;
    if (engagement <= 0) {
        return topValue;
    }

    const kHeight = props.knifeHeight;
    if (engagement > kHeight) {
        engagement = kHeight;
    }

    const wTop = props.knifeWidthTop;
    const wBot = props.knifeWidthBottom;

    const currentWidth = wBot + (wTop - wBot) * (engagement / kHeight);
    const engagedArea = ((wBot + currentWidth) / 2) * engagement;
    const totalArea = ((wBot + wTop) / 2) * kHeight;
    const ratio = totalArea > 0 ? engagedArea / totalArea : 0;

    return topValue + (bottomValue - topValue) * ratio;
}

export function calculateDynamicFeed(currentZ, props, stockTopZ) {
    const dynamicFeed = getDynamicParameter(currentZ, props.speedAtTop, props.speedAtBottom, props, stockTopZ);
    return Math.round(dynamicFeed * 100) / 100;
}

export function calculateDynamicArcFeed(currentZ, radius, props, stockTopZ) {
    // Stage 1: Depth modulation
    const dynamicFeed = getDynamicParameter(currentZ, props.speedAtTop, props.speedAtBottom, props, stockTopZ);
    const dynamicPercent = getDynamicParameter(
        currentZ,
        props.arcFeedPercentTop,
        props.arcFeedPercentBottom,
        props,
        stockTopZ
    );
    const baseArcFeed = dynamicFeed * (dynamicPercent / 100.0);

    // Stage 2: Radius modulation
    const safeR = props.safeArcRadius;
    const diffR = props.difficultArcRadius;
    const safePct = props.safeArcSpeedPercent;
    const diffPct = props.difficultArcSpeedPercent;

    let radiusRatio = 1.0;
    if (radius <= diffR) {
        radiusRatio = 0.0;
    } else if (radius >= safeR) {
        radiusRatio = 1.0;
    } else if (safeR > diffR) {
        radiusRatio = (radius - diffR) / (safeR - diffR);
    }

    const radiusPercent = diffPct + (safePct - diffPct) * radiusRatio;
    const finalArcFeed = baseArcFeed * (radiusPercent / 100.0);

    return Math.round(finalArcFeed * 100) / 100;
}

function formatCreationDate(date = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
        date.getHours()
    )}:${pad(date.getMinutes())}`;
}

/**
 * Splits an arc whose sweep exceeds 180 deg (e.g. a 360 deg CIRCLE) into sub-arcs <= 180 deg,
 * matching `maximumCircularSweep = toRad(180)` in `tangential-blade-vergano.cps`.
 */
function splitArcIfNeeded(arcSeg) {
    const sweep = arcSeg.isFullCircle ? TWO_PI : Math.abs(arcSeg.sweep ?? 0);
    if (sweep <= Math.PI + 1e-6 && !arcSeg.isFullCircle) {
        return [arcSeg];
    }

    const parts = Math.max(2, Math.ceil(sweep / Math.PI));
    const sign = arcSeg.clockwise ? -1 : 1;
    const stepSweep = sweep / parts;
    const result = [];

    for (let i = 0; i < parts; i++) {
        const a0 = arcSeg.startAngle + sign * stepSweep * i;
        const a1 = arcSeg.startAngle + sign * stepSweep * (i + 1);
        const start =
            i === 0
                ? { x: arcSeg.start.x, y: arcSeg.start.y }
                : {
                      x: arcSeg.center.x + arcSeg.radius * Math.cos(a0),
                      y: arcSeg.center.y + arcSeg.radius * Math.sin(a0),
                  };
        const end =
            i === parts - 1 && !arcSeg.isFullCircle
                ? { x: arcSeg.end.x, y: arcSeg.end.y }
                : {
                      x: arcSeg.center.x + arcSeg.radius * Math.cos(a1),
                      y: arcSeg.center.y + arcSeg.radius * Math.sin(a1),
                  };

        result.push({
            ...arcSeg,
            start,
            end,
            startAngle: a0,
            endAngle: a1,
            sweep: stepSweep,
            isFullCircle: false,
        });
    }

    return result;
}

/**
 * Generates TwinCAT tangential knife `.nc` G-code from prepared contours using the exact
 * `tangential-blade-vergano.cps` algorithm.
 *
 * @param {Array<{ id?: string, name?: string, segments: Array }>} contours
 * @param {object} [options]
 * @param {object} [options.params] - All CPS postprocessor parameters (merged with defaults)
 * @param {number} [options.stockTopZ=16] - Material top Z height (Z=0 is table)
 * @param {number} [options.retractZ] - Explicit retract height; defaults to stockTopZ + params.retractClearance
 * @param {string} [options.programName='DXF-Program']
 * @param {string} [options.author='Tangential Knife CAM']
 * @param {string} [options.creationDate] - Optional fixed creation date string for deterministic output/tests
 * @returns {{ gcode: string, lineCount: number, contourCount: number, segmentCount: number, retractZ: number, stockTopZ: number }}
 */
export function generateGCodeFromContours(contours, options = {}) {
    const props = {
        ...createDefaultPostProcessorParams(),
        ...(options.params || {}),
    };

    const stockTopZ = options.stockTopZ ?? 16;
    const retractZ = options.retractZ ?? stockTopZ + (props.retractClearance ?? 4);
    const programName = options.programName || 'DXF-Program';
    const author = options.author || 'Tangential Knife CAM';
    const creationDate = options.creationDate || formatCreationDate();

    const outputLines = [];
    const writeln = (line) => outputLines.push(line);
    const writeComment = (text) => writeln(`(${text})`);

    const xOutput = createModalVariable('X', 3, false);
    const yOutput = createModalVariable('Y', 3, false);
    const zOutput = createModalVariable('Z', 3, false);
    const cOutput = createModalVariable('Q1=', 3, true);
    const feedOutput = createModalVariable('F', 2, false);
    const iOutput = createReferenceVariable('I', 3);
    const jOutput = createReferenceVariable('J', 3);
    const gMotionModal = createModalGCode();

    let sequenceNumber = 0;
    let c_rad = 0;
    let isProcessingArc = false;
    let currentArcRadius = undefined;
    let pendingPlungeZ = undefined;
    let lastOutputZ = undefined;

    const currentPos = { x: 0, y: 0, z: retractZ };

    function writeBlock(...words) {
        let blockStr = words.filter((w) => w && w.length > 0).join(' ');
        if (!blockStr) return;

        const isConvertedRapid = blockStr.indexOf('G00') !== -1;
        blockStr = blockStr.replace('G00', 'G01');

        const isZOnly =
            blockStr.indexOf('Z') !== -1 &&
            blockStr.indexOf('X') === -1 &&
            blockStr.indexOf('Y') === -1;
        const targetZMatch = blockStr.match(/Z([+-]?[0-9.]+)/);
        const targetZ = targetZMatch ? parseFloat(targetZMatch[1]) : undefined;

        if (isZOnly) {
            let zFeed = props.plungeFeedrate;
            if (lastOutputZ !== undefined && targetZ !== undefined && targetZ > lastOutputZ) {
                zFeed = props.liftFeedrate;
            }
            blockStr = blockStr.replace(/F[0-9.]+/g, '');
            blockStr += ' F' + formatNumericValue(zFeed, 2, false);
        } else if (isConvertedRapid) {
            blockStr = blockStr.replace(/F[0-9.]+/g, '');
            blockStr += ' F' + formatNumericValue(props.highFeedrate, 2, false);
        }

        if (targetZ !== undefined) {
            lastOutputZ = targetZ;
        }

        blockStr = blockStr.replace(/\s+/g, ' ').trim();
        writeln(`N${sequenceNumber} ${blockStr}`);
        sequenceNumber += 1;
    }

    function onRapid(_x, _y, _z) {
        pendingPlungeZ = undefined;
        const x = xOutput.format(_x);
        const y = yOutput.format(_y);
        const z = zOutput.format(_z);

        if (x || y || z) {
            writeBlock(gMotionModal.format(0), x, y, z);
            feedOutput.reset();
        }
        currentPos.x = _x;
        currentPos.y = _y;
        currentPos.z = _z;
    }

    function moveUp() {
        onRapid(currentPos.x, currentPos.y, retractZ);
    }

    function moveDown(targetZ) {
        const z = zOutput.format(targetZ);
        if (z) {
            gMotionModal.reset();
            writeBlock(gMotionModal.format(1), z, feedOutput.format(props.plungeFeedrate));
            feedOutput.reset();
        }
        currentPos.z = targetZ;
    }

    function updateC(target_rad, activeZ) {
        const delta_rad = target_rad - c_rad;

        let normalized_delta = delta_rad % TWO_PI;
        if (normalized_delta > Math.PI) normalized_delta -= TWO_PI;
        if (normalized_delta < -Math.PI) normalized_delta += TWO_PI;

        if (Math.abs(normalized_delta) < 1e-3) {
            c_rad += normalized_delta;
            return false; // did not lift
        }

        const rotFeed = props.rotationFeedrate;
        const isPhysicallyDown = pendingPlungeZ === undefined;
        const dynamicLiftAngle = getDynamicParameter(
            activeZ,
            props.liftAtCornerTop,
            props.liftAtCornerBottom,
            props,
            stockTopZ
        );

        if (Math.abs(normalized_delta) > dynamicLiftAngle * DEG_TO_RAD) {
            if (isPhysicallyDown) moveUp();
            gMotionModal.reset();
            c_rad += normalized_delta;
            writeBlock(gMotionModal.format(1), cOutput.format(c_rad * RAD_TO_DEG), feedOutput.format(rotFeed));
            if (isPhysicallyDown) moveDown(activeZ);
            return true;
        } else {
            c_rad += normalized_delta;
            const cStr = cOutput.format(c_rad * RAD_TO_DEG);
            if (cStr) {
                writeBlock(gMotionModal.format(1), cStr, feedOutput.format(rotFeed));
            }
            return false;
        }
    }

    function flushPendingPlungeOrDepthChange(targetZ) {
        if (pendingPlungeZ !== undefined) {
            const zStr = zOutput.format(pendingPlungeZ);
            if (zStr) {
                gMotionModal.reset();
                writeBlock(gMotionModal.format(1), zStr, feedOutput.format(props.plungeFeedrate));
                feedOutput.reset();
            }
            currentPos.z = pendingPlungeZ;
            pendingPlungeZ = undefined;
        } else if (Math.abs(targetZ - currentPos.z) > 1e-4) {
            // Smooth depth transition between consecutive segments with different cutting depths
            const zStr = zOutput.format(targetZ);
            if (zStr) {
                gMotionModal.reset();
                const zFeed = targetZ > currentPos.z ? props.liftFeedrate : props.plungeFeedrate;
                writeBlock(gMotionModal.format(1), zStr, feedOutput.format(zFeed));
                feedOutput.reset();
            }
            currentPos.z = targetZ;
        }
    }

    function onLinear(_x, _y, _z) {
        const startX = currentPos.x;
        const startY = currentPos.y;
        const startZ = currentPos.z;

        const sameXY = Math.abs(startX - _x) < 1e-6 && Math.abs(startY - _y) < 1e-6;
        if (sameXY && _z < startZ) {
            pendingPlungeZ = _z;
            return;
        }

        const dx = _x - startX;
        const dy = _y - startY;
        const orientation_rad = Math.atan2(dy, dx) + KNIFE_OFFSET_RAD;
        const isTravel = startZ >= retractZ - 0.01 && _z >= retractZ - 0.01;

        if (!sameXY && !isTravel) {
            const activeZ = pendingPlungeZ !== undefined ? pendingPlungeZ : _z;
            updateC(orientation_rad, activeZ);
        }

        if (!sameXY) {
            flushPendingPlungeOrDepthChange(_z);
        }

        const x = xOutput.format(_x);
        const y = yOutput.format(_y);
        const z = zOutput.format(_z);

        if (x || y || z) {
            const activeFeed = isTravel
                ? props.highFeedrate
                : isProcessingArc && currentArcRadius !== undefined
                ? calculateDynamicArcFeed(_z, currentArcRadius, props, stockTopZ)
                : calculateDynamicFeed(_z, props, stockTopZ);

            writeBlock(gMotionModal.format(1), x, y, z, feedOutput.format(activeFeed));
        }

        currentPos.x = _x;
        currentPos.y = _y;
        currentPos.z = _z;
    }

    function linearizeArc(arcSeg, tolerance) {
        const radius = arcSeg.radius;
        const sweep = Math.abs(arcSeg.sweep);
        const tol = Math.max(1e-4, tolerance);
        let maxStepAngle = Math.PI / 8;
        if (radius > tol) {
            maxStepAngle = 2 * Math.acos(Math.max(-1, 1 - tol / radius));
        }
        const steps = Math.max(2, Math.min(360, Math.ceil(sweep / Math.max(maxStepAngle, 1e-3))));
        const sign = arcSeg.clockwise ? -1 : 1;

        currentArcRadius = radius;
        isProcessingArc = true;
        for (let s = 1; s <= steps; s++) {
            const isLast = s === steps;
            const a = arcSeg.startAngle + sign * sweep * (s / steps);
            const px = isLast ? arcSeg.end.x : arcSeg.center.x + radius * Math.cos(a);
            const py = isLast ? arcSeg.end.y : arcSeg.center.y + radius * Math.sin(a);
            onLinear(px, py, arcSeg.targetZ);
        }
        isProcessingArc = false;
        currentArcRadius = undefined;
    }

    function onCircular(arcSeg) {
        const radius = arcSeg.radius;
        const activeZ = pendingPlungeZ !== undefined ? pendingPlungeZ : arcSeg.targetZ;

        const dynamicMinLinearRadius = getDynamicParameter(
            activeZ,
            props.minLinearRadiusTop,
            props.minLinearRadiusBottom,
            props,
            stockTopZ
        );
        if (dynamicMinLinearRadius > 0 && radius <= dynamicMinLinearRadius) {
            onLinear(arcSeg.end.x, arcSeg.end.y, arcSeg.targetZ);
            return;
        }

        if (props.enableArcLinearization) {
            const minR = props.minArcRadiusRange;
            const maxR = props.maxArcRadiusRange;
            if (radius >= minR && radius <= maxR) {
                linearizeArc(arcSeg, props.linearizationTolerance ?? 0.05);
                return;
            }
        }

        const startX = currentPos.x;
        const startY = currentPos.y;
        const cx = arcSeg.center.x;
        const cy = arcSeg.center.y;
        const clockwise = Boolean(arcSeg.clockwise);
        const arcAngle = Math.abs(arcSeg.sweep);

        // Tangent = (start - center) x (0, 0, clockwise ? 1 : -1)
        const cdx = startX - cx;
        const cdy = startY - cy;
        const zSign = clockwise ? 1 : -1;
        const tx = cdy * zSign;
        const ty = -cdx * zSign;
        const start_dir = Math.atan2(ty, tx) + KNIFE_OFFSET_RAD;

        updateC(start_dir, activeZ);
        flushPendingPlungeOrDepthChange(arcSeg.targetZ);

        if (clockwise) {
            c_rad -= arcAngle;
        } else {
            c_rad += arcAngle;
        }

        const outputFeed = calculateDynamicArcFeed(arcSeg.targetZ, radius, props, stockTopZ);
        feedOutput.reset();

        writeBlock(
            gMotionModal.format(clockwise ? 2 : 3),
            xOutput.format(arcSeg.end.x),
            yOutput.format(arcSeg.end.y),
            cOutput.format(c_rad * RAD_TO_DEG),
            iOutput.format(cx - startX),
            jOutput.format(cy - startY),
            feedOutput.format(outputFeed)
        );

        currentPos.x = arcSeg.end.x;
        currentPos.y = arcSeg.end.y;
        currentPos.z = arcSeg.targetZ;
    }

    // --- HEADER COMMENTS (matching Lesa2-BackPanel.nc) ---
    writeComment(`Creation Date: ${creationDate}`);
    if (author) writeComment(`Author: ${author}`);
    if (programName) writeComment(programName);

    // --- INITIAL SAFE Z MOVE ---
    const initialSafeZWord = zOutput.format(retractZ);
    if (initialSafeZWord) {
        writeln(
            `N${sequenceNumber} G01 ${initialSafeZWord} F${formatNumericValue(props.liftFeedrate, 2, false)}`
        );
        sequenceNumber += 1;
        lastOutputZ = retractZ;
        gMotionModal.reset();
        feedOutput.reset();
    }

    // --- PROCESS ALL CONTOURS ---
    let processedContours = 0;
    let processedSegments = 0;

    for (const contour of contours || []) {
        const segs = contour.segments || [];
        if (segs.length === 0) continue;
        processedContours++;

        let isAtContourStart = true;

        for (const seg of segs) {
            const needReposition =
                isAtContourStart ||
                Math.hypot(seg.start.x - currentPos.x, seg.start.y - currentPos.y) > 1e-3;

            if (needReposition) {
                if (currentPos.z < retractZ - 1e-4) {
                    moveUp();
                }
                onRapid(seg.start.x, seg.start.y, retractZ);
                // Stage plunge (exact CPS pattern: onLinear downward sets pendingPlungeZ so Q1 rotates in air!)
                onLinear(seg.start.x, seg.start.y, seg.targetZ);
                isAtContourStart = false;
            }

            if (seg.type === 'arc') {
                const subArcs = splitArcIfNeeded(seg);
                for (const sub of subArcs) {
                    onCircular(sub);
                    processedSegments++;
                }
            } else {
                onLinear(seg.end.x, seg.end.y, seg.targetZ);
                processedSegments++;
            }
        }

        // Retract after each contour (feed retract matching Fusion lead-out behavior)
        if (currentPos.z < retractZ - 1e-4) {
            onLinear(currentPos.x, currentPos.y, retractZ);
        }
    }

    // Final retract safety check
    if (lastOutputZ === undefined || lastOutputZ < retractZ - 1e-4) {
        moveUp();
    }

    writeln('M02');

    return {
        gcode: outputLines.join('\n'),
        lineCount: outputLines.length,
        contourCount: processedContours,
        segmentCount: processedSegments,
        retractZ,
        stockTopZ,
    };
}
