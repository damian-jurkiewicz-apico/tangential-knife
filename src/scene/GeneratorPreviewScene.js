import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

/**
 * Three.js interactive 3D extrusion preview for the Shape Generator workspace.
 * Uses local Three.js with proper GPU resource disposal and pause/resume support.
 */
export class GeneratorPreviewScene {
    constructor(wrapper, canvas) {
        this.wrapper = wrapper;
        this.canvas = canvas;
        this.active = false;
        this._rafId = null;

        this.scene = new THREE.Scene();
        this.scene.background = new THREE.Color(0x18181b);

        const w = Math.max(100, wrapper.clientWidth || 300);
        const h = Math.max(100, wrapper.clientHeight || 300);

        this.camera = new THREE.PerspectiveCamera(45, w / h, 0.1, 4000);
        this.camera.position.set(0, -280, 260);
        this.camera.up.set(0, 0, 1);

        this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        this.renderer.setSize(w, h, false);

        this.controls = new OrbitControls(this.camera, this.renderer.domElement);
        this.controls.enableDamping = true;
        this.controls.dampingFactor = 0.07;

        this.scene.add(new THREE.AmbientLight(0xffffff, 0.65));
        const light1 = new THREE.DirectionalLight(0xffffff, 0.75);
        light1.position.set(120, -180, 260);
        this.scene.add(light1);

        const light2 = new THREE.DirectionalLight(0x4ec9b0, 0.35);
        light2.position.set(-150, 120, -100);
        this.scene.add(light2);

        this.meshMaterial = new THREE.MeshStandardMaterial({
            color: 0x0e639c,
            roughness: 0.55,
            metalness: 0.25,
        });
        this.edgeMaterial = new THREE.LineBasicMaterial({
            color: 0x4ec9b0,
            transparent: true,
            opacity: 0.75,
        });

        this.modelGroup = new THREE.Group();
        this.scene.add(this.modelGroup);
        this.currentMesh = null;
        this.currentEdges = null;

        this._boundResize = () => {
            if (this.active) this.resize();
        };
        window.addEventListener('resize', this._boundResize);
    }

    setActive(isActive) {
        this.active = isActive;
        if (isActive) {
            this.resize();
            if (!this._rafId) {
                const tick = () => {
                    if (!this.active) {
                        this._rafId = null;
                        return;
                    }
                    this._rafId = requestAnimationFrame(tick);
                    this.controls.update();
                    this.renderer.render(this.scene, this.camera);
                };
                tick();
            }
        } else if (this._rafId) {
            cancelAnimationFrame(this._rafId);
            this._rafId = null;
        }
    }

    resize() {
        const rect = this.wrapper.getBoundingClientRect();
        const w = Math.max(100, Math.floor(rect.width || this.wrapper.clientWidth || 300));
        const h = Math.max(100, Math.floor(rect.height || this.wrapper.clientHeight || 300));
        this.camera.aspect = w / h;
        this.camera.updateProjectionMatrix();
        this.renderer.setSize(w, h, false);
        this.renderer.render(this.scene, this.camera);
    }

    _clearMesh() {
        if (this.currentMesh) {
            this.modelGroup.remove(this.currentMesh);
            this.currentMesh.geometry.dispose();
            this.currentMesh = null;
        }
        if (this.currentEdges) {
            this.modelGroup.remove(this.currentEdges);
            this.currentEdges.geometry.dispose();
            this.currentEdges = null;
        }
    }

    updateShape(shapeData) {
        this._clearMesh();
        if (!shapeData || !shapeData.polygonPoints || shapeData.polygonPoints.length < 3) return;

        const pts = shapeData.polygonPoints;
        const shape = new THREE.Shape();
        shape.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) {
            shape.lineTo(pts[i].x, pts[i].y);
        }
        shape.closePath();

        const depth = Math.max(1, shapeData.thick || 16);
        const geometry = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false });
        geometry.computeBoundingBox();
        const center = geometry.boundingBox.getCenter(new THREE.Vector3());
        geometry.translate(-center.x, -center.y, -depth / 2);

        this.currentMesh = new THREE.Mesh(geometry, this.meshMaterial);
        this.modelGroup.add(this.currentMesh);

        const edgeGeom = new THREE.EdgesGeometry(geometry, 25);
        this.currentEdges = new THREE.LineSegments(edgeGeom, this.edgeMaterial);
        this.modelGroup.add(this.currentEdges);

        const dist = Math.max(shapeData.bLimit * 1.4, 220);
        if (!this._hasPositionedCamera) {
            this.camera.position.set(0, -dist * 0.9, dist * 0.85);
            this.controls.target.set(0, 0, 0);
            this.controls.update();
            this._hasPositionedCamera = true;
        }

        if (this.active) {
            this.renderer.render(this.scene, this.camera);
        }
    }

    dispose() {
        this.setActive(false);
        window.removeEventListener('resize', this._boundResize);
        this._clearMesh();
        this.meshMaterial.dispose();
        this.edgeMaterial.dispose();
        this.controls.dispose();
        this.renderer.dispose();
    }
}
