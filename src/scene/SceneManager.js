import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

/**
 * Manages the Three.js Scene, Camera (Z-up), WebGLRenderer, OrbitControls,
 * resize handling, and camera presets/rotation pad.
 */
export class SceneManager {
    constructor(wrapper, canvas) {
        this.wrapper = wrapper;
        this.canvas = canvas;
        this.resizeListeners = new Set();

        this.scene = new THREE.Scene();
        this.scene.background = new THREE.Color(0x1e1e1e);

        const width = wrapper.clientWidth || 800;
        const height = wrapper.clientHeight || 600;

        this.camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 10000);
        this.camera.up.set(0, 0, 1);

        this.currentTarget = new THREE.Vector3(0, 0, 0);
        this.defaultDistance = 300;

        this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
        this.renderer.setSize(width, height);

        this.controls = new OrbitControls(this.camera, this.renderer.domElement);
        this.controls.enableDamping = true;
        this.controls.dampingFactor = 0.05;
        this.controls.enableRotate = true;
        this.controls.rotateSpeed = 0.8;
        this.controls.minPolarAngle = 0;
        this.controls.maxPolarAngle = Math.PI / 2;
        this.controls.enablePan = true;
        this.controls.enableZoom = true;
        this.controls.screenSpacePanning = true;
        this.controls.mouseButtons = {
            LEFT: THREE.MOUSE.ROTATE,
            MIDDLE: THREE.MOUSE.DOLLY,
            RIGHT: THREE.MOUSE.PAN,
        };

        this.setInitialCamera();
        this._boundResize = () => this.handleResize();
        window.addEventListener('resize', this._boundResize);
    }

    getResolution() {
        return new THREE.Vector2(
            this.wrapper.clientWidth || 800,
            this.wrapper.clientHeight || 600
        );
    }

    onResize(callback) {
        this.resizeListeners.add(callback);
        return () => this.resizeListeners.delete(callback);
    }

    handleResize() {
        const width = this.wrapper.clientWidth || 800;
        const height = this.wrapper.clientHeight || 600;
        this.camera.aspect = width / height;
        this.camera.updateProjectionMatrix();
        this.renderer.setSize(width, height);

        const res = new THREE.Vector2(width, height);
        this.resizeListeners.forEach((cb) => cb(res));
    }

    setInitialCamera() {
        this.camera.position.set(
            this.currentTarget.x + 100,
            this.currentTarget.y - 200,
            this.currentTarget.z + 200
        );
        this.camera.up.set(0, 0, 1);
        this.controls.target.copy(this.currentTarget);
        this.controls.update();
    }

    frameBounds(bounds, view = 'top') {
        if (!bounds) return;
        this.currentTarget.set(bounds.center[0], bounds.center[1], bounds.center[2]);
        this.defaultDistance = bounds.defaultDistance;
        this.setView(view);
    }

    rotateCamera(angleDegX, angleDegY) {
        const angleRadX = (angleDegX * Math.PI) / 180;
        const angleRadY = (angleDegY * Math.PI) / 180;
        const offset = this.camera.position.clone().sub(this.controls.target);

        offset.applyAxisAngle(new THREE.Vector3(0, 0, 1), angleRadX);
        const right = new THREE.Vector3().crossVectors(this.camera.up, offset).normalize();
        const testOffset = offset.clone().applyAxisAngle(right, angleRadY);
        if (testOffset.z >= 0.1) {
            offset.copy(testOffset);
        }

        this.camera.position.copy(this.controls.target).add(offset);
        this.controls.update();
    }

    setView(viewType) {
        const dist = this.defaultDistance;
        this.camera.up.set(0, 0, 1);
        switch (viewType) {
            case 'top':
                this.camera.position.set(
                    this.currentTarget.x,
                    this.currentTarget.y - 0.001,
                    this.currentTarget.z + dist
                );
                break;
            case 'front':
                this.camera.position.set(
                    this.currentTarget.x,
                    this.currentTarget.y - dist,
                    this.currentTarget.z + 0.1
                );
                break;
            case 'side':
                this.camera.position.set(
                    this.currentTarget.x + dist,
                    this.currentTarget.y,
                    this.currentTarget.z + 0.1
                );
                break;
            case 'home':
            default:
                this.camera.position.set(
                    this.currentTarget.x + dist * 0.6,
                    this.currentTarget.y - dist * 0.8,
                    this.currentTarget.z + dist * 0.8
                );
                break;
        }
        this.controls.target.copy(this.currentTarget);
        this.controls.update();
    }

    start() {
        const animate = () => {
            this._rafId = requestAnimationFrame(animate);
            this.controls.update();
            this.renderer.render(this.scene, this.camera);
        };
        animate();
    }

    dispose() {
        if (this._rafId) cancelAnimationFrame(this._rafId);
        window.removeEventListener('resize', this._boundResize);
        this.controls.dispose();
        this.renderer.dispose();
    }
}
