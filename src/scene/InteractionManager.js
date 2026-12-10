import * as THREE from 'three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';

/**
 * Handles 3D raycasting, hover highlighting, and click-to-select on toolpath objects.
 */
export class InteractionManager {
    constructor(sceneManager, toolpathBuilder, { onSelectLine }) {
        this.sceneManager = sceneManager;
        this.toolpathBuilder = toolpathBuilder;
        this.canvas = sceneManager.canvas;
        this.onSelectLine = onSelectLine;

        this.raycaster = new THREE.Raycaster();
        this.raycaster.params.Line.threshold = 4;
        this.raycaster.params.Line2 = { threshold: 4 };
        this.mouse = new THREE.Vector2();

        this.hoveredObject = null;
        this.originalMaterial = null;

        this.highlightMaterial = new LineMaterial({
            color: 0xffff00,
            linewidth: 4,
            resolution: sceneManager.getResolution(),
            transparent: true,
            opacity: 1,
        });

        this.downX = 0;
        this.downY = 0;
        this.wasDragged = false;

        this.sceneManager.onResize((res) => {
            this.highlightMaterial.resolution.copy(res);
        });

        this._bindEvents();
    }

    _updateMouse(event) {
        const rect = this.canvas.getBoundingClientRect();
        this.mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
        this.mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
        this.raycaster.setFromCamera(this.mouse, this.sceneManager.camera);
    }

    _findLineObject(intersects) {
        let obj = intersects.length ? intersects[0].object : null;
        while (obj && obj.userData.lineIndex === undefined && obj.parent) {
            obj = obj.parent;
        }
        return obj && obj.userData.lineIndex !== undefined ? obj : null;
    }

    resetHover() {
        if (this.hoveredObject) {
            if (this.originalMaterial && this.hoveredObject.material) {
                this.hoveredObject.material = this.originalMaterial;
            }
            this.hoveredObject = null;
            this.originalMaterial = null;
            this.canvas.style.cursor = 'default';
        }
    }

    _bindEvents() {
        this.canvas.addEventListener('mousemove', (event) => {
            this._updateMouse(event);
            const intersects = this.raycaster.intersectObjects(
                this.toolpathBuilder.getClickableObjects(),
                true
            );
            const targetObj = this._findLineObject(intersects);
            if (!targetObj) {
                this.resetHover();
                return;
            }

            if (this.hoveredObject !== targetObj) {
                this.resetHover();
                this.hoveredObject = targetObj;
                this.canvas.style.cursor = 'pointer';
                if (
                    !this.hoveredObject.userData.isHitProxy &&
                    this.hoveredObject.material &&
                    this.hoveredObject.material !== this.highlightMaterial
                ) {
                    this.originalMaterial = this.hoveredObject.material;
                    this.hoveredObject.material = this.highlightMaterial;
                }
            }
        });

        this.canvas.addEventListener('pointerdown', (e) => {
            this.downX = e.clientX;
            this.downY = e.clientY;
            this.wasDragged = false;
        });

        this.canvas.addEventListener('pointermove', (e) => {
            if (e.buttons && Math.hypot(e.clientX - this.downX, e.clientY - this.downY) > 4) {
                this.wasDragged = true;
            }
        });

        this.canvas.addEventListener('click', (event) => {
            if (this.wasDragged) {
                this.wasDragged = false;
                return;
            }
            this._updateMouse(event);
            const intersects = this.raycaster.intersectObjects(
                this.toolpathBuilder.getClickableObjects(),
                true
            );
            const clickedObj = this._findLineObject(intersects);
            if (clickedObj) {
                this.onSelectLine(clickedObj.userData.lineIndex);
            }
        });
    }
}
