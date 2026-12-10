import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { getCategoryHexColor } from '../gcode/classifier.js';

const ARROW_AXIS = new THREE.Vector3(0, 1, 0);

function createArrowheadGeometry() {
    const geom = new THREE.ConeGeometry(0.35, 1, 12);
    geom.translate(0, -0.5, 0);
    return geom;
}

function disposeObjectChildren(group, sharedGeometry) {
    while (group.children.length > 0) {
        const child = group.children[0];
        group.remove(child);
        if (child.children && child.children.length > 0) {
            disposeObjectChildren(child, sharedGeometry);
        }
        if (child.geometry && child.geometry !== sharedGeometry) {
            child.geometry.dispose();
        }
        if (child.material) {
            if (Array.isArray(child.material)) {
                child.material.forEach((m) => m.dispose());
            } else {
                child.material.dispose();
            }
        }
    }
}

/**
 * Builds and manages all 3D toolpath geometries, knife Q1 orientation vectors,
 * and knife rotation arcs from a parsed G-code model.
 */
export class ToolpathBuilder {
    constructor(sceneManager, state) {
        this.sceneManager = sceneManager;
        this.scene = sceneManager.scene;
        this.state = state;

        this.arrowheadGeometry = createArrowheadGeometry();

        this.feedGroupsMap = new Map();
        this.airGroup = new THREE.Group();
        this.qArrowsGroup = new THREE.Group();
        this.qRotationsGroup = new THREE.Group();

        this.scene.add(this.airGroup);
        this.scene.add(this.qArrowsGroup);
        this.scene.add(this.qRotationsGroup);

        this.allFeedMaterials = [];
        this.allAirMaterials = [];
        this.allShortMaterials = [];
        this.allVectorMaterials = [];
        this.allRotationMaterials = [];
        this.lineArrowheads = [];

        this.sceneManager.onResize((res) => this.updateResolution(res));
    }

    clear() {
        this.feedGroupsMap.forEach((grp) => {
            disposeObjectChildren(grp, this.arrowheadGeometry);
            this.scene.remove(grp);
        });
        this.feedGroupsMap.clear();

        disposeObjectChildren(this.airGroup, this.arrowheadGeometry);
        disposeObjectChildren(this.qArrowsGroup, this.arrowheadGeometry);
        disposeObjectChildren(this.qRotationsGroup, this.arrowheadGeometry);

        this.allFeedMaterials = [];
        this.allAirMaterials = [];
        this.allShortMaterials = [];
        this.allVectorMaterials = [];
        this.allRotationMaterials = [];
        this.lineArrowheads = [];
    }

    /**
     * Rebuilds all 3D groups from a parsed G-code result.
     */
    build(parsed) {
        this.clear();

        const res = this.sceneManager.getResolution();
        const visual = this.state.visual;

        // Create a THREE.Group per feedGroupKey
        for (const catGroup of parsed.feedGroups) {
            for (const item of catGroup.items) {
                const grp = new THREE.Group();
                this.scene.add(grp);
                this.feedGroupsMap.set(item.groupKey, grp);
            }
        }

        const materialsMap = new Map();
        const arrowMaterialsMap = new Map();
        const hitMaterial = new THREE.LineBasicMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0,
            depthWrite: false,
        });

        const getArrowMaterial = (hexColor) => {
            if (!arrowMaterialsMap.has(hexColor)) {
                arrowMaterialsMap.set(hexColor, new THREE.MeshBasicMaterial({ color: hexColor }));
            }
            return arrowMaterialsMap.get(hexColor);
        };

        // Build path segments
        for (const seg of parsed.segments) {
            const targetGroup = this.feedGroupsMap.get(seg.groupKey) || this.airGroup;

            if (!materialsMap.has(seg.groupKey)) {
                const isAirCategory = seg.category === 'AIR' || seg.category === 'LIFT';
                const isShort = seg.category === 'SHORT_SEGMENTS';
                const lineMat = new LineMaterial({
                    color: getCategoryHexColor(seg.category),
                    linewidth: isShort
                        ? visual.shortThickness
                        : isAirCategory
                        ? visual.airThickness
                        : visual.feedThickness,
                    resolution: res.clone(),
                    transparent: true,
                    opacity: 1,
                });
                materialsMap.set(seg.groupKey, lineMat);
                if (isShort) this.allShortMaterials.push(lineMat);
                else if (isAirCategory) this.allAirMaterials.push(lineMat);
                else this.allFeedMaterials.push(lineMat);
            }

            const mat = materialsMap.get(seg.groupKey);
            const geom = new LineGeometry();
            geom.setPositions(seg.positions);
            geom.computeBoundingBox();
            geom.computeBoundingSphere();

            const lineMesh = new Line2(geom, mat);
            lineMesh.computeLineDistances();
            lineMesh.userData = { lineIndex: seg.lineIndex };
            lineMesh.renderOrder = 1;
            targetGroup.add(lineMesh);

            // Invisible hit proxy for reliable raycasting
            const hitGeometry = new THREE.BufferGeometry();
            hitGeometry.setAttribute(
                'position',
                new THREE.Float32BufferAttribute(seg.positions, 3)
            );
            const hitLine = new THREE.Line(hitGeometry, hitMaterial);
            hitLine.userData = { lineIndex: seg.lineIndex, isHitProxy: true };
            targetGroup.add(hitLine);

            // Segment direction arrowhead
            const n = seg.positions.length;
            const endPoint = new THREE.Vector3(
                seg.positions[n - 3],
                seg.positions[n - 2],
                seg.positions[n - 1]
            );
            const beforeEnd = new THREE.Vector3(
                seg.positions[n - 6],
                seg.positions[n - 5],
                seg.positions[n - 4]
            );
            const tangent = endPoint.clone().sub(beforeEnd);
            if (tangent.lengthSq() > 1e-12) {
                tangent.normalize();
                const head = new THREE.Mesh(
                    this.arrowheadGeometry,
                    getArrowMaterial(mat.color.getHex())
                );
                head.position.copy(endPoint);
                head.quaternion.setFromUnitVectors(ARROW_AXIS, tangent);
                head.scale.setScalar(visual.arrowSize);
                head.renderOrder = 2;
                head.userData = { lineIndex: seg.lineIndex, isHitProxy: true };
                targetGroup.add(head);
                this.lineArrowheads.push(head);
            }
        }

        // Build Q1 orientation vectors
        const vectorHeadMat = new THREE.MeshBasicMaterial({ color: 0xff0055 });
        for (const qv of parsed.qVectors) {
            const origin = new THREE.Vector3(...qv.origin);
            const dir = new THREE.Vector3(...qv.dir);
            const endPt = origin.clone().add(dir.clone().multiplyScalar(visual.vectorLength));

            const shaftGeom = new LineGeometry();
            shaftGeom.setPositions([origin.x, origin.y, origin.z, endPt.x, endPt.y, endPt.z]);
            const shaftMat = new LineMaterial({
                color: 0xff0055,
                linewidth: visual.vectorThickness,
                resolution: res.clone(),
            });
            this.allVectorMaterials.push(shaftMat);

            const shaftLine = new Line2(shaftGeom, shaftMat);
            shaftLine.computeLineDistances();

            const headMesh = new THREE.Mesh(this.arrowheadGeometry, vectorHeadMat);
            headMesh.position.copy(endPt);
            headMesh.quaternion.setFromUnitVectors(ARROW_AXIS, dir);
            headMesh.scale.setScalar(visual.vectorHead);

            const qGroup = new THREE.Group();
            qGroup.userData = {
                lineIndex: qv.lineIndex,
                origin,
                dir,
                groupKey: qv.groupKey,
            };
            qGroup.add(shaftLine);
            qGroup.add(headMesh);
            this.qArrowsGroup.add(qGroup);
        }

        // Build Q1 rotation arcs
        const rotHeadMat = new THREE.MeshBasicMaterial({ color: 0x00a859 });
        for (const qr of parsed.qRotations) {
            const center = new THREE.Vector3(...qr.center);
            const radius = visual.arcRadius;
            const segments = 24;
            const angleDiff = qr.radEnd - qr.radStart;
            const arcPoints = [];

            for (let s = 0; s <= segments; s++) {
                const a = qr.radStart + angleDiff * (s / segments);
                arcPoints.push(
                    center.x + Math.cos(a) * radius,
                    center.y + Math.sin(a) * radius,
                    center.z
                );
            }

            const arcGeom = new LineGeometry();
            arcGeom.setPositions(arcPoints);
            const arcMat = new LineMaterial({
                color: 0x00a859,
                linewidth: visual.arcThickness,
                resolution: res.clone(),
                transparent: true,
                opacity: 0.8,
            });
            this.allRotationMaterials.push(arcMat);

            const arcLine = new Line2(arcGeom, arcMat);
            arcLine.computeLineDistances();

            const rotGroup = new THREE.Group();
            rotGroup.userData = {
                lineIndex: qr.lineIndex,
                center,
                radStart: qr.radStart,
                radEnd: qr.radEnd,
                groupKey: qr.groupKey,
            };
            rotGroup.add(arcLine);

            const n = arcPoints.length;
            const pEnd = new THREE.Vector3(arcPoints[n - 3], arcPoints[n - 2], arcPoints[n - 1]);
            const pPrev = new THREE.Vector3(arcPoints[n - 6], arcPoints[n - 5], arcPoints[n - 4]);
            const tangent = pEnd.clone().sub(pPrev);

            if (tangent.lengthSq() > 1e-12) {
                tangent.normalize();
                const arcHead = new THREE.Mesh(this.arrowheadGeometry, rotHeadMat);
                arcHead.position.copy(pEnd);
                arcHead.quaternion.setFromUnitVectors(ARROW_AXIS, tangent);
                arcHead.scale.setScalar(visual.arcHead);
                rotGroup.add(arcHead);
            }

            this.qRotationsGroup.add(rotGroup);
        }

        // Apply current knife mode visibility
        this.setKnifeMode(this.state.knife.mode);
    }

    setGroupVisibility(groupKey, visible) {
        const grp = this.feedGroupsMap.get(groupKey);
        if (grp) grp.visible = visible;
    }

    setKnifeMode(mode) {
        this.state.knife.mode = mode;
        this.qArrowsGroup.visible = mode === 'both' || mode === 'orientation';
        this.qRotationsGroup.visible = mode === 'both' || mode === 'rotation';
    }

    filterByLineRange(minLine, maxLine) {
        const processGroup = (group) => {
            group.children.forEach((child) => {
                if (child.userData && child.userData.lineIndex !== undefined) {
                    const idx = child.userData.lineIndex;
                    child.visible = idx >= minLine && idx <= maxLine;
                }
            });
        };

        this.feedGroupsMap.forEach((grp) => processGroup(grp));
        processGroup(this.airGroup);

        const processKnifeGroup = (group) => {
            group.children.forEach((child) => {
                const ud = child.userData;
                if (!ud || ud.lineIndex === undefined) return;
                const inRange = ud.lineIndex >= minLine && ud.lineIndex <= maxLine;
                const feedGrp = ud.groupKey ? this.feedGroupsMap.get(ud.groupKey) : null;
                const filterOn = feedGrp ? feedGrp.visible : true;
                child.visible = inRange && filterOn;
            });
        };

        processKnifeGroup(this.qArrowsGroup);
        processKnifeGroup(this.qRotationsGroup);
    }

    getClickableObjects() {
        const clickable = [];
        this.feedGroupsMap.forEach((grp) => {
            if (grp.visible) clickable.push(...grp.children);
        });
        if (this.airGroup.visible) clickable.push(...this.airGroup.children);
        if (this.qArrowsGroup.visible) clickable.push(...this.qArrowsGroup.children);
        if (this.qRotationsGroup.visible) clickable.push(...this.qRotationsGroup.children);
        return clickable.filter((obj) => obj.visible);
    }

    setFeedThickness(v) {
        this.state.visual.feedThickness = v;
        this.allFeedMaterials.forEach((m) => (m.linewidth = v));
    }

    setAirThickness(v) {
        this.state.visual.airThickness = v;
        this.allAirMaterials.forEach((m) => (m.linewidth = v));
    }

    setShortThickness(v) {
        this.state.visual.shortThickness = v;
        this.allShortMaterials.forEach((m) => (m.linewidth = v));
    }

    setArrowSize(v) {
        this.state.visual.arrowSize = v;
        this.lineArrowheads.forEach((h) => h.scale.setScalar(v));
    }

    setVectorLength(v) {
        this.state.visual.vectorLength = v;
        this.qArrowsGroup.children.forEach((grp) => {
            if (!grp.userData.origin || !grp.userData.dir) return;
            const origin = grp.userData.origin;
            const endPt = origin.clone().add(grp.userData.dir.clone().multiplyScalar(v));
            const line = grp.children[0];
            if (line && line.geometry && line.geometry.setPositions) {
                line.geometry.setPositions([origin.x, origin.y, origin.z, endPt.x, endPt.y, endPt.z]);
                line.computeLineDistances();
            }
            const head = grp.children[1];
            if (head) head.position.copy(endPt);
        });
    }

    setVectorThickness(v) {
        this.state.visual.vectorThickness = v;
        this.allVectorMaterials.forEach((m) => (m.linewidth = v));
    }

    setVectorHeadSize(v) {
        this.state.visual.vectorHead = v;
        this.qArrowsGroup.children.forEach((grp) => {
            const h = grp.children[1];
            if (h) h.scale.setScalar(v);
        });
    }

    setArcRadius(v) {
        this.state.visual.arcRadius = v;
        this.qRotationsGroup.children.forEach((grp) => {
            if (!grp.userData.center) return;
            const c = grp.userData.center;
            const rStart = grp.userData.radStart;
            const angleDiff = grp.userData.radEnd - rStart;
            const segments = 24;
            const arcPoints = [];
            for (let s = 0; s <= segments; s++) {
                const a = rStart + angleDiff * (s / segments);
                arcPoints.push(c.x + Math.cos(a) * v, c.y + Math.sin(a) * v, c.z);
            }
            const line = grp.children[0];
            if (line && line.geometry && line.geometry.setPositions) {
                line.geometry.setPositions(arcPoints);
                line.computeLineDistances();
            }
            const head = grp.children[1];
            if (head) {
                const n = arcPoints.length;
                const pEnd = new THREE.Vector3(arcPoints[n - 3], arcPoints[n - 2], arcPoints[n - 1]);
                const pPrev = new THREE.Vector3(arcPoints[n - 6], arcPoints[n - 5], arcPoints[n - 4]);
                head.position.copy(pEnd);
                head.quaternion.setFromUnitVectors(ARROW_AXIS, pEnd.clone().sub(pPrev).normalize());
            }
        });
    }

    setArcThickness(v) {
        this.state.visual.arcThickness = v;
        this.allRotationMaterials.forEach((m) => (m.linewidth = v));
    }

    setArcHeadSize(v) {
        this.state.visual.arcHead = v;
        this.qRotationsGroup.children.forEach((grp) => {
            const h = grp.children[1];
            if (h) h.scale.setScalar(v);
        });
    }

    updateResolution(res) {
        this.allFeedMaterials.forEach((mat) => mat.resolution.copy(res));
        this.allShortMaterials.forEach((mat) => mat.resolution.copy(res));
        this.allAirMaterials.forEach((mat) => mat.resolution.copy(res));
        this.allVectorMaterials.forEach((mat) => mat.resolution.copy(res));
        this.allRotationMaterials.forEach((mat) => mat.resolution.copy(res));
    }
}
