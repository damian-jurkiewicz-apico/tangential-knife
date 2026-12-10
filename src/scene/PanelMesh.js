import * as THREE from 'three';

/**
 * Manages the translucent workpiece panel box and its wireframe edges.
 */
export class PanelMesh {
    constructor(scene) {
        this.scene = scene;
        this.mesh = null;
        this.edgesLine = null;
    }

    update({ width, length, height }) {
        this.dispose();

        const w = width || 1220;
        const l = length || 2440;
        const h = height || 16;

        const geometry = new THREE.BoxGeometry(w, l, h);
        const material = new THREE.MeshBasicMaterial({
            color: 0x3a3a3a,
            transparent: true,
            opacity: 0.4,
            depthWrite: false,
        });

        this.mesh = new THREE.Mesh(geometry, material);
        this.mesh.renderOrder = -1;

        const edgesGeom = new THREE.EdgesGeometry(geometry);
        const edgesMat = new THREE.LineBasicMaterial({ color: 0x666666 });
        this.edgesLine = new THREE.LineSegments(edgesGeom, edgesMat);
        this.mesh.add(this.edgesLine);

        this.mesh.position.set(w / 2, l / 2, h / 2);
        this.scene.add(this.mesh);
    }

    dispose() {
        if (this.edgesLine) {
            this.edgesLine.geometry.dispose();
            this.edgesLine.material.dispose();
            this.edgesLine = null;
        }
        if (this.mesh) {
            this.scene.remove(this.mesh);
            this.mesh.geometry.dispose();
            this.mesh.material.dispose();
            this.mesh = null;
        }
    }
}
